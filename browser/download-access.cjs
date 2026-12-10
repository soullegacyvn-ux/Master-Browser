const fs = require('node:fs');
const path = require('node:path');
const { createPublicKey, verify } = require('node:crypto');

// The same Ed25519 verification key that Master Keyboard ships in assets/commerce.json.
const storeKey = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEApaB6CX1bUkz5ufOP571Gu9KQcqwUYptvpMxXBhHkN5Q=
-----END PUBLIC KEY-----`;
const maxBodySize = 2_000_000;
const maxEnvelopeSize = 6_000_000;
const day = 86_400_000;
const clockTolerance = 60_000;

function fileStamp(info, uid, limit) {
  if (!info.isFile() || info.uid !== uid || (info.mode & 0o077n) || info.size <= 0 || info.size > limit) return null;
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
}

function readJSON(file, info, uid, limit) {
  const stamp = fileStamp(info, uid, limit);
  if (!stamp) return null;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    if (stamp !== fileStamp(fs.fstatSync(fd, { bigint: true }), uid, limit)) return null;
    const data = Buffer.alloc(Number(info.size));
    let offset = 0;
    while (offset < data.length) {
      const count = fs.readSync(fd, data, offset, data.length - offset, null);
      if (!count) return null;
      offset += count;
    }
    if (stamp !== fileStamp(fs.fstatSync(fd, { bigint: true }), uid, limit)) return null;
    return JSON.parse(data.toString('utf8'));
  } finally {
    fs.closeSync(fd);
  }
}

function readSignedBody(envelope, key, device) {
  if (typeof envelope?.body !== 'string' || typeof envelope.signature !== 'string' ||
      envelope.body.length > Math.ceil(maxBodySize / 3) * 4 || envelope.signature.length !== 88) return null;
  const body = Buffer.from(envelope.body, 'base64');
  const signature = Buffer.from(envelope.signature, 'base64');
  if (!body.length || body.length > maxBodySize || signature.length !== 64 ||
      body.toString('base64') !== envelope.body || signature.toString('base64') !== envelope.signature ||
      !verify(null, body, key, signature)) return null;
  const data = JSON.parse(body.toString('utf8'));
  return data?.device === device ? data : null;
}

function createDownloadAccess(directory, publicKey = storeKey) {
  const key = createPublicKey(publicKey);
  const uid = BigInt(process.getuid?.() ?? -1);
  const cache = new Map();

  function read(name, limit, device) {
    const file = path.join(directory, name);
    try {
      const info = fs.lstatSync(file, { bigint: true });
      const stamp = fileStamp(info, uid, limit);
      if (!stamp) {
        cache.delete(name);
        return null;
      }
      const remembered = cache.get(name);
      if (remembered?.stamp === stamp && remembered.device === device) return remembered.value;
      const raw = readJSON(file, info, uid, limit);
      const value = device ? readSignedBody(raw, key, device) : raw;
      // Bound a verified trial using both the signed wall clock and elapsed time.
      if (value?.collection === 'masterkeyboard-trial' && Number.isSafeInteger(value.expires_at)) {
        value.deadline = performance.now() + Math.min(day, value.expires_at * 1000 - Date.now());
      }
      cache.set(name, { stamp, device, value });
      return value;
    } catch {
      cache.delete(name);
      return null;
    }
  }

  return function readPremiumAccess() {
    const device = read('installation.json', 512)?.device;
    if (typeof device !== 'string' || !/^[a-f0-9]{32}$/.test(device)) return null;
    const paid = read('premium-entitlement.json', maxEnvelopeSize, device);
    if (paid?.collection === 'masterkeyboard-pro' && paid.kind !== 'trial' &&
        typeof paid.license === 'string' && paid.license.length > 0 && paid.license.length <= 256) return 'paid';
    const trial = read('premium-trial.json', maxEnvelopeSize, device);
    const now = Date.now();
    const validTrial = trial?.collection === 'masterkeyboard-trial' && trial.kind === 'trial' && !Object.hasOwn(trial, 'license') &&
      /^[a-f0-9]{64}$/.test(trial.bundle_sha256) && Number.isSafeInteger(trial.issued_at) &&
      Number.isSafeInteger(trial.expires_at) && trial.issued_at > 0 &&
      (trial.expires_at - trial.issued_at) * 1000 === day && trial.issued_at * 1000 <= now + clockTolerance &&
      trial.expires_at * 1000 > now && trial.deadline > performance.now();
    return validTrial ? 'trial' : null;
  };
}

module.exports = { createDownloadAccess };
