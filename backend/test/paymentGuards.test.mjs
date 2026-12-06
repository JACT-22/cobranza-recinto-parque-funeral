import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import paymentsRouter from '../src/routes/payments.js';

const CLIENT_UUID = '11111111-1111-4111-8111-111111111111';
const baseBody = () => ({ client_uuid: CLIENT_UUID, receivable_id: 12, amount: 500,
  notes: 'Prueba ficticia', device_local_ts: '2026-11-03T12:00:00.000Z' });

function database({ contract = { id: 7, status: 'active' }, open = [{ id: 12, total: '1916.66', paid_amount: '0.00' }], existing, cfgMissing = false, actor = { id: 9, role: 'COBRADOR', active: 1 }, clientCollectorId = 9 } = {}) {
  const events = [];
  let connections = 0;
  let cfgLocked = false;
  let cfg = cfgMissing ? null : { id: 1, current_number: 5 };
  const connection = {
    async beginTransaction() { events.push('begin'); },
    async commit() { events.push('commit'); },
    async rollback() { events.push('rollback'); },
    release() { events.push('release'); },
    async query(sql, params) {
      if (sql.includes('SELECT id, role, active FROM users')) return [[actor]];
      if (sql.includes('WHERE p.idempotency_key')) {
        assert.equal(cfgLocked, true, 'Lock folios before reading the committed original');
        assert.match(sql, /LIMIT 1 FOR UPDATE$/);
        events.push('idempotency-current-read');
        return [[...(existing ? [existing] : [])]];
      }
      if (sql.startsWith('SELECT * FROM tickets_config')) {
        assert.match(sql, /FOR UPDATE$/);
        cfgLocked = true;
        events.push('folio-lock');
        return [[...(cfg ? [cfg] : [])]];
      }
      if (sql.startsWith('INSERT INTO tickets_config')) {
        events.push('folio-create'); cfg = { id: 1, current_number: 0 };
        return [{ insertId: 1 }];
      }
      if (sql.startsWith('UPDATE tickets_config')) { events.push('folio-update'); return [{ affectedRows: 1 }]; }
      if (sql.startsWith('SELECT * FROM clients')) return [[{ id: 8, collector_id: clientCollectorId }]];
      if (sql.startsWith('SELECT id, status FROM contracts')) { events.push('contract-read'); return [[...(contract ? [contract] : [])]]; }
      if (sql.includes('SELECT id, total, paid_amount FROM receivables')) {
        assert.match(sql, /client_id = \? AND contract_id = \?/);
        assert.deepEqual(params, [8, 7]);
        return [open];
      }
      if (sql.startsWith('INSERT INTO payments')) { events.push('insert-payment'); events.push(['insert-payment-values', ...params]); return [{ insertId: 44 }]; }
      if (sql.startsWith('INSERT INTO payment_items')) { events.push(['apply', ...params]); return [{ affectedRows: 1 }]; }
      if (sql.startsWith('UPDATE receivables')) { events.push(['update-receivable', ...params]); return [{ affectedRows: 1 }]; }
      throw new Error('Unexpected fixture query');
    },
  };
  return { events, get connections() { return connections; }, async getConnection() { connections += 1; return connection; } };
}

