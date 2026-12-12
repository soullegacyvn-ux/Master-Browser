const fs = require('node:fs');
const files = require('node:fs/promises');
const path = require('node:path');
const { constants: { errno } } = require('node:os');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { net } = require('electron');
const { webURL } = require('./address.cjs');
const { youtubeVideoURL } = require('./youtube-video.cjs');
const { createParallelDownload, minimumSize, strongValidator, validCheckpoint, ChangedDownload,
  UnavailableDownload, DownloadStorageError, unavailableStatus } = require('./parallel-download.cjs');
const videoFailures = new Set(['video-error', 'video-access', 'video-setup-error', 'video-unavailable']);
const driveFailures = new Set(['drive-access', 'drive-unavailable', 'drive-quota', 'drive-timeout', 'drive-network', 'drive-no-file']);
const fileFailures = new Set(['download-timeout', 'download-network', 'download-access', 'download-changed']);
const connectionTimeout = 30_000;
const standardRate = 2 * 1024 * 1024;
const retryProgressBytes = 1024 * 1024;
const exec = promisify(execFile);
const atomicRename = `
import ctypes, os, sys
libc = ctypes.CDLL(None, use_errno=True)
if libc.renameat2(-100, os.fsencode(sys.argv[1]), -100, os.fsencode(sys.argv[2]), 1) != 0:
    sys.exit(ctypes.get_errno())
`;

function filenameFromResponse(disposition, url) {
  const encoded = /(?:^|;)\s*filename\*\s*=\s*UTF-8'[^']*'([^;]+)/i.exec(disposition || '')?.[1];
  try {
    if (encoded) return decodeURIComponent(encoded.trim());
  } catch {}
  const regular = /(?:^|;)\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))/i.exec(disposition || '');
  if (regular) return (regular[1] ?? regular[2]).trim();
  const name = new URL(url).pathname.split('/').pop();
  try { return decodeURIComponent(name); } catch { return name; }
}

