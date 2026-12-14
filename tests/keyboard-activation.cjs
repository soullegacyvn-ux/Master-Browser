// Run with xvfb-run -a electron tests/keyboard-activation.cjs
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-input-'));
app.setPath('userData', profile);
const markup = `<style>input,textarea,div,button,label{display:block;width:300px;height:35px}</style>
<button>Start</button><input id="field" value="Select and drag this text"><textarea></textarea>
<label for="field">Field label</label><input readonly><input disabled><input inputmode="none">
<div contenteditable><span>Editable text</span></div><div id="host"></div>
<script>host.attachShadow({mode:'open'}).innerHTML='<input style="width:250px;height:32px">'</script>`;

async function run() {
  await app.whenReady();
  const window = new BrowserWindow({ width: 680, height: 600, webPreferences: {
    preload: path.resolve(__dirname, '../browser/preload.cjs'),
    contextIsolation: true, sandbox: true, nodeIntegration: false,
  } });
  const page = window.webContents;
  const js = source => page.executeJavaScript(source);
  let requests = 0;
  ipcMain.on('text-field-focus', e => { if (e.sender === page) requests++; });
  await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(markup));
  window.focus();
  page.focus();
  page.debugger.attach('1.3');
  const point = selector => js(`(() => {
    const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: Math.round(r.left + 10), y: Math.round(r.top + 12) };
  })()`);
  const mouse = (type, at, button = 'left') => page.sendInputEvent({ type, ...at, button, clickCount: 1 });
  const touch = (type, at) => page.debugger.sendCommand('Input.dispatchTouchEvent', {
    type, touchPoints: at ? [at] : [],
  });
  const observations = {};
  const expected = {};
  async function check(label, count) {
    await sleep(50);
    observations[label] = requests;
    expected[label] = count;
    requests = 0;
  }
  await js('field.focus(); field.blur(); field.focus()');
  await check('passive focus', 0);
  await js('document.querySelector("button").focus()');
  for (const type of ['keyDown', 'keyUp']) page.sendInputEvent({ type, keyCode: 'Tab' });
  await check('Tab traversal', 0);
  await js('field.blur()');
  const start = await point('#field');
  mouse('mouseDown', start);
  await check('before release', 0);
  mouse('mouseUp', start);
  await check('completed click', 1);
  mouse('mouseDown', start);
  mouse('mouseUp', start);
  await check('tap again after dismissal', 1);
  await js('field.blur()');
  mouse('mouseDown', start);
  const end = { ...start, x: start.x + 105 };
  page.sendInputEvent({ type: 'mouseMove', ...end, modifiers: ['leftButtonDown'] });
  mouse('mouseUp', end);
  await check('drag selection', 0);
  await js('field.blur()');
  await touch('touchStart', start);
  await touch('touchCancel');
  await check('cancelled touch', 0);
  for (const selector of ['textarea', '#field', 'label', 'span', '#host', '[readonly]', '[disabled]', '[inputmode]']) {
    await js('document.activeElement.blur()');
    await touch('touchStart', await point(selector));
    await touch('touchEnd');
    await check('touch ' + selector, selector.startsWith('[') ? 0 : 1);
  }
  mouse('mouseDown', start, 'right');
  mouse('mouseUp', start, 'right');
  await js('field.click(); field.focus()');
  await check('context menu or scripted click', 0);
  console.log(JSON.stringify(observations));
  assert.deepEqual(observations, expected);
  page.debugger.detach();
}

run().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
app.on('will-quit', () => fs.rmSync(profile, { recursive: true, force: true }));
