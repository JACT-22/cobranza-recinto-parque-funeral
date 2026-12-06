#!/usr/bin/env node
import { randomBytes, randomUUID } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';
import mysql from 'mysql2/promise';

// This command intentionally does not load dotenv or import the API server.
export const BOOTSTRAP_USERS = Object.freeze([
  Object.freeze({ username: 'admin_demo', name: 'Administrador Recinto', role: 'ADMIN' }),
  Object.freeze({ username: 'agente_demo_1', name: 'Cobrador 01', role: 'COBRADOR' }),
  Object.freeze({ username: 'agente_demo_2', name: 'Cobrador 02', role: 'COBRADOR' }),
  Object.freeze({ username: 'agente_demo_3', name: 'Cobrador 03', role: 'COBRADOR' }),
]);
const BUSINESS_TABLES = Object.freeze([
  'clients', 'contracts', 'payments', 'receivables', 'payment_items',
  'contract_documents', 'contract_signatures', 'client_documents',
]);
const REQUIRED_TABLES = Object.freeze(['users', ...BUSINESS_TABLES]);
const LOCK_NAME = 'recinto_cobranza:bootstrap-cloud-users:v1';
const VALID_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BCRYPT_HASH = /^\$2[aby]\$(\d{2})\$[./A-Za-z0-9]{53}$/;

export class BootstrapError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BootstrapError';
    this.code = code;
  }
}

function fail(code, message) { throw new BootstrapError(code, message); }

function validateCredentialsPath(file) {
  if (typeof file !== 'string' || !file.trim() || !path.isAbsolute(file) ||
      file.includes('\0') || file.endsWith(path.sep)) {
    fail('INVALID_CREDENTIALS_FILE', 'Se requiere --credentials-file con una ruta absoluta de archivo.');
  }
  return file;
}

export function parseBootstrapArgs(args) {
  let confirmEmptyDatabase = false;
  let credentialsFile;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--confirm-empty-database' && !confirmEmptyDatabase) {
      confirmEmptyDatabase = true;
    } else if (args[i] === '--credentials-file' && credentialsFile === undefined &&
               args[i + 1] && !args[i + 1].startsWith('--')) {
      credentialsFile = args[++i];
    } else {
      fail('INVALID_ARGUMENTS', 'Argumentos inválidos. Use --confirm-empty-database --credentials-file /tmp/accesos-nube.txt.');
    }
  }
  if (!confirmEmptyDatabase) fail('CONFIRMATION_REQUIRED', 'Falta --confirm-empty-database.');
  return { confirmEmptyDatabase, credentialsFile: validateCredentialsPath(credentialsFile) };
}

export function loadBootstrapConfig(env) {
  if (env.NODE_ENV !== 'production') fail('PRODUCTION_REQUIRED', 'Este comando sólo se permite con NODE_ENV=production.');
  if (env.DB_NAME !== 'recinto_cobranza') fail('DATABASE_NOT_ALLOWED', 'Este comando sólo se permite para DB_NAME=recinto_cobranza.');
  for (const key of ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASS']) {
    if (typeof env[key] !== 'string' || !env[key].trim()) fail('DATABASE_CONFIG_REQUIRED', `Falta la variable ${key}.`);
  }
  const port = Number(env.DB_PORT);
  if (!/^\d+$/.test(env.DB_PORT) || !Number.isInteger(port) || port < 1 || port > 65535) {
    fail('INVALID_DATABASE_PORT', 'DB_PORT debe ser un puerto válido.');
  }
  return {
    host: env.DB_HOST, port, user: env.DB_USER, password: env.DB_PASS,
    database: env.DB_NAME, timezone: 'Z', connectionLimit: 1,
    multipleStatements: false, connectTimeout: 10000,
  };
}

function adequateHash(value) {
  const match = BCRYPT_HASH.exec(String(value || ''));
  return Boolean(match && Number(match[1]) >= 12 && Number(match[1]) <= 31);
}

