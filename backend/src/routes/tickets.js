import { isAdminRole } from '../lib/roles.js';

import { Router } from 'express';
import { createLetterReceiptPdf } from '../lib/letterReceiptPdf.js';
import { createCollectorTicketPdf } from '../lib/collectorTicketPdf.js';
import { logError } from '../lib/logError.js';
import { loadReceiptFinancialSnapshot } from '../lib/receiptFinancialSnapshot.js';

export function createTicketsRouter({ letterPdf = createLetterReceiptPdf, thermalPdf = createCollectorTicketPdf } = {}) {
const router = Router();
router.param('series', (req, res, next, value) => {
  if (!/^[A-Za-z0-9]{1,10}$/.test(value)) return res.status(400).json({ error: { code: 'INVALID_REFERENCE', message: 'La referencia del recibo no es válida.' } });
  next();
});
router.param('number', (req, res, next, value) => {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) return res.status(400).json({ error: { code: 'INVALID_REFERENCE', message: 'La referencia del recibo no es válida.' } });
  next();
});

router.get('/folio/:series/:number/letter.pdf', async (req, res, next) => {
  try {
    const pool = req.app.get('db');
    const [[record]] = await pool.query(
      `SELECT p.id AS payment_id, p.amount AS payment_amount, p.notes, p.server_ts, p.origin,
              p.ticket_series, p.ticket_number, p.collector_id,
              c.id AS client_id, c.name AS client_name, c.contract_number, c.phone AS client_phone,
              c.email AS client_email, c.address, c.neighborhood, c.city, c.state, c.postal_code,
              u.name AS payment_collector_name, assigned_collector.name AS assigned_collector_name,
              co.id AS contract_id, co.start_date, co.end_date, co.total_amount, co.down_payment,
              co.installment_count, co.payment_frequency, co.lot_type, co.lot_code,
              pr.name AS product_name,
              r.installment_number, r.concept AS payment_concept, r.due_date AS payment_due_date,
              COALESCE(pi.amount_applied, p.amount) AS amount_applied,
              cfg.header_name, cfg.header_address, cfg.header_phone, cfg.header_rfc
         FROM payments p
         JOIN clients c ON c.id = p.client_id
         JOIN users u ON u.id = p.collector_id
         LEFT JOIN users assigned_collector ON assigned_collector.id = c.collector_id
         LEFT JOIN payment_items pi ON pi.payment_id = p.id
         LEFT JOIN receivables r ON r.id = pi.receivable_id
         LEFT JOIN contracts co ON co.client_id = c.id
         LEFT JOIN products pr ON pr.id = co.product_id
         LEFT JOIN tickets_config cfg ON cfg.series = p.ticket_series
        WHERE p.ticket_series = ? AND p.ticket_number = ?
        LIMIT 1`,
      [req.params.series, Number(req.params.number)]
    );
    if (!record) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No se encontró el pago.' } });
    if (!record.contract_id) return res.status(404).json({ error: { code: 'CONTRACT_NOT_FOUND', message: 'Este pago no está asociado a un contrato.' } });

    const [[actor]] = await pool.query('SELECT id, role, active FROM users WHERE uuid = ? LIMIT 1', [req.user.sub]);
    if (!actor?.active || actor.role !== req.user.role || (!isAdminRole(actor.role) && actor.role !== 'COBRADOR')) {
      return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'No se puede consultar este recibo.' } });
    }
    if (!isAdminRole(actor.role) && record.collector_id !== actor.id) {
      return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'El recibo pertenece a otro cobrador.' } });
    }

    const snapshot = await loadReceiptFinancialSnapshot(pool, {
      contractId: record.contract_id, paymentId: record.payment_id, totalAmount: record.total_amount,
    });
    const receipt = await letterPdf({
      payment: {
        ...record,
        payment_amount: Number(record.payment_amount),
        amount_applied: Number(record.amount_applied),
        amortized_after_payment: snapshot.amortizedAfterPayment,
        down_paid_after: snapshot.downPaidAfterPayment,
        concept: record.payment_concept,
        forma_pago: 'Efectivo',
      },
      client: {
        name: record.client_name, contract_number: record.contract_number,
        phone: record.client_phone, email: record.client_email,
        address: record.address, neighborhood: record.neighborhood,
        city: record.city, state: record.state, postal_code: record.postal_code,
      },
      contract: {
        product_name: record.product_name, lot_type: record.lot_type, lot_code: record.lot_code,
        start_date: record.start_date, end_date: record.end_date,
        total_amount: Number(record.total_amount), down_payment: Number(record.down_payment),
        installment_count: Number(record.installment_count), payment_frequency: record.payment_frequency,
        period_amount: snapshot.periodAmount, paid_installments: snapshot.paidInstallments,
      },
      collector: { name: record.assigned_collector_name || '—' },
      company: {
        name: record.header_name || 'RECINTO PARQUE FUNERAL, S.A. DE C.V.',
        address: record.header_address || 'Carretera Estatal Jiménez–Camargo km 77 S/N, Col. Tierra y Libertad, Jiménez, Chihuahua, C.P. 33984',
        phone: record.header_phone || '+52 629 101 7230',
        website: record.header_rfc || 'recintoparquefuneral.com.mx',
      },
      schedule: snapshot.schedule,
    });
    const folio = `${record.ticket_series}-${String(record.ticket_number).padStart(6, '0')}`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename="recibo-carta-${folio}.pdf"`);
    res.send(receipt);
  } catch (error) { next(error); }
});

/** Utilidad: elige el primer campo existente con valor válido */
function pick(obj, keys, fallback = '') {
  for (const k of keys) {
    if (obj && Object.prototype.hasOwnProperty.call(obj, k) && obj[k] != null && obj[k] !== '') {
      return obj[k];
    }
  }
  return fallback;
}

/** Convierte "\n" literales a saltos reales y limpia espacios */
function norm(s) {
  return (s || '').toString().replaceAll('\\n', '\n').trim();
}

/**
 * GET /api/v1/tickets/folio/:series/:number/pdf
 */
router.get('/folio/:series/:number/pdf', async (req, res, next) => {
  try {
    const pool = req.app.get('db');
    const { series, number } = req.params;
    const folioNum = Number(number);

    // 1) Pago por serie/folio
    const [payRows] = await pool.query(
      `SELECT * FROM payments WHERE ticket_series = ? AND ticket_number = ? LIMIT 1`,
      [series, folioNum]
    );
    if (!payRows.length) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Ticket no encontrado' }});
    }
    const pay = payRows[0];

    const [[actor]] = await pool.query(
      'SELECT id, role, active FROM users WHERE uuid = ? LIMIT 1', [req.user.sub]
    );
    if (!actor?.active || actor.role !== req.user.role || (!isAdminRole(actor.role) && actor.role !== 'COBRADOR')) {
      return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'User cannot view receipts' } });
    }
    if (!isAdminRole(actor.role) && pay.collector_id !== actor.id) {
      return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Receipt belongs to another collector' } });
    }

    // 2) Cliente y cobrador
    const [[client]] = await pool.query(`SELECT * FROM clients WHERE id = ? LIMIT 1`, [pay.client_id]);
    const [[user]]   = await pool.query(`SELECT * FROM users   WHERE id = ? LIMIT 1`, [pay.collector_id]);
    const [[appliedReceivable]] = await pool.query(
      `SELECT r.installment_number
         FROM payment_items item
         JOIN receivables r ON r.id = item.receivable_id
        WHERE item.payment_id = ? LIMIT 1`,
      [pay.id]
    );
    const [[contract]] = await pool.query(
      `SELECT co.id, co.total_amount, co.payment_frequency, co.installment_count,
              co.down_payment, co.lot_type, co.lot_code, pr.name AS product_name
         FROM contracts co
         LEFT JOIN products pr ON pr.id = co.product_id
        WHERE co.client_id = ? LIMIT 1`,
      [pay.client_id]
    );

    // 3) Config de encabezado
    const [[cfg]] = await pool.query(
      `SELECT header_name, header_rfc, header_address, header_phone, footer_legend
         FROM tickets_config
        WHERE series = ? LIMIT 1`,
      [pay.ticket_series]
    );

    if (!contract) return res.status(404).json({ error: { code: 'CONTRACT_NOT_FOUND', message: 'Este pago no está asociado a un contrato.' } });
    // 4) Both formats use the state after this payment, including reprints.
    const snapshot = await loadReceiptFinancialSnapshot(pool, {
      contractId: contract.id, paymentId: pay.id, totalAmount: contract.total_amount,
    });

    const headerName = norm(pick(cfg, ['header_name'], 'RECINTO PARQUE FUNERAL'));
    const headerWeb = norm(pick(cfg, ['header_rfc'], 'recintoparquefuneral.com.mx'));
    const headerAddress = norm(pick(cfg, ['header_address'], 'Carretera Estatal Jiménez–Camargo km 77 S/N, Col. Tierra y Libertad, Jiménez, Chihuahua, C.P. 33984'));
    const headerPhone = norm(pick(cfg, ['header_phone'], '+52 629 101 7230'));
    const headerEmail = 'contacto@recintoparquefuneral.com.mx';

    // 5) Genera comprobante térmico de 80 mm
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename="ticket-${pay.ticket_series}-${String(pay.ticket_number).padStart(6, '0')}.pdf"`);
    res.setHeader('Content-Encoding', 'identity');
    const ticketPdf = await thermalPdf({
      payment: { ticket_series: pay.ticket_series, ticket_number: pay.ticket_number, amount: Number(pay.amount), notes: pay.notes, server_ts: pay.server_ts, appliedInstallmentNumber: appliedReceivable?.installment_number },
      client: { name: client.name, contract_number: client.contract_number, address: client.address, neighborhood: client.neighborhood, city: client.city, state: client.state, postal_code: client.postal_code },
      collector: { name: pick(user, ['name', 'username'], 'Cobrador') },
      contract: contract ? { ...contract, total_amount: Number(contract.total_amount) } : { total_amount: 0 },
      balance: snapshot.balanceAfterPayment,
      nextDue: snapshot.nextDue,
      company: { name: headerName, website: headerWeb, phone: headerPhone, email: headerEmail, address: headerAddress },
    });
    res.send(ticketPdf);
  } catch (err) {
    logError('ticket-pdf', err);
    next(err);
  }
});

