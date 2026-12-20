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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-controls-'));
for (const key of ['userData', 'home', 'downloads']) app.setPath(key, root);
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1');
const spawn = child.spawn;
child.spawn = (file, args, options) => args?.[0]?.endsWith('/controller.py')
  ? { on() {}, kill() {}, stdout: Readable.from([JSON.stringify([Array(17).fill(false), [0, 0, 0, 0]])]) }
  : spawn(file, args, options);
const titles = { '/saved': 'Orbit Manual', '/normal': 'Orbit News', '/private': 'Orbit Secret' };
const site = http.createServer((req, res) => {
  if (!titles[req.url]) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>' + titles[req.url] + '</title>');
});

async function wait(check, message) {
  for (let i = 0; i < 160; i++) {
    if (await check()) return;
    await sleep(25);
  }
  throw Error(message);
}

async function run() {
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + site.address().port;
  require('../browser/main.cjs');
  await wait(() => BrowserWindow.getAllWindows().length, 'no window');
  const win = BrowserWindow.getAllWindows()[0];
  const chrome = win.webContents;
  const js = code => chrome.executeJavaScript(code);
  const action = (name, value) => js(`deck.action(${JSON.stringify(name)}, ${JSON.stringify(value)})`);
  const until = expression => wait(() => js(expression), expression);
  const at = url => until(`snapshot.visible && snapshot.url === ${JSON.stringify(origin + url)} && !snapshot.loading`);
  const matches = () => js('Array.from(document.querySelectorAll("#address-matches [role=option]"), e => e.title)');
  const pad = button => {
    for (const active of [-1, button, -1]) {
      chrome.send('deck-input', [Array.from({ length: 17 }, (_, i) => i === active), [0, 0, 0, 0]], false);
    }
  };
  const touch = async selector => {
    const point = await js(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || !el.getClientRects().length) return;
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
      if (el.contains(document.elementFromPoint(x, y))) return { x, y };
    })()`);
    assert.ok(point, 'expected a visible touch target for ' + selector);
    await chrome.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await sleep(35);
    await chrome.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const press = async (key, code) => {
    const params = { key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
    await chrome.debugger.sendCommand('Input.dispatchKeyEvent', {
      ...params, type: 'keyDown', ...(key === 'Enter' ? { text: '\r' } : {}),
    });
    await chrome.debugger.sendCommand('Input.dispatchKeyEvent', { ...params, type: 'keyUp' });
  };
  await until('!!window.deck && !!document.querySelector("#home-bookmarks button")');
  await js('window.snapshot = {}; void deck.onState(state => window.snapshot = state)');
  win.focus();
  chrome.debugger.attach('1.3');
  await action('open', origin + '/saved');
  await at('/saved');
  await until('snapshot.title === "Orbit Manual"');
  for (const marked of [true, false, true]) {
    await touch('#save-page');
    await until(`document.getElementById('save-page').getAttribute('aria-pressed') === '${marked}'`);
    assert.deepEqual(await js('snapshot.bookmarks.map(item => item.url)'), marked ? [origin + '/saved'] : []);
  }

  await touch('#address');
  await until('document.activeElement.id === "address"');
  await chrome.insertText(origin + '/normal');
  await touch('#toolbar-address [type=submit]');
  await at('/normal');
  const normalId = await js('snapshot.activeId');
  await touch('#address');
  await until('document.activeElement.id === "address"');
  await chrome.insertText('unfinished search');
  await touch('#open-downloads');
  await until('snapshot.panel === "downloads"');
  const downloadURL = 'document.getElementById("download-url").value';
  await js(downloadURL + ' = "https://example.org/regular"');
  await action('theme', 'light');
  await until('snapshot.theme === "light"');
  assert.equal(await js(downloadURL), 'https://example.org/regular');
  await action('page');
  await at('/normal');
  assert.equal(await js('document.getElementById("address").value'), origin + '/normal');
  await action('new-private-tab');
  await until('snapshot.private && !snapshot.visible');
  await action('panel', 'downloads');
  await until('snapshot.panel === "downloads"');
  assert.equal(await js(downloadURL), '');
  await js(downloadURL + ' = "https://example.org/private"');
  await action('close-tab');
  await until('snapshot.activeId === ' + normalId + ' && snapshot.panel === "downloads"');
  assert.equal(await js(downloadURL), 'https://example.org/regular');
  assert.equal(await js('document.querySelector("[data-panel-control=find-videos]").disabled'), false);
  await action('page');
  await at('/normal');
  await action('new-private-tab');
  await action('open', origin + '/private');
  await at('/private');
  assert.equal(await js('document.getElementById("save-page").hidden'), true);
  await action('new-private-tab');
  await until('snapshot.private && !snapshot.visible');
  await touch('#address');
  await until('document.activeElement.id === "address"');
  await chrome.insertText('orbit');
  await until('document.getElementById("address").getAttribute("aria-expanded") === "true"');
  const privateMatches = await matches();
  assert.ok(privateMatches.includes(origin + '/private'));
  assert.ok(!privateMatches.includes(origin + '/normal'));

  await action('new-regular-tab');
  await until('!snapshot.private && !snapshot.visible');
  await touch('#address');
  await until('document.activeElement.id === "address"');
  assert.deepEqual(await matches(), []);
  await chrome.insertText('OrBiT');
  await until('document.getElementById("address").getAttribute("aria-expanded") === "true"');
  assert.deepEqual(await matches(), [origin + '/normal', origin + '/saved']);
  await touch('#clear-address');
  await until('document.activeElement.id === "address" && !document.activeElement.value');
  assert.deepEqual(await matches(), []);
  assert.equal(await js('document.activeElement.getAttribute("aria-expanded")'), 'false');

  await chrome.insertText('orbit');
  await press('ArrowDown', 40);
  await until('document.getElementById(document.activeElement.getAttribute("aria-activedescendant"))?.title.endsWith("/normal")');
  await press('ArrowUp', 38);
  await until('!document.activeElement.hasAttribute("aria-activedescendant")');
  await press('ArrowUp', 38);
  await until('document.querySelector("#address-matches [aria-selected=true]")?.title.endsWith("/saved")');
  await press('Enter', 13);
  await at('/saved');
  await touch('#address');
  await until('document.activeElement.id === "address"');
  assert.deepEqual(await matches(), [], 'focusing a URL matching a bookmark should not suggest it yet');
  await chrome.insertText('Orbit');
  await until('document.getElementById("address").getAttribute("aria-expanded") === "true"');
  assert.deepEqual(await matches(), [origin + '/normal', origin + '/saved']);
  const count = await js('snapshot.tabs.length');
  await touch('#toolbar-matches [role=option]');
  await at('/normal');
  assert.equal(await js('snapshot.activeId'), normalId, 'touch switches tabs instead of navigating in place');
  assert.equal(await js('snapshot.tabs.length'), count);
  assert.deepEqual(await matches(), []);

  await touch('#address');
  await until('document.activeElement.id === "address"');
  await chrome.insertText('orbit');
  pad(15); // D-pad right moves onto the visible Clear button.
  await until('document.activeElement.id === "clear-address" && !document.activeElement.hidden');
  pad(0);
  await until('document.activeElement.id === "address" && !document.activeElement.value');

  await chrome.insertText('unsubmitted address');
  pad(14);
  await until('document.activeElement.dataset.action === "home"');
  assert.equal(await js('document.getElementById("address").value'), origin + '/normal',
    'leaving the address editor should restore the current page URL');
  pad(15);
  await until('document.activeElement.id === "address"');
  await chrome.insertText(origin + '/saved');
  pad(15);
  await until('document.activeElement.id === "clear-address"');
  pad(15);
  await until('document.activeElement.type === "submit"');
  assert.equal(await js('document.getElementById("address").value'), origin + '/saved');
  pad(0);
  await at('/saved');
  await until('!document.getElementById("save-page").hidden');
  await action('back');
  await at('/normal');

  await action('new-tab');
  await until('!snapshot.visible');
  const toggle = '[data-panel-control="show-suggested-sites"]';
  const shortcuts = () => js('Array.from(document.querySelectorAll("#home-bookmarks button"), b => b.title)');
  const original = await shortcuts();
  const saved = original.filter(title => title.includes(origin + '/saved'));
  assert.equal(saved.length, 1);
  assert.ok(original.length > 1);
  for (const enabled of [false, true]) {
    await action('panel', 'settings');
    await until('snapshot.panel === "settings"');
    await touch(toggle);
    await until(`document.querySelector('${toggle}').getAttribute('aria-pressed') === '${enabled}'`);
    await action('page');
    await until('!snapshot.panel');
    assert.deepEqual(await shortcuts(), enabled ? original : saved);
  }
  await touch('#address');
  await until('document.activeElement.id === "address"');
  await chrome.insertText('orbit news');
  await until('document.querySelector("#address-matches [role=option]")?.title.endsWith("/normal")');
  await press('ArrowDown', 40);
  await action('close-tab', normalId);
  await until('!snapshot.tabs.some(tab => tab.id === ' + normalId + ')');
  await press('Enter', 13);
  await until('!document.querySelector("#address-matches [role=option]")');
  assert.equal(await js('document.activeElement.value'), 'orbit news', 'a stale tab must not discard the search');
  await press('Escape', 27);
  const strip = 'document.getElementById("tab-items")';
  for (let index = 0; index < 12 && !await js(strip + '.scrollLeft'); index++) {
    const previous = await js('snapshot.activeId');
    await action('new-tab');
    await until('snapshot.activeId !== ' + previous);
  }
  await until(strip + '.scrollLeft > 0');
  const current = await js('snapshot.activeId');
  const target = await js('snapshot.tabs[0].id');
  const point = await js(`(() => {
    const rect = ${strip}.getBoundingClientRect();
    return { x: rect.x + 25, y: rect.y + rect.height / 2 };
  })()`);
  await chrome.debugger.sendCommand('Input.dispatchMouseEvent', {
    ...point, type: 'mouseWheel', deltaX: 0, deltaY: -1500,
  });
  await until(strip + '.scrollLeft === 0');
  for (const type of ['mousePressed', 'mouseReleased']) {
    await chrome.debugger.sendCommand('Input.dispatchMouseEvent', {
      ...point, type, button: 'middle', clickCount: 1,
    });
  }
  await until('!snapshot.tabs.some(tab => tab.id === ' + target + ')');
  assert.equal(await js('snapshot.activeId'), current, 'middle-click closes only the intended background tab');
  chrome.debugger.detach();
  console.log('PASS bookmarks, suggestions, private drafts, focus, D-pad Clear/Go, touch switching, tab scrolling and middle-click close');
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
