// Run with xvfb-run -a electron tests/page-zoom.cjs
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const child = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { setTimeout: sleep } = require('node:timers/promises');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-zoom-'));
app.commandLine.appendSwitch('host-resolver-rules', 'MAP other.test 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
for (const name of ['userData', 'downloads', 'home']) app.setPath(name, root);
const spawn = child.spawn;
child.spawn = (file, args, options) => args?.[0]?.endsWith('/controller.py')
  ? { on() {}, kill() {}, stdout: Readable.from([JSON.stringify([Array(17).fill(false), [0, 0, 0, 0]])]) }
  : spawn(file, args, options);
const site = http.createServer((_request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>
    <style>body{height:3000px}</style>
    <script>onkeydown = event => { window.gotKey = true; event.preventDefault(); };</script>`);
});

async function wait(test, message) {
  for (let i = 0; i < 160; ++i) {
    if (await test()) return;
    await sleep(25);
  }
  throw Error(message);
}

async function run() {
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + site.address().port;
  require('../browser/main.cjs');
  await wait(() => BrowserWindow.getAllWindows().length, 'browser did not open');
  const win = BrowserWindow.getAllWindows()[0];
  const chrome = win.webContents;
  const js = code => chrome.executeJavaScript(code);
  const action = (name, value) => js(`deck.action(${JSON.stringify(name)}, ${JSON.stringify(value)})`);
  const page = () => win.contentView.children.find(view => view.getVisible() && view.webContents !== chrome)?.webContents;
  const at = path => wait(() => page()?.getURL() === origin + path && !page().isLoading(), path);
  const zoom = target => Math.round(target.getZoomFactor() * 100);
  const expectZoom = percent => wait(() => page() && zoom(page()) === percent, 'page zoom ' + percent);
  const shortcut = (keyCode, modifiers = ['control'], target = page()) => {
    for (const type of ['keyDown', 'keyUp']) target.sendInputEvent({ type, keyCode, modifiers });
  };
  const control = name => `document.querySelector('[data-panel-control="zoom-${name}"]')`;
  const label = percent => wait(() => js(control('reset') + '?.textContent === "' + percent + '%"'), 'label ' + percent);
  const tap = async name => {
    const point = await js(`(() => {
      const control = ${control(name)};
      const rect = control.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      if (control.contains(document.elementFromPoint(x, y))) return {x, y};
    })()`);
    assert.ok(point, 'visible ' + name);
    await chrome.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await sleep(30);
    await chrome.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };

  win.focus();
  await wait(() => js('!!window.deck && !!document.getElementById("panel-items")'), 'toolbar');
  chrome.debugger.attach('1.3');
  await action('panel', 'settings');
  await wait(() => js('!!document.querySelector("[data-panel-control=theme-light]")'), 'settings');
  assert.equal(await js('!!' + control('in')), false);
  shortcut('=', ['control'], chrome);
  await action('open', origin + '/first');
  await at('/first');
  const first = page();
  const width = await first.executeJavaScript('innerWidth');
  await expectZoom(100);
  shortcut('=');
  await expectZoom(110);
  shortcut('=', ['control', 'shift']);
  await expectZoom(125);
  await wait(async () => await first.executeJavaScript('innerWidth') < width * 0.85, 'actual page scaling');
  assert.equal(zoom(chrome), 100);
  shortcut('-');
  await expectZoom(110);
  shortcut('0');
  await expectZoom(100);
  shortcut('=', ['meta']);
  await expectZoom(110);
  shortcut('0', ['meta']);
  await expectZoom(100);
  assert.equal(await first.executeJavaScript('!!window.gotKey'), false, 'browser shortcuts should not reach the site');

  await action('panel', 'settings');
  await label(100);
  await tap('in');
  await label(110);
  await tap('reset');
  await label(100);
  await tap('out');
  await label(90);
  for (const [button, limit] of [['out', 25], ['in', 500]]) {
    await js(control(button) + '.focus()');
    for (let n = 0; n < 12; n++) await action('page-zoom', button);
    await label(limit);
    assert.ok(await js(control(button) + '.disabled'));
    assert.equal(await js('document.activeElement.dataset.panelControl'), 'zoom-reset');
    await tap('reset');
    await label(100);
  }
  await tap('out');
  await label(90);
  shortcut('=', ['control'], chrome);
  await label(100);
  await tap('in');
  await label(110);
  assert.equal(zoom(chrome), 100);
  await action('page');
  await expectZoom(110);
  await action('open', origin + '/second');
  await at('/second');
  await expectZoom(110);
  await action('new-tab');
  await action('open', origin + '/same-site');
  await at('/same-site');
  await expectZoom(110);
  const other = origin.replace('127.0.0.1', 'other.test') + '/other';
  await action('open', other);
  await wait(() => page()?.getURL() === other && !page().isLoading(), 'other site');
  await expectZoom(100);
  await action('back');
  await at('/same-site');
  await expectZoom(110);
  await action('close-tab');
  await at('/second');
  await action('new-private-tab');
  await action('open', origin + '/private');
  await at('/private');
  await expectZoom(100);
  shortcut('-');
  await expectZoom(90);
  assert.equal(zoom(first), 110);
  shortcut('1');
  await at('/second');
  await expectZoom(110);
  shortcut('9');
  await at('/private');
  await expectZoom(90);
  await action('close-tab');
  await at('/second');
  await expectZoom(110);
  await action('home');
  await action('panel', 'settings');
  await wait(() => js('!!document.querySelector("[data-panel-control=theme-light]")'), 'home settings');
  assert.equal(await js('!!' + control('in')), false);
  await action('page-zoom', 'out');
  await action('page');
  await action('page');
  await expectZoom(110);
  assert.equal(zoom(chrome), 100);
  chrome.debugger.detach();
  console.log('PASS page-only zoom, keyboard shortcuts, touch settings, navigation, private tabs and home');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  site.closeAllConnections();
  site.close();
  fs.rmSync(root, { recursive: true, force: true });
  app.exit(process.exitCode || 0);
});
