// Run with Electron, e.g. xvfb-run -a electron tests/downloads.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { app, session } = require('electron');
const { createDownloads } = require('../browser/downloads.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'master-browser-transfers-'));
app.setPath('userData', path.join(root, 'profile'));
const MiB = 1024 * 1024;
const bytes = Buffer.alloc(8 * MiB);
for (let i = 0; i < bytes.length; i++) bytes[i] = i % 233;
const cases = new Map();

const server = http.createServer((req, res) => {
  const test = cases.get(req.url);
  const interval = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
  const start = interval ? Number(interval[1]) : 0;
  const end = interval ? Number(interval[2]) : bytes.length - 1;
  const data = bytes.subarray(start, end + 1);
  const headers = {
    'Content-Disposition': 'attachment; filename="sample.bin"', 'Content-Type': 'application/octet-stream',
    'Content-Length': data.length, ETag: '"v1"', 'Accept-Ranges': 'bytes',
  };
  if (interval) {
    if (req.headers['if-range'] !== headers.ETag) test.invalidRange = true;
    test.ranges++;
    if (req.url === '/unsupported' || (start > 0 && start < 2 * MiB && req.url.startsWith('/late'))) {
      res.writeHead(412);
      return res.end();
    }
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + bytes.length;
  } else {
    test.full++;
    if (test.full === 2 && req.url === '/late-changed') headers.ETag = '"v2"';
  }
  res.writeHead(interval ? 206 : 200, headers);
  if (req.url === '/intermittent' && start < 6 * MiB) {
    res.write(data.subarray(0, MiB + 16384));
    setTimeout(() => res.destroy(), 650);
  } else if (req.url === '/private' || (!interval && test.full === 1 &&
      (req.url === '/parallel' || req.url.startsWith('/late')))) {
    // Keep the original GET open to observe when the client releases it.
    res.on('close', () => { test.released = true; });
    res.write(data.subarray(0, 65536));
  } else if (interval && end > 0 && start === 0 && req.url.startsWith('/late')) {
    // The first part fails after the four streams are accepted. Its retry gets 412.
    res.write(data.subarray(0, MiB));
    setTimeout(() => res.destroy(), 300);
  } else if (req.url === '/parallel' && interval && end > 0) {
    res.write(data.subarray(0, MiB));
    setTimeout(() => {
      if (!test.released) test.unreleased = true;
      res.end(data.subarray(MiB));
    }, 500);
  } else res.end(data);
});

async function until(predicate) {
  const deadline = performance.now() + 20000;
  while (!predicate()) {
    assert.ok(performance.now() < deadline, 'timed out waiting for a download');
    await sleep(20);
  }
}

async function exercise(route, expected, fullCount) {
  const url = 'http://127.0.0.1:' + server.address().port + route;
  const test = { ranges: 0, full: 0, released: false };
  cases.set(route, test);
  const folder = path.join(root, route.slice(1));
  fs.mkdirSync(folder);
  const browser = session.fromPartition('downloads-' + route.slice(1));
  const states = [];
  const manager = createDownloads(browser, {
    defaultFolder: folder,
    directory: route === '/private' ? undefined : folder,
    fullSpeed: () => route !== '/intermittent' && route !== '/private',
    progressVisible: () => false,
    update() { states.push(manager.list()[0]?.state); },
  });
  try {
    if (route === '/private') {
      browser.downloadURL(url);
      await until(() => manager.list().length);
      const entry = manager.list()[0];
      manager.command('pause', entry.id);
      manager.close();
      await browser.clearData();
      await until(() => test.released && entry.terminal && !fs.readdirSync(folder).length);
      assert.equal(entry.state, expected);
    } else {
      manager.start(null, url);
      const entry = manager.list()[0];
      await until(() => entry.terminal || entry.state === 'interrupted');
      assert.equal(entry.state, expected, route);
      if (expected === 'completed') assert.ok(fs.readFileSync(entry.file).equals(bytes));
      else assert.equal(fs.existsSync(entry.file), false);
      if (route === '/intermittent') {
        assert.equal(test.ranges, 6);
        assert.equal(states.filter(state => state === 'progressing').length, 7);
      }
      if (route === '/parallel') {
        assert.equal(test.ranges, 5);
        assert.ok(!test.unreleased, 'primary GET should close before the segments finish');
      }
      if (route.startsWith('/late')) assert.equal(test.released, true);
    }
    assert.equal(test.full, fullCount);
    assert.ok(!test.invalidRange);
    console.log(route, expected);
  } finally {
    if (route !== '/private') manager.close();
  }
}

app.whenReady().then(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await exercise('/intermittent', 'completed', 1);
  await exercise('/private', 'cancelled', 1);
  await exercise('/unsupported', 'completed', 1);
  await exercise('/parallel', 'completed', 1);
  await exercise('/late-fallback', 'completed', 2);
  await exercise('/late-changed', 'download-changed', 2);
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
  app.exit(process.exitCode || 0);
});
