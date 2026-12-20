// Run with xvfb-run -a -s '-screen 0 1280x800x24' electron tests/browser-controls.cjs
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const child = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { setTimeout: sleep } = require('node:timers/promises');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-find-'));
for (const key of ['userData', 'home', 'downloads']) app.setPath(key, root);
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
const spawn = child.spawn;
child.spawn = (file, args, options) => args?.[0]?.endsWith('/controller.py')
  ? { on() {}, kill() {}, stdout: Readable.from([JSON.stringify([Array(17).fill(false), [0, 0, 0, 0]])]) }
  : spawn(file, args, options);
const site = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><title>Reading</title><h1>Morning</h1><p>Morning and evening</p><p>Morning</p>');
});

async function run() {
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + site.address().port;
  require('../browser/main.cjs');
  const wait = async (check, label) => {
    for (let i = 0; i < 160; i++) {
      if (await check()) return;
      await sleep(25);
    }
    throw Error(label);
  };
  await wait(() => BrowserWindow.getAllWindows().length, 'no window');
  const win = BrowserWindow.getAllWindows()[0];
  const chrome = win.webContents;
  win.focus();
  const js = code => chrome.executeJavaScript(code);
  const until = expression => wait(() => js(expression), expression);
  const key = (target, keyCode, modifiers = []) => {
    for (const type of ['keyDown', 'keyUp']) target.sendInputEvent({ type, keyCode, modifiers });
  };
  const enterText = text => js(`findInput.value = ${JSON.stringify(text)};findInput.dispatchEvent(new Event("input"))`);
  const open = async route => {
    await js(`deck.action("open", ${JSON.stringify(origin + route)})`);
    await until(`currentState.visible && currentState.url === "${origin + route}" && !currentState.loading`);
  };
  const result = async expected => {
    try { await until('findCount.textContent === ' + JSON.stringify(expected)); }
    catch { assert.equal(await js('findCount.textContent'), expected); }
  };
  await until('!!window.deck && typeof findBar !== "undefined"');
  await open('/one');
  const page = win.contentView.children.find(view => view.getVisible()).webContents;
  key(page, 'F', ['control']);
  await until('!findBar.hidden && document.activeElement === findInput');
  await enterText('morning');
  await result('1 / 3');
  key(chrome, 'Enter');
  await result('2 / 3');
  key(chrome, 'Enter', ['shift']);
  await result('1 / 3');
  await js('document.getElementById("find-previous").click()');
  await result('3 / 3');
  await js('document.getElementById("find-next").click()');
  await result('1 / 3');
  key(chrome, 'G', ['control']);
  await result('2 / 3');
  await enterText('lost');
  await result('No matches');
  await enterText('');
  await result('');
  key(chrome, 'Escape');
  await until('findBar.hidden && !findInput.value');
  await wait(() => page.isFocused(), 'Escape restores page focus');
  await js('deck.action("panel","settings")');
  await until('!!document.querySelector("[data-panel-control=find-in-page]")');
  await js('document.querySelector("[data-panel-control=find-in-page]").click()');
  await until('!findBar.hidden && currentState.visible && document.activeElement === findInput');
  await enterText('evening');
  await result('1 / 1');
  await open('/two');
  await until('findBar.hidden && !findInput.value');
  await js('deck.action("new-private-tab")');
  await until('currentState.private');
  await open('/private');
  await js('deck.action("find")');
  await until('!findBar.hidden');
  await enterText('secret draft');
  await js('deck.action("close-tab")');
  await until('!currentState.private && findBar.hidden && !findInput.value && !findCount.textContent');
  await sleep(160);
  assert.equal(await js('findCount.textContent'), '');
  console.log('PASS find, forward/back, wraparound, shortcuts, settings, navigation and private draft cleanup');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  site.closeAllConnections();
  site.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  app.exit(process.exitCode || 0);
});
