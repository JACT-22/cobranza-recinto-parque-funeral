import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRuntimeConfig } from '../src/lib/runtimeConfig.js';

const productionEnv = () => ({
  NODE_ENV: 'production',
  JWT_SECRET: 'p7KzR2vQ9cH4tM6xB8nD1sF3jL5wA0yU',
  CORS_ORIGINS: 'https://qa.recinto.invalid',
  DB_HOST: 'private-database.invalid', DB_PORT: '3306',
  DB_USER: 'qa_service', DB_PASS: 'fixture-only', DB_NAME: 'qa_recinto',
});

test('local development keeps the API port and accepts both local frontend names', () => {
  const config = loadRuntimeConfig({});
  assert.equal(config.port, 8081);
  assert.equal(config.trustProxy, 0);
  assert.deepEqual(config.corsOrigins, ['http://localhost:5174', 'http://127.0.0.1:5174']);
  assert.equal(config.loginThrottle.maxAttempts, 10);
});

test('production accepts explicit origins, database configuration and a strong secret', () => {
  const config = loadRuntimeConfig({ ...productionEnv(), TRUST_PROXY: '1', PORT: '9000' });
  assert.equal(config.port, 9000);
  assert.equal(config.trustProxy, 1);
  assert.deepEqual(config.corsOrigins, ['https://qa.recinto.invalid']);
  assert.equal(config.database.port, 3306);
});

test('production fails closed when required deployment configuration is missing', () => {
  for (const key of ['CORS_ORIGINS', 'JWT_SECRET', 'DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASS', 'DB_NAME']) {
    const env = productionEnv();
    delete env[key];
    assert.throws(() => loadRuntimeConfig(env), new RegExp(key));
  }
});

test('production rejects placeholder, short and trivially repeated JWT secrets without echoing them', () => {
  for (const secret of ['short-fixture', 'change-me-to-a-production-secret-at-least-32', 'a'.repeat(64), 'abcdefgh'.repeat(8)]) {
    assert.throws(() => loadRuntimeConfig({ ...productionEnv(), JWT_SECRET: secret }), error => {
      assert.match(error.message, /JWT_SECRET/);
      assert.equal(error.message.includes(secret), false);
      return true;
    });
  }
});

test('CORS permits only HTTP(S) origins, normalizes and deduplicates them', () => {
  const config = loadRuntimeConfig({ CORS_ORIGINS: 'https://qa.recinto.invalid/, https://qa.recinto.invalid' });
  assert.deepEqual(config.corsOrigins, ['https://qa.recinto.invalid']);
  for (const value of ['*', 'null', 'https://qa.recinto.invalid/path', 'https://qa.recinto.invalid?q=1', 'https://user:fixture@qa.recinto.invalid', 'https://qa.recinto.invalid,']) {
    assert.throws(() => loadRuntimeConfig({ CORS_ORIGINS: value }), /CORS_ORIGINS/);
  }
});

test('proxy hops and throttle limits reject unsafe deployment values', () => {
  for (const value of ['true', '-1', '1.5', 'Infinity', '9007199254740992']) {
    assert.throws(() => loadRuntimeConfig({ TRUST_PROXY: value }), /TRUST_PROXY/);
  }
  for (const [key, value] of [['LOGIN_RATE_LIMIT_MAX', '0'], ['LOGIN_RATE_LIMIT_WINDOW_MS', '-1'], ['LOGIN_RATE_LIMIT_MAX_ENTRIES', '100001'], ['PORT', '0'], ['DB_PORT', '65536']]) {
    assert.throws(() => loadRuntimeConfig({ [key]: value }), new RegExp(key));
  }
  assert.throws(() => loadRuntimeConfig({ NODE_ENV: 'prod' }), /NODE_ENV/);
});