function fileIdentity(info) {
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`;
}

async function renameExclusive(source, target) {
  try {
    await exec('/usr/bin/python3', ['-c', atomicRename, source, target]);
  } catch (error) {
    if (error.code === errno.EEXIST) error.code = 'EEXIST';
    if (error.code === errno.EXDEV) error.code = 'EXDEV';
    throw error;
  }
}

async function publishExclusive(source, target) {
  try {
    await files.link(source, target);
    return;
  } catch (error) {
    if (!['EPERM', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK'].includes(error.code)) throw error;
  }
  try {
    // Linux removable filesystems may support rename without supporting hard links.
    await renameExclusive(source, target);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    const directory = await files.mkdtemp(path.join(path.dirname(target), '.deck-browser-publish-'));
    const copy = path.join(directory, 'download');
    try {
      await files.copyFile(source, copy, fs.constants.COPYFILE_EXCL);
      await renameExclusive(copy, target);
    } finally {
      await files.rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }
}

function requestDownload(session, url, signal, { range, restart = false } = {}) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const headers = range ? {
      Range: `bytes=${range.start}-${range.end}`,
      'If-Range': range.validator.value,
      'Accept-Encoding': 'identity',
    } : restart ? { 'Accept-Encoding': 'identity' } : undefined;
    const request = net.request({ session, url, credentials: 'include', redirect: 'manual',
      ...(headers && { headers, cache: 'no-store' }),
    });
    let address = url;
    const abort = () => request.abort();
    const detachAbort = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    request.on('redirect', (_status, _method, next) => {
      if (range || restart) {
        reject(new ChangedDownload('The file moved during the download'));
        request.abort();
        return;
      }
      const target = webURL(next);
      if (!target) {
        request.abort();
        return;
      }
      address = target;
      request.followRedirect();
    });
    request.once('abort', () => {
      detachAbort();
      reject(signal.reason || new Error('Unsupported download redirect'));
    });
    request.on('error', (error) => {
      detachAbort();
      reject(error);
    });
    request.once('response', (response) => {
      response.once('close', detachAbort);
      // The primary response can fail while the range requests are still being tested.
      response.on('error', () => {});
      resolve({ address, response });
    });
    request.end();
  });
}

function createDownloads(session, {
  directory, defaultFolder, update, onStart, youtube, fullSpeed, progressVisible = () => true,
}) {
  const file = directory && path.join(directory, 'downloads.json');
  let stored;
  try { if (file) stored = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  let folder = typeof stored?.folder === 'string' && path.isAbsolute(stored.folder)
    ? stored.folder : defaultFolder;
  const entries = new Map();
  for (const entry of Array.isArray(stored?.entries) ? stored.entries.slice(0, 100) : []) {
    if (typeof entry?.id !== 'string' || typeof entry.name !== 'string' ||
        typeof entry.file !== 'string' || !path.isAbsolute(entry.file)) continue;
    entries.set(entry.id, { ...entry, state: videoFailures.has(entry.state) || driveFailures.has(entry.state) || fileFailures.has(entry.state) ||
      ['completed', 'cancelled', 'folder-error'].includes(entry.state)
      ? entry.state : 'interrupted', terminal: true, canResume: false, url: webURL(entry.url) });
  }
  let updateTimer;
  let closed = false;
  const responses = new Map();
  const driveRequests = new Map();
  const downloadsInParallel = new Map();

  function stagePath(file, id) {
    return path.join(path.dirname(file), '.deck-browser-' + id);
  }

  function clearStage(entry) {
    if (/^[0-9a-f-]{36}$/.test(entry.id)) {
      try { fs.rmSync(stagePath(entry.file, entry.id), { recursive: true, force: true }); } catch {}
    }
  }

  function track(map, key, value) {
    if (map.size >= 250) map.delete(map.keys().next().value);
    map.set(key, { ...value, time: Date.now() });
  }

  function latest(map, key) {
    const entry = map.get(key);
    map.delete(key);
    return Date.now() - entry?.time < 12_000 ? entry : null;
  }

  function responseDetails(details, callback) {
    if (details.webContentsId && details.statusCode === 200) {
      const headers = Object.fromEntries(Object.entries(details.responseHeaders || {})
        .map(([name, values]) => [name.toLowerCase(), values[0]]));
      if (Number(headers['content-length']) >= minimumSize || /attachment/i.test(headers['content-disposition'] || '')) {
        track(responses, details.webContentsId + ':' + details.url, {
          method: details.method, date: headers.date, encoding: headers['content-encoding'],
          ranges: headers['accept-ranges'],
        });
      }
    }
    callback({});
  }

  session.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, responseDetails);

  function persist() {
    if (!file) return true;
    const temp = file + '.' + process.pid + '.tmp';
    try {
      fs.writeFileSync(temp, JSON.stringify({ folder, entries: [...entries.values()]
        .sort((a, b) => Number(a.terminal) - Number(b.terminal) || b.started - a.started)
        .slice(0, 100) }), { mode: 0o600 });
      fs.renameSync(temp, file);
      return true;
    } catch {
      try { fs.unlinkSync(temp); } catch {}
      return false;
    }
  }

  function changed(immediate = false) {
    if (closed) return;
    if (immediate) {
      clearTimeout(updateTimer);
      updateTimer = undefined;
      update();
    } else if (!updateTimer && progressVisible()) {
      updateTimer = setTimeout(() => {
        updateTimer = undefined;
        if (progressVisible()) update();
      }, 220);
    }
  }

  function filename(value) {
    const clean = path.basename(value.replaceAll('\\', '/')).replace(/[\x00-\x1f\x7f]/g, '_')
      .replace(/^\.+/, '').trim() || 'download';
    const extension = path.extname(clean);
    if (extension.length > 12) return [...clean].slice(0, 60).join('');
    return [...path.basename(clean, extension)].slice(0, 60 - extension.length).join('') + extension;
  }

  function choosePath(original, destination = folder, entryId) {
    const extension = path.extname(original);
    const stem = path.basename(original, extension);
    for (let suffix = 0; ; suffix++) {
      const name = suffix ? stem + ' (' + suffix + ')' + extension : original;
      const target = path.join(destination, name);
      if ([...entries.values()].some((entry) => entry.id !== entryId && !entry.terminal && entry.file === target)) continue;
      try {
        fs.lstatSync(target);
      } catch (error) {
        if (error.code === 'ENOENT') return target;
        throw error;
      }
    }
  }

  const items = new Map();

  function enhancement(item, contents, entry) {
    const response = latest(responses, contents?.id + ':' + entry.url);
    const size = item.getTotalBytes();
    if (!entry.url || !Number.isSafeInteger(size) || size < minimumSize || downloadsInParallel.size >= 2) return;
    if (response?.method !== 'GET') return;
    if (response?.ranges?.toLowerCase() === 'none' ||
        (response?.encoding && response.encoding.toLowerCase() !== 'identity')) return;
    const validator = strongValidator(item.getETag(), item.getLastModifiedTime(), response?.date);
    if (!validator) return;
    return { size, validator };
  }

  async function publish(source, entry, originalName = entry.name) {
    while (true) {
      try {
        await publishExclusive(source, entry.file);
        try { entry.fileIdentity = fileIdentity(await files.lstat(entry.file, { bigint: true })); } catch {}
        return;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        entry.file = choosePath(originalName, path.dirname(entry.file), entry.id);
        entry.name = path.basename(entry.file);
      }
    }
  }

  function resumable(entry) {
    const candidate = entry.resume;
    if (!entry.url || !entry.staged || entry.state !== 'interrupted' || !candidate ||
        !/^[0-9a-f-]{36}$/.test(entry.id) || !validCheckpoint(candidate.size, candidate.offsets) ||
        !['etag', 'last-modified'].includes(candidate.validator?.header) ||
        typeof candidate.validator.value !== 'string' || !Number.isSafeInteger(entry.received) ||
        entry.received <= 0 || entry.received > candidate.size) return false;
    try {
      const stage = stagePath(entry.file, entry.id);
      const file = fs.lstatSync(path.join(stage, 'parallel'));
      return fs.lstatSync(stage).isDirectory() && file.isFile() && file.size <= candidate.size &&
        candidate.offsets.every((offset, index) =>
          offset === Math.floor(candidate.size * (index / 4)) || offset <= file.size);
    } catch {
      return false;
    }
  }

  function registerParallel(entry, candidate, fallback, originalName) {
    const state = { paused: !fallback, running: null, controller: null, publishing: false, retrying: 0 };
    const file = path.join(stagePath(entry.file, entry.id), 'parallel');
    const transfer = createParallelDownload(session, {
      ...candidate, url: webURL(candidate.url) || entry.url, file,
      onSegmentsReady: fallback?.release,
      onMode(count) {
        entry.connections = count;
        changed(true);
      },
      onProgress(received) {
        if (entry.terminal || closed) return;
        entry.received = received;
        changed();
      },
      onRetry(delta) {
        state.retrying += delta;
        if (closed || state.paused || state.publishing || entry.terminal) return;
        const status = state.retrying > 0 ? 'retrying' : 'progressing';
        if (entry.state !== status) {
          entry.state = status;
          changed(true);
        }
      },
      onCheckpoint: directory && ((offsets, received) => {
        if (entry.terminal || closed) return;
        entry.resume = { size: candidate.size, validator: candidate.validator, offsets, url: webURL(candidate.url) || undefined };
        entry.received = Math.max(entry.received, received);
        entry.checkpointBytes = received;
        persist();
      }),
    });

    function finish(status) {
      entry.state = status;
      entry.terminal = true;
      entry.canResume = false;
      delete entry.resume;
      delete entry.checkpointBytes;
      downloadsInParallel.delete(entry.id);
      persist();
      changed(true);
    }

    function cleanWhenIdle() {
      if (!state.running && entry.terminal && (!fallback || fallback.done())) {
        clearStage(entry);
        delete entry.staged;
        persist();
      }
    }

    function pause() {
      if (state.publishing) return;
      state.paused = true;
      state.cancelledAttempt = state.controller;
      state.controller?.abort();
      entry.state = 'paused';
      entry.canResume = true;
      changed(true);
    }

    function run() {
      if (closed || state.paused || state.running || entry.terminal) return;
      const controller = new AbortController();
      state.controller = controller;
      entry.state = 'progressing';
      entry.canResume = false;
      state.running = transfer(controller).then(async () => {
        if (closed || controller.signal.aborted || entry.terminal) return;
        state.publishing = true;
        entry.state = 'saving';
        changed(true);
        try {
          await publish(file, entry, originalName);
        } catch {
          finish('folder-error');
          fallback?.cancel();
          return;
        }
        entry.received = candidate.size;
        finish('completed');
        fallback?.cancel();
      }).catch((error) => {
        if (closed || entry.terminal || controller === state.cancelledAttempt) return;
        if (error instanceof DownloadStorageError) {
          finish('folder-error');
          fallback?.cancel();
          return;
        }
        const permanent = error instanceof ChangedDownload || error instanceof UnavailableDownload;
        if (!permanent && entry.received > 0) {
          state.paused = true;
          entry.state = 'interrupted';
          entry.canResume = true;
          fallback?.cancel();
          persist();
          changed(true);
        } else if (fallback && !fallback.done()) {
          downloadsInParallel.delete(entry.id);
          delete entry.connections;
          delete entry.resume;
          delete entry.checkpointBytes;
          fallback.start();
          persist();
        } else {
          finish(error instanceof UnavailableDownload ? 'download-access' :
            error instanceof ChangedDownload ? 'download-changed' : 'interrupted');
          fallback?.cancel();
        }
      }).finally(() => {
        state.running = null;
        cleanWhenIdle();
        if (controller === state.cancelledAttempt && !state.paused) run();
      });
      changed(true);
    }

    function cancel() {
      if (state.publishing) return;
      state.controller?.abort();
      finish('cancelled');
      fallback?.cancel();
      cleanWhenIdle();
    }

    downloadsInParallel.set(entry.id, {
      pause,
      resume() {
        state.paused = false;
        run();
      },
      cancel,
      suspend() {
        if (state.publishing) return;
        if (entry.resume) {
          pause();
          entry.received = entry.checkpointBytes;
          fallback?.cancel();
        } else cancel();
      },
    });
    return state;
  }

  for (const entry of entries.values()) {
    if (resumable(entry)) {
      entry.state = 'paused';
      entry.terminal = false;
      entry.canResume = true;
      entry.received = entry.checkpointBytes || entry.received;
      registerParallel(entry, entry.resume);
    } else {
      if (entry.staged) clearStage(entry);
      delete entry.staged;
      delete entry.resume;
      delete entry.checkpointBytes;
    }
  }

  function onDownload(event, item, contents) {
    const drive = driveRequests.get(contents?.id);
    const name = filename(item.getFilename());
    driveRequests.delete(contents?.id);
    const entry = {
      ...drive,
      id: drive?.id || randomUUID(), name, file: path.join(folder, name), url: webURL(item.getURL()),
      state: 'progressing', received: 0, total: 0, canResume: false, terminal: false, started: drive?.started || Date.now(),
    };
    // Chromium owns downloads that depend on POST bodies, blob URLs or sign-in.
    // Standard keeps that connection intact. Premium can try verified parallel GETs.
    const candidate = fullSpeed() ? enhancement(item, contents, entry) : null;
    let stage;
    let nativeFile;
    try {
      fs.mkdirSync(folder, { recursive: true });
      entry.file = choosePath(name);
      entry.name = path.basename(entry.file);
      const location = stagePath(entry.file, entry.id);
      fs.mkdirSync(location, { mode: 0o700 });
      stage = location;
      entry.staged = true;
      nativeFile = path.join(stage, 'native');
      item.setSavePath(nativeFile);
    } catch {
      event.preventDefault();
      if (stage) clearStage(entry);
      delete entry.staged;
      entry.state = 'folder-error';
      entry.terminal = true;
      entries.set(entry.id, entry);
      persist();
      changed(true);
      onStart?.(contents, false);
      return;
    }

    entries.set(entry.id, entry);
    let parallel;
    let nativeDone = false;
    let manuallyPaused = false;
    let retryTimer;
    let nativeRetries = 0;
    let retryProgress = 0;

    function stopRetry() {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }

    const controls = {
      stopRetry,
      pause() {
        manuallyPaused = true;
        stopRetry();
        if (item.getState() === 'progressing' && !item.isPaused()) item.pause();
        read();
        changed(true);
      },
      resume() {
        manuallyPaused = false;
        nativeRetries = 0;
        retryProgress = entry.received;
        stopRetry();
        if (item.canResume()) item.resume();
        if (nativeDone) return;
        read();
        changed(true);
      },
      cancel() {
        stopRetry();
        item.cancel();
      },
    };
    items.set(entry.id, controls);

    function cleanWhenIdle() {
      if (nativeDone && !parallel?.running && stage) {
        clearStage(entry);
        delete entry.staged;
        if (!closed) persist();
      }
    }

    function finish(state) {
      if (entry.terminal) return;
      entry.state = state;
      entry.terminal = true;
      entry.canResume = false;
      delete entry.resume;
      delete entry.checkpointBytes;
      downloadsInParallel.delete(entry.id);
      persist();
      changed(true);
    }

    function read(state = item.getState()) {
      entry.received = item.getReceivedBytes();
      entry.total = item.getTotalBytes();
      if (entry.received < retryProgress || entry.received - retryProgress >= retryProgressBytes) {
        nativeRetries = 0;
        retryProgress = entry.received;
      }
      const paused = manuallyPaused || item.isPaused();
      entry.state = paused ? 'paused' : state;
      entry.canResume = item.canResume();
      if (state !== 'interrupted' || paused || !entry.canResume) {
        stopRetry();
        return;
      }
      // A native Resume without server validators can discard a partially downloaded file.
      const safeToResume = !entry.received || (/^"[^"]*"$/.test(item.getETag()) &&
        Number.isFinite(Date.parse(item.getLastModifiedTime())));
      if (!safeToResume || (!retryTimer && nativeRetries >= 5)) return;
      entry.state = 'retrying';
      entry.canResume = false;
      if (retryTimer) return;
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        if (closed || nativeDone || parallel || manuallyPaused) return;
        if (item.getState() === 'interrupted' && item.canResume() && !item.isPaused()) {
          nativeRetries += 1;
          item.resume();
        }
        if (nativeDone) return;
        read();
        changed(true);
      }, 1000 * 2 ** nativeRetries);
      retryTimer.unref();
    }

    item.on('updated', (_event, state) => {
      if (closed || entry.terminal || parallel) return;
      const previous = entry.state;
      read(state);
      changed(previous !== entry.state);
    });
    item.once('done', async (_event, state) => {
      nativeDone = true;
      stopRetry();
      items.delete(entry.id);
      if (closed && entry.resume) return;
      if (entry.terminal) {
        cleanWhenIdle();
        return;
      }
      if (parallel && ['interrupted', 'cancelled'].includes(state)) return;
      parallel?.controller?.abort();
      entry.received = item.getReceivedBytes();
      entry.total = item.getTotalBytes();
      if (state === 'completed' && nativeFile) {
        entry.state = 'saving';
        changed(true);
        try { await publish(nativeFile, entry, name); } catch { state = 'folder-error'; }
      }
      finish(state);
      cleanWhenIdle();
    });

    if (candidate) {
      entry.total = candidate.size;
      parallel = registerParallel(entry, candidate, {
        done: () => nativeDone,
        cancel: () => { if (!nativeDone) item.cancel(); },
        start() {
          parallel = undefined;
          item.resume();
          read();
          changed(true);
        },
      }, name);
      item.pause();
      downloadsInParallel.get(entry.id).resume();
    } else {
      read();
    }
    persist();
    changed(true);
    onStart?.(contents, false);
  }

  function startDirect(contents, url, { companion } = {}) {
    url = webURL(url);
    if (closed || !url) return;
    const accelerated = companion === 'master-keyboard' || fullSpeed();
    const retryLimit = 5;
    const destination = folder;
    let name = filename(filenameFromResponse(null, url));
    const entry = {
      id: randomUUID(), name, file: path.join(destination, name), url, companion,
      rateLimit: accelerated ? undefined : standardRate,
      state: 'connecting', received: 0, total: 0, canResume: false, terminal: false, started: Date.now(),
    };
    entries.set(entry.id, entry);
    const controller = new AbortController();
    let attempt = new AbortController();
    let response;
    let address;
    let validator;
    let timeout;
    let timedOut = false;
    let waitingOnNetwork = false;
    let reconnecting = false;
    let retryAt = 0;
    let paused;
    let wake;
    let stage;
    let nextChunkAt = performance.now();

    function armTimeout() {
      clearTimeout(timeout);
      if (paused || !waitingOnNetwork) return;
      timeout = setTimeout(() => {
        timedOut = true;
        attempt.abort();
      }, connectionTimeout);
    }

    function stopWaiting() {
      waitingOnNetwork = false;
      clearTimeout(timeout);
    }

    async function waitForNetwork(operation) {
      waitingOnNetwork = true;
      armTimeout();
      try { return await operation(); } finally { stopWaiting(); }
    }

    function abortNetwork() {
      controller.abort();
      attempt.abort();
      stopWaiting();
      wake?.();
    }

    async function waitWhilePaused() {
      while (paused && !controller.signal.aborted) await paused;
      controller.signal.throwIfAborted();
    }

    function finish(state) {
      if (entry.terminal) return;
      entry.state = state;
      entry.terminal = true;
      entry.canResume = false;
      downloadsInParallel.delete(entry.id);
      persist();
      changed(true);
    }

    function pauseDirect(state) {
      clearTimeout(timeout);
      paused ??= new Promise((resolve) => { wake = resolve; });
      entry.state = state;
      entry.canResume = true;
      changed(true);
    }

    const controls = {
      cancel() {
        if (entry.state === 'saving') return;
        abortNetwork();
        finish('cancelled');
      },
      pause() {
        if (entry.state !== 'progressing' && entry.state !== 'retrying') return;
        pauseDirect('paused');
      },
      resume() {
        if (!paused) return;
        paused = undefined;
        entry.state = reconnecting ? 'retrying' : 'progressing';
        entry.canResume = false;
        armTimeout();
        wake();
        wake = undefined;
        changed(true);
      },
    };

    function cleanup() {
      if (!entry.staged) return;
      clearStage(entry);
      delete entry.staged;
      persist();
    }

    async function resumeResponse() {
      const start = entry.received;
      const end = entry.total - 1;
      const restart = !response;
      const options = restart ? { restart: true } : { range: { start, end, validator } };
      const { response: resumed } = await waitForNetwork(() =>
        requestDownload(session, address, attempt.signal, options));
      const { headers, statusCode } = resumed;
      if (unavailableStatus(statusCode)) throw new UnavailableDownload('The file link is no longer available');
      if (statusCode !== 206 && ![200, 412, 416].includes(statusCode)) {
        const error = new Error('The range request failed');
        const retryAfter = headers['retry-after'];
        if ([429, 503].includes(statusCode) && retryAfter) {
          const now = Date.now();
          const wait = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - now;
          if (Number.isFinite(wait) && wait > 0) {
            retryAt = now + wait;
            error.deferRetry = wait > 60_000;
          }
        }
        throw error;
      }
      const matches = restart
        ? statusCode === 200 && !headers['content-range'] && headers['content-length'] === String(entry.total)
        : statusCode === 206 && headers['content-range'] === `bytes ${start}-${end}/${entry.total}`;
      if (!matches ||
          headers[validator.header] !== validator.value ||
          (headers['content-encoding'] && headers['content-encoding'].toLowerCase() !== 'identity') ||
          (headers['content-length'] !== undefined && headers['content-length'] !== String(entry.total - start))) {
        throw new ChangedDownload('The server did not return the same file range');
      }
      return resumed;
    }

    async function consume() {
      downloadsInParallel.set(entry.id, controls);
      entry.state = 'progressing';
      entry.received = 0;
      changed(true);
      const source = path.join(stage, 'native');
      let handle;
      try {
        handle = await files.open(source, 'wx', 0o600);
      } catch {
        abortNetwork();
        finish('folder-error');
        cleanup();
        return;
      }
      let failure;
      try {
        let lastProgress = entry.received;
        for (let retries = 0; ; retries++) {
          try {
            await waitWhilePaused();
            if (retries) {
              const backoff = Math.min(500 * 2 ** (retries - 1), 4000);
              const until = Math.max(Date.now() + backoff, retryAt);
              let remaining;
              while ((remaining = until - Date.now()) > 0) {
                await delay(Math.min(remaining, 60_000), undefined, { signal: controller.signal });
              }
              await waitWhilePaused();
            }
            if (retries || !response) {
              timedOut = false;
              retryAt = 0;
              attempt = new AbortController();
              response = await resumeResponse();
              reconnecting = false;
              if (!paused) {
                entry.state = 'progressing';
                changed(true);
              }
            }
            const chunks = response[Symbol.asyncIterator]();
            while (true) {
              await waitWhilePaused();
              const { value: chunk, done } = await waitForNetwork(() => chunks.next());
              attempt.signal.throwIfAborted();
              if (done) break;
              await waitWhilePaused();
              if (entry.total && chunk.byteLength > entry.total - entry.received) {
                throw new ChangedDownload('The response exceeded the expected file size');
              }
              if (!accelerated) {
                const now = performance.now();
                // Pace the stream outside network timeouts without interrupting its connection.
                nextChunkAt = Math.max(nextChunkAt, now - 100) + chunk.byteLength * 1000 / standardRate;
                if (nextChunkAt > now) await delay(nextChunkAt - now, undefined, { signal: controller.signal });
                await waitWhilePaused();
              }
              let written = 0;
              while (written < chunk.byteLength) {
                const result = await handle.write(chunk, written, chunk.byteLength - written);
                if (!result.bytesWritten) throw Object.assign(new Error('Could not save file'), { code: 'EIO' });
                written += result.bytesWritten;
              }
              entry.received += chunk.byteLength;
              changed();
            }
            await waitWhilePaused();
            if (entry.total && entry.received !== entry.total) throw new Error('The download ended early');
            break;
          } catch (error) {
            attempt.abort();
            if (controller.signal.aborted) break;
            if (entry.received - lastProgress >= retryProgressBytes) {
              lastProgress = entry.received;
              retries = 0;
            }
            const manualResume = retries >= retryLimit || error.deferRetry;
            if (error instanceof ChangedDownload) failure = 'download-changed';
            else if (error instanceof UnavailableDownload) failure = 'download-access';
            else if (['EACCES', 'EDQUOT', 'EFBIG', 'EIO', 'ENOSPC', 'EPERM', 'EROFS'].includes(error.code)) failure = 'folder-error';
            else if (!validator || entry.received >= entry.total || (manualResume && !entry.received)) {
              failure = timedOut ? 'download-timeout' : 'download-network';
            }
            if (failure) break;
            reconnecting = true;
            if (manualResume) {
              retries = 0;
              if (!paused) pauseDirect('interrupted');
            } else if (!paused) {
              entry.state = 'retrying';
              changed(true);
            }
          }
        }
      } finally {
        stopWaiting();
        try { await handle.close(); } catch { failure ??= 'folder-error'; }
      }
      if (!entry.terminal) {
        if (failure) finish(failure);
        else {
          entry.state = 'saving';
          changed(true);
          try {
            await publish(source, entry, name);
            finish('completed');
          } catch {
            finish('folder-error');
          }
        }
      }
      cleanup();
    }

    downloadsInParallel.set(entry.id, controls);
    persist();
    changed(true);
    onStart?.(contents, true);
    void (async () => {
      const result = await waitForNetwork(() => requestDownload(session, url, attempt.signal));
      response = result.response;
      if (entry.terminal) {
        abortNetwork();
        return;
      }
      if (response.statusCode < 200 || response.statusCode >= 300 || response.statusCode === 206 ||
          response.headers['content-range']) {
        abortNetwork();
        finish(unavailableStatus(response.statusCode) ? 'download-access' : 'download-network');
        return;
      }
      address = result.address;
      const headers = response.headers;
      name = filename(filenameFromResponse(headers['content-disposition'], address));
      try {
        await files.mkdir(destination, { recursive: true });
        if (entry.terminal) return;
        entry.file = choosePath(name, destination, entry.id);
        entry.name = path.basename(entry.file);
        stage = stagePath(entry.file, entry.id);
        await files.mkdir(stage, { mode: 0o700 });
        entry.staged = true;
      } catch {
        abortNetwork();
        finish('folder-error');
        return;
      }
      if (entry.terminal) {
        cleanup();
        return;
      }
      const validEncoding = !headers['content-encoding'] || headers['content-encoding'].toLowerCase() === 'identity';
      const size = /^\d+$/.test(headers['content-length'] || '') ? Number(headers['content-length']) : 0;
      entry.total = validEncoding && Number.isSafeInteger(size) && size >= 0 ? size : 0;
      if (response.statusCode === 200 && entry.total > 0 && headers['accept-ranges']?.toLowerCase() !== 'none') {
        validator = strongValidator(headers.etag, headers['last-modified'], headers.date);
      }
      if (accelerated && entry.total >= minimumSize && validator && downloadsInParallel.size <= 2) {
        registerParallel(entry, { url: address, size: entry.total, validator }, {
          done: () => controller.signal.aborted,
          cancel: abortNetwork,
          // Keep the original connection for unsupported ranges. Once every range
          // is validated, a later fallback can restart a checked full GET instead.
          release() {
            attempt.abort();
            response = undefined;
          },
          start: () => void consume().catch(fail),
        }, name);
        downloadsInParallel.get(entry.id).resume();
      } else {
        await consume();
      }
    })().catch(fail);

    function fail() {
      abortNetwork();
      finish(timedOut ? 'download-timeout' : 'download-network');
      cleanup();
    }
  }

  function startVideo(url, title) {
    const canonical = youtubeVideoURL(url);
    if (!canonical || closed || [...entries.values()].some((entry) =>
      !entry.terminal && entry.kind === 'youtube' && entry.url === canonical)) return;
    const rateLimit = fullSpeed() ? undefined : standardRate;
    const name = filename(title || new URL(canonical).searchParams.get('v'));
    const entry = {
      id: randomUUID(), name, file: path.join(folder, name), url: canonical, rateLimit,
      state: 'video-starting', kind: 'youtube', received: 0, total: 0,
      canResume: false, terminal: false, started: Date.now(),
    };
    let stage;
    let child;
    entries.set(entry.id, entry);

    function finish(state) {
      if (entry.terminal) return;
      entry.state = state;
      entry.terminal = true;
      downloadsInParallel.delete(entry.id);
      persist();
      changed(true);
    }

    try {
      fs.mkdirSync(folder, { recursive: true });
      const location = stagePath(entry.file, entry.id);
      fs.mkdirSync(location, { mode: 0o700 });
      stage = location;
      entry.staged = true;
      child = youtube?.start(canonical, stage, (received, total) => {
        if (closed || entry.terminal || !Number.isFinite(received)) return;
        const previous = entry.state;
        entry.state = 'progressing';
        entry.received = Math.max(0, received);
        entry.total = Number.isFinite(total) ? Math.max(0, total) : 0;
        changed(previous !== entry.state);
      }, rateLimit);
      if (!child) throw new Error();
    } catch {
      if (stage) clearStage(entry);
      delete entry.staged;
      finish(stage ? 'video-error' : 'folder-error');
      return;
    }
    downloadsInParallel.set(entry.id, {
      cancel() {
        if (entry.state === 'saving') return;
        child.cancel();
        finish('cancelled');
      },
    });
    persist();
    changed(true);
    void child.completed.then(async (file) => {
      if (closed || entry.terminal) return;
      const real = fs.realpathSync(file);
      if (path.dirname(real) !== fs.realpathSync(stage) || !fs.statSync(real).isFile()) {
        throw new Error('video-error');
      }
      const size = fs.statSync(real).size;
      if (!size) throw new Error('video-error');
      const name = filename(path.basename(real));
      entry.file = choosePath(name, path.dirname(stage), entry.id);
      entry.name = path.basename(entry.file);
      entry.state = 'saving';
      changed(true);
      try { await publish(real, entry, name); } catch {
        finish('folder-error');
        return;
      }
      entry.total = size;
      entry.received = size;
      finish('completed');
    }).catch((error) => {
      if (!entry.terminal && !closed) finish(videoFailures.has(error.message) ? error.message : 'video-error');
    }).finally(() => {
      clearStage(entry);
      delete entry.staged;
      persist();
    });
  }

  session.on('will-download', onDownload);
  return {
    list: () => [...entries.values()].sort((a, b) => b.started - a.started),
    folder: () => folder,
    setFolder(next) {
      const previous = folder;
      folder = next;
      if (persist()) return true;
      folder = previous;
      return false;
    },
    startVideo,
    start: startDirect,
    beginDrive(contents, url, title, retryId) {
      const previous = entries.get(retryId);
      const name = title ? filename(title) : '';
      const entry = {
        id: previous?.terminal ? previous.id : randomUUID(), name, file: folder,
        url, driveURL: url, kind: 'drive', state: 'drive-connecting', received: 0, total: 0,
        canResume: false, terminal: false, started: Date.now(),
      };
      entries.set(entry.id, entry);
      driveRequests.set(contents.id, entry);
      persist();
      changed(true);
      return entry.id;
    },
    updateDrive(contents, state, url) {
      const entry = driveRequests.get(contents.id);
      if (!entry) return false;
      if (!url && state === entry.state) return true;
      if (url) entry.url = entry.driveURL = url;
      if (state) entry.state = state;
      if (driveFailures.has(state) || state === 'cancelled') {
        entry.terminal = true;
        driveRequests.delete(contents.id);
      }
      persist();
      changed(true);
      return true;
    },
    remove(id) {
      const entry = entries.get(id);
      if (!entry?.terminal) return;
      entries.delete(id);
      if (persist()) {
        if (entry.staged && entry.state !== 'completed') clearStage(entry);
        changed(true);
        return true;
      }
      entries.set(id, entry);
      return false;
    },
    deleteFile(id) {
      const entry = entries.get(id);
      if (!entry?.terminal || entry.state !== 'completed' || !entry.fileIdentity || !path.isAbsolute(entry.file) ||
          path.basename(entry.file) !== entry.name ||
          [...entries.values()].some((other) => other !== entry && other.file === entry.file &&
            (!other.terminal || other.started > entry.started))) return 'delete-file-changed';
      let info;
      try {
        info = fs.lstatSync(entry.file, { bigint: true });
      } catch (error) {
        if (error.code !== 'ENOENT') return 'delete-file-error';
      }
      if (info) {
        if (!info.isFile() || fileIdentity(info) !== entry.fileIdentity) return 'delete-file-changed';
        try {
          fs.unlinkSync(entry.file);
        } catch (error) {
          if (error.code !== 'ENOENT') return 'delete-file-error';
        }
      }
      entries.delete(id);
      const saved = persist();
      changed(true);
      return saved ? 'file-deleted' : 'delete-history-error';
    },
    command(action, id) {
      const transfer = downloadsInParallel.get(id);
      if (transfer) {
        transfer[action]?.();
        return;
      }
      const native = items.get(id);
      if (['pause', 'resume', 'cancel'].includes(action)) native?.[action]();
    },
    entry: (id) => entries.get(id),
    close() {
      closed = true;
      clearTimeout(updateTimer);
      driveRequests.clear();
      for (const [id, native] of items) {
        native.stopRetry();
        // A private profile has no history to recover orphaned transfers.
        // Segmented items are canceled below along with their native fallback.
        if (!directory && !downloadsInParallel.has(id)) native.cancel();
      }
      for (const transfer of downloadsInParallel.values()) {
        if (transfer.suspend) transfer.suspend();
        else transfer.cancel();
      }
      session.webRequest.onHeadersReceived(null);
      session.removeListener('will-download', onDownload);
      persist();
    },
  };
}

module.exports = { createDownloads };
