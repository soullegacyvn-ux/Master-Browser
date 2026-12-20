// Run via xvfb-run -a electron tests/direct-integrity.cjs
const { app, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const files = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { createDownloads } = require('../browser/downloads.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-direct-integrity-'));
app.setPath('userData', path.join(root, 'profile'));
const data = Buffer.alloc(512 * 1024, 31);
const prefix = 128 * 1024;
const server = http.createServer((req, res) => {
  const start = Number(/^bytes=(\d+)-/.exec(req.headers.range || '')?.[1] ?? 0);
  test.requests.push(start);
  res.writeHead(start ? 206 : 200, {
    ETag: '"file"', 'Content-Type': 'application/octet-stream', 'Content-Length': data.length - start,
    ...(start ? { 'Content-Range': 'bytes ' + start + '-' + (data.length - 1) + '/' + data.length } : {}),
  });
  if (start) res.end(data.subarray(start));
  else {
    test.response = res;
    res.write(data.subarray(0, prefix));
  }
});
let test;

async function wait(check) {
  for (let i = 0; i < 250; i++) {
    if (check()) return;
    await sleep(20);
  }
  throw Error('Timeout ' + JSON.stringify([test.requests, test.entry]));
}

async function run(name, exercise) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  const browser = session.fromPartition('direct-' + name);
  function open() {
    return createDownloads(browser, {
      defaultFolder: dir, directory: dir, update() {}, fullSpeed: () => true,
    });
  }
  test = { manager: open(), requests: [] };
  try {
    test.manager.start(null, 'http://127.0.0.1:' + server.address().port + '/sample.bin');
    test.entry = test.manager.list()[0];
    test.command = action => test.manager.command(action, test.entry.id);
    test.stage = path.join(dir, '.deck-browser-' + test.entry.id, 'native');
    test.edit = () => {
      const fd = fs.openSync(test.stage, 'r+');
      try { fs.writeSync(fd, Buffer.of(42), 0, 1, 0); } finally { fs.closeSync(fd); }
      fs.utimesSync(test.stage, 1000, 1000);
    };
    test.reopen = async whileClosed => {
      test.manager.close();
      await sleep(80);
      whileClosed?.();
      test.manager = open();
      test.entry = test.manager.list()[0];
    };
    await wait(() => test.entry.received === prefix && test.entry.checkpointBytes > 0);
    await exercise(test);
    await wait(() => test.entry.terminal);
    if (name.includes('edited')) {
      assert.equal(test.entry.state, 'folder-error');
      assert.ok(!fs.existsSync(test.entry.file));
      assert.deepEqual(test.requests, [0]);
    } else {
      assert.equal(test.entry.state, 'completed');
      assert.ok(fs.readFileSync(test.entry.file).equals(data));
    }
    console.log('PASS', name);
  } finally { test.manager.close(); }
}

app.whenReady().then(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await run('edited-while-paused', async t => {
    t.command('pause');
    t.edit();
    t.command('resume');
    t.response.end(data.subarray(prefix));
  });
  await run('edited-while-offline', async t => {
    t.manager.network(false);
    t.edit();
    t.manager.network(true);
  });
  await run('edited-after-reopening-paused', async t => {
    t.command('pause');
    await t.reopen();
    assert.equal(t.entry.state, 'paused');
    await sleep(80);
    t.edit();
    t.command('resume');
  });
  await run('edited-while-closed', async t => {
    t.command('pause');
    await t.reopen(t.edit);
    assert.equal(t.entry.state, 'folder-error');
  });
  await run('extra-bytes-after-checkpoint', async t => {
    t.command('pause');
    await t.reopen(() => fs.appendFileSync(t.stage, Buffer.alloc(4096, 0)));
    t.command('resume');
  });
  await run('pause-during-write', async t => {
    const open = files.open;
    let paused = false;
    files.open = async (...args) => {
      const handle = await open(...args);
      if (args[0] === t.stage) {
        const write = handle.write.bind(handle);
        handle.write = async (...params) => {
          if (!paused) {
            paused = true;
            t.command('pause');
          }
          return write(...params);
        };
      }
      return handle;
    };
    try {
      await t.reopen();
      await wait(() => paused && t.entry.received > prefix);
      t.command('resume');
    } finally { files.open = open; }
  });
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 2 });
  app.exit(process.exitCode || 0);
});
