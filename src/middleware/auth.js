/**
 * BatsyAPI — Discord Presence API
 * Developer : Ghost
 * Team      : Veyron Labs
 * GitHub    : https://github.com/ItzGhost-xD/BatsyAPI
 * License   : MIT © 2024 Veyron Labs
 */

const crypto = require('crypto');
const config = require('../../config');

/**
 * Optional API key gate.
 * Set API_KEY_REQUIRED=true and API_KEYS=key1,key2 in .env to enable.
 * Clients send:  Authorization: Bearer <key>  or  x-api-key: <key>
 */
function safeEquals(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  // Buffers must be equal length for timingSafeEqual — pad instead of
  // early-returning on length mismatch, so comparison time doesn't leak
  // how close a guess got.
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, Buffer.alloc(bufA.length)); // burn constant time
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function apiKeyAuth(req, res, next) {
  if (!config.auth.required) return next();

  const header = req.headers['authorization'] || '';
  const keyHeader = req.headers['x-api-key'] || '';
  const key = header.startsWith('Bearer ') ? header.slice(7) : keyHeader;

  // .includes() on an array of strings isn't constant-time — a
  // determined attacker measuring response latency across many
  // requests could in theory narrow down valid keys character by
  // character. Compare against every configured key with
  // crypto.timingSafeEqual instead.
  const isValid = !!key && config.auth.keys.some((validKey) => safeEquals(key, validKey));

  if (!isValid) {
    return res.status(401).json({
      error: 'Unauthorized',
      message: 'Valid API key required. Pass via Authorization: Bearer <key> or x-api-key header.',
    });
  }

  next();
}

module.exports = { apiKeyAuth };
