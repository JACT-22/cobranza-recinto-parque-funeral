import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { sanitizedErrorDetails, logError } from '../src/lib/logError.js';
import { createApp } from '../src/server.js';
import { loadRuntimeConfig } from '../src/lib/runtimeConfig.js';

test('logs only bounded numeric metadata and a known error type', t => {
  const fake = Object.assign(new TypeError('CLIENTE_FICTICIO_PRIVATE token=FAKE_TOKEN_PRIVATE'), {
    code: 17, errno: 1062, status: 503,
    sql: "INSERT INTO clients VALUES ('CLIENTE_FICTICIO_PRIVATE')",
    sqlMessage: 'FOLIO_FICTICIO_PRIVATE',
    fileName: 'INE_FICTICIA_PRIVATE.pdf',
    authorization: 'Bearer FAKE_TOKEN_PRIVATE',
    cause: new Error('ANOTHER_PRIVATE_DETAIL'),
  });
  const output = [];
  t.mock.method(console, 'error', (...values) => output.push(values));
  t.mock.method(console, 'warn', (...values) => output.push(values));
  logError('clients', fake);
  logError('contract-map', fake);
  assert.deepEqual(output, [
    ['[clients] query_failed', { type: 'TypeError', code: 17, errno: 1062, status: 503 }],
    ['[contract-pdf] domicile_map_unavailable', { type: 'TypeError', code: 17, errno: 1062, status: 503 }],
  ]);
  const serialized = JSON.stringify(output);
  for (const sensitive of ['PRIVATE', 'INSERT', 'Bearer', 'sqlMessage', 'stack', 'message', 'cause', 'fileName']) {
    assert.equal(serialized.includes(sensitive), false);
  }
});

test('arbitrary context, type and string codes cannot become log content', t => {
  const output = [];
  t.mock.method(console, 'error', (...values) => output.push(values));
  logError('PRIVATE_CLIENT_NAME', {
    name: 'PRIVATE_ATTACHMENT.pdf', code: 'PRIVATE_TOKEN', errno: '1045',
    status: '503', statusCode: 502, stack: 'PRIVATE_STACK', message: 'PRIVATE_MESSAGE',
  });
  assert.deepEqual(output, [['[api] request_failed', { type: 'Error', status: 502 }]]);
  assert.equal(JSON.stringify(output).includes('PRIVATE'), false);
});

test('nonfinite, oversized and fractional values are discarded without coercing objects', () => {
  for (const value of [-1, 65536, Infinity, NaN, 1.5, { toString() { throw new Error('Must not coerce'); } }]) {
    assert.deepEqual(sanitizedErrorDetails({ code: value, errno: value }), { type: 'Error' });
  }
  for (const status of [99, 600, Infinity, '500']) {
    assert.deepEqual(sanitizedErrorDetails({ status }), { type: 'Error' });
  }
  assert.deepEqual(sanitizedErrorDetails({ get name() { throw new Error('PRIVATE'); } }), { type: 'Error' });
  assert.deepEqual(sanitizedErrorDetails('PRIVATE_THROWN_STRING'), { type: 'Error' });
});

test('an API database failure keeps private SQL details out of both logs and response', async t => {
  const output = [];
  t.mock.method(console, 'error', (...values) => output.push(values));
  const error = Object.assign(new Error('PRIVATE_CLIENT_NAME token=PRIVATE_TOKEN'), {
    code: 'ER_DUP_ENTRY', errno: 1062,
    sql: "INSERT INTO clients VALUES ('PRIVATE_CLIENT_NAME')", sqlMessage: 'PRIVATE_ID_NUMBER',
  });
  const app = createApp({
    config: loadRuntimeConfig({ NODE_ENV: 'test' }),
    db: { query: async () => { throw error; } },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'qa-fixture', password: 'fixture-only' }),
  });
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.deepEqual(body, { error: { code: 'INTERNAL_ERROR', message: 'Unexpected error' } });
  assert.deepEqual(output, [['[api] request_failed', { type: 'Error', errno: 1062 }]]);
  assert.equal(JSON.stringify({ output, body }).includes('PRIVATE'), false);
});