function expectedUsersOnly(rows) {
  if (rows.length !== BOOTSTRAP_USERS.length) return false;
  const seen = new Set();
  return rows.every(row => {
    const expected = BOOTSTRAP_USERS.find(user => user.username === row.username);
    if (!expected || seen.has(row.username) || row.role !== expected.role ||
        Number(row.active) !== 1 || !VALID_UUID.test(String(row.uuid || '')) ||
        !adequateHash(row.password_hash)) return false;
    seen.add(row.username);
    return true;
  });
}

export function generateBootstrapPassword() {
  return randomBytes(24).toString('base64url');
}

function credentialText(records, createdAt) {
  return [
    'RECINTO PARQUE FUNERAL - ACCESOS INICIALES DE NUBE',
    `Creado: ${createdAt.toISOString()}`,
    'Archivo confidencial. Guárdelo en un lugar privado y no lo incorpore al repositorio.',
    'Estas contraseñas sólo se generan en el alta inicial; repetir el comando no las cambia.',
    '',
    'USUARIO\tROL\tCONTRASEÑA',
    ...records.map(record => `${record.username}\t${record.role}\t${record.password}`),
    '',
  ].join('\n');
}

/**
 * Creates all four accounts in one transaction. The API should remain stopped
 * during bootstrap. Serializable locking reads also prevent activity being
 * inserted after the empty-database checks while this transaction is open.
 * The result never contains a password and no password is sent to stdout.
 */
