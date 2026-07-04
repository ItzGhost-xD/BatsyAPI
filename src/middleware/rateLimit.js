/**
 * BatsyAPI — Discord Presence API
 * Developer : Ghost
 * Team      : Veyron Labs
 * GitHub    : https://github.com/ItzGhost-xD/BatsyAPI
 * License   : MIT © 2024 Veyron Labs
 */

const rateLimit = require('express-rate-limit');
const { RedisStore } = require('rate-limit-redis');
const config = require('../../config');
const redisService = require('../services/redis');
const logger = require('../utils/logger');

/**
 * The previous version used express-rate-limit's default in-memory
 * store. That store is local to a single Node process — under PM2
 * cluster mode (multiple workers on one machine) or SHARD_COUNT > 1
 * (multiple machines), each process/shard kept its own independent
 * counter, so the real effective limit was (configured max) × (number
 * of workers/shards), not the configured max. A client could get far
 * more than RATE_LIMIT_MAX requests/minute just by landing on
 * different workers. Backing the store with Redis (already a hard
 * dependency of this project) fixes that — one shared counter, correct
 * limits regardless of how many instances are running.
 *
 * Falls back to the in-memory store automatically if Redis isn't
 * connected yet (e.g. very first requests during boot), so the server
 * never hard-fails just because rate limiting couldn't reach Redis.
 *
 * This relies on src/index.js's boot order (Redis connects, THEN
 * createApp() is called, which is what pulls this file in) — if you
 * ever refactor so app.js/rateLimit.js loads before redis.connect()
 * resolves, this will silently fall back to per-process in-memory
 * limiting instead of the shared Redis store.
 */
function redisStoreOrUndefined() {
  const client = redisService.getClient();
  if (!client) return undefined;
  return new RedisStore({
    sendCommand: (...args) => client.sendCommand(args),
    prefix: 'rl:',
  });
}

// req.ip already respects Express's `trust proxy` setting (configured
// in app.js) — it only reads X-Forwarded-For if the request came
// through a proxy hop you explicitly told Express to trust, and takes
// the correct hop rather than blindly trusting whatever the client
// sent. Reading the header directly (the previous implementation) let
// any client set its own X-Forwarded-For and pick its own rate-limit
// bucket — a straightforward bypass if the origin server is ever
// reachable directly instead of only through Cloudflare/Nginx.
const keyGenerator = (req) => req.ip;

const apiLimiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  max: config.rateLimit.max,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many requests',
    retryAfter: Math.ceil(config.rateLimit.windowMs / 1000),
  },
  keyGenerator,
  store: redisStoreOrUndefined(),
});

// Tighter limit for expensive endpoints (analytics, bulk lookups)
const heavyLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Rate limit exceeded on heavy endpoint', retryAfter: 60 },
  keyGenerator,
  store: redisStoreOrUndefined(),
});

module.exports = { apiLimiter, heavyLimiter };
