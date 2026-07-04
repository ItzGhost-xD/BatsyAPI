/**
 * BatsyAPI — Discord Presence API
 * Developer : Ghost
 * Team      : Veyron Labs
 * GitHub    : https://github.com/ItzGhost-xD/BatsyAPI
 * License   : MIT © 2024 Veyron Labs
 */

/**
 * Auto-deploy webhook — POST /deploy
 *
 * GitHub sends a webhook here on every push to main.
 * We verify the signature, then run git pull + npm install + pm2 restart.
 *
 * Setup:
 *   1. Set DEPLOY_SECRET in your .env (any random string, NOT the
 *      placeholder "generate_with_node_crypto" — actually generate one:
 *      node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
 *   2. Add GitHub webhook:
 *      URL: https://<your-domain>/deploy
 *      Secret: same value as DEPLOY_SECRET
 *      Events: Just the push event
 *
 * NOTE: You have two working deploy mechanisms in this repo — this
 * webhook AND .github/workflows/deploy.yml (SSH-based, triggered by
 * GitHub Actions). Running both is redundant and doubles your attack
 * surface for no benefit. Pick one:
 *   - The GitHub Actions workflow is generally the safer choice — it
 *     doesn't require a public endpoint on your server at all, and auth
 *     is handled by GitHub's encrypted Secrets + your own SSH key.
 *   - This webhook is simpler to set up (no SSH key management) but
 *     means anyone who guesses/leaks DEPLOY_SECRET, or who reaches this
 *     endpoint while it's misconfigured, can trigger a deploy.
 * If you keep this webhook, also restrict it at the Cloudflare/Nginx
 * layer to GitHub's published webhook IP ranges
 * (https://api.github.com/meta, "hooks" key) as a second layer of
 * defense on top of the HMAC check.
 */

const router  = require('express').Router();
const crypto  = require('crypto');
const { exec } = require('child_process');
const rateLimit = require('express-rate-limit');
const logger  = require('../utils/logger');

// This route is mounted before express.json()/apiLimiter in app.js (it
// needs the raw body for HMAC verification), so it doesn't inherit the
// global rate limiter. Give it its own — a webhook endpoint that shells
// out to git/npm/pm2 is exactly the kind of thing you don't want
// receiving unlimited requests, signature-valid or not.
const deployLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many deploy webhook requests' },
});
router.use(deployLimiter);

const DEPLOY_SECRET = process.env.DEPLOY_SECRET || '';
const DEPLOY_BRANCH = process.env.DEPLOY_BRANCH || 'main';

// Verify GitHub's HMAC-SHA256 signature
function verifySignature(rawBody, signature) {
  if (!DEPLOY_SECRET) return false;
  const expected = 'sha256=' + crypto
    .createHmac('sha256', DEPLOY_SECRET)
    .update(rawBody)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch {
    return false;
  }
}

router.post('/', express_raw_handler, async (req, res) => {
  const sig    = req.headers['x-hub-signature-256'] || '';
  const event  = req.headers['x-github-event']      || '';
  const rawBody = req.rawBody;

  // Fail CLOSED: if no DEPLOY_SECRET is configured, refuse every request
  // rather than skipping verification. The previous check
  // (`if (DEPLOY_SECRET && !verifySignature(...))`) silently let every
  // request through unauthenticated whenever DEPLOY_SECRET was unset —
  // exactly the state a fresh deploy would be in if someone forgot to
  // set it. That meant anyone who found this endpoint could trigger a
  // git pull + npm install + service restart on your server.
  if (!DEPLOY_SECRET) {
    logger.error('Deploy webhook: DEPLOY_SECRET is not set — refusing all requests');
    return res.status(503).json({ error: 'Deploy webhook not configured' });
  }
  if (!verifySignature(rawBody, sig)) {
    logger.warn('Deploy webhook: invalid signature');
    return res.status(401).json({ error: 'Invalid signature' });
  }

  // Parse the body ourselves — this route intentionally sits before
  // express.json() (see app.js) so we can verify the HMAC against the
  // exact raw bytes GitHub sent. req.body is NOT populated here.
  let payload;
  try {
    payload = JSON.parse(rawBody || '{}');
  } catch {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }

  // Only handle push events
  if (event !== 'push') {
    return res.json({ ok: true, message: `Ignored event: ${event}` });
  }

  // Only deploy pushes to the configured branch
  const ref    = payload.ref || '';
  const branch = ref.replace('refs/heads/', '');
  if (branch !== DEPLOY_BRANCH) {
    return res.json({ ok: true, message: `Ignored branch: ${branch}` });
  }

  const pusher  = payload.pusher?.name || 'unknown';
  const commits = payload.commits?.length || 0;
  logger.info(`Deploy triggered by ${pusher} (${commits} commit(s) on ${branch})`);

  // Respond immediately so GitHub doesn't time out
  res.json({ ok: true, message: 'Deploy started', branch, pusher });

  // Run deploy script asynchronously
  const cmd = `cd ${process.cwd()} && git pull origin ${DEPLOY_BRANCH} && npm install --omit=dev && pm2 restart batsy-api --update-env`;

  exec(cmd, { timeout: 120_000 }, (err, stdout, stderr) => {
    if (err) {
      logger.error('Deploy failed', { err: err.message, stderr });
    } else {
      logger.info('Deploy complete', { stdout: stdout.slice(-500) });
    }
  });
});

// Raw body capture middleware (needed for HMAC verification)
function express_raw_handler(req, res, next) {
  let raw = '';
  req.on('data', chunk => raw += chunk);
  req.on('end', () => { req.rawBody = raw; next(); });
}

module.exports = router;
