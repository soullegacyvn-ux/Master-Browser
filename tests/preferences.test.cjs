const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { loadPreferences } = require('../browser/preferences.cjs');

function profile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'browser-preferences.json'), '{"theme":"light"}');
  const settings = loadPreferences(dir);
  t.after(() => settings.close());
  return { settings, file: path.join(dir, 'quick-settings', 'theme.json') };
}

async function changed(settings) {
  for (let i = 0; i < 80; i++) {
    await delay(10);
    if (settings.pollSettings()) return;
  }
  assert.fail('Did not pick up the external change');
}

test('idle polls skip disk reads, Decky updates and deletes still take effect', async t => {
  const { settings, file } = profile(t);
  assert.equal(settings.read().theme, 'light');
  const read = t.mock.method(fs, 'readFileSync');
  for (let i = 0; i < 40; i++) assert.equal(settings.pollSettings(), false);
  assert.equal(read.mock.callCount(), 0);
  fs.writeFileSync(file + '.tmp', '"dark"');
  fs.renameSync(file + '.tmp', file);
  await changed(settings);
  assert.equal(settings.read().theme, 'dark');
  fs.unlinkSync(file);
  await changed(settings);
  assert.equal(settings.read().theme, 'light');
  assert.equal(settings.setSetting('theme', 'dark'), true);
  assert.equal(settings.read().theme, 'dark');
  assert.equal(settings.setSetting('theme', 'bogus'), false);
  fs.writeFileSync(file, 'invalid');
  await changed(settings);
  assert.equal(settings.read().theme, 'light');
});

test('no filesystem watcher still supports live changes', t => {
  t.mock.method(fs, 'watch', () => { throw new Error('unavailable'); });
  const { settings, file } = profile(t);
  fs.writeFileSync(file, '"dark"');
  assert.equal(settings.pollSettings(), true);
  assert.equal(settings.read().theme, 'dark');
});
