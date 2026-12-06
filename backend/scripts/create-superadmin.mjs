#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';
import mysql from 'mysql2/promise';

export class SuperadminSetupError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new SuperadminSetupError(code, message); };

export function validateSuperadminInput({ username, name, password, confirmation, confirmSuperadmin }) {
  if (confirmSuperadmin !== true) fail('CONFIRMATION_REQUIRED', 'Confirma la creación del acceso SUPERADMIN.');
  if (typeof username !== 'string' || !/^[a-z0-9_]{3,60}$/.test(username)) fail('INVALID_USERNAME', 'El nombre de usuario no es válido.');
  if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 120) fail('INVALID_NAME', 'El nombre no es válido.');
  if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password, 'utf8') > 72 || /[\r\n\0]/.test(password)) {
    fail('INVALID_PASSWORD', 'Usa una contraseña de al menos 8 caracteres y hasta 72 bytes.');
  }
  if (password !== confirmation) fail('PASSWORD_MISMATCH', 'Las contraseñas no coinciden. No se cambió ningún acceso.');
  return { username, name: name.trim(), password };
}

export async function createSuperadmin(connection, input) {
  const account = validateSuperadminInput(input);
  const [[schema]] = await connection.query("SELECT COLUMN_TYPE AS role_type FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'role'");
  if (!schema?.role_type?.includes("'SUPERADMIN'")) fail('MIGRATION_REQUIRED', 'Primero aplica la migración de SUPERADMIN.');
  let committed = false;
  try {
    await connection.beginTransaction();
    const [[existing]] = await connection.query('SELECT uuid, username, name, role, active, password_hash FROM users WHERE username = ? LIMIT 1 FOR UPDATE', [account.username]);
    if (existing) {
      if (existing.role !== 'SUPERADMIN' || !existing.active || !await bcrypt.compare(account.password, existing.password_hash)) {
        fail('ACCOUNT_EXISTS', 'Ese usuario ya existe con otros datos. No se reemplazó ni se cambió su contraseña.');
      }
      await connection.rollback();
      return { created: false, username: existing.username, role: existing.role };
    }
    const uuid = randomUUID();
    const hash = await bcrypt.hash(account.password, 12);
    const [inserted] = await connection.query(
      "INSERT INTO users (uuid, name, username, password_hash, role, active, created_at, updated_at) VALUES (?, ?, ?, ?, 'SUPERADMIN', 1, NOW(6), NOW(6))",
      [uuid, account.name, account.username, hash]
    );
    if (inserted.affectedRows !== 1) fail('INSERT_FAILED', 'No se pudo crear el acceso.');
    const [[saved]] = await connection.query('SELECT uuid, username, name, role, active, password_hash FROM users WHERE uuid = ? LIMIT 1', [uuid]);
    if (!saved || saved.uuid !== uuid || saved.username !== account.username || saved.name !== account.name || saved.role !== 'SUPERADMIN' || !saved.active || !await bcrypt.compare(account.password, saved.password_hash)) {
      fail('VERIFICATION_FAILED', 'No se pudo verificar el acceso.');
    }
    await connection.commit();
    committed = true;
    return { created: true, username: account.username, role: 'SUPERADMIN' };
  } catch (error) {
    if (!committed) { try { await connection.rollback(); } catch {} }
    throw error;
  }
}

export async function main(args = process.argv.slice(2), env = process.env, stdin = process.stdin) {
  const expected = ['--username', '--name', '--confirm-superadmin'];
  const options = {};
  for (let i = 0; i < args.length; i++) {
    if (!expected.includes(args[i]) || options[args[i]] !== undefined) fail('INVALID_ARGUMENTS', 'Argumentos de creación inválidos.');
    const key = args[i];
    options[key] = key === '--confirm-superadmin' ? true : args[++i];
  }
  if (env.NODE_ENV !== 'production' || env.DB_NAME !== 'recinto_cobranza' || !env.DB_HOST || !env.DB_USER || !env.DB_PASS || !/^\d+$/.test(env.DB_PORT || '') || Number(env.DB_PORT) < 1 || Number(env.DB_PORT) > 65535) {
    fail('CONFIGURATION_REQUIRED', 'Usa la configuración privada de producción de Recinto.');
  }
  if (stdin.isTTY) fail('USE_SETUP_HELPER', 'Usa el asistente create-superadmin.sh para introducir y confirmar la contraseña.');
  let contents = '', inputBytes = 0;
  const inputChunks = [];
  for await (const chunk of stdin) {
    const bytes = Buffer.from(chunk);
    inputBytes += bytes.length;
    if (inputBytes > 512) fail('INVALID_INPUT', 'La entrada no es válida.');
    inputChunks.push(bytes);
  }
  contents = Buffer.concat(inputChunks).toString('utf8');
  for (const chunk of inputChunks) chunk.fill(0);
  const lines = contents.split('\n');
  if (lines.length !== 3 || lines[2] !== '') fail('INVALID_INPUT', 'Introduce y confirma la contraseña mediante el asistente.');
  const input = { username: options['--username'], name: options['--name'], confirmSuperadmin: options['--confirm-superadmin'], password: lines[0], confirmation: lines[1] };
  validateSuperadminInput(input);
  const conn = await mysql.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT), user: env.DB_USER, password: env.DB_PASS, database: env.DB_NAME, timezone: 'Z' });
  try { return await createSuperadmin(conn, input); } finally { await conn.end(); contents = ''; input.password = ''; input.confirmation = ''; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(result => { process.stdout.write(JSON.stringify(result) + '\n'); }).catch(error => {
    process.stderr.write((error instanceof SuperadminSetupError ? error.message : 'No se completó la operación. Comprueba el estado del usuario antes de repetirla; un fallo de conexión al confirmar puede tener resultado incierto.') + '\n');
    process.exitCode = 1;
  });
}