/**
 * GET /api/v1/tickets/folio/:series/:number/print
 */
router.get('/folio/:series/:number/print', async (req, res, next) => {
  try {
  const { series, number } = req.params;
  const pool = req.app.get('db');
  const [[actor]] = await pool.query('SELECT id, role, active FROM users WHERE uuid = ? LIMIT 1', [req.user.sub]);
  if (!actor?.active || actor.role !== req.user.role || (!isAdminRole(actor.role) && actor.role !== 'COBRADOR')) {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'No se puede consultar este recibo.' } });
  }
  const [[payment]] = await pool.query('SELECT collector_id FROM payments WHERE ticket_series = ? AND ticket_number = ? LIMIT 1', [series, Number(number)]);
  if (!payment) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No se encontró el pago.' } });
  if (!isAdminRole(actor.role) && payment.collector_id !== actor.id) {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'El recibo pertenece a otro cobrador.' } });
  }
  const pdfUrl = `/api/v1/tickets/folio/${series}/${number}/pdf`;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'private, no-store');
  res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Imprimiendo ticket ${series}-${number}</title>
  <style>
    html,body { height:100%; margin:0; }
    iframe { width:100%; height:100%; border:0; }
  </style>
</head>
<body>
  <p id="status" style="font:16px system-ui;padding:20px">Preparando recibo…</p>
  <iframe id="pdf" style="display:none;width:100%;height:100%;border:0"></iframe>
  <script>
    (async()=>{
      try {
        const token=localStorage.getItem('token');
        if(!token) throw new Error('Sesión no disponible. Vuelve a iniciar sesión.');
        const response=await fetch('${pdfUrl}',{headers:{Authorization:'Bearer '+token}});
        if(!response.ok) throw new Error('No se pudo recuperar el recibo.');
        const blob=await response.blob();
        const frame=document.getElementById('pdf');
        frame.src=URL.createObjectURL(blob);
        frame.style.display='block';
        document.getElementById('status').remove();
        frame.onload=()=>{frame.contentWindow.focus();frame.contentWindow.print()};
      } catch(e) { document.getElementById('status').textContent=e.message; }
    })();
  </script>
</body>
</html>`);
  } catch (error) { next(error); }
});

return router;
}

export default createTicketsRouter();
