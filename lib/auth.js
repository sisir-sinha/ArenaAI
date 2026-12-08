/**
 * Authentication primitives for Arena AI.
 *
 * - Password verification with scrypt (server) or PBKDF2 (browser-compatible
 *   hashes minted by scripts/hash-password.mjs).
 * - Constant-time comparison to avoid timing leaks.
 * - Signed, expiring session tokens (HMAC-SHA256) carried in an HttpOnly cookie.
 * - Per-IP throttling with exponential lockout on repeated failures.
 */

import crypto from 'node:crypto';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };
const PBKDF2 = { iterations: 600_000, digest: 'sha256', keylen: 32 };

/* ------------------------------------------------------------------ */
/* Password hashing                                                    */
/* ------------------------------------------------------------------ */

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const dk = crypto.scryptSync(password, salt, SCRYPT.keylen, {
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p,
  });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${dk.toString('base64')}`;
}

function safeEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) {
    // Still burn a comparison so length isn't a timing oracle.
    crypto.timingSafeEqual(ba, ba);
    return false;
  }
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Verify a password against a stored hash.
 * Supported: scrypt$N$r$p$salt$hash (server) and pbkdf2$sha256$iter$salt$hash.
 * Returns false (never throws) for malformed input.
 */
export function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  if (!password || password.length > 512) return false;

  const parts = stored.trim().split('$');
  try {
    if (parts[0] === 'scrypt' && parts.length === 6) {
      const [, N, r, p, saltB64, hashB64] = parts;
      const salt = Buffer.from(saltB64, 'base64');
      const expected = Buffer.from(hashB64, 'base64');
      const dk = crypto.scryptSync(password, salt, expected.length, {
        N: Number(N),
        r: Number(r),
        p: Number(p),
      });
      return safeEqual(dk, expected);
    }

    if (parts[0] === 'pbkdf2' && parts.length === 5) {
      const [, digest, iterations, saltB64, hashB64] = parts;
      const salt = Buffer.from(saltB64, 'base64');
      const expected = Buffer.from(hashB64, 'base64');
      const dk = crypto.pbkdf2Sync(password, salt, Number(iterations), expected.length, digest);
      return safeEqual(dk, expected);
    }
  } catch {
    return false;
  }
  return false;
}

export function isSupportedHash(stored) {
  return typeof stored === 'string' && /^(scrypt|pbkdf2)\$/.test(stored);
}

/* ------------------------------------------------------------------ */
/* Sessions                                                            */
/* ------------------------------------------------------------------ */

const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours

export function makeSessionSecret() {
  return crypto.randomBytes(32).toString('base64');
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');

function sign(secret, payload) {
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}

/** Issue a signed token: `<exp>.<nonce>.<hmac>` */
export function issueSession(secret, ttlMs = SESSION_TTL_MS) {
  const exp = Date.now() + ttlMs;
  const nonce = crypto.randomBytes(12).toString('base64url');
  const payload = `${exp}.${nonce}`;
  return { token: `${payload}.${sign(secret, payload)}`, expiresAt: exp, ttlMs };
}

/** Validate a token; returns `{ ok, exp }`. Never throws. */
export function verifySession(token, secret) {
  if (typeof token !== 'string' || token.length > 512) return { ok: false };
  const idx = token.lastIndexOf('.');
  if (idx < 1) return { ok: false };
  const payload = token.slice(0, idx);
  const provided = token.slice(idx + 1);
  const expected = sign(secret, payload);
  if (!safeEqual(provided, expected)) return { ok: false };
  const exp = Number(payload.split('.')[0]);
  if (!Number.isFinite(exp) || exp < Date.now()) return { ok: false, exp };
  return { ok: true, exp };
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) {
      try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
    }
  }
  return out;
}

export function sessionCookie({ token, ttlMs }, { secure = false } = {}) {
  const bits = [
    `arena_sid=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.floor(ttlMs / 1000)}`,
  ];
  if (secure) bits.push('Secure');
  return bits.join('; ');
}

export const clearedCookie = (secure = false) =>
  `arena_sid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;

/* ------------------------------------------------------------------ */
/* Throttling                                                          */
/* ------------------------------------------------------------------ */

/**
 * Counts failures per key and locks out with exponential backoff:
 * attempts 1-4 are free, then 30s, 60s, 120s … capped at 15 minutes.
 * Successful logins clear the counter.
 */
export class Throttle {
  constructor({ free = 4, base = 30_000, max = 15 * 60_000 } = {}) {
    this.free = free;
    this.base = base;
    this.max = max;
    this.map = new Map();
  }

  #entry(key) {
    let e = this.map.get(key);
    if (!e) {
      e = { failures: 0, lockedUntil: 0, last: 0 };
      this.map.set(key, e);
    }
    return e;
  }

  /** @returns {{ locked: boolean, retryAfterMs: number, remaining: number }} */
  check(key) {
    const e = this.#entry(key);
    const now = Date.now();
    if (e.lockedUntil > now) {
      return { locked: true, retryAfterMs: e.lockedUntil - now, remaining: 0 };
    }
    return { locked: false, retryAfterMs: 0, remaining: Math.max(0, this.free - e.failures) };
  }

  fail(key) {
    const e = this.#entry(key);
    e.failures += 1;
    e.last = Date.now();
    if (e.failures > this.free) {
      const step = e.failures - this.free - 1;
      const wait = Math.min(this.max, this.base * 2 ** step);
      e.lockedUntil = e.last + wait;
      return { locked: true, retryAfterMs: wait };
    }
    return { locked: false, retryAfterMs: 0, remaining: this.free - e.failures };
  }

  succeed(key) {
    this.map.delete(key);
  }

  /** Drop stale entries so memory can't grow unbounded. */
  sweep(maxAge = 60 * 60_000) {
    const cutoff = Date.now() - maxAge;
    for (const [k, e] of this.map) {
      if (e.lockedUntil < cutoff && e.last < cutoff) this.map.delete(k);
    }
  }
}

export { PBKDF2, SCRYPT };
