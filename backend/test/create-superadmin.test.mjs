import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { createSuperadmin, main } from '../scripts/create-superadmin.mjs';
const input = () => ({ username: 'superadmin_demo', name: 'Superadministrador Recinto', password: 'fixture-only-9843', confirmation: 'fixture-only-9843', confirmSuperadmin: true });

function database({ existing, enumReady = true, failInsert = false, corruptSaved = false, commitFailure = false } = {}) {
  let stored = existing ? { ...existing } : null, before;
  const events = [];
  return { events, get stored() { return stored; },
    async beginTransaction() { events.push('begin'); before = stored && { ...stored }; },
    async commit() { events.push('commit'); if (commitFailure) throw new Error('fixture-commit-disconnected'); },
    async rollback() { events.push('rollback'); stored = before; },
    async query(sql, params = []) {
      events.push({ sql, params });
      if (sql.includes('information_schema.COLUMNS')) return [[{ role_type: enumReady ? "enum('COBRADOR','ASISTENTE','ADMIN','SUPERADMIN')" : "enum('COBRADOR','ASISTENTE','ADMIN')" }]];
      if (sql.includes('WHERE username = ?')) return [[stored].filter(Boolean)];
      if (sql.startsWith('INSERT INTO users')) {
        if (failInsert) throw new Error('fixture-insert-failed');
        assert.match(sql, /'SUPERADMIN', 1/);
        stored = { uuid: params[0], name: params[1], username: params[2], password_hash: params[3], role: 'SUPERADMIN', active: 1 };
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('WHERE uuid = ?')) return [[{ ...stored, ...(corruptSaved ? { role: 'ADMIN' } : {}) }]];
      assert.fail('Unexpected query outside the named account');
    },
  };
}
const writes = db => db.events.filter(event => event.sql && /^(INSERT|UPDATE|DELETE)/.test(event.sql));

test('explicit privilege confirmation and valid matching credentials are required before database access', async () => {
  for (const patch of [{ confirmSuperadmin: false }, { password: 'short' }, { confirmation: 'different-fixture' }, { username: 'invalid user' }, { name: '' }, { password: 'x'.repeat(73) }]) {
    const db = database();
    await assert.rejects(createSuperadmin(db, { ...input(), ...patch }));
    assert.equal(db.events.length, 0);
  }
});

test('missing SUPERADMIN migration does not begin a transaction or mutate accounts', async () => {
  const db = database({ enumReady: false });
  await assert.rejects(createSuperadmin(db, input()), { code: 'MIGRATION_REQUIRED' });
  assert.equal(writes(db).length, 0);
  assert.ok(!db.events.includes('begin'));
});

test('creates and verifies only the fixed privileged account using bcrypt12, with no credential in its result', async () => {
  const db = database();
  const result = await createSuperadmin(db, input());
  assert.deepEqual(result, { created: true, username: 'superadmin_demo', role: 'SUPERADMIN' });
  assert.equal(db.stored.active, 1);
  assert.equal(db.stored.name, input().name);
  assert.equal(bcrypt.getRounds(db.stored.password_hash), 12);
  assert.ok(await bcrypt.compare(input().password, db.stored.password_hash));
  assert.notEqual(db.stored.password_hash, input().password);
  assert.equal(writes(db).length, 1);
  assert.equal(db.events.at(-1), 'commit');
  assert.ok(!JSON.stringify(result).includes(input().password));
});

test('a matching existing SUPERADMIN is idempotent and retains UUID, hash and profile', async () => {
  const existing = { uuid: 'fixture-existing', username: input().username, name: 'Existing administrator', role: 'SUPERADMIN', active: 1, password_hash: await bcrypt.hash(input().password, 12) };
  const db = database({ existing });
  assert.deepEqual(await createSuperadmin(db, input()), { created: false, username: input().username, role: 'SUPERADMIN' });
  assert.deepEqual(db.stored, existing);
  assert.equal(writes(db).length, 0);
});

test('existing admin, inactive or mismatched privileged account is never promoted, reactivated or overwritten', async () => {
  const hash = await bcrypt.hash(input().password, 12);
  for (const patch of [{ role: 'ADMIN' }, { active: 0 }, { password_hash: await bcrypt.hash('other-fixture-password', 12) }]) {
    const existing = { uuid: 'fixture-existing', username: input().username, name: 'Existing account', role: 'SUPERADMIN', active: 1, password_hash: hash, ...patch };
    const db = database({ existing });
    await assert.rejects(createSuperadmin(db, input()), { code: 'ACCOUNT_EXISTS' });
    assert.deepEqual(db.stored, existing);
    assert.equal(writes(db).length, 0);
    assert.ok(!db.events.includes('commit'));
  }
});

test('insertion and saved-profile verification failures roll back and never report a successful account', async () => {
  for (const options of [{ failInsert: true }, { corruptSaved: true }]) {
    const db = database(options);
    await assert.rejects(createSuperadmin(db, input()));
    assert.equal(db.stored, null);
    assert.ok(db.events.includes('rollback'));
    assert.ok(!db.events.includes('commit'));
  }
});

test('commit errors remain failures without falsely reporting account creation', async () => {
  const db = database({ commitFailure: true });
  await assert.rejects(createSuperadmin(db, input()));
  assert.equal(db.events.at(-1), 'rollback');
});

test('CLI rejects unsafe configuration or malformed confirmation input before connecting anywhere', async () => {
  await assert.rejects(main([], {}, []), { code: 'CONFIGURATION_REQUIRED' });
  const env = { NODE_ENV: 'production', DB_NAME: 'recinto_cobranza', DB_HOST: 'fixture.invalid', DB_USER: 'fixture', DB_PASS: 'fixture-only', DB_PORT: '3306' };
  const args = ['--username', 'superadmin_demo', '--name', 'Fixture administrator', '--confirm-superadmin'];
  await assert.rejects(main(args, env, [Buffer.from('one-line\n')]), { code: 'INVALID_INPUT' });
  await assert.rejects(main(args, env, [Buffer.from('fixture-first\nfixture-second\n')]), { code: 'PASSWORD_MISMATCH' });
});
