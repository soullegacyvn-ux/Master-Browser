// Run in an isolated Electron process, e.g. xvfb-run -a electron tests/reconnect.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { app, session } = require('electron');
const { createDownloads } = require('../browser/downloads.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-reconnect-'));
app.setPath('userData', path.join(root, 'profile'));
const MiB = 1024 * 1024;
const bytes = Buffer.alloc(8 * MiB);
for (let i = 0; i < bytes.length; ++i) bytes[i] = i % 239;
const transfers = new Map();

const server = http.createServer((request, res) => {
  const test = transfers.get(request.url);
  const body = test.body;
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || '');
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Number(range[2]) : body.length - 1;
  test.log.push({ start, end, range: !!range, time: Date.now() });
  if (range) assert.equal(request.headers['if-range'],
    test.validator === 'last-modified' ? 'Sun, 21 Mar 2021 13:40:00 GMT' : '"original"');
  if (test.deny) return res.destroy();
  if (test.unavailable) {
    res.writeHead(test.unavailable, test.after ? { 'Retry-After': test.after } : {});
    return res.end();
  }
  const partial = range && !test.ignore;
  const headers = {
    'Content-Length': partial ? end + 1 - start : body.length,
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': 'attachment; filename="fixture.bin"',
    'Accept-Ranges': test.ignore ? 'none' : 'bytes',
  };
  if (partial) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + body.length;
  if (!test.unverified && test.validator !== 'last-modified') headers.ETag = test.changed ? '"new"' : '"original"';
  if (test.native && test.validator !== 'etag') headers['Last-Modified'] = 'Sun, 21 Mar 2021 13:40:00 GMT';
  res.writeHead(partial ? 206 : 200, headers);
  const send = partial ? body.subarray(start, end + 1) : body;
  if (!test.hold || end === 0) return res.end(send);
  res.write(send.subarray(0, test.parallel ? 768 * 1024 : 128 * 1024));
  test.hanging.push(res);
});

async function until(test, ready, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!ready()) {
    if (Date.now() > end) throw Error(JSON.stringify([test.name, test.entry, test.log.slice(-6)]));
    await sleep(10);
  }
}

async function run(name, options, verify) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  const url = 'http://127.0.0.1:' + server.address().port + '/' + name;
  const browser = session.fromPartition('test-' + name);
  const test = { name, hold: true, log: [], hanging: [], ...options };
  test.body = test.parallel ? bytes : bytes.subarray(0, MiB);
  transfers.set('/' + name, test);
  function open() {
    test.manager = createDownloads(browser, {
      defaultFolder: dir, directory: test.private ? undefined : dir, fullSpeed: () => !!test.parallel,
      update() {}, progressVisible: () => false,
    });
  }
  test.reopen = async whileClosed => {
    test.manager.close();
    whileClosed?.();
    await sleep(120);
    open();
    test.entry = test.manager.list()[0];
  };
  test.wait = predicate => until(test, () => predicate(test.entry));
  test.complete = async () => {
    await test.wait(e => e.terminal);
    assert.equal(test.entry.state, 'completed');
    assert.deepEqual(fs.readFileSync(test.entry.file).equals(test.body), true);
    assert.equal(test.manager.list().length, 1);
    assert.equal(test.entry.resume, undefined);
  };
  try {
    open();
    if (test.offline) test.manager.network(false);
    if (test.native) {
      browser.downloadURL(url);
      await until(test, () => test.manager.list().length);
    } else test.manager.start(null, url);
    test.entry = test.manager.list()[0];
    if (!test.offline && !test.unavailable) {
      await test.wait(e => e.received >= (test.parallel ? 2 * MiB : 128 * 1024));
    }
    await verify(test);
    console.log('PASS', name);
  } finally {
    test.manager.close();
    for (const res of test.hanging) res.destroy();
  }
}

