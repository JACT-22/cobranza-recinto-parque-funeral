import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoginThrottle } from '../src/lib/loginThrottle.js';

function attempt(throttle, ip) {
  const result = { allowed: false, headers: {} };
  const response = {
    setHeader: (name, value) => { result.headers[name] = value; },
    status(code) { result.status = code; return this; },
    json(body) { result.body = body; return this; },
  };
  throttle({ ip, socket: { remoteAddress: '127.0.0.1' } }, response, () => { result.allowed = true; });
  return result;
}

test('login throttle blocks only the exhausted IP and provides a bounded retry time', () => {
  const throttle = createLoginThrottle({ windowMs: 5000, maxAttempts: 2, now: () => 1000 });
  assert.equal(attempt(throttle, '192.0.2.1').allowed, true);
  assert.equal(attempt(throttle, '192.0.2.1').allowed, true);
  const denied = attempt(throttle, '192.0.2.1');
  assert.equal(denied.status, 429);
  assert.equal(denied.headers['Retry-After'], '5');
  assert.equal(attempt(throttle, '192.0.2.2').allowed, true);
});

test('an expired window permits a new attempt and blocking does not extend the window', () => {
  let timestamp = 1000;
  const throttle = createLoginThrottle({ windowMs: 5000, maxAttempts: 1, now: () => timestamp });
  assert.equal(attempt(throttle, '192.0.2.1').allowed, true);
  timestamp = 5500;
  assert.equal(attempt(throttle, '192.0.2.1').headers['Retry-After'], '1');
  timestamp = 6000;
  assert.equal(attempt(throttle, '192.0.2.1').allowed, true);
});

test('a full cache evicts an old entry without imposing a global login block', () => {
  const throttle = createLoginThrottle({ maxAttempts: 1, maxEntries: 2, now: () => 1000 });
  assert.equal(attempt(throttle, '192.0.2.1').allowed, true);
  assert.equal(attempt(throttle, '192.0.2.2').allowed, true);
  assert.equal(attempt(throttle, '192.0.2.3').allowed, true);
  assert.equal(attempt(throttle, '192.0.2.2').status, 429);
  assert.equal(attempt(throttle, '192.0.2.1').allowed, true);
});
