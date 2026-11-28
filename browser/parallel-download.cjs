const fs = require('node:fs/promises');
const { constants } = require('node:fs');

const minimumSize = 2 * 1024 * 1024;
const partCount = 4;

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

function createParallelDownload(session, { url, size, validator, file, offsets, onMode, onProgress, onCheckpoint }) {
  const parts = ranges(size).map((part, index) => ({ ...part, offset: offsets?.[index] ?? part.start }));
  let initialized = !!offsets;
  let verified = false;
  let lastCheckpoint = 0;
  let checkpointing;

  function checkpoint(handle, force = false) {
    if (!onCheckpoint) return;
    if (checkpointing) return force ? checkpointing.then(() => checkpoint(handle, true)) : undefined;
    if (!force && Date.now() - lastCheckpoint < 650) return;
    const saved = parts.map((part) => part.offset);
    const received = parts.reduce((total, part, index) => total + saved[index] - part.start, 0);
    if (!received) return;
    lastCheckpoint = Date.now();
    checkpointing = handle.datasync().then(() => onCheckpoint(saved, received))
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
    if (response.status !== 206 || !response.body ||
        response.headers.get('content-range') !== 'bytes ' + start + '-' + end + '/' + size ||
        response.headers.get(validator.header) !== validator.value ||
        (encoding && encoding.toLowerCase() !== 'identity')) {
      await response.body?.cancel().catch(() => {});
      if ([200, 206, 412, 416].includes(response.status)) throw new ChangedDownload('File changed');
      throw new Error('The server did not return the requested file segment');
    }
    return response.body;
  }

  async function writePart(part, handle, signal) {
    if (part.offset > part.end) return;
    const deadline = new AbortController();
    const combined = AbortSignal.any([signal, deadline.signal]);
    let timer;
    let reader;
    function restartTimer() {
      clearTimeout(timer);
      timer = setTimeout(() => deadline.abort(), 20_000);
    }
    try {
      restartTimer();
      const body = await range(part.offset, part.end, combined);
      reader = body.getReader();
      while (true) {
        restartTimer();
        const { done, value } = await reader.read();
        if (done) break;
        if (part.offset + value.byteLength > part.end + 1) throw new Error('Segment too large');
        let written = 0;
        while (written < value.byteLength) {
          const result = await handle.write(value, written, value.byteLength - written, part.offset);
          if (!result.bytesWritten) throw new Error('Could not write segment');
          part.offset += result.bytesWritten;
          written += result.bytesWritten;
        }
        onProgress(parts.reduce((total, entry) => total + entry.offset - entry.start, 0));
        void checkpoint(handle);
        signal.throwIfAborted();
      }
      if (part.offset !== part.end + 1) throw new Error('Incomplete segment');
    } finally {
      clearTimeout(timer);
      await reader?.cancel().catch(() => {});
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
    const handle = await fs.open(file, flags, 0o600);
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
      if ((await handle.stat()).size !== size) throw new Error('Unexpected final file size');
    } finally {
      await checkpoint(handle, true);
      await handle.close();
    }
  };
}

module.exports = { createParallelDownload, minimumSize, strongValidator, validCheckpoint, ChangedDownload };