app.whenReady().then(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await run('offline-at-final-write', {}, async t => {
    const files = require('node:fs/promises');
    const original = files.open;
    let fired = false;
    t.hold = false;
    files.open = async (...args) => {
      const handle = await original(...args);
      if (path.basename(args[0]) === 'native') {
        const write = handle.write.bind(handle);
        handle.write = async (...params) => {
          const result = await write(...params);
          if (params[3] + result.bytesWritten === t.body.length) {
            fired = true;
            t.manager.network(false);
          }
          return result;
        };
      }
      return handle;
    };
    try {
      await t.reopen();
      await t.complete();
      assert.ok(fired);
      assert.equal(t.log.length, 2);
    } finally { files.open = original; }
  });
  for (const parallel of [false, true]) {
    const kind = parallel ? 'parallel' : 'single';
    await run(kind + '-offline', { parallel }, async t => {
      const count = t.log.length;
      t.manager.network(false);
      await t.wait(e => e.state === 'offline');
      await sleep(700);
      assert.equal(t.log.length, count);
      t.hold = false;
      t.manager.network(true);
      await t.complete();
      assert.ok(t.log.slice(count).every(req => req.range && req.start > 0));
    });
    await run(kind + '-restart', { parallel }, async t => {
      const count = t.log.length;
      t.hold = false;
      await t.reopen();
      await t.complete();
      assert.ok(t.log.slice(count).some(req => req.start >= 128 * 1024));
      assert.ok(t.log.slice(count).every(req => req.range));
    });
    await run(kind + '-paused', { parallel }, async t => {
      t.manager.command('pause', t.entry.id);
      await sleep(150);
      const count = t.log.length;
      t.hold = false;
      await t.reopen();
      t.manager.network(false);
      t.manager.network(true);
      await sleep(180);
      assert.equal(t.log.length, count);
      assert.equal(t.entry.state, 'paused');
      t.manager.command('resume', t.entry.id);
      await t.complete();
    });
    await run(kind + '-changed', { parallel }, async t => {
      t.hold = false;
      t.changed = true;
      await t.reopen();
      await t.wait(e => e.terminal);
      assert.equal(t.entry.state, 'download-changed');
      assert.ok(!fs.existsSync(t.entry.file));
    });
  }
  await run('parallel-edited-while-closed', { parallel: true }, async t => {
    t.manager.command('pause', t.entry.id);
    // Let in-flight writes and the pause checkpoint finish before a clean exit.
    await t.wait(e => e.checkpointBytes >= 2 * MiB);
    await sleep(150);
    const count = t.log.length;
    await t.reopen(() => {
      const stage = path.join(path.dirname(t.entry.file), '.deck-browser-' + t.entry.id, 'parallel');
      const fd = fs.openSync(stage, 'r+');
      try { fs.writeSync(fd, Buffer.of(222), 0, 1, 0); } finally { fs.closeSync(fd); }
      fs.utimesSync(stage, 1000, 1000);
    });
    assert.equal(t.entry.state, 'folder-error');
    assert.ok(!fs.existsSync(t.entry.file));
    assert.equal(t.log.length, count);
  });
  await run('ignore-range', { ignore: true }, async t => {
    t.hold = false;
    t.hanging[0].destroy();
    await t.complete();
    assert.equal(t.log.length, 2);
  });
  await run('paused-across-outage', {}, async t => {
    // Simulate an old connection that never sends a FIN or another byte.
    t.manager.command('pause', t.entry.id);
    t.manager.network(false);
    t.hold = false;
    t.manager.network(true);
    await sleep(120);
    assert.equal(t.log.length, 1);
    assert.equal(t.entry.state, 'paused');
    t.manager.command('resume', t.entry.id);
    await t.complete();
    assert.equal(t.log.length, 2);
    assert.equal(t.log[1].start, 128 * 1024);
  });
  for (const validator of ['both', 'etag', 'last-modified']) {
    await run('website-' + validator, { native: true, validator }, async t => {
      t.deny = true;
      t.manager.network(false);
      t.hanging[0].destroy();
      await t.wait(e => e.state === 'offline');
      t.deny = false;
      t.hold = false;
      t.manager.network(true);
      await t.complete();
      assert.equal(t.log.at(-1).start, 128 * 1024);
    });
  }
  await run('long-outage', {}, async t => {
    t.unavailable = 503;
    t.hanging[0].destroy();
    // Simulate reconnect events while the server itself is still recovering.
    for (let attempt = 1; attempt <= 10; attempt++) {
      await t.wait(e => e.state === 'retrying' && t.log.length === attempt);
      await sleep(80);
      t.manager.network(true);
    }
    await t.wait(e => e.state === 'retrying' && t.log.length === 11);
    t.unavailable = 0;
    t.hold = false;
    await sleep(80);
    t.manager.network(true);
    await t.complete();
    assert.ok(t.log.slice(1).every(r => r.start === 128 * 1024));
  });
  await run('offline-at-final-close', { parallel: true }, async t => {
    const files = require('node:fs/promises');
    const original = files.open;
    let fired = false;
    t.hold = false;
    files.open = async (...args) => {
      const handle = await original(...args);
      if (path.basename(args[0]) === 'parallel') {
        const close = handle.close.bind(handle);
        handle.close = async () => {
          if (!fired) {
            fired = true;
            t.manager.network(false);
            setTimeout(() => t.manager.network(true), 30);
          }
          await close();
        };
      }
      return handle;
    };
    try {
      await t.reopen();
      await t.complete();
      assert.ok(fired);
    } finally { files.open = original; }
  });
  await run('unverified', { unverified: true }, async t => {
    t.hanging[0].destroy();
    await t.wait(e => e.terminal);
    assert.equal(t.entry.state, 'download-network');
    assert.ok(!fs.existsSync(t.entry.file));
  });
  await run('offline-first', { offline: true, hold: false }, async t => {
    await sleep(100);
    assert.equal(t.log.length, 0);
    t.manager.network(true);
    await t.complete();
  });
  await run('rate-limited', { unavailable: 429, after: '1', hold: false }, async t => {
    await t.wait(e => e.state === 'retrying');
    t.unavailable = 0;
    t.manager.network(false);
    t.manager.network(true);
    await t.complete();
    assert.ok(t.log[1].time - t.log[0].time >= 980);
  });
  await run('cancel-offline', {}, async t => {
    t.manager.network(false);
    t.manager.command('cancel', t.entry.id);
    t.manager.network(true);
    await sleep(120);
    assert.equal(t.entry.state, 'cancelled');
    assert.equal(t.log.length, 1);
    assert.ok(!fs.existsSync(t.entry.file));
  });
  await run('private', { private: true }, async t => {
    t.manager.network(false);
    await t.reopen();
    assert.equal(t.entry, undefined);
    assert.deepEqual(fs.readdirSync(path.join(root, 'private')), []);
  });
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
  app.exit(process.exitCode || 0);
});
