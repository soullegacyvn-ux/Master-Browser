const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');

const minimumSize = 2 * 1024 * 1024;
const partCount = 4;
const initialIdleTimeout = 10_000;
const maximumIdleTimeout = 60_000;
const checkpointInterval = 15_000;
const writeSize = 512 * 1024;
const maxWriteBuffers = 128;
const retryProgressBytes = 64 * 1024;
const attemptsWithoutProgress = 5;
const maxBackoff = 60_000;

function strongValidator(etag, modified, date) {
  if (/^"[^"]*"$/.test(etag || '')) return { header: 'etag', value: etag };
  const resourceTime = Date.parse(modified);
  const responseTime = Date.parse(date);
  if (resourceTime + 60_000 <= responseTime) {
    return { header: 'last-modified', value: modified };
  }
  return null;
}

function ranges(size) {
  return Array.from({ length: partCount }, (_, index) => {
    const start = Math.floor(size * (index / partCount));
    const end = Math.floor(size * ((index + 1) / partCount)) - 1;
    return { start, end };
  });
}

function validCheckpoint(size, offsets) {
  return Number.isSafeInteger(size) && size >= minimumSize && Array.isArray(offsets) &&
    offsets.length === partCount && ranges(size).every(({ start, end }, index) =>
      Number.isSafeInteger(offsets[index]) && offsets[index] >= start && offsets[index] <= end + 1);
}

class ChangedDownload extends Error {}
class UnavailableDownload extends Error {}
class DownloadStorageError extends Error {}

function unavailableStatus(status) {
  return [400, 401, 403, 404, 405, 410].includes(status);
}

