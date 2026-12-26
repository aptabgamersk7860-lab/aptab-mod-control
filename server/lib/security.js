'use strict';
const crypto = require('crypto');

const sha256 = value => crypto.createHash('sha256').update(String(value ?? '')).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(sha256(a), sha256(b));
const randomToken = () => crypto.randomBytes(32).toString('hex');

/** Fixed-window counter, kept in memory. */
function createLimiter(max, windowMs) {
  const hits = new Map();
  return {
    blocked(key) {
      const entry = hits.get(key);
      return !!entry && entry.until > Date.now() && entry.count >= max;
    },
    hit(key) {
      const now = Date.now();
      if (hits.size > 5000) for (const [k, v] of hits) if (v.until <= now) hits.delete(k);
      const entry = hits.get(key);
      if (!entry || entry.until <= now) hits.set(key, { count: 1, until: now + windowMs });
      else entry.count++;
    }
  };
}

function createSessions(ttlMs) {
  const sessions = new Map();
  return {
    create() {
      for (const [k, expires] of sessions) if (expires <= Date.now()) sessions.delete(k);
      const token = randomToken();
      const expires = Date.now() + ttlMs;
      sessions.set(sha256(token).toString('hex'), expires);
      return { token, expiresAt: new Date(expires).toISOString() };
    },
    valid(token) {
      return (sessions.get(sha256(token).toString('hex')) || 0) > Date.now();
    },
    remove(token) {
      sessions.delete(sha256(token).toString('hex'));
    }
  };
}

module.exports = { sha256, safeEqual, randomToken, createLimiter, createSessions };
