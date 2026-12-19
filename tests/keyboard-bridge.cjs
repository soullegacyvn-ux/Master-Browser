// Run with xvfb-run -a electron tests/keyboard-bridge.cjs
const assert = require('node:assert/strict');
const { app, BrowserWindow } = require('electron');
const child = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-bridge-'));
process.env.XDG_RUNTIME_DIR = root;
process.argv.push('--gaming');
for (const name of ['userData', 'home', 'downloads']) app.setPath(name, root);
const bridge = path.join(root, 'deck-browser');
const file = path.join(bridge, 'request.json');
const readRequest = () => fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8'));
const spawn = child.spawn;
let controller;
child.spawn = (file, args, opts) => {
  if (!args?.[0]?.endsWith('/controller.py')) return spawn(file, args, opts);
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  stdin.on('data', data => { controller = data.toString(); });
  return Object.assign(new EventEmitter(), { stdin, stdout, kill: () => stdout.end() });
};

async function waitFor(predicate, label) {
  for (let i = 0; i < 100; i++) {
    if (await predicate()) return;
    await delay(15);
  }
  throw Error(label);
}

async function exerciseAddress(window) {
  const chrome = window.webContents;
  const js = source => chrome.executeJavaScript(source);
  const server = http.createServer((request, response) => {
    if (request.url === '/go') response.writeHead(302, { Location: '/result' }).end();
    else response.writeHead(200, { 'Content-Type': 'text/html' }).end('<input autofocus>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const contents = () => window.contentView.children.find(view =>
    view.getVisible() && view.webContents !== chrome)?.webContents;
  const waitForPage = async path => {
    const url = origin + path;
    await waitFor(() => contents()?.isFocused() && contents().getURL() === url &&
      !contents().isLoading(), 'page should have native focus after navigation');
    await waitFor(async () => await js('document.getElementById("address").value') === url, 'current page URL');
  };
  const touch = async (selector, offset) => {
    const point = await js(`(() => {
      const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: Math.round(r.left + (${offset} ?? r.width / 2)), y: Math.round(r.top + r.height / 2) };
    })()`);
    await chrome.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await chrome.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const keyboard = async visible => {
    fs.writeFileSync(path.join(bridge, 'status.json'),
      JSON.stringify({ id: readRequest().id, visible, time: Date.now() }));
    await waitFor(async () => await js('document.body.dataset.keyboard') === (visible ? 'open' : 'closed'),
      'keyboard visibility change');
  };
  chrome.debugger.attach('1.3');
  try {
    await js(`deck.action('open', ${JSON.stringify(origin + '/start')})`);
    await waitForPage('/start');
    for (const submit of [true, false]) {
      // Don't pre-focus the toolbar. A DOM selection alone doesn't route native keys to it.
      const previous = readRequest()?.id;
      await touch(submit ? '#address' : '.address-icon');
      await waitFor(() => chrome.isFocused() && readRequest() && readRequest().id !== previous,
        'tap from a focused page should transfer focus and open the keyboard');
      await keyboard(true);
      const selected = 'document.activeElement.id === "address" && address.selectionStart === 0 && address.selectionEnd === address.value.length';
      assert.ok(await js(selected));
      if (!submit) {
        const id = readRequest().id;
        await keyboard(false);
        await touch('#address', 115);
        await waitFor(() => readRequest() && readRequest().id !== id, 'tap after dismissal reopens keyboard');
        await keyboard(true);
        assert.ok(await js('address.selectionStart > 0 && address.selectionStart === address.selectionEnd'), 'caret in URL');
        await js('address.select()');
      }
      const draft = submit ? origin + '/go' : 'unfinished search';
      await chrome.insertText(draft);
      assert.equal(await js('address.value'), draft);
      assert.equal(await contents().executeJavaScript('document.querySelector("input").value'), '');
      const key = submit ? 'Enter' : 'Escape';
      const code = submit ? 13 : 27;
      for (const type of ['keyDown', 'keyUp']) {
        await chrome.debugger.sendCommand('Input.dispatchKeyEvent', {
          type, key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code,
          text: submit && type === 'keyDown' ? '\r' : '',
        });
      }
      await keyboard(false);
      await waitForPage('/result');
    }
    console.log('PASS page to address touch, keyboard, redirect, magnifier, caret and Escape');
  } finally {
    chrome.debugger.detach();
    server.close();
  }
}

async function exercise() {
  require('../browser/main.cjs');
  await waitFor(() => BrowserWindow.getAllWindows().length, 'window');
  const window = BrowserWindow.getAllWindows()[0];
  const page = window.webContents;
  const js = source => page.executeJavaScript(source);
  await waitFor(() => js('!!document.getElementById("address") && !!window.deck'), 'address');
  window.focus();
  page.focus();
  const tap = async () => {
    const point = await js(`(() => {
      const r = document.getElementById('address').getBoundingClientRect();
      return { x: Math.round(r.left + 25), y: Math.round(r.top + 12) };
    })()`);
    for (const type of ['mouseDown', 'mouseUp']) page.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 });
    await waitFor(readRequest, 'keyboard request');
  };
  const leave = () => js('document.getElementById("new-tab").focus()');
  await tap();
  const first = readRequest();
  await leave();
  await waitFor(() => !readRequest(), 'pending request survived leaving the input');
  await tap();
  const second = readRequest();
  assert.notEqual(first.id, second.id);
  fs.writeFileSync(path.join(bridge, 'status.json'), JSON.stringify({ id: second.id, visible: true, time: Date.now() }));
  await waitFor(() => js('document.body.dataset.keyboard === "open"'), 'visibility');
  await leave();
  await delay(75);
  assert.equal(readRequest().id, second.id, 'do not dismiss a visible keyboard');
  assert.equal(controller, '0');
  fs.writeFileSync(path.join(bridge, 'status.json'), JSON.stringify({ id: second.id, visible: false, time: Date.now() }));
  await waitFor(() => controller === '1', 'controller resumed on dismissal');
  window.hide();
  await waitFor(() => controller === '0', 'hidden window paused controller');
  window.show();
  window.focus();
  await waitFor(() => controller === '1', 'visible window resumed controller');
  assert.equal(readRequest().id, second.id, 'restoring the app must not reopen the keyboard');
  console.log('PASS pending cancellation, visible keyboard, dismissal and controller sleep/wake');
  await exerciseAddress(window);
}
exercise().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
app.on('will-quit', () => fs.rmSync(root, { recursive: true, force: true }));
