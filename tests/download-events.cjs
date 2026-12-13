// Run with xvfb-run -a electron tests/download-events.cjs
const { app, BrowserWindow, powerMonitor } = require('electron');
const assert = require('node:assert/strict');
const { randomBytes, createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-wake-'));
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

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const body = randomBytes(2 * 1024 * 1024);
const expected = digest(body);
const block = 256 * 1024;
const offsets = [];
const server = http.createServer((req, res) => {
  const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
  const start = range ? Number(range[1]) : 0;
  offsets.push(start);
  if (range) assert.equal(req.headers['if-range'], '"wake"');
  res.writeHead(range ? 206 : 200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': 'attachment; filename="wake.bin"',
    'Content-Length': body.length - start, ETag: '"wake"', 'Accept-Ranges': 'bytes',
    ...(range ? { 'Content-Range': 'bytes ' + start + '-' + (body.length - 1) + '/' + body.length } : {}),
  });
  if (offsets.length < 3) res.write(body.subarray(start, start + block));
  else res.end(body.subarray(start));
});

async function until(predicate, label) {
  for (let attempts = 0; attempts < 250; attempts++) {
    try {
      if (await predicate()) return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await sleep(20);
  }
  throw Error('Timed out waiting for ' + label + ', requests ' + offsets.join(', '));
}

async function exercise() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  require('../browser/main.cjs');
  await until(() => BrowserWindow.getAllWindows().length, 'window');
  const chrome = BrowserWindow.getAllWindows()[0].webContents;
  const js = source => chrome.executeJavaScript(source);
  await until(() => js('typeof window.deck?.action === "function" && !!document.getElementById("browser-panel")'), 'toolbar');
  await js('deck.action("panel", "downloads")');
  await until(() => js('document.getElementById("browser-panel").dataset.kind === "downloads"'), 'downloads panel');
  const database = path.join(app.getPath('userData'), 'downloads.json');
  const state = () => JSON.parse(fs.readFileSync(database)).entries[0];
  const stageSize = () => fs.statSync(path.join(app.getPath('downloads'), '.deck-browser-' + state().id, 'native')).size;
  const offline = () => js('document.body.innerText.includes("Waiting for network")');
  const url = 'http://127.0.0.1:' + server.address().port + '/wake.bin';
  await js('deck.action("download-url", ' + JSON.stringify(url) + ')');
  await until(() => stageSize() === block, 'first block');
  await js('window.dispatchEvent(new Event("offline"))');
  await until(offline, 'offline display');
  await sleep(200);
  assert.equal(offsets.length, 1);
  await js('window.dispatchEvent(new Event("online"))');
  await until(() => stageSize() === 2 * block, 'second block');
  powerMonitor.emit('suspend');
  await until(offline, 'sleep');
  // An online event already queued by the toolbar must not end OS sleep.
  await js('window.dispatchEvent(new Event("online"))');
  await sleep(200);
  assert.equal(offsets.length, 2);
  assert.ok(await offline(), 'still offline until the OS resumes');
  powerMonitor.emit('resume');
  await until(() => state().state === 'completed', 'resume completion');
  assert.deepEqual(offsets, [0, block, 2 * block]);
  const actual = fs.readFileSync(state().file);
  assert.equal(digest(actual), expected, 'unexpected bytes near ' + actual.findIndex((byte, i) => byte !== body[i]));
  console.log('PASS toolbar offline/online and suspend/resume with matching SHA-256', offsets);
}

exercise().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
  app.exit(process.exitCode || 0);
});
