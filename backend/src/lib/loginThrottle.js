import { isIP } from 'node:net';

export function createLoginThrottle({
  windowMs = 15 * 60 * 1000,
  maxAttempts = 10,
  maxEntries = 10000,
  now = Date.now,
} = {}) {
  if (!Number.isSafeInteger(windowMs) || windowMs < 1 || !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 ||
      !Number.isSafeInteger(maxEntries) || maxEntries < 1) throw new Error('Invalid login throttle configuration.');
  const attempts = new Map();

  return function loginThrottle(req, res, next) {
    const address = isIP(req.ip || '') ? req.ip : req.socket?.remoteAddress;
    const key = isIP(address || '') ? address : 'unknown';
    const timestamp = now();
    let entry = attempts.get(key);
    if (entry && entry.expiresAt <= timestamp) {
      attempts.delete(key);
      entry = undefined;
    }
    if (!entry) {
      if (attempts.size >= maxEntries) {
        for (const [ip, value] of attempts) if (value.expiresAt <= timestamp) attempts.delete(ip);
        // Evict the oldest tracked IP rather than denying unrelated users when
        // the bounded cache is full. No usernames or credentials are retained.
        if (attempts.size >= maxEntries) attempts.delete(attempts.keys().next().value);
      }
      entry = { count: 0, expiresAt: timestamp + windowMs };
      attempts.set(key, entry);
    }
    if (entry.count >= maxAttempts) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((entry.expiresAt - timestamp) / 1000))));
      res.setHeader('Cache-Control', 'no-store');
      return res.status(429).json({ error: {
        code: 'TOO_MANY_LOGIN_ATTEMPTS',
        message: 'Too many login attempts. Try again later.',
      } });
    }
    entry.count += 1;
    next();
  };
}
