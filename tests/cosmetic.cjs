// From the browser/ npm install, run electron ../tests/cosmetic.cjs on an isolated display.
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { app, BrowserWindow, ipcMain, session } = require('electron');
const fromBrowser = createRequire(join(__dirname, '../browser/package.json'));
const { FiltersEngine } = fromBrowser('@ghostery/adblocker');
const engine = FiltersEngine.parse([
  '##.top-ad', '##.deep-ad', '##.late-ad', '##.essential',
  'publisher.test#@#.essential', 'publisher.test##.site-ad',
].join('\n'));
const profile = mkdtempSync(join(tmpdir(), 'master-browser-cosmetic-'));
app.setPath('userData', profile);
app.on('quit', () => rmSync(profile, { recursive: true, force: true }));

async function run() {
  const url = 'https://publisher.test/';
  const classes = Array.from({ length: 1100 }, (_, i) => 'token-' + i).join(' ');
  const markup = '<!doctype html><div class="top-ad"></div><div class="site-ad"></div>' +
    '<span></span>'.repeat(560) + '<div class="' + classes + ' deep-ad"></div>' +
    '<div class="essential"></div><div id="late"></div><div class="control"></div>';
  const isolated = session.fromPartition('cosmetic-test', { cache: false });
  isolated.protocol.handle('https', () =>
    new Response(markup, { headers: { 'Content-Type': 'text/html' } }));
  const window = new BrowserWindow({
    webPreferences: {
      session: isolated, sandbox: true, contextIsolation: true, preload: join(__dirname, '../browser/preload.cjs'),
    },
  });
  const page = window.webContents;
  const batches = [];
  ipcMain.on('ad-cosmetic-features', (event, id, ids, classes, initial) => {
    batches.push({ id, ids, classes, initial });
    const { styles } = engine.getCosmeticsFilters({
      url, hostname: 'publisher.test', domain: 'publisher.test', classes, ids,
      getBaseRules: initial, getRulesFromHostname: initial, getInjectionRules: false, getExtendedRules: false,
    });
    event.senderFrame.send('ad-cosmetic-css', id, url, styles);
  });
  async function check(expected) {
    let actual;
    for (let i = 0; i < 80; i++) {
      actual = await page.executeJavaScript(`['.top-ad','.site-ad','.deep-ad','.essential','#late','.control']
        .map(selector => getComputedStyle(document.querySelector(selector)).display === 'none')`);
      if (actual.every((hidden, i) => hidden === expected[i])) return;
      await wait(30);
    }
    assert.deepEqual(actual, expected);
  }

  await window.loadURL(url);
  const allVisible = Array(6).fill(false);
  await check(allVisible);
  assert.equal(batches.length, 0);
  page.send('ad-cosmetic-access', true);
  await check([true, true, true, false, false, false]);
  await page.executeJavaScript("document.querySelector('#late').className = 'late-ad'");
  await check([true, true, true, false, true, false]);
  assert.ok(batches.every(batch => batch.classes.length <= 256 && batch.ids.length <= 256));
  assert.equal(batches.filter(batch => batch.initial).length, 1);
  assert.ok(batches.some(batch => !batch.initial && batch.classes.includes('essential')));
  const stale = batches[0].id;
  page.send('ad-cosmetic-access', false);
  await check(allVisible);
  page.send('ad-cosmetic-access', true);
  page.send('ad-cosmetic-css', stale, url, '.control { display: none !important; }');
  await check([true, true, true, false, true, false]);
  assert.notEqual(batches.at(-1).id, stale);
  console.log('Deep DOM, long class list, later exceptions, dynamic ads, revocation and stale replies passed.');
  app.quit();
}

app.whenReady().then(run).catch(error => { console.error(error); app.exit(1); });
