// Run with xvfb-run -a electron tests/download-events.cjs
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-progress-'));
for (const key of ['userData', 'downloads', 'home']) {
  const directory = path.join(root, key);
  fs.mkdirSync(directory);
  app.setPath(key, directory);
}

// Xvfb isolates the window, but SDL can still dispatch real buttons from
// the host to a focused Pause or Cancel action. Supply an idle gamepad.
const spawn = childProcess.spawn;
childProcess.spawn = (file, args, options) => {
  if (!args?.[0]?.endsWith('/controller.py')) return spawn(file, args, options);
  const device = new EventEmitter();
  device.stdout = new PassThrough();
  device.kill = () => device.stdout.end();
  device.stdout.write(JSON.stringify([Array(17).fill(false), [0, 0, 0, 0]]) + '\n');
  return device;
};

const block = Buffer.alloc(128 * 1024, 11);
let stream;
const server = http.createServer((_req, res) => {
  stream = res;
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': 'attachment; filename="active.bin"',
    'Content-Length': block.length * 8, ETag: '"progress"',
  });
  res.write(block);
});

async function wait(test, label) {
  for (let i = 0; i < 200; i++) {
    if (await test()) return;
    await sleep(25);
  }
  throw Error('Timed out waiting for ' + label);
}

async function run() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const entries = Array.from({ length: 99 }, (_, index) => ({
    id: String(index), name: 'completed-' + index, file: path.join(root, 'completed-' + index),
    state: 'completed', terminal: true, started: index + 1, received: 1234567, total: 1234567,
  }));
  fs.writeFileSync(path.join(app.getPath('userData'), 'downloads.json'), JSON.stringify({ entries }));
  require('../browser/main.cjs');
  await wait(() => BrowserWindow.getAllWindows().length, 'window');
  const chrome = BrowserWindow.getAllWindows()[0].webContents;
  const js = source => chrome.executeJavaScript(source);
  await wait(() => js('!!window.deck && !!document.getElementById("browser-panel")'), 'toolbar');
  await js('deck.action("panel", "downloads")');
  const url = 'http://127.0.0.1:' + server.address().port + '/active.bin';
  await js('deck.action("download-url", ' + JSON.stringify(url) + ')');
  const meter = 'document.querySelector(".download-row[data-state=progressing] progress")?.value';
  await wait(() => js(meter + ' === ' + block.length), 'initial progress');
  await js(`{
    const input = document.getElementById('download-url');
    input.focus();
    input.value = "pending";
    input.setSelectionRange(2, 5);
    window.historyChanges = 0;
    const observer = new MutationObserver(records => { window.historyChanges += records.length; });
    for (const row of document.querySelectorAll('.download-row[data-state=completed]')) {
      observer.observe(row, { childList: true, attributes: true, characterData: true, subtree: true });
    }
  }`);
  await sleep(300);
  assert.equal(await js('document.querySelectorAll(".download-row").length'), 100);
  const send = chrome.send.bind(chrome);
  let full = 0, ticks = 0, bytes = 0;
  chrome.send = (event, ...args) => {
    if (event === 'browser-state') full++;
    if (event === 'download-progress') ticks++;
    if (['browser-state', 'download-progress'].includes(event)) bytes += Buffer.byteLength(JSON.stringify(args));
    return send(event, ...args);
  };
  await js('window.historyChanges = 0');
  for (let i = 2; i <= 6; i++) {
    stream.write(block);
    await wait(() => js(meter + ' === ' + block.length * i), 'progress ' + i);
  }
  chrome.send = send;
  const changes = await js('window.historyChanges');
  console.log('5 updates with 99 completed downloads', { full, ticks, bytes, changes });
  assert.equal(full, 0);
  assert.equal(changes, 0);
  assert.equal(ticks, 5);
  assert.ok(bytes < 2048);
  assert.deepEqual(await js('[document.activeElement.id, document.activeElement.value, document.activeElement.selectionStart, document.activeElement.selectionEnd]'),
    ['download-url', 'pending', 2, 5]);
  assert.ok(await js('document.querySelector(".download-summary").textContent.includes("/s")'));
  for (const [label, state] of [['pause', 'paused'], ['resume', 'progressing']]) {
    await js(`{ const control = document.querySelector('.download-row [data-panel-control^="${label}"]'); control.focus(); control.click() }`);
    await wait(() => js(`document.querySelector('.download-row').dataset.state === "${state}"`), state);
    assert.equal(await js('document.activeElement.closest(".download-row") === document.querySelector(".download-row")'), true);
  }
  stream.end(Buffer.concat([block, block]));
  await wait(() => js('document.querySelector(".download-row").dataset.state === "completed"'), 'completion');
  assert.equal(fs.readFileSync(path.join(app.getPath('downloads'), 'active.bin')).length, block.length * 8);
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  app.exit(process.exitCode || 0);
});
