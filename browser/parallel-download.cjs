const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');

const minimumSize = 2 * 1024 * 1024;
const partCount = 4;
const networkTimeout = 60_000;
const checkpointInterval = 15_000;
const writeSize = 512 * 1024;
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
}) {
  const parts = ranges(size).map((part, index) => ({ ...part, offset: offsets?.[index] ?? part.start }));
  let initialized = !!offsets;
  let verified = false;
  let lastCheckpoint = -Infinity;
  let savedBytes = parts.reduce((total, part) => total + part.offset - part.start, 0);
  let checkpointing;

  function checkpoint(handle, force = false) {
    if (!onCheckpoint) return;
    if (checkpointing) return force ? checkpointing.then(() => checkpoint(handle, true)) : undefined;
    if (!force && Date.now() - lastCheckpoint < checkpointInterval) return;
    const saved = parts.map((part) => part.offset);
    const received = parts.reduce((total, part, index) => total + saved[index] - part.start, 0);
    if (received === savedBytes || !received) return;
    lastCheckpoint = Date.now();
    checkpointing = handle.datasync().then(() => {
      onCheckpoint(saved, received);
      savedBytes = received;
    })
      .catch(() => {}).finally(() => { checkpointing = undefined; });
    return checkpointing;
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
      await response.body?.cancel().catch(() => {});
      if ([200, 206, 412, 416].includes(response.status)) throw new ChangedDownload('File changed');
      if (unavailableStatus(response.status)) {
        throw new UnavailableDownload('The file link is no longer available');
      }
      const error = new Error('The server did not return the requested file segment');
      const retryAfter = response.headers.get('retry-after');
      if (retryAfter && (response.status === 429 || response.status === 503)) {
        error.retryAfter = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
      }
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

    async function network(operation) {
      timer = setTimeout(() => deadline.abort(), networkTimeout);
      try {
        return await operation();
      } finally {
        clearTimeout(timer);
      }
    }

    async function flush() {
      const data = pending.length === 1 ? pending[0] : Buffer.concat(pending, bytes);
      pending = [];
      bytes = 0;
      nextFlush = performance.now() + 750;
      let written = 0;
      try {
        while (written < data.byteLength) {
          const { bytesWritten } = await handle.write(data, written, data.byteLength - written, part.offset);
          if (!bytesWritten) throw new Error('Could not write segment');
          part.offset += bytesWritten;
          written += bytesWritten;
        }
      } catch (error) {
        throw new DownloadStorageError('Could not write segment', { cause: error });
      }
      onProgress(parts.reduce((total, entry) => total + entry.offset - entry.start, 0));
      void checkpoint(handle);
    }

    try {
      const body = await network(() => range(part.offset, part.end, combined));
      reader = body.getReader();
      signal.throwIfAborted();
      if (onSegmentsReady && !part.accepted) {
        part.accepted = true;
        if (parts.every((segment) => segment.accepted)) onSegmentsReady();
      }
      while (true) {
        const { done, value } = await network(() => reader.read());
        if (done) break;
        if (part.offset + bytes + value.byteLength > part.end + 1) {
          throw new ChangedDownload('Segment is larger than the requested byte range');
        }
        pending.push(value);
        bytes += value.byteLength;
        if (bytes >= writeSize || performance.now() >= nextFlush) await flush();
        signal.throwIfAborted();
      }
      if (bytes) await flush();
      if (part.offset !== part.end + 1) throw new Error('Incomplete segment');
    } catch (error) {
      if (bytes && !signal.aborted && !(error instanceof ChangedDownload)) await flush();
      throw error;
    } finally {
      await reader?.cancel().catch(() => {});
    }
  }

  async function writePart(part, handle, signal) {
    let failures = 0;
    let lastProgress = part.offset;
    while (part.offset <= part.end) {
      try {
        await readPart(part, handle, signal);
        return;
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof ChangedDownload || error instanceof UnavailableDownload ||
            error instanceof DownloadStorageError) throw error;
        if (part.offset - lastProgress >= 2 * writeSize) {
          failures = 0;
          lastProgress = part.offset;
        }
        if (part.offset > part.end) return;
        if (failures >= attemptsWithoutProgress || error.retryAfter > maxBackoff) throw error;
        const backoff = Math.max(1000 * 2 ** failures, error.retryAfter || 0);
        failures += 1;
        onRetry?.(1);
        try {
          await delay(backoff, undefined, { signal });
        } finally {
          onRetry?.(-1);
        }
      }
    }
  }

  return async function transfer(controller) {
    const { signal } = controller;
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
    initialized = true;
    try {
      let failure;
      await Promise.all(parts.map(async (part) => {
        try {
          await writePart(part, handle, signal);
        } catch (error) {
          failure ??= error;
          controller.abort();
        }
      }));
      if (failure) throw failure;
      signal.throwIfAborted();
      if ((await handle.stat()).size !== size) throw new DownloadStorageError('Unexpected final file size');
    } finally {
      await checkpoint(handle, true);
      await handle.close().catch((error) => {
        throw new DownloadStorageError('Could not save staged file', { cause: error });
      });
    }
  };
}

module.exports = { createParallelDownload, minimumSize, strongValidator, validCheckpoint, ChangedDownload,
  UnavailableDownload, DownloadStorageError, unavailableStatus };