async function serve(t, db, role = 'COBRADOR') {
  const app = express();
  app.set('db', db);
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { sub: 'fake-user', role }; next(); });
  app.use('/payments', paymentsRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  });
  return body => fetch(`http://127.0.0.1:${server.address().port}/payments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'payment-fixture-1234' },
    body: JSON.stringify(body),
  });
}

test('settled contract rejects another payment instead of creating an unapplied overpayment', async t => {
  const db = database({ open: [] });
  const request = await serve(t, db);
  const body = baseBody();
  delete body.receivable_id;
  const response = await request(body);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error.code, 'NO_PENDING_RECEIVABLES');
  assert.ok(db.events.includes('rollback'));
  assert.ok(!db.events.includes('insert-payment'));
});

test('missing, completed and cancelled contracts reject new payments', async t => {
  for (const contract of [null, { id: 7, status: 'completed' }, { id: 7, status: 'cancelled' }]) {
    const db = database({ contract });
    const request = await serve(t, db);
    const response = await request(baseBody());
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, 'CONTRACT_NOT_ACTIVE');
    assert.ok(!db.events.includes('insert-payment'));
  }
});

test('pending contract requires selecting a receivable and rejects amounts above its remaining balance', async t => {
  const db = database({ open: [{ id: 12, total: '1916.66', paid_amount: '1416.66' }] });
  const request = await serve(t, db);
  const noSelection = baseBody();
  delete noSelection.receivable_id;
  assert.equal((await request(noSelection)).status, 400);
  const excess = await request({ ...baseBody(), amount: 500.01 });
  assert.equal(excess.status, 400);
  assert.equal((await excess.json()).error.code, 'AMOUNT_EXCEEDS_RECEIVABLE');
  assert.ok(!db.events.includes('insert-payment'));
});

test('valid decimal cents are accepted without binary floating-point rejection', async t => {
  const db = database();
  const request = await serve(t, db);
  const response = await request({ ...baseBody(), amount: 1.11 });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ticket_folio, 'A-6');
  assert.ok(db.events.includes('commit'));
  assert.deepEqual(db.events.find(event => Array.isArray(event) && event[0] === 'apply'), ['apply', 44, 12, 1.11]);
});

test('fractional cents and invalid or impossible timestamps fail before obtaining a database connection', async t => {
  const db = database();
  const request = await serve(t, db);
  for (const body of [
    { ...baseBody(), amount: 1.001 },
    { ...baseBody(), device_local_ts: 'this-is-not-a-date' },
    { ...baseBody(), device_local_ts: '2026-02-30T12:00:00Z' },
    { ...baseBody(), device_local_ts: '2026-11-03T25:00:00Z' },
    { ...baseBody(), device_local_ts: '2026-11-03T12:00:00' },
  ]) {
    const response = await request(body);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'VALIDATION_ERROR');
  }
  assert.equal(db.connections, 0);
});

test('retry recovers an existing payment even when the last payment already completed the contract', async t => {
  const db = database({ contract: { id: 7, status: 'completed' }, open: [], existing: {
    uuid: 'fake-payment', client_uuid: CLIENT_UUID, amount: 500,
    receivable_id: 12, collector_id: 9, ticket_series: 'A', ticket_number: 5, origin: 'APP',
  } });
  const request = await serve(t, db);
  const response = await request(baseBody());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).already_recorded, true);
  assert.ok(!db.events.includes('insert-payment'));
  assert.ok(!db.events.includes('folio-update'));
  assert.ok(!db.events.includes('contract-read'));
  assert.ok(db.events.indexOf('folio-lock') < db.events.indexOf('idempotency-current-read'));
});

test('a new series is locked and created before current idempotency read and first allocation', async t => {
  const db = database({ cfgMissing: true });
  const request = await serve(t, db);
  const response = await request(baseBody());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ticket_folio, 'A-1');
  assert.ok(db.events.indexOf('folio-create') < db.events.indexOf('idempotency-current-read'));
  assert.ok(db.events.indexOf('idempotency-current-read') < db.events.indexOf('folio-update'));
  assert.equal(db.events.filter(event => event === 'insert-payment').length, 1);
});

test('SUPERADMIN and ADMIN register branch payments for any portfolio under their own actor identity', async t => {
  for (const role of ['SUPERADMIN', 'ADMIN']) {
    const db = database({ actor: { id: 29, role, active: 1 }, clientCollectorId: 9 });
    const response = await (await serve(t, db, role))(baseBody());
    assert.equal(response.status, 200); assert.equal((await response.json()).origin, 'WEB');
    const insertion = db.events.find(event => Array.isArray(event) && event[0] === 'insert-payment-values');
    assert.equal(insertion[3], 29, 'store the administrative actor who received the payment');
    assert.equal(insertion[11], 'WEB');
    assert.equal(db.events.filter(event => event === 'insert-payment').length, 1);
  }
});

test('SUPERADMIN can recover an existing other-collector payment without inserting or applying another payment', async t => {
  const existing = { uuid: 'fake-payment', client_uuid: CLIENT_UUID, amount: 500, receivable_id: 12, collector_id: 9, ticket_series: 'A', ticket_number: 5, origin: 'APP' };
  const db = database({ actor: { id: 29, role: 'SUPERADMIN', active: 1 }, existing });
  const response = await (await serve(t, db, 'SUPERADMIN'))(baseBody());
  assert.equal(response.status, 200); assert.equal((await response.json()).already_recorded, true);
  assert.ok(!db.events.includes('insert-payment')); assert.ok(!db.events.includes('folio-update'));
});

test('payment access still rejects inactive SUPERADMIN, mismatched JWT roles and other collector portfolios', async t => {
  for (const [actor, tokenRole, expected] of [
    [{ id: 29, role: 'SUPERADMIN', active: 0 }, 'SUPERADMIN', 401],
    [{ id: 29, role: 'ADMIN', active: 1 }, 'SUPERADMIN', 401],
    [{ id: 29, role: 'SUPERADMIN', active: 1 }, 'ADMIN', 401],
    [{ id: 29, role: 'COBRADOR', active: 1 }, 'COBRADOR', 403],
  ]) {
    const db = database({ actor, clientCollectorId: 9 });
    const response = await (await serve(t, db, tokenRole))(baseBody());
    assert.equal(response.status, expected); assert.ok(!db.events.includes('insert-payment'));
    assert.ok(db.events.includes('rollback'));
  }
});

test('COBRADOR cannot recover another collectors idempotent payment', async t => {
  const db = database({ existing: { uuid: 'fake-payment', client_uuid: CLIENT_UUID, amount: 500, receivable_id: 12, collector_id: 29, ticket_series: 'A', ticket_number: 5, origin: 'APP' } });
  const response = await (await serve(t, db))(baseBody());
  assert.equal(response.status, 403); assert.ok(!db.events.includes('insert-payment'));
});