export async function bootstrapCloudUsers({
  pool, credentialsFile, confirmEmptyDatabase,
  hashPassword = (password, rounds) => bcrypt.hash(password, rounds),
  makePassword = generateBootstrapPassword, makeUuid = randomUUID,
  now = () => new Date(), fileSystem = { open, unlink },
}) {
  if (confirmEmptyDatabase !== true) fail('CONFIRMATION_REQUIRED', 'Falta la confirmación de base vacía.');
  validateCredentialsPath(credentialsFile);
  const connection = await pool.getConnection();
  let locked = false;
  let transactionOpen = false;
  let fileCreated = false;
  let fileHandle;
  let commitStarted = false;
  try {
    const [[lock]] = await connection.query('SELECT GET_LOCK(?, 0) AS acquired', [LOCK_NAME]);
    if (Number(lock?.acquired) !== 1) fail('BOOTSTRAP_BUSY', 'Otra inicialización está en curso. No se realizaron cambios.');
    locked = true;
    await connection.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
    await connection.beginTransaction();
    transactionOpen = true;
    const [[database]] = await connection.query('SELECT DATABASE() AS database_name');
    if (database?.database_name !== 'recinto_cobranza') fail('DATABASE_NOT_ALLOWED', 'La conexión no está en la base permitida.');
    const [tables] = await connection.query(
      'SELECT TABLE_NAME AS table_name, ENGINE AS engine FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?)',
      [REQUIRED_TABLES],
    );
    if (REQUIRED_TABLES.some(name => !tables.some(table => table.table_name === name && table.engine === 'InnoDB'))) {
      fail('SCHEMA_NOT_READY', 'Falta el esquema esperado o hay tablas sin transacciones InnoDB. No se creó ni modificó el esquema.');
    }
    const [users] = await connection.query('SELECT uuid, username, role, active, password_hash FROM users ORDER BY id FOR UPDATE');
    for (const table of BUSINESS_TABLES) {
      // Table names come exclusively from the fixed list above, never from input.
      const [rows] = await connection.query(`SELECT id FROM \`${table}\` LIMIT 1 FOR UPDATE`);
      if (rows.length) fail('DATABASE_NOT_EMPTY', 'La base contiene actividad o documentos. Inicialización rechazada sin cambios.');
    }
    if (users.length) {
      if (!expectedUsersOnly(users)) fail('UNEXPECTED_USERS', 'Los usuarios existentes no coinciden con las cuatro cuentas activas esperadas. No se cambiaron credenciales.');
      await connection.commit();
      transactionOpen = false;
      return { created: false, usernames: BOOTSTRAP_USERS.map(user => user.username) };
    }

    const records = [];
    const passwords = new Set();
    for (const user of BOOTSTRAP_USERS) {
      const password = makePassword();
      if (typeof password !== 'string' || !/^[A-Za-z0-9_-]{20,64}$/.test(password) || passwords.has(password)) {
        fail('PASSWORD_GENERATION_FAILED', 'No se generaron contraseñas válidas y diferentes.');
      }
      passwords.add(password);
      const passwordHash = await hashPassword(password, 12);
      if (!adequateHash(passwordHash)) fail('PASSWORD_HASH_FAILED', 'No se pudo proteger una contraseña.');
      records.push({ ...user, uuid: makeUuid(), password, passwordHash });
    }

    // Exclusive creation refuses an existing file or symlink. No credentials
    // are ever passed as CLI arguments, printed, or put in a world-readable file.
    fileHandle = await fileSystem.open(credentialsFile, 'wx', 0o600);
    fileCreated = true;
    await fileHandle.chmod(0o600);
    await fileHandle.writeFile(credentialText(records, now()), 'utf8');
    await fileHandle.sync();
    await fileHandle.close();
    fileHandle = undefined;
    for (const record of records) {
      await connection.execute(
        'INSERT INTO users (uuid, name, username, password_hash, role, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, NOW(6), NOW(6))',
        [record.uuid, record.name, record.username, record.passwordHash, record.role],
      );
    }
    // Keep the credential file if COMMIT's acknowledgement is lost: the database
    // may already have committed. A rerun never resets or recreates accounts.
    commitStarted = true;
    await connection.commit();
    transactionOpen = false;
    return { created: true, usernames: records.map(record => record.username), credentialsFile };
  } catch (error) {
    if (transactionOpen) {
      try { await connection.rollback(); } catch {}
    }
    if (fileHandle) {
      try { await fileHandle.close(); } catch {}
      fileHandle = undefined;
    }
    if (fileCreated && !commitStarted) {
      try { await fileSystem.unlink(credentialsFile); }
      catch { fail('CREDENTIAL_FILE_CLEANUP_REQUIRED', 'La inicialización falló; revise el archivo privado de accesos antes de reintentar. No use sus credenciales hasta verificar la base.'); }
    }
    if (commitStarted) fail('COMMIT_OUTCOME_UNKNOWN', 'No se confirmó el resultado final. Se conservó el archivo privado de accesos; verifique la base antes de reintentar.');
    if (error instanceof BootstrapError) throw error;
    if (error?.code === 'EEXIST') fail('CREDENTIAL_FILE_EXISTS', 'El archivo de accesos ya existe. No se sobrescribió y no se crearon usuarios.');
    fail('BOOTSTRAP_FAILED', 'No se completó la inicialización. Se revirtieron los cambios pendientes. Revise conexión, esquema y permisos sin publicar secretos.');
  } finally {
    if (locked) {
      try { await connection.query('SELECT RELEASE_LOCK(?)', [LOCK_NAME]); } catch {}
    }
    connection.release();
  }
}

export async function main(args = process.argv.slice(2), env = process.env) {
  const options = parseBootstrapArgs(args);
  const config = loadBootstrapConfig(env);
  const pool = mysql.createPool(config);
  try {
    const result = await bootstrapCloudUsers({ pool, ...options });
    console.log(result.created
      ? 'Se crearon cuatro cuentas. Los accesos se guardaron únicamente en el archivo privado indicado (0600).'
      : 'Las cuatro cuentas activas ya existen. No se cambiaron contraseñas ni se escribió el archivo de accesos.');
  } finally { await pool.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    const safe = error instanceof BootstrapError ? error : new BootstrapError('CONNECTION_FAILED', 'No se pudo iniciar la conexión o cerrar la operación. Revise el servicio sin publicar secretos.');
    console.error(`${safe.code}: ${safe.message}`);
    process.exitCode = 1;
  });
}
