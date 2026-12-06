import { isAdminRole } from '../lib/roles.js';
// backend/src/routes/payments.js
import { Router } from "express";
import { v4 as uuidv4 } from "uuid";
import { z } from "zod";

const router = Router();

const paymentSchema = z.object({
  client_uuid: z.string().uuid(),
  receivable_id: z.number().int().positive().nullable().optional(),
  amount: z.union([z.number(), z.string()]).transform(Number)
    .refine(Number.isFinite).refine(value => value > 0 && value <= 9999999999.99)
    .refine(value => Number(value.toFixed(2)) === value),
  notes: z.string().max(255).optional().default(''),
  device_local_ts: z.string().max(40).datetime({ offset: true })
    .refine(value => Number.isFinite(Date.parse(value))),
});

router.post("/", async (req, res, next) => {
  const idk = req.headers["idempotency-key"];
  if (!idk || !/^[\w-]{8,64}$/.test(idk)) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Idempotency-Key header is required' } });

  const parsed = paymentSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Check the client, amount, notes and payment date' } });

  const pool = req.app.get("db");
  const { client_uuid, receivable_id, amount, notes, device_local_ts } = parsed.data;

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [[actor]] = await conn.query('SELECT id, role, active FROM users WHERE uuid = ? LIMIT 1', [req.user.sub]);
    if (!actor || !actor.active || actor.role !== req.user.role || (!isAdminRole(actor.role) && actor.role !== 'COBRADOR')) {
      await conn.rollback();
      return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'User cannot register payments' } });
    }

    // Serialize before looking up retries. A locking read below must observe an
    // original operation that committed while this request waited for the folio.
    const [cfgRows] = await conn.query("SELECT * FROM tickets_config WHERE series=? FOR UPDATE", ["A"]);
    if (!cfgRows.length) {
      await conn.query(
        "INSERT INTO tickets_config (uuid, series, current_number, header_name, header_rfc, header_address, header_phone, created_at, updated_at) VALUES (?,?,?,?,?,?,?,NOW(6),NOW(6))",
        [uuidv4(), "A", 0, "RECINTO PARQUE FUNERAL", "recintoparquefuneral.com.mx", "Carretera Estatal Jiménez–Camargo km 77 S/N, Col. Tierra y Libertad, Jiménez, Chihuahua, C.P. 33984", "+52 629 101 7230"]
      );
    }
    const [[cfg]] = await conn.query("SELECT * FROM tickets_config WHERE series=? FOR UPDATE", ["A"]);

    // A retry of the same operation returns its original receipt and never creates another payment.
    const [[existing]] = await conn.query(
      `SELECT p.uuid, p.client_id, p.collector_id, p.amount, p.ticket_series, p.ticket_number, p.origin,
              pi.receivable_id, c.uuid AS client_uuid
       FROM payments p JOIN clients c ON c.id = p.client_id
       LEFT JOIN payment_items pi ON pi.payment_id = p.id
       WHERE p.idempotency_key = ? LIMIT 1 FOR UPDATE`, [idk]
    );
    if (existing) {
      if (existing.client_uuid !== client_uuid || Number(existing.amount) !== amount || (existing.receivable_id || null) !== (receivable_id || null)) {
        await conn.rollback();
        return res.status(409).json({ error: { code: 'IDEMPOTENCY_CONFLICT', message: 'This payment reference belongs to another amount or client' } });
      }
      if (!isAdminRole(actor.role) && existing.collector_id !== actor.id) {
        await conn.rollback();
        return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Payment belongs to another collector' } });
      }
      await conn.commit();
      const folio = `${existing.ticket_series}-${existing.ticket_number}`;
      return res.json({
        payment_uuid: existing.uuid,
        ticket_folio: folio,
        ticket_pdf_url: `/api/v1/tickets/folio/${existing.ticket_series}/${existing.ticket_number}/pdf`,
        ticket_print_url: `/api/v1/tickets/folio/${existing.ticket_series}/${existing.ticket_number}/print`,
        letter_receipt_pdf_url: `/api/v1/tickets/folio/${existing.ticket_series}/${existing.ticket_number}/letter.pdf`,
        origin: existing.origin,
        whatsapp_status: 'DISABLED',
        already_recorded: true,
      });
    }

    // Allocate a new folio only after ruling out an already committed retry.
    const nextNumber = Number(cfg.current_number) + 1;
    await conn.query("UPDATE tickets_config SET current_number=?, updated_at=NOW(6) WHERE id=?", [
      nextNumber,
      cfg.id,
    ]);

    // 2) Obtener cliente
    const [[client]] = await conn.query("SELECT * FROM clients WHERE uuid=? LIMIT 1 FOR UPDATE", [client_uuid]);
    if (!client) {
      await conn.rollback();
      return res.status(404).json({ error: "Client not found" });
    }
    if (!isAdminRole(actor.role) && (actor.role !== 'COBRADOR' || client.collector_id !== actor.id)) {
      await conn.rollback();
      return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Client is not assigned to this collector' } });
    }

    const [[contract]] = await conn.query(
      'SELECT id, status FROM contracts WHERE client_id = ? LIMIT 1 FOR UPDATE', [client.id]
    );
    if (!contract || contract.status !== 'active') {
      await conn.rollback();
      return res.status(409).json({ error: { code: 'CONTRACT_NOT_ACTIVE', message: 'El cliente no tiene un contrato activo para recibir abonos.' } });
    }

    const [openReceivables] = await conn.query(
      `SELECT id, total, paid_amount FROM receivables
        WHERE client_id = ? AND contract_id = ? AND status NOT IN ('pagado','cancelado') AND total > paid_amount
        ORDER BY due_date ASC, installment_number ASC FOR UPDATE`,
      [client.id, contract.id]
    );
    if (!openReceivables.length) {
      await conn.rollback();
      return res.status(409).json({ error: { code: 'NO_PENDING_RECEIVABLES', message: 'El contrato no tiene cuotas pendientes. No se puede registrar otro abono.' } });
    }
    if (!receivable_id) {
      await conn.rollback();
      return res.status(400).json({ error: { code: 'RECEIVABLE_REQUIRED', message: 'Selecciona la cuota a la que aplicar este abono.' } });
    }
    let selectedReceivable = null;
    if (receivable_id) {
      selectedReceivable = openReceivables.find(row => Number(row.id) === receivable_id);
      if (!selectedReceivable) {
        await conn.rollback();
        return res.status(404).json({ error: { code: 'RECEIVABLE_NOT_FOUND', message: 'La cuota no está pendiente para este cliente.' } });
      }
      const remainingCents = Math.round((Number(selectedReceivable.total) - Number(selectedReceivable.paid_amount)) * 100);
      if (Math.round(amount * 100) > remainingCents) {
        await conn.rollback();
        return res.status(400).json({ error: { code: 'AMOUNT_EXCEEDS_RECEIVABLE', message: 'El abono no puede superar el saldo pendiente de la cuota seleccionada.' } });
      }
    }

    // 3) Insertar pago
    const payment_uuid = uuidv4();
    const [paymentResult] = await conn.query(
      "INSERT INTO payments (uuid, client_id, collector_id, amount, notes, device_local_ts, server_ts, ticket_series, ticket_number, sync_state, origin, idempotency_key, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NOW(6),NOW(6))",
      [
        payment_uuid,
        client.id,
        actor.id,
        amount,
        notes || null,
        new Date(device_local_ts),
        new Date(),
        "A",
        nextNumber,
        "SYNCED",
        isAdminRole(actor.role) ? 'WEB' : 'APP',
        idk,
      ]
    );

    if (selectedReceivable) {
      await conn.query('INSERT INTO payment_items (payment_id, receivable_id, amount_applied) VALUES (?,?,?)', [
        paymentResult.insertId,
        selectedReceivable.id,
        amount,
      ]);
      const paidAmount = Number(selectedReceivable.paid_amount) + amount;
      const nextStatus = Math.round(paidAmount * 100) >= Math.round(Number(selectedReceivable.total) * 100) ? 'pagado' : 'parcial';
      await conn.query('UPDATE receivables SET paid_amount = ?, status = ?, updated_at = NOW() WHERE id = ?', [paidAmount, nextStatus, selectedReceivable.id]);
    }

    await conn.commit();

    const ticket_folio = `A-${nextNumber}`;

    return res.json({
      payment_uuid,
      ticket_folio,
      ticket_pdf_url: `/api/v1/tickets/folio/A/${nextNumber}/pdf`,
      ticket_print_url: `/api/v1/tickets/folio/A/${nextNumber}/print`,
      letter_receipt_pdf_url: `/api/v1/tickets/folio/A/${nextNumber}/letter.pdf`,
      origin: isAdminRole(actor.role) ? 'WEB' : 'APP',
      whatsapp_status: 'DISABLED',
    });
  } catch (err) {
    try {
      await conn.rollback();
    } catch {}
    next(err);
  } finally {
    conn.release();
  }
});

export default router;
