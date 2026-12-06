import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/server.js';
import { loadRuntimeConfig } from '../src/lib/runtimeConfig.js';

const secret = 'role-fixture-only-no-production-secret';
process.env.JWT_SECRET = secret;
const actorUuid = '11111111-1111-4111-8111-111111111111';
const clients = [{ uuid: 'client-own', name: 'CLIENTE FICTICIO A' }, { uuid: 'client-other', name: 'CLIENTE FICTICIO B' }];
function database({ actor = { id: 9, uuid: actorUuid, role: 'SUPERADMIN', active: 1 }, clientCollector = 20 } = {}) {
  const events = [];
  return {
    events,
    async query(sql, parameters) {
      if (sql.startsWith('SELECT uuid, role, active FROM users') || sql.startsWith('SELECT id, uuid, role, active FROM users')) {
        assert.deepEqual(parameters, [actorUuid]); events.push('actor'); return [[actor]];
      }
      if (sql.startsWith('SELECT id, collector_id FROM clients')) { events.push('client'); return [[{ id: 7, collector_id: clientCollector }]]; }
      if (sql.includes('FROM receivables') && sql.includes('WHERE client_id = ?')) { events.push('receivables'); return [[{ id: 12, balance: '500.00' }]]; }
      if (sql.includes('FROM clients c')) {
        if (sql.includes('WHERE u.uuid = ? AND u.active = 1')) {
          assert.deepEqual(parameters, [actorUuid]); events.push('own-portfolio'); return [[clients[0]]];
        }
        assert.ok(sql.includes('assigned.name AS collector_name'));
        events.push('all-portfolios'); return [clients];
      }
      assert.fail('Unexpected in-memory role fixture query');
    },
  };
}
async function serve(t, db) {
  const config = loadRuntimeConfig({ NODE_ENV: 'test', JWT_SECRET: secret });
  const server = createApp({ config, db }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { const closed = new Promise(resolve => server.close(resolve)); server.closeAllConnections(); await closed; });
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (route, role, signingSecret = secret) => fetch(base + route, {
    headers: { Authorization: 'Bearer ' + jwt.sign({ sub: actorUuid, role }, signingSecret, { expiresIn: '2m' }) },
  });
  return { base, get };
}

test('SUPERADMIN and ADMIN read all portfolios and another collector assigned receivables', async t => {
  for (const role of ['SUPERADMIN', 'ADMIN']) {
    const db = database({ actor: { id: 9, uuid: actorUuid, role, active: 1 }, clientCollector: 20 });
    const { get } = await serve(t, db);
    const cartera = await get('/api/v1/clients', role);
    assert.equal(cartera.status, 200); assert.deepEqual(await cartera.json(), clients);
    assert.ok(db.events.includes('all-portfolios')); assert.ok(!db.events.includes('own-portfolio'));
    const cuotas = await get('/api/v1/clients/client-other/receivables', role);
    assert.equal(cuotas.status, 200); assert.equal((await cuotas.json())[0].id, 12);
  }
});

test('COBRADOR portfolio and quota ownership remain restricted', async t => {
  const db = database({ actor: { id: 9, uuid: actorUuid, role: 'COBRADOR', active: 1 } });
  const { get } = await serve(t, db);
  const cartera = await get('/api/v1/clients', 'COBRADOR');
  assert.equal(cartera.status, 200); assert.deepEqual(await cartera.json(), [clients[0]]);
  assert.ok(db.events.includes('own-portfolio')); assert.ok(!db.events.includes('all-portfolios'));
  assert.equal((await get('/api/v1/clients/client-other/receivables', 'COBRADOR')).status, 403);
  assert.ok(!db.events.includes('receivables'));
  const own = await serve(t, database({ actor: { id: 9, uuid: actorUuid, role: 'COBRADOR', active: 1 }, clientCollector: 9 }));
  assert.equal((await own.get('/api/v1/clients/client-own/receivables', 'COBRADOR')).status, 200);
});

test('inactive, changed-role and unsupported accounts cannot gain SUPERADMIN access from their JWT', async t => {
  for (const [actor, tokenRole, expected] of [
    [{ id: 9, uuid: actorUuid, role: 'SUPERADMIN', active: 0 }, 'SUPERADMIN', 401],
    [{ id: 9, uuid: actorUuid, role: 'ADMIN', active: 1 }, 'SUPERADMIN', 401],
    [{ id: 9, uuid: actorUuid, role: 'COBRADOR', active: 1 }, 'SUPERADMIN', 401],
    [{ id: 9, uuid: actorUuid, role: 'SUPERADMIN', active: 1 }, 'ADMIN', 401],
    [{ id: 9, uuid: actorUuid, role: 'UNKNOWN', active: 1 }, 'UNKNOWN', 403],
  ]) {
    const db = database({ actor }); const { get } = await serve(t, db);
    for (const route of ['/api/v1/clients', '/api/v1/clients/client-other/receivables']) assert.equal((await get(route, tokenRole)).status, expected);
    assert.deepEqual(db.events, ['actor', 'actor']);
  }
});

test('a forged SUPERADMIN token is denied before reading even its account', async t => {
  const db = database(); const { get } = await serve(t, db);
  assert.equal((await get('/api/v1/clients', 'SUPERADMIN', 'another-fixture-secret')).status, 401);
  assert.deepEqual(db.events, []);
});

test('SUPERADMIN login retains its exact database role in the signed token and public user', async t => {
  const password = 'fictitious-only';
  const actor = { uuid: actorUuid, name: 'SUPERADMIN FICTICIO', role: 'SUPERADMIN', password_hash: await bcrypt.hash(password, 4), active: 1 };
  const db = { async query(sql, params) { assert.match(sql, /username=\? AND active=1/); assert.deepEqual(params, ['superadmin_fixture']); return [[actor]]; } };
  const { base } = await serve(t, db);
  const response = await fetch(base + '/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'superadmin_fixture', password }) });
  assert.equal(response.status, 200);
  const result = await response.json(); assert.equal(result.user.role, 'SUPERADMIN');
  const claims = jwt.verify(result.access_token, secret);
  assert.equal(claims.role, 'SUPERADMIN'); assert.equal(claims.sub, actorUuid);
  assert.equal(result.user.password_hash, undefined);
});
