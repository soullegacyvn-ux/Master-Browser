// Run with xvfb-run -a electron tests/reopen-tab.cjs
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const child = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { setTimeout: sleep } = require('node:timers/promises');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-reopen-'));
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
  const session = path.join(root, 'tabs.json');
  const urls = ['/left', '/first', '/right'].map(suffix => origin + suffix);
  fs.writeFileSync(session, JSON.stringify({ index: 1, tabs: urls.map(url => ({ url, showPage: true })) }));
  require('../browser/main.cjs');
  await wait(() => BrowserWindow.getAllWindows().length, 'browser did not open');
  const win = BrowserWindow.getAllWindows()[0];
  const chrome = win.webContents;
  const js = code => chrome.executeJavaScript(code);
  const action = (name, value) => js(`deck.action(${JSON.stringify(name)}, ${JSON.stringify(value)})`);
  const shortcut = (target, keyCode, modifiers = ['control']) => {
    for (const type of ['keyDown', 'keyUp']) target.sendInputEvent({ type, keyCode, modifiers });
  };
  const page = () => win.contentView.children.find(view => view.getVisible() && view.webContents !== chrome)?.webContents;
  const at = url => wait(() => page()?.getURL() === url && !page().isLoading(), url);
  await at(urls[1]);
  await wait(() => js('!!window.deck'), 'no toolbar');
  await js('void deck.onState(state => window.snapshot = state)');
  await action('open', origin + '/second');
  await at(origin + '/second');
  await page().executeJavaScript('scrollTo(0, 500)');
  await wait(() => JSON.parse(fs.readFileSync(session)).tabs[1].scroll?.[1] === 500, 'scroll save');
  await action('close-tab');
  await at(urls[2]);
  await wait(() => js('snapshot.canReopenTab'), 'missing reopen action');
  await wait(() => !fs.readFileSync(session, 'utf8').includes('/second'), 'closed URL persisted');

  await action('new-private-tab');
  await action('open', origin + '/private');
  await at(origin + '/private');
  assert.equal(await js('snapshot.canReopenTab'), false);
  await action('reopen-tab');
  await action('close-tab');
  await at(urls[2]);

  const right = page();
  shortcut(right, 'T', ['control', 'shift']);
  await at(origin + '/second');
  assert.equal(await right.executeJavaScript('!!window.gotKey'), false);
  await wait(async () => await page().executeJavaScript('scrollY') === 500, 'restore scroll');
  assert.deepEqual(await js('snapshot.tabs.map(tab => tab.url)'), [urls[0], origin + '/second', urls[2]]);
  assert.deepEqual(await js('Array.from(document.querySelectorAll("#tab-items .tab"), row => Number(row.dataset.id))'),
    await js('snapshot.tabs.map(tab => tab.id)'), 'visible tab order follows restored position');
  assert.equal(await js('snapshot.canReopenTab'), false);
  await action('back');
  await at(urls[1]);

  await action('close-tab');
  await at(urls[2]);
  await action('panel', 'tabs');
  await action('reopen-tab');
  await at(urls[1]);
  await action('close-tab');
  await at(urls[2]);
  await action('clear-site', origin);
  await wait(() => js('!snapshot.clearingSite && !snapshot.canReopenTab'), 'clear site data');
  shortcut(page(), '1');
  await at(urls[0]);
  shortcut(page(), '9');
  await at(urls[2]);
  shortcut(page(), 'T');
  await wait(() => js('snapshot.tabs.length === 3 && document.activeElement.id === "address"'), 'Ctrl+T focus');
  chrome.sendInputEvent({ type: 'char', keyCode: 'q' });
  await wait(() => js('document.getElementById("address").value === "q"'), 'new tab accepts typing');
  await action('close-tab');
  await at(urls[2]);
  assert.equal(await js('snapshot.canReopenTab'), false);
  console.log('PASS tab shortcuts, new tab input, reopen position, scroll, history, privacy and site clear');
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
