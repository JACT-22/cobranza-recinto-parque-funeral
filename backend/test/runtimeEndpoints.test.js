import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/server.js';
import { loadRuntimeConfig } from '../src/lib/runtimeConfig.js';

async function serve(t, db, env = {}) {
  const config = loadRuntimeConfig({ NODE_ENV: 'test', JWT_SECRET: 'fixture-only', ...env });
  const server = createApp({ config, db }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test('health checks the injected database and exposes only readiness', async t => {
  let queried;
  const base = await serve(t, { query: async sql => { queried = sql; return [[{ '1': 1 }]]; } });
  const response = await fetch(`${base}/api/v1/health`);
  assert.equal(queried, 'SELECT 1');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { status: 'ok' });
});

test('health hides database failure details and returns unavailable', async t => {
  const base = await serve(t, { query: async () => { throw new Error('private-database-detail-fixture'); } });
  const response = await fetch(`${base}/api/v1/health`);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { status: 'unavailable' });
});

test('health returns unavailable within a bounded time when the database stalls', async t => {
  const base = await serve(t, { query: () => new Promise(() => {}) });
  const response = await fetch(`${base}/api/v1/health`, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { status: 'unavailable' });
});

test('CORS authorizes configured frontend origins and omits authorization for other origins', async t => {
  const base = await serve(t, { query: async () => [[]] }, { CORS_ORIGINS: 'https://qa.recinto.invalid' });
  const allowed = await fetch(`${base}/api/v1/health`, { headers: { Origin: 'https://qa.recinto.invalid' } });
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://qa.recinto.invalid');
  const denied = await fetch(`${base}/api/v1/health`, { headers: { Origin: 'https://other.invalid' } });
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
  const preflight = await fetch(`${base}/api/v1/auth/login`, {
    method: 'OPTIONS', headers: { Origin: 'https://qa.recinto.invalid', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'Content-Type, Authorization' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://qa.recinto.invalid');
});

test('login throttling honors configured proxy hops and leaves another IP available', async t => {
  let databaseQueries = 0;
  const base = await serve(t, { query: async () => { databaseQueries += 1; return [[]]; } }, {
    TRUST_PROXY: '1', LOGIN_RATE_LIMIT_MAX: '2', LOGIN_RATE_LIMIT_WINDOW_MS: '5000',
  });
  const login = ip => fetch(`${base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
    body: JSON.stringify({ username: 'qa-fixture', password: 'fixture-only' }),
  });
  assert.equal((await login('192.0.2.1')).status, 401);
  assert.equal((await login('192.0.2.1')).status, 401);
  const denied = await login('192.0.2.1');
  assert.equal(denied.status, 429);
  assert.ok(Number(denied.headers.get('retry-after')) >= 1);
  assert.equal(databaseQueries, 2);
  assert.equal((await login('192.0.2.2')).status, 401);
  assert.equal(databaseQueries, 3);
});

test('untrusted forwarding headers cannot bypass the default login limit', async t => {
  const base = await serve(t, { query: async () => [[]] }, { LOGIN_RATE_LIMIT_MAX: '1' });
  const login = ip => fetch(`${base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
    body: JSON.stringify({ username: 'qa-fixture', password: 'fixture-only' }),
  });
  assert.equal((await login('192.0.2.1')).status, 401);
  assert.equal((await login('192.0.2.2')).status, 429);
});
