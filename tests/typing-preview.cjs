// Run with xvfb-run -a electron tests/typing-preview.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-preview-'));
app.setPath('userData', path.join(root, 'profile'));
app.on('window-all-closed', () => {});
let request = 0;

function setup(markup, wrapper, text) {
  const main = document.querySelector('main');
  main.innerHTML = wrapper || markup;
  const root = wrapper ? main.firstChild.attachShadow({ mode: 'open' }) : main;
  if (wrapper) root.innerHTML = markup;
  const field = root.querySelector('input, textarea, [contenteditable]');
  field.focus();
  if (field.isContentEditable) {
    const child = field.firstChild;
    document.getSelection().setBaseAndExtent(child, 5, child, 2);
  } else {
    field.value = text;
    if (field.selectionStart !== null) field.setSelectionRange(2, 5, 'backward');
  }
}

async function exercise(toolbar) {
  const window = new BrowserWindow({ width: 640, height: 380, webPreferences: {
    preload: path.resolve(__dirname, '../browser/preload.cjs'),
    sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'preview-test',
    additionalArguments: toolbar ? ['--deck-chrome'] : [],
  } });
  try {
    const contents = window.webContents;
    await window.loadURL('data:text/html;charset=utf-8,<main></main>');
    window.focus();
    const evaluate = script => contents.executeJavaScript(script);
    const read = () => new Promise((resolve, reject) => {
      const id = ++request;
      const timer = setTimeout(() => {
        ipcMain.removeListener('typing-preview-result', received);
        reject(new Error('Missing preview reply ' + id));
      }, 1500);
      function received(event, reply, value) {
        if (event.sender !== contents || reply !== id) return;
        clearTimeout(timer);
        ipcMain.removeListener('typing-preview-result', received);
        resolve(value);
      }
      ipcMain.on('typing-preview-result', received);
      contents.send('read-typing-preview', id);
    });
    async function test(markup, wrapper = '', text = 'existing') {
      await evaluate('(' + setup + ')(...' + JSON.stringify([markup, wrapper, text]) + ')');
      return read();
    }
    const expected = { text: 'existing', anchor: 5, caret: 2 };
    if (toolbar) {
      const address = '<input id="address">';
      assert.deepEqual(await test(address), expected);
      assert.equal(await test('<input id="other">'), null);
      assert.equal(await test('<div id="address" contenteditable>existing</div>'), null);
      for (const url of ['https://account:pass@example.org', 'https://example.org/?token=demo',
        'https://example.org/#api-key=demo', 'https://example.org/?code=x&state=y']) {
        assert.equal(await test(address, '', url), null);
      }
      console.log('PASS toolbar scope and sensitive URLs');
      return;
    }

    assert.deepEqual(await test('<form><input type="search"></form>'), expected);
    assert.deepEqual(await test('<textarea></textarea>', '<x-field></x-field>'), expected);
    assert.deepEqual(await test('<div contenteditable="plaintext-only">existing</div>'), expected);
    await evaluate('document.getSelection().removeAllRanges()');
    assert.equal(await read(), null);
    await test('<textarea></textarea>', '', 'a' + '🌊'.repeat(300));
    await evaluate("document.activeElement.setSelectionRange(201, 250, 'backward')");
    assert.deepEqual(await read(), { text: '🌊'.repeat(200), anchor: 249, caret: 200 });
    await evaluate("document.activeElement.setAttribute('aria-label','Mã xác thực')");
    assert.equal(await read(), null);
    for (const markup of [
      '<input type="password">', '<input id="userOTPField">', '<input aria-label="authCode">',
      '<input type="text" inputmode="numeric">', '<input autocomplete="one-time-code">',
      '<input id="accountPin">', '<input title="Mã xác minh">', '<input readonly>',
      '<label>Security code<input></label>', '<input style="-webkit-text-security:disc">',
      '<input style="opacity:0">', '<input style="position:fixed;left:-2000px">',
      '<div aria-disabled="true"><input></div>', '<fieldset disabled><input></fieldset>',
      '<form><input name="user"><input type="password"></form>', '<form>' + '<input>'.repeat(129) + '</form>',
      '<div contenteditable>existing<span hidden>hidden</span></div>',
      '<div contenteditable aria-label="PIN">existing</div>',
      '<div contenteditable aria-readonly="true">existing</div>',
    ]) assert.equal(await test(markup), null, markup.slice(0, 80));
    for (const wrapper of ['<x-field aria-label="PIN"></x-field>', '<otp-input></otp-input>',
      '<x-field aria-hidden="true"></x-field>']) assert.equal(await test('<input>', wrapper), null, wrapper);
    assert.equal(await test('<input aria-labelledby="hint"><span id="hint">Security Code</span>',
      '<x-field></x-field>'), null);
    console.log('PASS input, web component, plain editable, selection, clipping and field privacy');
  } finally {
    window.destroy();
  }
}

app.whenReady().then(async () => {
  await exercise(false);
  await exercise(true);
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  fs.rmSync(root, { recursive: true, force: true });
  app.exit(process.exitCode || 0);
});
