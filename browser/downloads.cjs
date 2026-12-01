const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { webURL } = require('./address.cjs');
const { youtubeVideoURL } = require('./youtube-video.cjs');
const { createParallelDownload, minimumSize, strongValidator, validCheckpoint, ChangedDownload } = require('./parallel-download.cjs');
const videoFailures = new Set(['video-error', 'video-access', 'video-setup-error', 'video-unavailable']);
const driveFailures = new Set(['drive-access', 'drive-unavailable', 'drive-quota', 'drive-timeout', 'drive-network', 'drive-no-file']);

function createDownloads(session, { directory, defaultFolder, update, onStart, youtube }) {
  const file = directory && path.join(directory, 'downloads.json');
  let stored;
  try { if (file) stored = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  let folder = typeof stored?.folder === 'string' && path.isAbsolute(stored.folder)
    ? stored.folder : defaultFolder;
  const entries = new Map();
  for (const entry of Array.isArray(stored?.entries) ? stored.entries.slice(0, 100) : []) {
    if (typeof entry?.id !== 'string' || typeof entry.name !== 'string' ||
        typeof entry.file !== 'string' || !path.isAbsolute(entry.file)) continue;
    entries.set(entry.id, { ...entry, state: videoFailures.has(entry.state) || driveFailures.has(entry.state) || ['completed', 'cancelled', 'folder-error'].includes(entry.state)
      ? entry.state : 'interrupted', terminal: true, canResume: false, url: webURL(entry.url) });
  }
  let updateTimer;
  let closed = false;
  const responses = new Map();
  const direct = new Map();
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
    } else if (!updateTimer) {
      updateTimer = setTimeout(() => {
        updateTimer = undefined;
        update();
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

  function choosePath(original, destination = folder) {
    const extension = path.extname(original);
    const stem = path.basename(original, extension);
    for (let suffix = 0; ; suffix++) {
      const name = suffix ? stem + ' (' + suffix + ')' + extension : original;
      const target = path.join(destination, name);
      if ([...entries.values()].some((entry) => !entry.terminal && entry.file === target)) continue;
      try {
        fs.lstatSync(target);
      } catch (error) {
        if (error.code === 'ENOENT') return target;
        throw error;
      }
    }
  }

  const items = new Map();

  function enhancement(item, contents, entry, explicit) {
    const response = latest(responses, contents?.id + ':' + entry.url);
    const size = item.getTotalBytes();
    if (!entry.url || !Number.isSafeInteger(size) || size < minimumSize || downloadsInParallel.size >= 2) return;
    if (response ? response.method !== 'GET' : !explicit) return;
    if (response?.ranges?.toLowerCase() === 'none' ||
        (response?.encoding && response.encoding.toLowerCase() !== 'identity')) return;
    const validator = strongValidator(item.getETag(), item.getLastModifiedTime(), response?.date);
    if (!validator) return;
    return { size, validator };
  }

  function publish(source, entry) {
    while (true) {
      try {
        try {
          fs.linkSync(source, entry.file);
        } catch (error) {
          if (!['EPERM', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK'].includes(error.code)) throw error;
          fs.copyFileSync(source, entry.file, fs.constants.COPYFILE_EXCL);
        }
        return;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        entry.file = choosePath(entry.name, path.dirname(entry.file));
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

  function registerParallel(entry, candidate, fallback) {
    const state = { paused: !fallback, running: null, controller: null };
    const file = path.join(stagePath(entry.file, entry.id), 'parallel');
    const transfer = createParallelDownload(session, {
      url: entry.url, file, ...candidate,
      onMode(count) {
        entry.connections = count;
        changed(true);
      },
      onProgress(received) {
        if (entry.terminal || closed) return;
        entry.received = received;
        changed();
      },
      onCheckpoint: directory && ((offsets, received) => {
        if (entry.terminal || closed) return;
        entry.resume = { size: candidate.size, validator: candidate.validator, offsets };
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
      state.running = transfer(controller).then(() => {
        if (closed || controller.signal.aborted || entry.terminal) return;
        publish(file, entry);
        entry.received = candidate.size;
        finish('completed');
        fallback?.cancel();
      }).catch((error) => {
        if (closed || entry.terminal || controller === state.cancelledAttempt) return;
        if (!(error instanceof ChangedDownload) && entry.resume) {
          pause();
          fallback?.cancel();
          persist();
        } else if (fallback && !fallback.done()) {
          downloadsInParallel.delete(entry.id);
          delete entry.connections;
          delete entry.resume;
          delete entry.checkpointBytes;
          fallback.start();
          persist();
        } else {
          finish('interrupted');
        }
      }).finally(() => {
        state.running = null;
        cleanWhenIdle();
        if (controller === state.cancelledAttempt && !state.paused) run();
      });
      changed(true);
    }

    function cancel() {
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
    const name = filename(item.getFilename());
    const drive = driveRequests.get(contents?.id);
    driveRequests.delete(contents?.id);
    const entry = {
      ...drive,
      id: drive?.id || randomUUID(), name, file: path.join(folder, name), url: webURL(item.getURL()),
      state: 'progressing', received: 0, total: 0, canResume: false, terminal: false, started: drive?.started || Date.now(),
    };
    const request = latest(direct, contents?.id + ':' + item.getURLChain()[0]);
    const explicit = !!request;
    if (request?.companion) entry.companion = request.companion;
    const candidate = enhancement(item, contents, entry, explicit);
    let stage;
    let nativeFile;
    try {
      fs.mkdirSync(folder, { recursive: true });
      entry.file = choosePath(name);
      entry.name = path.basename(entry.file);
      if (candidate) {
        const location = stagePath(entry.file, entry.id);
        try {
          fs.mkdirSync(location, { mode: 0o700 });
          stage = location;
          entry.staged = true;
          nativeFile = path.join(stage, 'native');
        } catch {}
      }
      item.setSavePath(nativeFile || entry.file);
    } catch {
      event.preventDefault();
      if (stage) clearStage(entry);
      delete entry.staged;
      entry.state = 'folder-error';
      entry.terminal = true;
      entries.set(entry.id, entry);
      persist();
      changed(true);
      onStart?.(contents, explicit);
      return;
    }

    entries.set(entry.id, entry);
    items.set(entry.id, item);
    let parallel;
    let nativeDone = false;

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
      entry.state = item.isPaused() && state === 'progressing' ? 'paused' : state;
      entry.received = item.getReceivedBytes();
      entry.total = item.getTotalBytes();
      entry.canResume = item.canResume();
    }

    item.on('updated', (_event, state) => {
      if (entry.terminal || parallel) return;
      read(state);
      changed();
    });
    item.once('done', (_event, state) => {
      nativeDone = true;
      items.delete(entry.id);
      if (closed && entry.resume) return;
      if (entry.terminal) {
        cleanWhenIdle();
        return;
      }
      if (parallel && ['interrupted', 'cancelled'].includes(state)) return;
      parallel?.controller?.abort();
      read(state);
      if (state === 'completed' && nativeFile) {
        try { publish(nativeFile, entry); } catch { state = 'folder-error'; }
      }
      finish(state);
      cleanWhenIdle();
    });

    if (stage) {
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
      });
      item.pause();
      downloadsInParallel.get(entry.id).resume();
    } else {
      read();
    }
    persist();
    changed(true);
    onStart?.(contents, explicit);
  }

  function startVideo(url, title) {
    const canonical = youtubeVideoURL(url);
    if (!canonical || closed || [...entries.values()].some((entry) =>
      !entry.terminal && entry.kind === 'youtube' && entry.url === canonical)) return;
    const name = filename(title || new URL(canonical).searchParams.get('v'));
    const entry = {
      id: randomUUID(), name, file: path.join(folder, name), url: canonical,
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
        entry.state = 'progressing';
        entry.received = Math.max(0, received);
        entry.total = Number.isFinite(total) ? Math.max(0, total) : 0;
        changed();
      });
      if (!child) throw new Error();
    } catch {
      if (stage) clearStage(entry);
      delete entry.staged;
      finish(stage ? 'video-error' : 'folder-error');
      return;
    }
    downloadsInParallel.set(entry.id, {
      cancel() {
        child.cancel();
        finish('cancelled');
      },
    });
    persist();
    changed(true);
    void child.completed.then((file) => {
      if (closed || entry.terminal) return;
      const real = fs.realpathSync(file);
      if (path.dirname(real) !== fs.realpathSync(stage) || !fs.statSync(real).isFile()) {
        throw new Error('video-error');
      }
      const size = fs.statSync(real).size;
      if (!size) throw new Error('video-error');
      entry.file = choosePath(filename(path.basename(real)), path.dirname(stage));
      entry.name = path.basename(entry.file);
      publish(real, entry);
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
    start(contents, url, options = {}) {
      track(direct, contents.id + ':' + url, options);
      contents.downloadURL(url);
    },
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
        changed(true);
        return true;
      }
      entries.set(id, entry);
      return false;
    },
    command(action, id) {
      const transfer = downloadsInParallel.get(id);
      if (transfer) {
        transfer[action]?.();
        return;
      }
      const item = items.get(id);
      if (!item) return;
      if (action === 'pause' && item.getState() === 'progressing' && !item.isPaused()) item.pause();
      if (action === 'resume' && item.canResume()) item.resume();
      if (action === 'cancel') item.cancel();
      const entry = entries.get(id);
      if (!entry.terminal) {
        entry.state = item.isPaused() ? 'paused' : item.getState();
        entry.canResume = item.canResume();
      }
      changed(true);
    },
    entry: (id) => entries.get(id),
    close() {
      closed = true;
      clearTimeout(updateTimer);
      driveRequests.clear();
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
