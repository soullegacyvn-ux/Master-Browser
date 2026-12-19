// Run with xvfb-run -a electron tests/delete-downloads.cjs
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const child = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

// Xvfb isolates the screen but not the controller used by the foreground game.
const device = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill() {} });
const spawn = child.spawn;
child.spawn = (file, args, options) => args?.[0]?.endsWith('/controller.py') ? device : spawn(file, args, options);
function report(button) {
  const buttons = Array.from({ length: 17 }, (_, index) => index === button);
  device.stdout.write(JSON.stringify([buttons, [0, 0, 0, 0]]) + '\n');
}
report();

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-delete-'));
for (const key of ['userData', 'home', 'downloads']) app.setPath(key, root);
const database = path.join(root, 'downloads.json');
function record(id, state = 'completed') {
  const file = path.join(root, id);
  fs.writeFileSync(file, 'test');
  const info = fs.lstatSync(file, { bigint: true });
  return { id, file, name: id, state, started: 100, received: 4, terminal: true,
    fileIdentity: [info.dev, info.ino, info.birthtimeNs].join(':'), fileMtimeNs: String(info.mtimeNs) };
}
const legacy = record('legacy');
delete legacy.fileIdentity;
const oldDownload = record('old-download');
delete oldDownload.fileMtimeNs;
fs.writeFileSync(oldDownload.file, 'edit');
const entries = [record('one'), record('two'), record('gone'), record('replaced'), record('link'),
  record('edited'), legacy, oldDownload, record('failed', 'download-network'), record('cancelled', 'cancelled')];
fs.writeFileSync(database, JSON.stringify({ folder: root, entries }));
const downloads = require('../browser/downloads.cjs');
const create = downloads.createDownloads;
let regular, privateDownloads;
downloads.createDownloads = (session, options) => {
  const manager = create(session, options);
  if (options.directory) regular = manager;
  else privateDownloads = manager;
  return manager;
};

async function wait(check, message) {
  for (let index = 0; index < 160; index++) {
    if (await check()) return;
    await sleep(20);
  }
  throw Error(message);
}

async function run() {
  require('../browser/main.cjs');
  await wait(() => BrowserWindow.getAllWindows().length, 'browser');
  const chrome = BrowserWindow.getAllWindows()[0].webContents;
  const js = source => chrome.executeJavaScript(source);
  const click = id => js('document.getElementById(' + JSON.stringify(id) + ').click()');
  const open = () => js('document.getElementById("delete-downloads").open');
  await wait(() => js('!!window.deck && !!document.getElementById("delete-all")'), 'toolbar');
  await js('deck.action("panel","downloads")');
  await wait(() => js('!document.getElementById("delete-all").disabled'), 'Delete all button');
  const paused = regular.beginDrive({ id: 1 }, '', 'paused');
  regular.entry(paused).state = 'paused';
  const late = regular.beginDrive({ id: 2 }, '', 'late');
  await js('document.getElementById("download-url").value = "https://example.org/draft"');
  await click('delete-all');
  assert.ok(await open());
  assert.equal(await js('document.activeElement.id'), 'keep-downloads');
  assert.match(await js('document.getElementById("delete-summary").textContent'), /6 files.*4 entries/);
  await click('keep-downloads');
  assert.ok(!await open());
  assert.ok(entries.every(entry => fs.existsSync(entry.file)));
  await click('delete-all');
  report(1);
  report();
  await wait(async () => !await open(), 'B cancels');
  await click('delete-all');
  for (const type of ['keyDown', 'keyUp']) chrome.sendInputEvent({ type, keyCode: 'Escape' });
  await wait(async () => !await open(), 'Escape cancels');
  assert.equal(await js('document.getElementById("browser-panel").dataset.kind'), 'downloads');
  await click('delete-all');
  regular.updateDrive({ id: 2 }, 'cancelled');
  const retry = regular.beginDrive({ id: 3 }, '', 'retry', 'failed');
  regular.updateDrive({ id: 3 }, 'cancelled');
  fs.unlinkSync(path.join(root, 'gone'));
  fs.renameSync(path.join(root, 'replaced'), path.join(root, 'old'));
  fs.writeFileSync(path.join(root, 'replaced'), 'new!');
  fs.unlinkSync(path.join(root, 'link'));
  fs.symlinkSync(path.join(root, 'legacy'), path.join(root, 'link'));
  fs.writeFileSync(path.join(root, 'edited'), 'edit');
  fs.utimesSync(path.join(root, 'edited'), 1000, 1000);
  await click('confirm-delete-all');
  await wait(() => !regular.entry('one'), 'confirmed deletion');
  await wait(() => js('document.getElementById("status").textContent.includes("could not be deleted")'), 'partial notice');
  assert.equal(await js('document.getElementById("download-url").value'), 'https://example.org/draft');
  for (const name of ['one', 'two', 'gone']) assert.ok(!fs.existsSync(path.join(root, name)));
  for (const name of ['legacy', 'old-download', 'failed', 'cancelled', 'edited', 'link', 'old', 'replaced']) {
    assert.ok(fs.existsSync(path.join(root, name)), name);
  }
  assert.ok(fs.lstatSync(path.join(root, 'link')).isSymbolicLink());
  const ids = JSON.parse(fs.readFileSync(database)).entries.map(entry => entry.id);
  assert.deepEqual(ids.sort(), [paused, late, retry, 'edited', 'link', 'replaced'].sort());
  assert.equal(regular.entry(paused).state, 'paused');
  await click('delete-all');
  await js('deck.action("new-private-tab")');
  await wait(async () => !await open(), 'tab switch closes prompt');
  await js('deck.action("panel","downloads")');
  await wait(() => js('document.getElementById("browser-panel").dataset.kind === "downloads"'), 'private downloads');
  assert.ok(await js('document.getElementById("delete-all").disabled'));
  await js('setLanguage("vi")');
  privateDownloads.beginDrive({ id: 4 }, '', 'private');
  privateDownloads.updateDrive({ id: 4 }, 'cancelled');
  await wait(() => js('!document.getElementById("delete-all").disabled'), 'private history');
  await click('delete-all');
  assert.match(await js('document.getElementById("delete-summary").textContent'), /Chỉ xóa 1 mục khỏi lịch sử/);
  await click('confirm-delete-all');
  await wait(() => js('document.getElementById("delete-all").disabled'), 'empty private history');
  assert.equal(privateDownloads.list().length, 0);
  assert.equal(regular.list().length, ids.length);
  console.log('PASS cancellation, disk deletion, history, edits, symlinks, retries, paused and private downloads');
}
run().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
app.on('will-quit', () => fs.rmSync(root, { recursive: true, force: true }));
