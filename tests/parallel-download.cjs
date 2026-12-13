// node --test tests/parallel-download.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const { once } = require('node:events');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createParallelDownload, minimumSize, DownloadStorageError, ChangedDownload } =
  require('../browser/parallel-download.cjs');

const bytes = Buffer.alloc(minimumSize + 3);
for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 17) % 241;
const validator = { header: 'etag', value: '"original"' };

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'mb-range-'));
  const file = path.join(root, 'parallel');
  const requests = [];
  const checkpoints = [];
  const progress = [];
  const state = { retries: 0 };
  const server = http.createServer((request, response) => {
    const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range);
    assert.equal(request.headers['if-range'], validator.value);
    const start = Number(a);
    const end = Number(b);
    const data = bytes.subarray(start, end + 1);
    const headers = {
      ETag: validator.value, 'Content-Length': data.length,
      'Content-Range': 'bytes ' + a + '-' + b + '/' + bytes.length,
    };
    if (end > 0) {
      requests.push([start, end]);
      if (state.respond?.(response, headers, start, end, data)) return;
    }
    response.writeHead(206, headers).end(data);
  });
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  function engine(options = {}) {
    return createParallelDownload({ fetch }, {
      file, size: bytes.length, url: 'http://127.0.0.1:' + server.address().port, validator,
      onProgress: (received) => progress.push(received),
      onCheckpoint: (offsets, received) => checkpoints.push({ offsets, received }),
      onMode: (count) => assert.equal(count, 4),
      onRetry: (delta) => { state.retries += delta; },
      ...options,
    });
  }
  return { requests, checkpoints, progress, state, engine, file };
}

test('keeps healthy ranges running and recovers six short transfers at their exact offsets', { timeout: 12_000 }, async t => {
  const { requests, checkpoints, state, engine, file } = await fixture(t);
  const chunk = 64 * 1024;
  state.respond = (res, headers, start, end, data) => {
    if (start >= 6 * chunk) return;
    if (start === 0) {
      res.writeHead(206, headers).write(data.subarray(0, chunk));
      setTimeout(() => res.destroy(), 100);
    } else {
      delete headers['Content-Length'];
      res.writeHead(206, headers).end(data.subarray(0, chunk));
    }
    return true;
  };
  await engine()(new AbortController());
  assert.equal(requests.length, 10);
  assert.deepEqual(requests.filter(([from]) => from < minimumSize / 4).map(([from]) => from),
    Array.from({ length: 7 }, (_, index) => index * chunk));
  assert.equal(state.retries, 0);
  assert.equal(checkpoints.at(-1).received, bytes.length);
  assert.ok((await fs.readFile(file)).equals(bytes));
});

test('pause keeps buffered data without a progress jump, restart skips the saved bytes', async t => {
  const { state, engine, progress, checkpoints, requests, file } = await fixture(t);
  const chunk = 16 * 1024;
  const controller = new AbortController();
  state.respond = (res, headers, start, end, data) => {
    res.writeHead(206, headers).write(data.subarray(0, chunk));
    return true;
  };
  const run = engine({ onSegmentsReady: () => setTimeout(() => controller.abort(), 80) });
  await assert.rejects(run(controller), { name: 'AbortError' });
  assert.deepEqual(progress, []);
  const { offsets, received } = checkpoints.at(-1);
  assert.equal(received, 4 * chunk);
  assert.equal(requests.length, 4);
  state.respond = undefined;
  await engine({ offsets })(new AbortController());
  const starts = requests.slice(4).map(([start]) => start).sort((a, b) => a - b);
  assert.deepEqual(starts, offsets);
  assert.ok((await fs.readFile(file)).equals(bytes));
});

test('server cooldown survives a new controller', async t => {
  const { state, engine, requests } = await fixture(t);
  state.respond = (res) => {
    res.writeHead(503, { 'Retry-After': '120' }).end();
    return true;
  };
  const run = engine();
  const cooldown = error => error.retryAfter > 100_000 && error.retryAfter <= 120_000;
  await assert.rejects(run(new AbortController()), cooldown);
  const count = requests.length;
  await assert.rejects(run(new AbortController()), cooldown);
  assert.equal(requests.length, count);
  assert.equal(state.retries, 0);
});

test('an offline abort does not bypass a short Retry-After on reconnect', async t => {
  const { state, engine, file } = await fixture(t);
  const offline = new AbortController();
  let resumeAfter;
  let reconnected;
  state.respond = (res, headers, start) => {
    if (start !== 0) return;
    if (resumeAfter) {
      reconnected = Date.now();
      return;
    }
    resumeAfter = Date.now() + 1000;
    res.writeHead(429, { 'Retry-After': '1' }).end();
    return true;
  };
  const run = engine({ onRetry(delta) {
    if (delta > 0) offline.abort();
  } });
  await assert.rejects(run(offline), { name: 'AbortError' });
  await run(new AbortController());
  assert.ok(reconnected >= resumeAfter);
  assert.ok((await fs.readFile(file)).equals(bytes));
});

test('no missing prefixes or mixed versions after a restart', async t => {
  const { engine, requests, state, file } = await fixture(t);
  const offsets = Array.from({ length: 4 }, (_, i) => Math.floor(bytes.length * i / 4));
  offsets[0] = 64;
  await fs.writeFile(file, bytes.subarray(0, 63));
  await assert.rejects(engine({ offsets })(new AbortController()), DownloadStorageError);
  assert.equal(requests.length, 0);
  await fs.writeFile(file, bytes.subarray(0, 64));
  state.respond = (res, headers, start, end, data) => {
    res.writeHead(206, { ...headers, ETag: '"different"' }).end(data);
    return true;
  };
  await assert.rejects(engine({ offsets })(new AbortController()), ChangedDownload);
  assert.ok((await fs.readFile(file)).equals(bytes.subarray(0, 64)));
});

test('handles short vectored writes and never confirms a failed disk sync', async t => {
  const { engine, file, checkpoints } = await fixture(t);
  const open = fs.open;
  let fail = false;
  let shortWrites = 0;
  t.mock.method(fs, 'open', async (...args) => {
    const handle = await open(...args);
    const writev = handle.writev.bind(handle);
    handle.writev = (buffers, position) => {
      if (buffers.length === 1) return writev(buffers, position);
      shortWrites++;
      return writev([buffers[0], buffers[1].subarray(0, 31)], position);
    };
    if (fail) handle.datasync = async () => { throw new Error('disk full'); };
    return handle;
  });
  await engine()(new AbortController());
  assert.ok(shortWrites > 0);
  assert.ok((await fs.readFile(file)).equals(bytes));
  await fs.unlink(file);
  checkpoints.length = 0;
  fail = true;
  await assert.rejects(engine()(new AbortController()), DownloadStorageError);
  assert.deepEqual(checkpoints, []);
});
