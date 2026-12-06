import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import bcrypt from 'bcryptjs';
import {
  BOOTSTRAP_USERS, bootstrapCloudUsers, generateBootstrapPassword,
  loadBootstrapConfig, parseBootstrapArgs,
} from '../scripts/bootstrap-cloud-users.mjs';

const TABLES = ['users', 'clients', 'contracts', 'payments', 'receivables', 'payment_items', 'contract_documents', 'contract_signatures', 'client_documents'];
const VALID_HASH = '$2a$12$' + 'a'.repeat(53);
const existingUsers = () => BOOTSTRAP_USERS.map((user, index) => ({
  ...user, active: 1, password_hash: VALID_HASH,
  uuid: `00000000-0000-4000-8000-00000000000${index}`,
}));

function fakePool({ users = [], activity = [], database = 'recinto_cobranza', missingTable, engine = 'InnoDB', acquired = 1, failInsert, failCommit = false } = {}) {
  const events = [];
  const inserted = [];
  let pending = [];
  const connection = {
    async query(sql, params) {
      events.push({ sql, params });
      assert.doesNotMatch(sql, /^\s*(?:CREATE|ALTER|DROP|TRUNCATE|DELETE|UPDATE)\b/i);
      if (sql.startsWith('SELECT GET_LOCK')) return [[{ acquired }]];
      if (sql.startsWith('SELECT RELEASE_LOCK')) return [[{ released: 1 }]];
      if (sql.startsWith('SET TRANSACTION')) return [[]];
      if (sql.startsWith('SELECT DATABASE')) return [[{ database_name: database }]];
      if (sql.includes('information_schema.TABLES')) return [TABLES.filter(name => name !== missingTable).map(table_name => ({ table_name, engine }))];
      if (sql.includes('FROM users ORDER')) return [users];
      const match = /FROM `([a-z_]+)` LIMIT 1 FOR UPDATE$/.exec(sql);
      if (match) return [activity.includes(match[1]) ? [{ id: 1 }] : []];
      throw new Error('Unexpected fake query');
    },
    async beginTransaction() { events.push({ action: 'begin' }); },
    async execute(sql, params) {
      assert.match(sql, /^INSERT INTO users /);
      events.push({ action: 'insert' });
      pending.push(params);
      if (pending.length === failInsert) throw new Error('FAKE DATABASE ERROR WITH PRIVATE DETAILS');
      return [{ affectedRows: 1 }];
    },
    async commit() {
      events.push({ action: 'commit' });
      if (failCommit) throw new Error('FAKE COMMIT RESULT UNKNOWN');
      inserted.push(...pending);
      pending = [];
    },
    async rollback() { events.push({ action: 'rollback' }); pending = []; },
    release() { events.push({ action: 'release' }); },
  };
  return { events, inserted, getConnection: async () => connection };
}

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'recinto-bootstrap-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return path.join(dir, 'accesos-nube.txt');
}
const options = (pool, credentialsFile, rest = {}) => ({
  pool, credentialsFile, confirmEmptyDatabase: true,
  hashPassword: async (_password, rounds) => { assert.equal(rounds, 12); return VALID_HASH; },
  ...rest,
});

test('requires explicit confirmation, absolute output and production database configuration', () => {
  assert.deepEqual(BOOTSTRAP_USERS, [
    { username: 'admin_demo', name: 'Administrador Recinto', role: 'ADMIN' },
    { username: 'agente_demo_1', name: 'Cobrador 01', role: 'COBRADOR' },
    { username: 'agente_demo_2', name: 'Cobrador 02', role: 'COBRADOR' },
    { username: 'agente_demo_3', name: 'Cobrador 03', role: 'COBRADOR' },
  ]);
  assert.throws(() => parseBootstrapArgs(['--credentials-file', '/tmp/a']), { code: 'CONFIRMATION_REQUIRED' });
  assert.throws(() => parseBootstrapArgs(['--confirm-empty-database', '--credentials-file', 'relative.txt']), { code: 'INVALID_CREDENTIALS_FILE' });
  assert.throws(() => parseBootstrapArgs(['--confirm-empty-database', '--credentials-file', '/tmp/a', '--password', 'secret']), { code: 'INVALID_ARGUMENTS' });
  assert.throws(() => parseBootstrapArgs(['--confirm-empty-database', '--confirm-empty-database', '--credentials-file', '/tmp/a']), { code: 'INVALID_ARGUMENTS' });
  assert.deepEqual(parseBootstrapArgs(['--confirm-empty-database', '--credentials-file', '/tmp/a']), { confirmEmptyDatabase: true, credentialsFile: '/tmp/a' });
  const env = { NODE_ENV: 'production', DB_NAME: 'recinto_cobranza', DB_HOST: 'db', DB_PORT: '3306', DB_USER: 'app', DB_PASS: 'fake-test-only' };
  assert.equal(loadBootstrapConfig(env).database, 'recinto_cobranza');
  for (const changed of [{ NODE_ENV: 'development' }, { DB_NAME: 'other' }, { DB_PASS: '' }, { DB_PORT: '3306oops' }]) {
    assert.throws(() => loadBootstrapConfig({ ...env, ...changed }));
  }
});

test('generates independent 32-character cryptographic passwords', () => {
  const passwords = Array.from({ length: 100 }, generateBootstrapPassword);
  assert.equal(new Set(passwords).size, passwords.length);
  passwords.forEach(password => assert.match(password, /^[A-Za-z0-9_-]{32}$/));
});

