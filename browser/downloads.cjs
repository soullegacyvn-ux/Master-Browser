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
const reconnectLimit = 30_000;
const checkpointInterval = 10_000;
const recoverable = new Set(['progressing', 'connecting', 'retrying', 'offline']);

function responseError(status, headers) {
  if (unavailableStatus(status)) return new UnavailableDownload('The file link is no longer available');
  const error = new Error('Download request failed');
  error.retryable = [408, 425, 429, 500, 502, 503, 504].includes(status);
  const value = headers['retry-after'];
  if (value && [429, 503].includes(status)) {
    const after = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
    if (Number.isFinite(after) && after > 0) error.retryAfter = after;
  }
  return error;
}

// No polling while the network is down. Only the browser toolbar or the OS can wake
// pending transfers early. The server's Retry-After remains a hard lower bound.
function createReconnectQueue(connected) {
  const pending = new Set();
  let online = connected;
  return {
    get online() { return online; },
    network(connected) {
      online = connected;
      for (const schedule of pending) schedule(connected);
    },
    wait(signal, backoff, retryAt = 0) {
      return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        let timer;
        let due = Date.now() + backoff;
        function finish() {
          clearTimeout(timer);
          pending.delete(schedule);
          signal.removeEventListener('abort', finish);
          if (signal.aborted) reject(signal.reason);
          else resolve();
        }
        function schedule(wake) {
          clearTimeout(timer);
          if (!online) return;
          if (wake) due = 0;
          const remaining = Math.max(retryAt, due) - Date.now();
          if (remaining <= 0) finish();
          else timer = setTimeout(schedule, Math.min(remaining, 60_000));
        }
        pending.add(schedule);
        signal.addEventListener('abort', finish, { once: true });
        schedule();
      });
    },
  };
}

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
  directory, defaultFolder, update, onStart, youtube, fullSpeed, progressVisible = () => true, onProgress, online = true,
}) {
  const file = directory && path.join(directory, 'downloads.json');
  let stored;
  try { if (file) stored = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  let folder = typeof stored?.folder === 'string' && path.isAbsolute(stored.folder)
    ? stored.folder : defaultFolder;
  const entries = new Map();
  const reconnect = createReconnectQueue(online);
  for (const entry of Array.isArray(stored?.entries) ? stored.entries.slice(0, 100) : []) {
    if (typeof entry?.id !== 'string' || typeof entry.name !== 'string' ||
        typeof entry.file !== 'string' || !path.isAbsolute(entry.file)) continue;
    entries.set(entry.id, { ...entry, autoResume: !entry.terminal && recoverable.has(entry.state),
      state: videoFailures.has(entry.state) || driveFailures.has(entry.state) || fileFailures.has(entry.state) ||
      ['completed', 'cancelled', 'folder-error'].includes(entry.state)
      ? entry.state : 'interrupted', terminal: true, canResume: false, url: webURL(entry.url) });
  }
  const pendingProgress = new Set();
  let updateTimer;
  let closed = false;
  let trackingResponses = false;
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

  function responseDetails(details, callback) {
    if (!trackingResponses || !details.webContentsId || details.statusCode !== 200) return callback({});
    const key = details.webContentsId + ':' + details.url;
    // A later POST to the same URL must not inherit an earlier GET's range support.
    responses.delete(key);
    if (details.method !== 'GET') return callback({});
    let length, disposition, date, encoding, ranges;
    for (const name in details.responseHeaders) {
      switch (name.toLowerCase()) {
        case 'content-length': length = details.responseHeaders[name][0]; break;
        case 'content-disposition': disposition = details.responseHeaders[name][0]; break;
        case 'date': date = details.responseHeaders[name][0]; break;
        case 'content-encoding': encoding = details.responseHeaders[name][0]; break;
        case 'accept-ranges': ranges = details.responseHeaders[name][0]; break;
      }
    }
    if (Number(length) >= minimumSize || /attachment/i.test(disposition || '')) {
      if (responses.size >= 250) responses.delete(responses.keys().next().value);
      responses.set(key, { date, encoding, ranges, time: Date.now() });
    }
    callback({});
  }

  // Only native download acceleration needs this blocking per-response hook.
  function refreshAccess() {
    const enabled = !closed && !!fullSpeed();
    if (enabled === trackingResponses) return;
    trackingResponses = enabled;
    if (enabled) session.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, responseDetails);
    else {
      session.webRequest.onHeadersReceived(null);
      responses.clear();
    }
  }
  refreshAccess();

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

  // State transitions still refresh the toolbar. Byte counts only affect the
  // visible transfer rows and never need to carry tab or download history.
  function changed(immediate = false, entry) {
    if (closed) return;
    if (immediate) {
      clearTimeout(updateTimer);
      updateTimer = undefined;
      pendingProgress.clear();
      update();
      return;
    }
    if (!progressVisible()) return;
    pendingProgress.add(entry);
    if (updateTimer) return;
    updateTimer = setTimeout(() => {
      updateTimer = undefined;
      if (progressVisible()) {
        if (onProgress) onProgress(Array.from(pendingProgress, ({ id, received, total }) => ({ id, received, total })));
        else update();
      }
      pendingProgress.clear();
    }, 220);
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
    const key = contents?.id + ':' + entry.url;
    const response = responses.get(key);
    responses.delete(key);
    if (!response || Date.now() - response.time >= 12_000) return;
    const size = item.getTotalBytes();
    if (!entry.url || !Number.isSafeInteger(size) || size < minimumSize || downloadsInParallel.size >= 2) return;
    if (response.ranges?.toLowerCase() === 'none' ||
        (response.encoding && response.encoding.toLowerCase() !== 'identity')) return;
    const validator = strongValidator(item.getETag(), item.getLastModifiedTime(), response.date);
    if (!validator) return;
    return { size, validator };
  }

  async function publish(source, entry, originalName = entry.name, identity) {
    while (true) {
      try {
        if (identity) {
          const info = await files.lstat(source, { bigint: true });
          if (!info.isFile() || info.nlink !== 1n || fileIdentity(info) !== identity ||
              info.size !== BigInt(entry.received)) throw new Error('Staged file changed');
        }
        await publishExclusive(source, entry.file);
        try {
          const info = await files.lstat(entry.file, { bigint: true });
          entry.fileIdentity = fileIdentity(info);
          entry.fileMtimeNs = String(info.mtimeNs);
        } catch {}
        return;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        entry.file = choosePath(originalName, path.dirname(entry.file), entry.id);
        entry.name = path.basename(entry.file);
      }
    }
  }

  // A clean shutdown can record a stable timestamp. A periodic checkpoint
  // cannot, because the next write may already be in flight when it is saved.
  function rememberClosedStage(entry, file) {
    try {
      const info = fs.lstatSync(file, { bigint: true });
      entry.resume.closedStage = { size: Number(info.size), mtimeNs: String(info.mtimeNs) };
    } catch {} // The normal reopen checks also reject missing or replaced files.
  }

  function resumable(entry) {
    const candidate = entry.resume;
    if (!entry.url || !entry.staged || entry.state !== 'interrupted' || !candidate ||
        !/^[0-9a-f-]{36}$/.test(entry.id) || candidate.size !== entry.total ||
        !Number.isSafeInteger(candidate.size) || candidate.size <= 0 ||
        (candidate.url != null && !webURL(candidate.url)) ||
        !['etag', 'last-modified'].includes(candidate.validator?.header) ||
        typeof candidate.validator.value !== 'string' || /[\r\n]/.test(candidate.validator.value) ||
        !Number.isSafeInteger(entry.checkpointBytes) || entry.checkpointBytes <= 0 ||
        entry.checkpointBytes > candidate.size) return false;
    const single = candidate.mode === 'direct';
    if (!single && (!validCheckpoint(candidate.size, candidate.offsets) ||
        candidate.offsets.reduce((count, offset, index) =>
          count + (offset - Math.floor(candidate.size * (index / 4))), 0) !== entry.checkpointBytes)) return false;
    try {
      const stage = stagePath(entry.file, entry.id);
      if (!fs.lstatSync(stage).isDirectory()) return false;
      const info = fs.lstatSync(path.join(stage, single ? 'native' : 'parallel'), { bigint: true });
      if (!info.isFile() || info.nlink !== 1n || info.size > candidate.size ||
          (candidate.identity && candidate.identity !== fileIdentity(info))) return false;
      const snapshot = candidate.closedStage;
      delete candidate.closedStage;
      // A direct transfer rewrites any tail beyond the durable checkpoint.
      // A sparse parallel file can be modified without changing its length.
      if (snapshot && !(single && info.size > snapshot.size) &&
          (info.size !== BigInt(snapshot.size) || String(info.mtimeNs) !== snapshot.mtimeNs)) {
        entry.state = 'folder-error';
        return false;
      }
      if (single) return !!candidate.identity && info.size >= entry.checkpointBytes && entry.checkpointBytes < candidate.size;
      return candidate.offsets.every((offset, index) =>
        offset === Math.floor(candidate.size * (index / 4)) || offset <= info.size);
    } catch {
      return false;
    }
  }

  function registerParallel(entry, candidate, fallback, originalName) {
    const state = { paused: !fallback, running: null, controller: null, publishing: false, retrying: 0 };
    const file = path.join(stagePath(entry.file, entry.id), 'parallel');
    let identity = candidate.identity;
    let waiting;
    let failures = 0;
    let retryAt = entry.retryAt || 0;
    const transfer = createParallelDownload(session, {
      ...candidate, url: webURL(candidate.url) || entry.url, file,
      onSegmentsReady: fallback?.release,
      checkFile(info) {
        if (!identity) identity = fileIdentity(info);
        return info.nlink === 1n && identity === fileIdentity(info);
      },
      onRetryAfter(at) {
        if (closed || entry.terminal) return;
        entry.retryAt = retryAt = at;
        persist();
      },
      onMode(count) {
        entry.connections = count;
        changed(true);
      },
      onProgress(received) {
        if (entry.terminal || closed || state.paused) return;
        entry.received = received;
        failures = 0;
        changed(false, entry);
      },
      onRetry(delta) {
        state.retrying += delta;
        if (closed || state.paused || state.publishing || entry.terminal) return;
        const status = !reconnect.online ? 'offline' : state.retrying > 0 ? 'retrying' : 'progressing';
        if (entry.state !== status) {
          entry.state = status;
          changed(true);
        }
      },
      onCheckpoint: directory && ((offsets, received) => {
        if (entry.terminal || closed) return;
        entry.resume = { size: candidate.size, validator: candidate.validator, offsets, identity,
          url: webURL(candidate.url) || undefined };
        if (!state.paused) entry.received = Math.max(entry.received, received);
        entry.checkpointBytes = received;
        persist();
      }),
    });

    function finish(status) {
      entry.state = status;
      entry.terminal = true;
      entry.canResume = false;
      delete entry.resume;
      delete entry.retryAt;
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
      waiting?.abort();
      waiting = null;
      state.cancelledAttempt = state.controller;
      state.controller?.abort();
      entry.state = 'paused';
      entry.canResume = true;
      persist();
      changed(true);
    }

    function retry(error) {
      if (waiting || closed || state.paused || entry.terminal) return;
      if (error?.retryAfter > 0) entry.retryAt = retryAt = Date.now() + error.retryAfter;
      const wait = waiting = new AbortController();
      const backoff = error ? Math.min(1000 * 2 ** Math.min(failures++, 5), reconnectLimit) : 0;
      entry.state = reconnect.online ? 'retrying' : 'offline';
      entry.canResume = false;
      changed(true);
      reconnect.wait(wait.signal, backoff, retryAt).then(() => {
        if (waiting !== wait) return;
        waiting = null;
        run();
      }, () => {});
    }

    function run() {
      if (closed || state.paused || state.running || waiting || entry.terminal) return;
      if (!reconnect.online || retryAt > Date.now()) return retry();
      const controller = new AbortController();
      state.controller = controller;
      state.disconnected = false;
      entry.state = 'progressing';
      entry.canResume = false;
      state.running = transfer(controller).then(async () => {
        if (closed || entry.terminal) return;
        if (controller.signal.aborted) {
          if (state.disconnected && controller !== state.cancelledAttempt) state.nextRetry = null;
          return;
        }
        state.publishing = true;
        entry.state = 'saving';
        changed(true);
        entry.received = candidate.size;
        try {
          await publish(file, entry, originalName, identity);
        } catch {
          finish('folder-error');
          fallback?.cancel();
          return;
        }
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
        if (!permanent && (state.disconnected || !reconnect.online || entry.received > 0 || !fallback || error.retryAfter)) {
          // Keep the same verified offsets across long outages, including sleep.
          if (entry.received > 0) fallback?.cancel();
          state.nextRetry = state.disconnected ? null : error;
        } else if (fallback && !fallback.done()) {
          downloadsInParallel.delete(entry.id);
          delete entry.connections;
          delete entry.resume;
          delete entry.retryAt;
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
        else if (Object.hasOwn(state, 'nextRetry')) {
          const error = state.nextRetry;
          delete state.nextRetry;
          retry(error);
        }
      });
      changed(true);
    }

    function cancel() {
      if (state.publishing) return;
      waiting?.abort();
      state.controller?.abort();
      finish('cancelled');
      fallback?.cancel();
      cleanWhenIdle();
    }

    downloadsInParallel.set(entry.id, {
      pause,
      resume() {
        state.paused = false;
        if (entry.checkpointBytes) entry.received = Math.max(entry.received, entry.checkpointBytes);
        run();
        persist();
      },
      cancel,
      network(online) {
        if (state.paused || state.publishing || entry.terminal) return;
        if (!online && state.running) {
          state.disconnected = true;
          state.controller.abort();
        }
        if (!online || entry.state === 'offline') {
          entry.state = online ? 'retrying' : 'offline';
          changed(true);
        }
      },
      suspend() {
        if (state.publishing) return;
        if (entry.resume) {
          if (!state.running) rememberClosedStage(entry, file);
          waiting?.abort();
          state.controller?.abort();
          entry.received = entry.checkpointBytes;
          fallback?.cancel();
        } else cancel();
      },
    });
    return state;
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
      network(online) {
        if (closed || nativeDone || parallel || manuallyPaused || item.getState() !== 'interrupted') return;
        stopRetry();
        read('interrupted', online);
        changed(true);
      },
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

    function read(state = item.getState(), wake = false) {
      entry.received = item.getReceivedBytes();
      entry.total = item.getTotalBytes();
      if (entry.received < retryProgress || entry.received - retryProgress >= retryProgressBytes) {
        nativeRetries = 0;
        retryProgress = entry.received;
      }
      const paused = manuallyPaused || (state !== 'interrupted' && item.isPaused());
      entry.state = paused ? 'paused' : state;
      entry.canResume = item.canResume();
      if (state !== 'interrupted' || paused || !entry.canResume) {
        stopRetry();
        return;
      }
      // Chromium sends one If-Range validator. Requiring both strands downloads
      // from servers that only send an ETag or a sufficiently old Last-Modified.
      const etag = item.getETag();
      const safeToResume = !entry.received || strongValidator(etag, etag ? null : item.getLastModifiedTime(),
        new Date(entry.started));
      if (!safeToResume) return;
      entry.state = reconnect.online ? 'retrying' : 'offline';
      entry.canResume = false;
      if (!reconnect.online) return stopRetry();
      if (retryTimer) return;
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        if (closed || nativeDone || parallel || manuallyPaused) return;
        if (item.getState() === 'interrupted' && item.canResume()) {
          nativeRetries += 1;
          item.resume();
        }
        if (nativeDone) return;
        read();
        changed(true);
      }, wake ? 0 : Math.min(1000 * 2 ** Math.min(nativeRetries, 5), reconnectLimit));
      retryTimer.unref();
    }

    item.on('updated', (_event, state) => {
      if (closed || entry.terminal || parallel) return;
      const previous = entry.state;
      read(state);
      changed(previous !== entry.state, entry);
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

  function startDirect(contents, url, { companion, restore } = {}) {
    url = webURL(url);
    if (closed || !url) return;
    const accelerated = restore ? !restore.rateLimit : companion === 'master-keyboard' || fullSpeed();
    const destination = folder;
    let name = restore?.name || filename(filenameFromResponse(null, url));
    const entry = restore || {
      id: randomUUID(), name, file: path.join(destination, name), url, companion,
      rateLimit: accelerated ? undefined : standardRate,
      state: 'connecting', received: 0, total: 0, canResume: false, terminal: false, started: Date.now(),
    };
    entries.set(entry.id, entry);
    const controller = new AbortController();
    let attempt = new AbortController();
    let response;
    let address = restore && (webURL(restore.resume.url) || url);
    let validator = restore?.resume.validator;
    let identity = restore?.resume.identity;
    let suspended = false;
    let handle;
    let writing = false;
    let idleFile;
    let syncing;
    let disconnected = false;
    let lastCheckpoint = -Infinity;
    let restarted = false;
    let timeout;
    let timedOut = false;
    let waitingOnNetwork = false;
    let reconnecting = false;
    let retryAt = restore?.retryAt || 0;
    let paused;
    let wake;
    let stage = restore && stagePath(entry.file, entry.id);
    let nextChunkAt = performance.now();

    // Only compare timestamps across a known idle interval. An active download
    // can legitimately write beyond its last synced checkpoint before a crash.
    function checkIdleFile(hold) {
      if (!handle || handle.fd < 0 || !identity || writing || (!hold && !idleFile)) return true;
      try {
        const info = fs.fstatSync(handle.fd, { bigint: true });
        if (info.nlink === 1n && (!idleFile ||
            (info.size === idleFile.size && info.mtimeNs === idleFile.mtimeNs))) {
          idleFile = hold ? info : undefined;
          return true;
        }
      } catch {}
      abortNetwork();
      finish('folder-error');
      return false;
    }

    function checkpoint(force = false) {
      if (!directory || !validator || !identity || !entry.received || entry.received >= entry.total ||
          entry.terminal || !handle || closed || entry.checkpointBytes === entry.received) return;
      if (!force && performance.now() - lastCheckpoint < checkpointInterval) return;
      if (syncing) return force ? syncing.then(() => checkpoint(true)) : undefined;
      const received = entry.received;
      lastCheckpoint = performance.now();
      // Store only a prefix that the filesystem has flushed. New writes can
      // continue while the checkpoint is in flight.
      syncing = handle.datasync().then(() => {
        if (entry.terminal || closed) return;
        entry.resume = { mode: 'direct', size: entry.total, validator, identity, url: address };
        entry.checkpointBytes = received;
        persist();
      }).catch(() => {
        if (!entry.terminal && !closed) {
          abortNetwork();
          finish('folder-error');
        }
      }).finally(() => { syncing = undefined; });
      return syncing;
    }

    async function backoff(failures, error) {
      if (error?.retryAfter > 0) entry.retryAt = retryAt = Date.now() + error.retryAfter;
      const wait = disconnected || !failures ? 0 : Math.min(500 * 2 ** Math.min(failures - 1, 6), reconnectLimit);
      if (wait > 0 || !reconnect.online || retryAt > Date.now()) {
        reconnecting = true;
        if (!checkIdleFile(true)) controller.signal.throwIfAborted();
        if (!paused) {
          entry.state = reconnect.online ? 'retrying' : 'offline';
          changed(true);
        }
        await checkpoint(true);
        if (!controller.signal.aborted && entry.retryAt) persist();
        await reconnect.wait(controller.signal, wait, retryAt);
      }
      await waitWhilePaused();
      while (!reconnect.online || paused) {
        if (!reconnect.online) await reconnect.wait(controller.signal, 0);
        await waitWhilePaused();
      }
      if (!checkIdleFile(false)) controller.signal.throwIfAborted();
      disconnected = false;
      retryAt = 0;
      delete entry.retryAt;
      timedOut = false;
      attempt = new AbortController();
    }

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
      if (entry.terminal || suspended) return;
      entry.state = state;
      entry.terminal = true;
      entry.canResume = false;
      delete entry.resume;
      delete entry.retryAt;
      delete entry.checkpointBytes;
      downloadsInParallel.delete(entry.id);
      persist();
      changed(true);
    }

    function pauseDirect() {
      if (!checkIdleFile(true)) return;
      clearTimeout(timeout);
      paused ??= new Promise((resolve) => { wake = resolve; });
      entry.state = 'paused';
      entry.canResume = true;
      checkpoint(true);
      persist();
      changed(true);
    }

    const controls = {
      cancel() {
        if (entry.state === 'saving') return;
        abortNetwork();
        finish('cancelled');
      },
      pause() {
        if (!recoverable.has(entry.state)) return;
        pauseDirect();
      },
      resume() {
        if (!paused || !checkIdleFile(reconnecting)) return;
        paused = undefined;
        entry.state = !reconnect.online ? 'offline' : reconnecting ? 'retrying' : 'progressing';
        entry.canResume = false;
        armTimeout();
        wake();
        wake = undefined;
        persist();
        changed(true);
      },
      network(online) {
        if (entry.terminal || entry.state === 'saving') return;
        if (!online && (!response || validator) && !(entry.total && entry.received >= entry.total)) {
          if (!checkIdleFile(true)) return;
          disconnected = true;
          // Drop a stale socket even during a user pause. The pause gate still
          // prevents any new request until the user explicitly resumes.
          attempt.abort();
          if (paused) return;
          entry.state = 'offline';
          checkpoint(true);
          changed(true);
        } else if (online && entry.state === 'offline') {
          entry.state = 'retrying';
          changed(true);
        }
      },
      suspend() {
        if (entry.state === 'saving' || !checkIdleFile(false)) return;
        // close() runs synchronously at app shutdown. Do not advertise bytes
        // that were written after the last successful flush.
        if (validator && identity && handle && handle.fd >= 0 && directory &&
            entry.received > (entry.checkpointBytes || 0) && entry.received < entry.total) {
          try {
            fs.fdatasyncSync(handle.fd);
            entry.resume = { mode: 'direct', size: entry.total, validator, identity, url: address };
            entry.checkpointBytes = entry.received;
          } catch {}
        }
        if (!entry.resume) return controls.cancel();
        if (!writing) rememberClosedStage(entry, path.join(stage, 'native'));
        suspended = true;
        abortNetwork();
      },
    };

    function cleanup() {
      if (!entry.staged || suspended) return;
      clearStage(entry);
      delete entry.staged;
      persist();
    }

    async function resumeResponse() {
      const start = entry.received;
      const end = entry.total - 1;
      const restart = !start;
      const options = restart ? { restart: true } : { range: { start, end, validator } };
      const { response: resumed } = await waitForNetwork(() =>
        requestDownload(session, address, attempt.signal, options));
      const { headers, statusCode } = resumed;
      if (![200, 206, 412, 416].includes(statusCode)) throw responseError(statusCode, headers);
      // Accept a complete response once if ranges are unsupported, but never append it.
      const full = statusCode === 200 && (restart || !restarted) && !headers['content-range'] &&
        headers['content-length'] === String(entry.total);
      const matches = full || (!restart && statusCode === 206 && headers['content-range'] === `bytes ${start}-${end}/${entry.total}`);
      if (!matches ||
          headers[validator.header] !== validator.value ||
          (headers['content-encoding'] && headers['content-encoding'].toLowerCase() !== 'identity') ||
          (!full && headers['content-length'] !== undefined && headers['content-length'] !== String(entry.total - start))) {
        throw new ChangedDownload('The server did not return the same file range');
      }
      if (full && start) {
        await syncing;
        controller.signal.throwIfAborted();
        restarted = true;
        entry.received = 0;
        delete entry.resume;
        delete entry.checkpointBytes;
        lastCheckpoint = -Infinity;
        persist();
      }
      return resumed;
    }

    async function consume() {
      downloadsInParallel.set(entry.id, controls);
      if (!restore) {
        if (!paused) entry.state = 'progressing';
        entry.received = 0;
        changed(true);
      }
      const source = path.join(stage, 'native');
      try {
        const flags = fs.constants.O_NOFOLLOW | fs.constants.O_WRONLY |
          (restore ? 0 : fs.constants.O_CREAT | fs.constants.O_EXCL);
        handle = await files.open(source, flags, 0o600);
        const info = await handle.stat({ bigint: true });
        if (!info.isFile() || info.nlink !== 1n || (restore && (fileIdentity(info) !== identity ||
            info.size < entry.received || info.size > entry.total))) throw new Error('Staged download changed');
        identity = fileIdentity(info);
        if (paused) idleFile = info;
      } catch {
        await handle?.close().catch(() => {});
        abortNetwork();
        finish('folder-error');
        cleanup();
        return;
      }
      let failure;
      try {
        let retries = 0;
        let previousError;
        while (true) {
          const before = entry.received;
          try {
            await waitWhilePaused();
            if (retries || !response) {
              await backoff(retries, previousError);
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
              // A disconnect may have aborted the stream during the last disk
              // write. The declared body is complete, so no socket read remains.
              if (disconnected && entry.total > 0 && entry.received === entry.total) break;
              attempt.signal.throwIfAborted();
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
              // A network notification may have landed while pacing this chunk.
              if (idleFile && !checkIdleFile(false)) break;
              let written = 0;
              writing = true;
              try {
                while (written < chunk.byteLength) {
                  const result = await handle.write(chunk, written, chunk.byteLength - written, entry.received + written);
                  if (!result.bytesWritten) throw Object.assign(new Error('Could not save file'), { code: 'EIO' });
                  written += result.bytesWritten;
                }
              } finally { writing = false; }
              entry.received += chunk.byteLength;
              if ((paused || disconnected) && !checkIdleFile(true)) break;
              checkpoint();
              changed(false, entry);
            }
            await waitWhilePaused();
            if (entry.total && entry.received !== entry.total) throw new Error('The download ended early');
            break;
          } catch (error) {
            attempt.abort();
            if (controller.signal.aborted) break;
            if (entry.received > before) retries = 0;
            if (error instanceof ChangedDownload) failure = 'download-changed';
            else if (error instanceof UnavailableDownload) failure = 'download-access';
            else if (['EACCES', 'EDQUOT', 'EFBIG', 'EIO', 'ENOSPC', 'EPERM', 'EROFS'].includes(error.code)) failure = 'folder-error';
            else if (!validator || entry.received >= entry.total || error.retryable === false ||
                (!entry.received && retries >= 8 && !error.retryAfter)) {
              failure = timedOut ? 'download-timeout' : 'download-network';
            }
            if (failure) break;
            reconnecting = true;
            previousError = error;
            retries++;
          }
        }
      } finally {
        stopWaiting();
        await syncing;
        if (!suspended && !entry.terminal && !failure) {
          try { await handle.datasync(); } catch { failure = 'folder-error'; }
        }
        try { await handle.close(); } catch { failure ??= 'folder-error'; }
      }
      if (suspended) return;
      if (!entry.terminal) {
        if (failure) finish(failure);
        else {
          entry.state = 'saving';
          changed(true);
          try {
            await publish(source, entry, name, identity);
            finish('completed');
          } catch {
            finish('folder-error');
          }
        }
      }
      cleanup();
    }

    if (restore) {
      reconnecting = true;
      if (!restore.autoResume) {
        paused = new Promise((resolve) => { wake = resolve; });
      }
      void consume().catch(fail);
      return;
    }
    downloadsInParallel.set(entry.id, controls);
    persist();
    changed(true);
    onStart?.(contents, true);
    void (async () => {
      let previousError;
      for (let failures = 0; ; failures++) {
        if (failures || !reconnect.online) await backoff(failures, previousError);
        try {
          const result = await waitForNetwork(() => requestDownload(session, url, attempt.signal));
          response = result.response;
          if (entry.terminal) return;
          if (response.statusCode < 200 || response.statusCode >= 300 || response.statusCode === 206 ||
              response.headers['content-range']) throw responseError(response.statusCode, response.headers);
          address = result.address;
          reconnecting = false;
          break;
        } catch (error) {
          attempt.abort();
          response = undefined;
          if (entry.terminal) return;
          if (error instanceof UnavailableDownload || error instanceof ChangedDownload || error.retryable === false ||
              (failures >= 6 && !disconnected && !error.retryAfter)) {
            finish(error instanceof UnavailableDownload ? 'download-access' :
              timedOut ? 'download-timeout' : 'download-network');
            return;
          }
          previousError = error;
        }
      }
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
      if (response.statusCode === 200 && entry.total > 0) {
        validator = strongValidator(headers.etag, headers['last-modified'], headers.date);
      }
      await waitWhilePaused();
      if (accelerated && entry.total >= minimumSize && validator && headers['accept-ranges']?.toLowerCase() !== 'none' &&
          downloadsInParallel.size <= 2) {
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
        changed(previous !== entry.state, entry);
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

  // Resolve paths only from this manager's records, never from the toolbar.
  function unlinkCompleted(entry) {
    if (!entry?.terminal || entry.state !== 'completed' || !entry.fileIdentity || !path.isAbsolute(entry.file) ||
        path.basename(entry.file) !== entry.name ||
        [...entries.values()].some(other => other !== entry && other.file === entry.file &&
          (!other.terminal || other.started > entry.started))) return 'delete-file-changed';
    try {
      const info = fs.lstatSync(entry.file, { bigint: true });
      if (!info.isFile() || fileIdentity(info) !== entry.fileIdentity ||
          (Number.isSafeInteger(entry.received) && info.size !== BigInt(entry.received)) ||
          (entry.fileMtimeNs && String(info.mtimeNs) !== entry.fileMtimeNs)) return 'delete-file-changed';
      fs.unlinkSync(entry.file);
    } catch (error) {
      if (error.code !== 'ENOENT') return 'delete-file-error';
    }
  }

  // Resume only transfers that were active when the regular window closed.
  // Never replay a website POST, a Drive confirmation or a private session.
  for (const entry of entries.values()) {
    if (!Number.isSafeInteger(entry.retryAt) || entry.retryAt <= Date.now()) delete entry.retryAt;
    if (resumable(entry)) {
      entry.state = entry.autoResume ? 'retrying' : 'paused';
      entry.terminal = false;
      entry.canResume = !entry.autoResume;
      entry.received = entry.checkpointBytes;
      if (entry.resume.mode === 'direct') startDirect(null, entry.url, { restore: entry });
      else {
        registerParallel(entry, entry.resume);
        if (entry.autoResume) setImmediate(() => {
          if (!closed && entry.state !== 'paused') downloadsInParallel.get(entry.id)?.resume();
        });
      }
    } else {
      if (entry.staged) clearStage(entry);
      delete entry.staged;
      delete entry.resume;
      delete entry.checkpointBytes;
    }
    delete entry.autoResume;
  }

  session.on('will-download', onDownload);
  return {
    refreshAccess,
    network(online) {
      if (closed) return;
      reconnect.network(online);
      for (const transfer of downloadsInParallel.values()) transfer.network?.(online);
      for (const native of items.values()) native.network(online);
    },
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
      const error = unlinkCompleted(entries.get(id));
      if (error) return error;
      entries.delete(id);
      const saved = persist();
      changed(true);
      return saved ? 'file-deleted' : 'delete-history-error';
    },
    deleteAll(confirmed) {
      if (closed || !Array.isArray(confirmed) || !confirmed.length) return 'delete-all-skipped';
      const removed = new Set();
      for (const item of confirmed) {
        const entry = entries.get(item?.id);
        // Drive retries can reuse an ID. Never include a replacement or a
        // transfer that finished while the confirmation was open.
        if (!entry?.terminal || entry.started !== item.started || entry.state !== item.state ||
            entry.fileIdentity !== item.fileIdentity || entry.fileMtimeNs !== item.fileMtimeNs || removed.has(entry)) continue;
        // Older records cannot detect same-size edits. Only remove their history in bulk.
        if (entry.state === 'completed' && entry.fileIdentity && entry.fileMtimeNs && unlinkCompleted(entry)) continue;
        removed.add(entry);
      }
      if (!removed.size) return 'delete-all-skipped';
      for (const entry of removed) entries.delete(entry.id);
      const saved = persist();
      if (!saved) {
        for (const entry of removed) entries.set(entry.id, entry);
      } else {
        for (const entry of removed) {
          if (entry.staged && entry.state !== 'completed') clearStage(entry);
        }
      }
      changed(true);
      if (!saved) return 'delete-all-history-error';
      return removed.size === confirmed.length ? 'delete-all-done' : 'delete-all-skipped';
    },
    command(action, id) {
      if (!['pause', 'resume', 'cancel'].includes(action)) return;
      const transfer = downloadsInParallel.get(id);
      if (transfer) {
        transfer[action]?.();
        return;
      }
      const native = items.get(id);
      native?.[action]();
    },
    entry: (id) => entries.get(id),
    close() {
      closed = true;
      clearTimeout(updateTimer);
      pendingProgress.clear();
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
      refreshAccess();
      session.removeListener('will-download', onDownload);
      persist();
    },
  };
}

module.exports = { createDownloads };
