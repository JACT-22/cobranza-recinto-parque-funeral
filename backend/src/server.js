// backend/src/server.js
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import mysql from 'mysql2/promise';
import { z } from 'zod';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';
import { pathToFileURL } from 'node:url';

import ticketsRouter from './routes/tickets.js';
import paymentsRouter from './routes/payments.js';
import adminRouter from './routes/admin.js';
import { requireAuth } from './auth.js';
import { loadRuntimeConfig } from './lib/runtimeConfig.js';
import { createLoginThrottle } from './lib/loginThrottle.js';
import { logError } from './lib/logError.js';
import { isAdminRole } from './lib/roles.js';

dayjs.extend(utc);
dayjs.extend(timezone);

export function createApp({ config = loadRuntimeConfig(), db } = {}) {
const app = express();
app.set('trust proxy', config.trustProxy);

// ---- Middlewares globales ----
app.use(cors({
  origin: (origin, callback) => callback(null, !origin || config.corsOrigins.includes(origin)),
  credentials: true,
}));
app.use(express.json({ limit: '1mb' }));

// ---- Rutas ----
// WhatsApp receipt sending is intentionally disabled until a later release.
app.use('/api/v1/tickets', requireAuth, ticketsRouter);
app.use('/api/v1/payments', requireAuth, paymentsRouter);
app.use('/api/v1/admin', requireAuth, adminRouter);

// ---- Pool MySQL ----
const pool = db || mysql.createPool({
  ...config.database,
  waitForConnections: true,
  connectionLimit: 10,
  timezone: 'Z',
});
app.set('db', pool);

app.get('/api/v1/health', async (req, res) => {
  let timer;
  res.setHeader('Cache-Control', 'no-store');
  try {
    await Promise.race([
      pool.query('SELECT 1'),
      new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('Health check timed out')), 3000); }),
    ]);
    res.status(200).json({ status: 'ok' });
  } catch {
    res.status(503).json({ status: 'unavailable' });
  } finally { clearTimeout(timer); }
});

// ---- Auth ----
const signToken = (user) =>
  jwt.sign(
    { sub: user.uuid, role: user.role, name: user.name },
    config.jwtSecret,
    { expiresIn: '2h' }
  );

const loginSchema = z.object({
  username: z.string().min(3),
  password: z.string().min(3),
});

app.post('/api/v1/auth/login', createLoginThrottle(config.loginThrottle), async (req, res, next) => {
  try {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success)
    return res
      .status(400)
      .json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid payload' } });

  const { username, password } = parsed.data;
  const [rows] = await pool.query(
    'SELECT * FROM users WHERE username=? AND active=1 LIMIT 1',
    [username]
  );
  if (!rows.length)
    return res
      .status(401)
      .json({ error: { code: 'UNAUTHORIZED', message: 'Invalid credentials' } });

  const u = rows[0];
  const ok = await bcrypt.compare(password, u.password_hash);
  if (!ok)
    return res
      .status(401)
      .json({ error: { code: 'UNAUTHORIZED', message: 'Invalid credentials' } });

  const token = signToken(u);
  return res.json({
    access_token: token,
    user: { uuid: u.uuid, role: u.role, name: u.name },
  });
  } catch (error) { next(error); }
});

// --- Clients ---
app.get('/api/v1/clients', requireAuth, async (req, res) => {
  try {
    const [[actor]] = await pool.query('SELECT uuid, role, active FROM users WHERE uuid = ? LIMIT 1', [req.user.sub]);
    if (!actor?.active || actor.role !== req.user.role) {
      return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'User account is inactive' } });
    }
    if (!isAdminRole(actor.role) && actor.role !== 'COBRADOR') {
      return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'User cannot view client accounts' } });
    }
    const [rows] = isAdminRole(actor.role)
      ? await pool.query(`SELECT c.uuid,c.name,c.contract_number,c.phone,c.address,c.neighborhood,c.city,
                                 assigned.name AS collector_name,
                                 COALESCE((SELECT SUM(r.total-r.paid_amount) FROM receivables r WHERE r.client_id=c.id AND r.status <> 'cancelado'),c.current_balance) AS current_balance
                            FROM clients c LEFT JOIN users assigned ON assigned.id=c.collector_id ORDER BY c.name`)
      : await pool.query(
        `SELECT c.uuid,c.name,c.contract_number,c.phone,c.address,c.neighborhood,c.city,
                COALESCE((SELECT SUM(r.total-r.paid_amount) FROM receivables r WHERE r.client_id=c.id AND r.status <> 'cancelado'),c.current_balance) AS current_balance
           FROM clients c
         JOIN users u ON u.id = c.collector_id
         WHERE u.uuid = ? AND u.active = 1 ORDER BY c.name`,
        [req.user.sub]
      );
    res.json(rows);
  } catch (err) {
    logError('clients', err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected error' }});
  }
});

app.get('/api/v1/clients/:uuid/receivables', requireAuth, async (req, res) => {
  try {
    const [[actor]] = await pool.query('SELECT id, uuid, role, active FROM users WHERE uuid = ? LIMIT 1', [req.user.sub]);
    if (!actor?.active || actor.role !== req.user.role) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'User account is inactive' } });
    if (!isAdminRole(actor.role) && actor.role !== 'COBRADOR') return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'User cannot view receivables' } });
    const [[client]] = await pool.query('SELECT id, collector_id FROM clients WHERE uuid = ? LIMIT 1', [req.params.uuid]);
    if (!client) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Client not found' } });
    if (!isAdminRole(actor.role) && client.collector_id !== actor.id) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Client is not assigned to this collector' } });
    const [rows] = await pool.query(
      `SELECT id, installment_number, concept, product_name, folio, due_date, total, paid_amount,
              (total-paid_amount) AS balance
         FROM receivables
        WHERE client_id = ? AND status NOT IN ('pagado','cancelado') AND total > paid_amount
        ORDER BY due_date ASC, installment_number ASC`,
      [client.id]
    );
    res.json(rows);
  } catch (err) {
    logError('receivables', err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected error' } });
  }
});


// ---- Manejo de errores ----
app.use((err, req, res, next) => {
  logError('api', err);
  // Express's fallback handler may print a raw stack even in production.
  // A partially sent response must be closed without forwarding the error.
  if (res.headersSent) { res.destroy(); return; }
  res
    .status(500)
    .json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected error' } });
});

return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadRuntimeConfig();
  createApp({ config }).listen(config.port, () => {
    console.log(`API listening on port ${config.port}`);
  });
}