test('creates all four accounts once using bcrypt12 and a private file, returning no passwords', async t => {
  const credentialsFile = await fixture(t);
  const pool = fakePool();
  const result = await bootstrapCloudUsers(options(pool, credentialsFile, { hashPassword: bcrypt.hash }));
  assert.equal(result.created, true);
  assert.equal(pool.inserted.length, 4);
  const contents = await readFile(credentialsFile, 'utf8');
  const rows = contents.split('\n').filter(line => BOOTSTRAP_USERS.some(user => line.startsWith(`${user.username}\t`)));
  assert.equal(rows.length, 4);
  assert.equal((await stat(credentialsFile)).mode & 0o777, 0o600);
  for (const [index, row] of rows.entries()) {
    const [username, role, password] = row.split('\t');
    const parameters = pool.inserted[index];
    assert.equal(username, BOOTSTRAP_USERS[index].username);
    assert.equal(role, BOOTSTRAP_USERS[index].role);
    assert.equal(parameters[2], username);
    assert.equal(parameters[4], role);
    assert.equal(bcrypt.getRounds(parameters[3]), 12);
    assert.equal(await bcrypt.compare(password, parameters[3]), true);
    assert.ok(!JSON.stringify(result).includes(password));
  }
  assert.ok(pool.events.findIndex(event => event.sql?.startsWith('SET TRANSACTION')) < pool.events.findIndex(event => event.action === 'begin'));
  assert.equal(pool.events.at(-1).action, 'release');
});

test('exact existing active accounts are idempotent and neither hash nor overwrite credentials', async t => {
  const credentialsFile = await fixture(t);
  await writeFile(credentialsFile, 'existing private file', { mode: 0o600 });
  const pool = fakePool({ users: existingUsers() });
  const result = await bootstrapCloudUsers(options(pool, credentialsFile, { hashPassword: () => { assert.fail('Must not hash on rerun'); } }));
  assert.equal(result.created, false);
  assert.equal(pool.inserted.length, 0);
  assert.equal(await readFile(credentialsFile, 'utf8'), 'existing private file');
});

test('refuses activity in every business or document table before any write', async t => {
  for (const table of TABLES.filter(name => name !== 'users')) {
    const credentialsFile = await fixture(t);
    const pool = fakePool({ activity: [table], users: existingUsers() });
    await assert.rejects(bootstrapCloudUsers(options(pool, credentialsFile)), { code: 'DATABASE_NOT_EMPTY' });
    assert.equal(pool.inserted.length, 0);
    await assert.rejects(stat(credentialsFile), { code: 'ENOENT' });
  }
});

test('refuses partial, additional, inactive, wrong-role or inadequately protected users', async t => {
  const changedUsers = [
    existingUsers().slice(0, 3),
    [...existingUsers(), { username: 'other', role: 'ADMIN', active: 1 }],
    existingUsers().map((user, index) => index ? user : { ...user, active: 0 }),
    existingUsers().map((user, index) => index ? user : { ...user, role: 'COBRADOR' }),
    existingUsers().map((user, index) => index ? user : { ...user, password_hash: '$2a$10$' + 'a'.repeat(53) }),
    existingUsers().map((user, index) => index ? user : { ...user, uuid: 'invalid' }),
  ];
  for (const users of changedUsers) {
    const credentialsFile = await fixture(t);
    const pool = fakePool({ users });
    await assert.rejects(bootstrapCloudUsers(options(pool, credentialsFile)), { code: 'UNEXPECTED_USERS' });
    assert.equal(pool.inserted.length, 0);
  }
});

test('refuses unexpected database, missing schema, nontransactional tables or another bootstrap', async t => {
  for (const [config, code] of [
    [{ database: 'other' }, 'DATABASE_NOT_ALLOWED'],
    [{ missingTable: 'client_documents' }, 'SCHEMA_NOT_READY'],
    [{ engine: 'MyISAM' }, 'SCHEMA_NOT_READY'],
    [{ acquired: 0 }, 'BOOTSTRAP_BUSY'],
  ]) {
    const pool = fakePool(config);
    await assert.rejects(bootstrapCloudUsers(options(pool, await fixture(t))), { code });
    assert.equal(pool.inserted.length, 0);
  }
});

test('existing output file is never replaced and prevents account creation', async t => {
  const credentialsFile = await fixture(t);
  await writeFile(credentialsFile, 'keep me', { mode: 0o600 });
  const pool = fakePool();
  await assert.rejects(bootstrapCloudUsers(options(pool, credentialsFile)), { code: 'CREDENTIAL_FILE_EXISTS' });
  assert.equal(pool.inserted.length, 0);
  assert.equal(await readFile(credentialsFile, 'utf8'), 'keep me');
});

test('insert failure rolls back all accounts and removes uncommitted credential file', async t => {
  const credentialsFile = await fixture(t);
  const pool = fakePool({ failInsert: 2 });
  await assert.rejects(bootstrapCloudUsers(options(pool, credentialsFile)), error => {
    assert.equal(error.code, 'BOOTSTRAP_FAILED');
    assert.ok(!error.message.includes('PRIVATE DETAILS'));
    return true;
  });
  assert.equal(pool.inserted.length, 0);
  assert.ok(pool.events.some(event => event.action === 'rollback'));
  await assert.rejects(stat(credentialsFile), { code: 'ENOENT' });
});

test('uncertain commit retains private credentials and reports only a safe message', async t => {
  const credentialsFile = await fixture(t);
  const pool = fakePool({ failCommit: true });
  await assert.rejects(bootstrapCloudUsers(options(pool, credentialsFile)), { code: 'COMMIT_OUTCOME_UNKNOWN' });
  assert.equal((await stat(credentialsFile)).mode & 0o777, 0o600);
  assert.ok((await readFile(credentialsFile, 'utf8')).includes('admin_demo\tADMIN\t'));
});