function createParallelDownload(session, {
  url, size, validator, file, offsets, onMode, onProgress, onRetry, onCheckpoint, onSegmentsReady,
  onRetryAfter, checkFile,
}) {
  const parts = ranges(size).map((part, index) => ({ ...part, offset: offsets?.[index] ?? part.start }));
  let initialized = !!offsets;
  let verified = false;
  let lastCheckpoint = -Infinity;
  let savedBytes = parts.reduce((total, part) => total + part.offset - part.start, 0);
  let checkpointing;
  let storageFailure;
  let retryAt = 0;
  let identity;

  async function stagedInfo(handle) {
    try {
      return await handle.stat({ bigint: true });
    } catch (error) {
      throw new DownloadStorageError('Could not check staged file', { cause: error });
    }
  }

  function checkpoint(handle, force = false) {
    if (checkpointing) return force ? checkpointing.then(() => checkpoint(handle, true)) : undefined;
    if (storageFailure || (!force && (!onCheckpoint || performance.now() - lastCheckpoint < checkpointInterval))) return;
    const saved = parts.map((part) => part.offset);
    const received = parts.reduce((total, part, index) => total + saved[index] - part.start, 0);
    if (received === savedBytes || !received) return;
    lastCheckpoint = performance.now();
    checkpointing = handle.datasync().then(() => {
      onCheckpoint?.(saved, received);
      savedBytes = received;
    }).catch((error) => {
      storageFailure = new DownloadStorageError('Could not save staged file', { cause: error });
    }).finally(() => { checkpointing = undefined; });
    return checkpointing;
  }

  // A new controller after suspend or reconnect must still respect the server's deadline.
  async function waitForRetry(signal, backoff = 0) {
    const retry = Date.now() + backoff;
    const remaining = () => Math.max(retry, retryAt) - Date.now();
    if (remaining() <= 0) return;
    onRetry?.(1);
    try {
      let wait;
      while ((wait = remaining()) > 0) {
        if (wait > maxBackoff) {
          throw Object.assign(new Error('Server requested a later retry'), { retryAfter: wait });
        }
        await delay(wait, undefined, { signal });
      }
    } finally {
      onRetry?.(-1);
    }
  }

  async function range(start, end, signal) {
    const response = await session.fetch(url, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal,
      headers: {
        Range: 'bytes=' + start + '-' + end,
        'If-Range': validator.value,
        'Accept-Encoding': 'identity',
      },
    });
    const encoding = response.headers.get('content-encoding');
    const length = response.headers.get('content-length');
    if (response.status !== 206 || !response.body ||
        response.headers.get('content-range') !== 'bytes ' + start + '-' + end + '/' + size ||
        response.headers.get(validator.header) !== validator.value ||
        (length != null && length !== String(end - start + 1)) ||
        (encoding && encoding.toLowerCase() !== 'identity')) {
      if (response.status === 429 || response.status === 503) {
        const header = response.headers.get('retry-after');
        const at = /^\d+$/.test(header) ? Date.now() + Number(header) * 1000 : Date.parse(header);
        if (Number.isSafeInteger(at) && at > Math.max(retryAt, Date.now())) {
          retryAt = at;
          onRetryAfter?.(at);
        }
      }
      await response.body?.cancel().catch(() => {});
      if ([200, 206, 412, 416].includes(response.status)) throw new ChangedDownload('File changed');
      if (unavailableStatus(response.status)) {
        throw new UnavailableDownload('The file link is no longer available');
      }
      const error = new Error('The server did not return the requested file segment');
      if (retryAt > Date.now()) error.retryAfter = retryAt - Date.now();
      throw error;
    }
    return response.body;
  }

  async function readPart(part, handle, signal) {
    const deadline = new AbortController();
    const combined = AbortSignal.any([signal, deadline.signal]);
    let timer;
    let reader;
    let pending = [];
    let bytes = 0;
    let nextFlush = performance.now() + 750;

    function armTimeout() {
      if (timer) timer.refresh();
      else timer = setTimeout(() => deadline.abort(), part.idleTimeout);
    }

    async function flush() {
      // Batch the stream's original buffers without copying every block.
      clearTimeout(timer);
      timer = undefined;
      const buffers = pending;
      pending = [];
      bytes = 0;
      nextFlush = performance.now() + 750;
      if (storageFailure) throw storageFailure;
      try {
        let first = 0;
        while (first < buffers.length) {
          const { bytesWritten } = buffers.length - first === 1
            ? await handle.write(buffers[first], 0, buffers[first].byteLength, part.offset)
            : await handle.writev(first ? buffers.slice(first) : buffers, part.offset);
          if (!bytesWritten) throw new Error('Could not write segment');
          part.offset += bytesWritten;
          let used = bytesWritten;
          while (first < buffers.length && used >= buffers[first].byteLength) {
            used -= buffers[first++].byteLength;
          }
          if (used) buffers[first] = buffers[first].subarray(used);
        }
      } catch (error) {
        storageFailure = new DownloadStorageError('Could not write segment', { cause: error });
        throw storageFailure;
      }
      if (!signal.aborted) onProgress(parts.reduce((total, entry) => total + entry.offset - entry.start, 0));
      void checkpoint(handle);
    }

    try {
      armTimeout();
      const body = await range(part.offset, part.end, combined);
      reader = body.getReader();
      signal.throwIfAborted();
      if (onSegmentsReady && !part.accepted) {
        part.accepted = true;
        if (parts.every((segment) => segment.accepted)) onSegmentsReady();
      }
      while (true) {
        armTimeout();
        const { done, value } = await reader.read();
        if (done) break;
        if (!value.byteLength) continue;
        if (part.offset + bytes + value.byteLength > part.end + 1) {
          throw new ChangedDownload('Segment is larger than the requested byte range');
        }
        pending.push(value);
        bytes += value.byteLength;
        if (bytes >= writeSize || pending.length >= maxWriteBuffers || performance.now() >= nextFlush) await flush();
        signal.throwIfAborted();
      }
      if (bytes) await flush();
      if (part.offset !== part.end + 1) throw new Error('Incomplete segment');
    } catch (error) {
      // A pause or network change can land before a full write batch arrives.
      if (bytes && !(error instanceof ChangedDownload)) await flush();
      // Recover a silent socket promptly, then allow longer gaps for slow
      // servers. Other ranges retain their own inactivity timers.
      if (deadline.signal.aborted) part.idleTimeout = Math.min(part.idleTimeout * 2, maximumIdleTimeout);
      throw error;
    } finally {
      clearTimeout(timer);
      await reader?.cancel().catch(() => {});
    }
  }

  async function writePart(part, handle, signal) {
    let failures = 0;
    let lastProgress = part.offset;
    part.idleTimeout = initialIdleTimeout;
    while (part.offset <= part.end) {
      try {
        await readPart(part, handle, signal);
        return;
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof ChangedDownload || error instanceof UnavailableDownload ||
            error instanceof DownloadStorageError) throw error;
        if (part.offset - lastProgress >= retryProgressBytes) {
          failures = 0;
          lastProgress = part.offset;
        }
        if (part.offset > part.end) return;
        if (failures >= attemptsWithoutProgress || error.retryAfter > maxBackoff) throw error;
        const backoff = 500 * 2 ** failures;
        failures += 1;
        await waitForRetry(signal, backoff);
      }
    }
  }

  return async function transfer(controller) {
    const { signal } = controller;
    signal.throwIfAborted();
    if (storageFailure) throw storageFailure;
    if (offsets && !validCheckpoint(size, offsets)) throw new DownloadStorageError('Invalid staged offsets');
    if (retryAt > Date.now()) await waitForRetry(signal);
    if (!verified) {
      const probe = await range(0, 0, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
      await probe.cancel().catch(() => {});
      signal.throwIfAborted();
      verified = true;
      onMode(partCount);
    }

    const flags = constants.O_RDWR | constants.O_NOFOLLOW |
      (initialized ? 0 : constants.O_CREAT | constants.O_EXCL);
    const handle = await fs.open(file, flags, 0o600).catch((error) => {
      throw new DownloadStorageError('Could not open staged file', { cause: error });
    });
    try {
      const info = await stagedInfo(handle);
      if (!info.isFile() || info.size > size || (checkFile && !checkFile(info)) ||
          (identity && (info.dev !== identity.dev || info.ino !== identity.ino || info.birthtimeNs !== identity.birthtimeNs ||
            info.size !== identity.size || info.mtimeNs !== identity.mtimeNs)) ||
          parts.some(part => part.offset > part.start && part.offset > info.size)) {
        throw new DownloadStorageError('Staged file changed');
      }
      identity = info;
      initialized = true;
      signal.throwIfAborted();
      let failure;
      await Promise.all(parts.map(async (part) => {
        try {
          await writePart(part, handle, signal);
        } catch (error) {
          failure ??= error;
          controller.abort();
        }
      }));
      // Snapshot after all writers have drained, including a pause or outage.
      // In-place edits preserve the inode and may also preserve the file size.
      identity = await stagedInfo(handle);
      if (failure) throw failure;
      signal.throwIfAborted();
      if (identity.size !== BigInt(size)) throw new DownloadStorageError('Unexpected final file size');
    } finally {
      if (onCheckpoint || !signal.aborted) await checkpoint(handle, true);
      await handle.close().catch((error) => {
        throw new DownloadStorageError('Could not save staged file', { cause: error });
      });
      if (storageFailure) throw storageFailure;
    }
  };
}

module.exports = { createParallelDownload, minimumSize, strongValidator, validCheckpoint, ChangedDownload,
  UnavailableDownload, DownloadStorageError, unavailableStatus };
