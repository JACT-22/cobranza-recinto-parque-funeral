import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/server.js';
import { loadRuntimeConfig } from '../src/lib/runtimeConfig.js';

const CLIENT_UUID = '11111111-1111-4111-8111-111111111111';
const fields = ['uuid', 'name', 'contract_number', 'address', 'neighborhood', 'city', 'state', 'postal_code', 'latitude', 'longitude'];
const example = { uuid: CLIENT_UUID, name: 'Cliente ficticio', contract_number: 'LOCATION-001',
  address: 'Domicilio ficticio 123', neighborhood: 'Centro', city: 'Jiménez', state: 'Chihuahua',
  postal_code: '33980', latitude: '27.1300000', longitude: '-104.9066700',
  phone: 'PRIVATE_PHONE', identification_number: 'PRIVATE_ID', file_data: 'PRIVATE_BLOB' };

async function serve(t, { actor = { role: 'ADMIN', active: 1 }, role = 'ADMIN', client = example, failure } = {}) {
  const queries = [];
  t.mock.method(jwt, 'verify', () => ({ sub: 'fixture-actor', role }));
  const db = { async query(sql, parameters) {
    queries.push({ sql, parameters });
    assert.match(sql, /^\s*SELECT\b/i, 'Location lookup must never write');
    if (sql.includes('SELECT role, active FROM users')) {
      if (failure === 'actor') throw privateDatabaseError();
      return [[...(actor ? [actor] : [])]];
    }
    if (sql.includes('FROM clients c WHERE c.uuid = ? LIMIT 1')) {
      assert.deepEqual(sql.replace(/\s+/g, ' ').trim(),
        `SELECT ${fields.map(field => `c.${field}`).join(', ')} FROM clients c WHERE c.uuid = ? LIMIT 1`);
      assert.equal(parameters.length, 1);
      assert.equal(parameters[0], CLIENT_UUID);
      if (failure === 'location') throw privateDatabaseError();
      return [[...(client ? [Object.fromEntries(fields.map(field => [field, client[field]]))] : [])]];
    }
    assert.fail('Unexpected fixture query');
  } };
  const app = createApp({ config: loadRuntimeConfig({ NODE_ENV: 'test', JWT_SECRET: 'fixture-only' }), db });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  });
  return {
    queries,
    get: (uuid = CLIENT_UUID) => fetch(`http://127.0.0.1:${server.address().port}/api/v1/admin/clients/${encodeURIComponent(uuid)}/location`, {
      headers: { Authorization: 'Bearer fixture-not-a-real-token' },
    }),
  };
}

function privateDatabaseError() {
  return Object.assign(new Error('PRIVATE_CLIENT_NAME PRIVATE_COORDINATES'), {
    code: 'ER_TEST_PRIVATE', errno: 1062, sql: 'SELECT PRIVATE_IDENTIFICATION', sqlMessage: 'PRIVATE_PHONE',
  });
}

test('active administrator receives only the location projection with private cache policy', async t => {
  const view = await serve(t);
  const response = await view.get();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const result = await response.json();
  assert.deepEqual(Object.keys(result), fields);
  assert.equal(result.latitude, example.latitude);
  assert.equal(result.longitude, example.longitude);
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  assert.equal(view.queries.length, 2);
});

test('zero coordinates and missing coordinates are preserved instead of treated as missing clients', async t => {
  for (const coordinates of [{ latitude: 0, longitude: 0 }, { latitude: null, longitude: null }]) {
    const view = await serve(t, { client: { ...example, ...coordinates } });
    const response = await view.get();
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.latitude, coordinates.latitude);
    assert.equal(result.longitude, coordinates.longitude);
  }
});

test('collectors, inactive administrators and changed-role tokens cannot query client coordinates', async t => {
  for (const [actor, role, status] of [
    [{ role: 'COBRADOR', active: 1 }, 'COBRADOR', 403],
    [{ role: 'ADMIN', active: 0 }, 'ADMIN', 401],
    [{ role: 'COBRADOR', active: 1 }, 'ADMIN', 401],
    [null, 'ADMIN', 401],
  ]) {
    const view = await serve(t, { actor, role });
    const response = await view.get();
    assert.equal(response.status, status);
    assert.equal(view.queries.length, 1);
    assert.ok(!JSON.stringify(await response.json()).includes('latitude'));
  }
});

test('invalid client UUID is rejected before any client query', async t => {
  const view = await serve(t);
  for (const uuid of ['not-a-uuid', '1234', "x' OR 1=1", '11111111-1111-4111-8111-INVALID-UUID']) {
    const response = await view.get(uuid);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal((await response.json()).error.code, 'VALIDATION_ERROR');
  }
  assert.ok(view.queries.every(query => query.sql.includes('FROM users')));
});

test('unknown valid client UUID returns a private 404 without extra data', async t => {
  const view = await serve(t, { client: null });
  const response = await view.get();
  assert.equal(response.status, 404);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), { error: { code: 'NOT_FOUND', message: 'No se encontró el cliente.' } });
});

test('database failures disclose neither private SQL details nor coordinates in response or logs', async t => {
  const output = [];
  t.mock.method(console, 'error', (...values) => output.push(values));
  for (const failure of ['actor', 'location']) {
    const view = await serve(t, { failure });
    const response = await view.get();
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: { code: 'INTERNAL_ERROR', message: 'Unexpected error' } });
  }
  assert.equal(output.length, 2);
  assert.ok(!JSON.stringify(output).includes('PRIVATE'));
  assert.ok(!JSON.stringify(output).includes('sql'));
});
