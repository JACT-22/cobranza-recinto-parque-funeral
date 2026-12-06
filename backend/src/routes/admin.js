import express, { Router } from 'express';
import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import { contractPdfTemplateMarker, createContractPdf } from '../lib/contractPdf.js';
import { printMapCacheMarker } from '../lib/clientMapImage.js';
import { clientDocumentsMarker, ClientDocumentPdfError, validateClientDocument } from '../lib/clientDocumentPdf.js';
import { dueDatesFor, installmentAmountsFor } from '../lib/paymentSchedule.js';
import { toContractDate } from '../lib/contractDate.js';
import { isAdminRole } from '../lib/roles.js';

export function createAdminRouter({ contractPdf = createContractPdf } = {}) {
const router = Router();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

async function clientPdfAttachments(db, clientId) {
  const [documents] = await db.query(
    `SELECT document_type, document_side, file_name, mime_type, file_data, file_sha256
       FROM client_documents WHERE client_id = ?`, [clientId]
  );
  return documents;
}

function sendAttachmentError(res, error) {
  if (!(error instanceof ClientDocumentPdfError)) return false;
  res.status(422).json({ error: { code: error.code, message: error.message } });
  return true;
}

router.use(async (req, res, next) => {
  try {
    const pool = req.app.get('db');
    const [[actor]] = await pool.query(
      'SELECT role, active FROM users WHERE uuid = ? LIMIT 1',
      [req.user.sub]
    );
    if (!actor?.active || actor.role !== req.user.role) {
      return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'User account is inactive' } });
    }
    if (!isAdminRole(actor.role)) {
      return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Administrator access required' } });
    }
    next();
  } catch (error) {
    next(error);
  }
});

router.get('/products', async (req, res, next) => {
  try {
    const [rows] = await req.app.get('db').query(
      'SELECT id, uuid, code, name, price FROM products WHERE active = 1 ORDER BY price, name'
    );
    res.json(rows);
  } catch (error) { next(error); }
});

router.get('/collectors', async (req, res, next) => {
  try {
    const [rows] = await req.app.get('db').query(
      "SELECT uuid, name, username FROM users WHERE role = 'COBRADOR' AND active = 1 ORDER BY name"
    );
    res.json(rows);
  } catch (error) { next(error); }
});

router.get('/clients', async (req, res, next) => {
  try {
    const [rows] = await req.app.get('db').query(
      `SELECT c.uuid, c.name, c.contract_number, c.phone, c.email, c.address, c.neighborhood, c.city, c.state, c.postal_code,
              c.latitude, c.longitude, c.location_accuracy_m, c.location_captured_at, c.location_source,
              u.uuid AS collector_uuid, u.name AS collector_name,
              p.name AS product_name, co.start_date, co.end_date,
              co.uuid AS contract_uuid, d.uuid AS contract_document_uuid, d.status AS signature_status,
              co.total_amount, co.down_payment, co.installment_count, co.payment_frequency,
              COALESCE((SELECT SUM(r.total - r.paid_amount) FROM receivables r
                         WHERE r.client_id = c.id AND r.status <> 'cancelado'), c.current_balance) AS current_balance
         FROM clients c
         JOIN users u ON u.id = c.collector_id
         LEFT JOIN contracts co ON co.client_id = c.id AND co.status = 'active'
         LEFT JOIN products p ON p.id = co.product_id
         LEFT JOIN contract_documents d ON d.contract_id = co.id
        ORDER BY c.name`
    );
    res.json(rows);
  } catch (error) { next(error); }
});

function completionStatus(record) {
  if (!record?.contract_uuid || record.contract_status !== 'active') return 'no_active_contract';
  if (!record.contract_document_uuid) return 'missing_pdf';
  return record.signature_status === 'firmado' || record.has_holder_signature ? 'firmado' : 'pendiente_firma';
}

router.get('/clients/:uuid/expediente', async (req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const parsedUuid = z.string().uuid().safeParse(req.params.uuid);
  if (!parsedUuid.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'La referencia del cliente no es válida.' } });
  try {
    const [[record]] = await req.app.get('db').query(
      `SELECT c.uuid, c.name, c.contract_number, c.address, c.neighborhood, c.city, c.state, c.postal_code,
              c.latitude, c.longitude, c.location_accuracy_m, c.location_captured_at, c.location_source,
              co.uuid AS contract_uuid, co.status AS contract_status, d.uuid AS contract_document_uuid,
              d.status AS signature_status, d.document_sha256, co.sales_promoter, p.name AS product_name, co.total_amount, co.down_payment,
              co.installment_count, co.payment_frequency, co.start_date, co.end_date, u.name AS collector_name,
              EXISTS(SELECT 1 FROM contract_signatures s WHERE s.contract_id = co.id AND s.signer_role = 'TITULAR') AS has_holder_signature,
              EXISTS(SELECT 1 FROM contract_signatures s WHERE s.contract_id = co.id AND s.signer_role = 'PROMOTOR') AS has_promoter_signature,
              COALESCE((SELECT SUM(r.total-r.paid_amount) FROM receivables r
                         WHERE r.client_id = c.id AND r.status <> 'cancelado'), c.current_balance) AS current_balance
         FROM clients c LEFT JOIN users u ON u.id = c.collector_id
         LEFT JOIN contracts co ON co.client_id = c.id AND co.status = 'active'
         LEFT JOIN products p ON p.id = co.product_id
         LEFT JOIN contract_documents d ON d.contract_id = co.id
        WHERE c.uuid = ? LIMIT 1`, [parsedUuid.data]
    );
    if (!record) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No se encontró el cliente.' } });
    record.has_holder_signature = Number(record.has_holder_signature) === 1;
    record.has_promoter_signature = Number(record.has_promoter_signature) === 1;
    res.json({ ...record, expediente_status: completionStatus(record) });
  } catch (error) { next(error); }
});

router.put('/clients/:uuid/location', async (req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const parsedUuid = z.string().uuid().safeParse(req.params.uuid);
  const parsed = z.object({
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
    accuracy_m: z.number().finite().min(0).max(100000).nullable(),
    captured_at: z.string().max(40).datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value))),
    source: z.enum(['manual', 'gps']),
  }).strict().safeParse(req.body);
  if (!parsedUuid.success || !parsed.success) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Revisa el pin y los datos de ubicación del cliente.' } });
  }
  let conn;
  try {
    conn = await req.app.get('db').getConnection();
    await conn.beginTransaction();
    const [[reference]] = await conn.query('SELECT id FROM clients WHERE uuid = ? LIMIT 1', [parsedUuid.data]);
    if (!reference) { await conn.rollback(); return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No se encontró el cliente.' } }); }
    // Lock the contract before the client, as signing and attachment upload do.
    // Locking reads observe a signature committed while this request was waiting.
    const [[contract]] = await conn.query(
      `SELECT co.*, p.name AS product_name FROM contracts co
         JOIN products p ON p.id = co.product_id WHERE co.client_id = ? AND co.status = 'active'
        ORDER BY co.id DESC LIMIT 1 FOR UPDATE`, [reference.id]
    );
    const [[client]] = await conn.query(
      `SELECT c.*, u.name AS collector_name FROM clients c
         LEFT JOIN users u ON u.id = c.collector_id WHERE c.id = ? LIMIT 1 FOR UPDATE`, [reference.id]
    );
    if (!client) { await conn.rollback(); return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No se encontró el cliente.' } }); }
    let document;
    let signatures = [];
    if (contract) {
      [[document]] = await conn.query(
        'SELECT id, uuid, status, document_sha256 FROM contract_documents WHERE contract_id = ? LIMIT 1 FOR UPDATE', [contract.id]
      );
      [signatures] = await conn.query(
        'SELECT signer_role FROM contract_signatures WHERE contract_id = ? FOR UPDATE', [contract.id]
      );
    }
    const holderSigned = signatures.some(signature => signature.signer_role === 'TITULAR');
    const frozen = document?.status === 'firmado' || holderSigned;
    const location = {
      latitude: parsed.data.latitude, longitude: parsed.data.longitude,
      location_accuracy_m: parsed.data.accuracy_m, location_captured_at: new Date(parsed.data.captured_at),
      location_source: parsed.data.source,
    };
    await conn.query(
      `UPDATE clients SET latitude = ?, longitude = ?, location_accuracy_m = ?, location_captured_at = ?,
              location_source = ?, updated_at = NOW(6) WHERE id = ?`,
      [location.latitude, location.longitude, location.location_accuracy_m, location.location_captured_at, location.location_source, client.id]
    );
    let refreshed = false;
    let documentHash = document?.document_sha256 ?? null;
    if (contract?.status === 'active' && document?.status === 'pendiente_firma' && !frozen) {
      const [signatureRows] = await conn.query(
        'SELECT signer_role, signature_png, signed_at, accepted_privacy_notice FROM contract_signatures WHERE contract_id = ? FOR UPDATE', [contract.id]
      );
      const promoter = signatureRows.find(signature => signature.signer_role === 'PROMOTOR');
      const attachments = await clientPdfAttachments(conn, client.id);
      const pdf = await contractPdf({
        client: { ...client, ...location },
        contract: { ...contract, start_date: toContractDate(contract.start_date), end_date: toContractDate(contract.end_date) },
        product: { name: contract.product_name }, collector: { name: client.collector_name },
        promoterSignature: promoter ? Buffer.from(promoter.signature_png) : undefined,
        promoterSignedAt: promoter?.signed_at, attachments,
      });
      const hash = createHash('sha256').update(pdf).digest('hex');
      const [updated] = await conn.query(
        `UPDATE contract_documents SET pdf_file = ?, document_sha256 = ?, updated_at = NOW(6)
          WHERE id = ? AND status = 'pendiente_firma' AND document_sha256 = ?`, [pdf, hash, document.id, document.document_sha256]
      );
      if (updated.affectedRows !== 1) {
        await conn.rollback();
        return res.status(409).json({ error: { code: 'EXPEDIENTE_CHANGED', message: 'El expediente cambió. Actualiza sus datos antes de guardar la ubicación.' } });
      }
      documentHash = hash;
      refreshed = true;
    }
    await conn.commit();
    res.json({
      ...location,
      signature_status: document?.status ?? null,
      has_holder_signature: holderSigned,
      has_promoter_signature: signatures.some(signature => signature.signer_role === 'PROMOTOR'),
      // Version token for subsequent edits; holder review still requires GET PDF.
      document_sha256: documentHash,
      expediente_status: completionStatus({ contract_uuid: contract?.uuid, contract_status: contract?.status,
        contract_document_uuid: document?.uuid, signature_status: document?.status, has_holder_signature: holderSigned }),
      pdf_preserved: Boolean(document && !refreshed), pdf_refreshed: refreshed,
      contract_pdf_url: document && contract ? `/api/v1/admin/contracts/${contract.uuid}/pdf` : null,
    });
  } catch (error) {
    try { await conn?.rollback(); } catch {}
    if (!sendAttachmentError(res, error)) next(error);
  } finally { conn?.release(); }
});

router.get('/clients/:uuid/location', async (req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const parsedUuid = z.string().uuid().safeParse(req.params.uuid);
  if (!parsedUuid.success) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'La referencia del cliente no es válida.' } });
  }
  try {
    const [[client]] = await req.app.get('db').query(
      `SELECT c.uuid, c.name, c.contract_number, c.address, c.neighborhood,
              c.city, c.state, c.postal_code, c.latitude, c.longitude
         FROM clients c WHERE c.uuid = ? LIMIT 1`,
      [parsedUuid.data]
    );
    if (!client) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No se encontró el cliente.' } });
    res.json(client);
  } catch (error) { next(error); }
});

router.post('/clients', async (req, res, next) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(140),
    contract_number: z.string().trim().min(1).max(60),
    phone: z.string().trim().max(30).optional().default(''),
    email: z.string().trim().max(255).refine(value => !value || z.string().email().safeParse(value).success, 'Correo inválido').optional().default(''),
    identification_type: z.string().trim().max(40).optional().default(''),
    identification_number: z.string().trim().max(80).optional().default(''),
    address: z.string().trim().max(255).optional().default(''),
    neighborhood: z.string().trim().max(120).optional().default(''),
    city: z.string().trim().max(120).optional().default(''),
    state: z.string().trim().max(120).optional().default(''),
    postal_code: z.string().trim().max(12).optional().default(''),
    beneficiary_name: z.string().trim().max(140).optional().default(''),
    beneficiary_relationship: z.string().trim().max(80).optional().default(''),
    beneficiary_phone: z.string().trim().max(30).optional().default(''),
    lot_type: z.string().trim().max(120).optional().default(''),
    lot_code: z.string().trim().max(80).optional().default(''),
    sales_promoter: z.string().trim().min(2).max(140),
    promoter_signature_data: z.string().regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/).max(700000),
    observations: z.string().trim().max(2000).optional().default(''),
    client_location: z.object({
      latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180),
      accuracy_m: z.number().min(0).max(100000).nullable(), captured_at: z.string().datetime({ offset: true }),
      source: z.enum(['gps','manual']),
    }).optional(),
    collector_uuid: z.string().uuid(),
    product_id: z.coerce.number().int().positive(),
    start_date: isoDate,
    down_payment: z.coerce.number().finite().min(0).refine(value => Math.round(value * 100) === value * 100, 'Usa máximo dos decimales').default(0),
    payment_frequency: z.enum(['cash', 'monthly', 'biweekly']).default('monthly'),
    installment_count: z.coerce.number().int().min(0).max(240),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Revisa los datos del cliente, producto, enganche y plazo.' } });

  const data = parsed.data;
  const [year, month, day] = data.start_date.split('-').map(Number);
  const start = new Date(Date.UTC(year, month - 1, day));
  if (start.getUTCFullYear() !== year || start.getUTCMonth() !== month - 1 || start.getUTCDate() !== day) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'La fecha de inicio no es válida.' } });
  }

  const conn = await req.app.get('db').getConnection();
  try {
    await conn.beginTransaction();
    const [[collector]] = await conn.query(
      "SELECT id, name FROM users WHERE uuid = ? AND role = 'COBRADOR' AND active = 1 LIMIT 1 FOR UPDATE",
      [data.collector_uuid]
    );
    const [[product]] = await conn.query(
      'SELECT id, name, price FROM products WHERE id = ? AND active = 1 LIMIT 1 FOR UPDATE',
      [data.product_id]
    );
    if (!collector || !product) {
      await conn.rollback();
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Selecciona un producto y cobrador activos.' } });
    }

    const totalCents = Math.round(Number(product.price) * 100);
    const downCents = Math.round(data.down_payment * 100);
    const cash = data.payment_frequency === 'cash';
    if (cash && (downCents !== totalCents || data.installment_count !== 0)) {
      await conn.rollback();
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Para pago de contado, captura el precio completo y cero mensualidades.' } });
    }
    if (!cash && downCents >= totalCents) {
      await conn.rollback();
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'El enganche debe ser menor al precio del producto.' } });
    }
    const financedCents = totalCents - downCents;
    if (!cash) {
      const minimumPeriodCents = data.payment_frequency === 'biweekly' ? 25000 : 50000;
      const maxPayments = Math.floor(financedCents / minimumPeriodCents);
      const minimumPeriodPaymentCents = data.installment_count > 0 ? Math.floor(financedCents / data.installment_count) : 0;
      if (data.installment_count < 1 || data.installment_count > maxPayments || minimumPeriodPaymentCents < minimumPeriodCents) {
        await conn.rollback();
        const periodLabel = data.payment_frequency === 'biweekly' ? 'quincenales de al menos $250.00 ($500.00 al mes)' : 'mensuales de al menos $500.00';
        return res.status(400).json({ error: { code: 'INSTALLMENT_BELOW_MINIMUM', message: `El plazo máximo con ese enganche es de ${maxPayments} pagos para mantener ${periodLabel}.` } });
      }
    }

    const installmentCents = cash ? [] : installmentAmountsFor({ financedCents, installmentCount: data.installment_count });
    const clientUuid = randomUUID();
    const [clientResult] = await conn.query(
      `INSERT INTO clients (uuid, name, contract_number, phone, email, identification_type, identification_number, address, neighborhood, city, state, postal_code, latitude, longitude, location_accuracy_m, location_captured_at, location_source, current_balance, collector_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(6), NOW(6))`,
      [clientUuid, data.name, data.contract_number, data.phone || null, data.email || null, data.identification_type || null,
        data.identification_number || null, data.address || null, data.neighborhood || null, data.city || null,
        data.state || null, data.postal_code || null,
        data.client_location?.latitude ?? null, data.client_location?.longitude ?? null,
        data.client_location?.accuracy_m ?? null, data.client_location?.captured_at ? new Date(data.client_location.captured_at) : null,
        data.client_location?.source ?? null,
        totalCents / 100, collector.id]
    );
    const clientId = clientResult.insertId;
    const dueDates = dueDatesFor({ startDate: data.start_date, frequency: data.payment_frequency, installmentCount: data.installment_count });
    const endDateStr = dueDates.at(-1);
    const contractUuid = randomUUID();
    const [contractResult] = await conn.query(
      `INSERT INTO contracts (uuid, client_id, product_id, beneficiary_name, beneficiary_relationship, beneficiary_phone, lot_type, lot_code, sales_promoter, observations, start_date, end_date, total_amount, down_payment, installment_count, payment_frequency, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NOW(6), NOW(6))`,
      [contractUuid, clientId, product.id, data.beneficiary_name || null, data.beneficiary_relationship || null,
        data.beneficiary_phone || null, data.lot_type || product.name, data.lot_code || null, data.sales_promoter || null,
        data.observations || null, data.start_date, endDateStr, totalCents / 100, downCents / 100,
        data.installment_count, data.payment_frequency]
    );
    const contractId = contractResult.insertId;
    let receivablesCreated = 0;
    if (cash) {
      await conn.query(
        `INSERT INTO receivables (contract_id, installment_number, client_id, agreement_code, concept, product_name, folio, issue_date, due_date, subtotal, tax, total, paid_amount, status, notes)
         VALUES (?, 0, ?, ?, 'Pago contado', ?, ?, ?, ?, ?, 0, ?, 0, 'pendiente', 'Pago total pactado al inicio; registrar el cobro por separado')`,
        [contractId, clientId, data.contract_number, `${product.name} · Contado`, `${data.contract_number}-C`,
          data.start_date, data.start_date, totalCents / 100, totalCents / 100]
      );
      receivablesCreated += 1;
    } else if (downCents > 0) {
      await conn.query(
        `INSERT INTO receivables (contract_id, installment_number, client_id, agreement_code, concept, product_name, folio, issue_date, due_date, subtotal, tax, total, paid_amount, status, notes)
         VALUES (?, 0, ?, ?, 'Enganche', ?, ?, ?, ?, ?, 0, ?, 0, 'pendiente', 'Enganche acordado al inicio del contrato')`,
        [contractId, clientId, data.contract_number, `${product.name} · Enganche`, `${data.contract_number}-E`, data.start_date, data.start_date, downCents / 100, downCents / 100]
      );
      receivablesCreated += 1;
    }
    if (!cash) {
      const prefix = data.payment_frequency === 'biweekly' ? 'Q' : 'M';
      const concept = data.payment_frequency === 'biweekly' ? 'Quincena' : 'Mensualidad';
      for (let i = 0; i < data.installment_count; i++) {
        const amountCents = installmentCents[i];
        const dueDate = dueDates[i];
        const folio = `${data.contract_number}-${prefix}${String(i + 1).padStart(2, '0')}`;
      await conn.query(
        `INSERT INTO receivables (contract_id, installment_number, client_id, agreement_code, concept, product_name, folio, issue_date, due_date, subtotal, tax, total, paid_amount, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 'pendiente')`,
        [contractId, i + 1, clientId, data.contract_number, concept, product.name, folio, data.start_date, dueDate, amountCents / 100, amountCents / 100]
      );
      receivablesCreated += 1;
      }
    }
    const clientPdfData = {
      name: data.name, contract_number: data.contract_number, phone: data.phone, email: data.email,
      identification_type: data.identification_type, identification_number: data.identification_number,
      address: data.address, neighborhood: data.neighborhood, city: data.city, state: data.state, postal_code: data.postal_code,
      latitude: data.client_location?.latitude ?? null, longitude: data.client_location?.longitude ?? null,
      location_accuracy_m: data.client_location?.accuracy_m ?? null,
    };
    const contractPdfData = {
      ...data, uuid: contractUuid, start_date: data.start_date, end_date: endDateStr,
      total_amount: totalCents / 100, down_payment: downCents / 100, created_at: new Date(),
    };
    const promoterSignature = Buffer.from(data.promoter_signature_data.split(',')[1], 'base64');
    if (!promoterSignature.length || promoterSignature.length > 512000) {
      await conn.rollback();
      return res.status(400).json({ error: { code: 'INVALID_PROMOTER_SIGNATURE', message: 'La firma del promotor está vacía o es demasiado grande.' } });
    }
    const promoterSignedAt = new Date();
    const pdf = await contractPdf({ client: clientPdfData, contract: contractPdfData, product, collector, promoterSignature, promoterSignedAt });
    const documentHash = createHash('sha256').update(pdf).digest('hex');
    await conn.query(
      `INSERT INTO contract_documents (uuid, contract_id, pdf_file, document_sha256, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pendiente_firma', NOW(6), NOW(6))`,
      [randomUUID(), contractId, pdf, documentHash]
    );
    const promoterSignatureHash = createHash('sha256').update(promoterSignature).digest('hex');
    await conn.query(
      `INSERT INTO contract_signatures (uuid, contract_id, signer_role, signer_name, signature_png, signature_sha256, signed_pdf_sha256, signed_at, requester_ip, accepted_terms, accepted_privacy_notice)
       VALUES (?, ?, 'PROMOTOR', ?, ?, ?, ?, ?, ?, 0, 0)`,
      [randomUUID(), contractId, data.sales_promoter, promoterSignature, promoterSignatureHash, documentHash, promoterSignedAt, req.ip]
    );
    await conn.commit();
    res.status(201).json({
      client_uuid: clientUuid, contract_uuid: contractUuid, contract_end_date: endDateStr,
      contract_pdf_url: `/api/v1/admin/contracts/${contractUuid}/pdf`, signature_status: 'pendiente_firma',
      payment_frequency: data.payment_frequency, installment_count: data.installment_count,
      receivables_created: receivablesCreated,
      financed_amount: financedCents / 100,
      total_amount: totalCents / 100,
      payment_amount: cash ? totalCents / 100 : installmentCents[0] / 100,
    });
  } catch (error) {
    try { await conn.rollback(); } catch {}
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: { code: 'DUPLICATE_CONTRACT', message: 'Ya existe un cliente con ese número de contrato.' } });
    next(error);
  } finally { conn.release(); }
});

const documentKinds = new Set(['ine', 'proof_of_address']);
const documentSides = new Set(['front', 'back', 'single']);
const acceptedDocumentTypes = new Set(['application/pdf', 'image/jpeg', 'image/png']);
router.post('/clients/:uuid/documents/:kind/:side', express.raw({
  type: ['application/pdf', 'image/jpeg', 'image/png'], limit: '10mb',
}), async (req, res, next) => {
  const { kind, side } = req.params;
  const fileName = String(req.query.name || '').trim().slice(0, 255);
  const mimeType = String(req.headers['content-type'] || '').split(';')[0].toLowerCase();
  if (!documentKinds.has(kind) || !documentSides.has(side) || (kind === 'proof_of_address' && side !== 'single') || (kind === 'ine' && side === 'single')) {
    return res.status(400).json({ error: { code: 'INVALID_DOCUMENT_SLOT', message: 'El tipo o lado del documento no es válido.' } });
  }
  if (!acceptedDocumentTypes.has(mimeType) || !Buffer.isBuffer(req.body) || !req.body.length || !fileName) {
    return res.status(400).json({ error: { code: 'INVALID_DOCUMENT', message: 'Sube un PDF, JPG o PNG e incluye su nombre de archivo.' } });
  }
  const validSignature = mimeType === 'application/pdf'
    ? req.body.subarray(0, 5).toString() === '%PDF-'
    : mimeType === 'image/png'
      ? req.body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : req.body.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
  if (!validSignature) return res.status(400).json({ error: { code: 'INVALID_DOCUMENT_CONTENT', message: 'El contenido no corresponde al tipo de archivo seleccionado.' } });
  try {
    await validateClientDocument({ document_type: kind, document_side: side, file_name: fileName, mime_type: mimeType, file_data: req.body });
    const pool = req.app.get('db');
    const [[client]] = await pool.query('SELECT id FROM clients WHERE uuid = ? LIMIT 1', [req.params.uuid]);
    if (!client) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No se encontró el cliente.' } });
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      // Serialize against the signing transaction before inspecting TITULAR.
      // Validation is complete before taking this short-lived contract lock.
      const [[contract]] = await conn.query('SELECT id FROM contracts WHERE client_id = ? LIMIT 1 FOR UPDATE', [client.id]);
      if (contract) {
        const [[signed]] = await conn.query(
          "SELECT id FROM contract_signatures WHERE contract_id = ? AND signer_role = 'TITULAR' LIMIT 1 FOR UPDATE", [contract.id]
        );
        if (signed) {
          await conn.rollback();
          return res.status(409).json({ error: { code: 'EXPEDIENTE_ALREADY_SIGNED', message: 'El expediente ya tiene firma del titular. No se pueden reemplazar sus documentos.' } });
        }
      }
      const [[actor]] = await conn.query('SELECT id FROM users WHERE uuid = ? LIMIT 1', [req.user.sub]);
      if (!actor) {
        await conn.rollback();
        return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'User account is inactive' } });
      }
      const hash = createHash('sha256').update(req.body).digest('hex');
      await conn.query(
        `INSERT INTO client_documents (uuid, client_id, document_type, document_side, file_name, mime_type, file_data, file_sha256, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(6))
         ON DUPLICATE KEY UPDATE uuid = VALUES(uuid), file_name = VALUES(file_name), mime_type = VALUES(mime_type),
           file_data = VALUES(file_data), file_sha256 = VALUES(file_sha256), uploaded_by = VALUES(uploaded_by), created_at = NOW(6)`,
        [randomUUID(), client.id, kind, side, fileName, mimeType, req.body, hash, actor.id]
      );
      await conn.commit();
      res.status(201).json({ uploaded: true, document_type: kind, document_side: side, sha256: hash });
    } catch (error) {
      try { await conn.rollback(); } catch {}
      throw error;
    } finally { conn.release(); }
  } catch (error) { if (!sendAttachmentError(res, error)) next(error); }
});

router.get('/clients/:uuid/documents', async (req, res, next) => {
  try {
    const [rows] = await req.app.get('db').query(
      `SELECT d.uuid, d.document_type, d.document_side, d.file_name, d.mime_type, d.file_sha256, d.created_at
         FROM client_documents d JOIN clients c ON c.id = d.client_id WHERE c.uuid = ?
        ORDER BY d.document_type, d.document_side`, [req.params.uuid]
    );
    res.json(rows);
  } catch (error) { next(error); }
});

router.get('/clients/:uuid/documents/:kind/:side', async (req, res, next) => {
  try {
    const [[doc]] = await req.app.get('db').query(
      `SELECT d.file_name, d.mime_type, d.file_data FROM client_documents d
         JOIN clients c ON c.id = d.client_id
        WHERE c.uuid = ? AND d.document_type = ? AND d.document_side = ? LIMIT 1`,
      [req.params.uuid, req.params.kind, req.params.side]
    );
    if (!doc) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No se encontró el documento solicitado.' } });
    const safeName = String(doc.file_name).replace(/[\r\n"\\]/g, '_');
    // Keep the header ASCII and preserve the original Unicode name via RFC 5987.
    const fallbackName = safeName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '_');
    const encodedName = encodeURIComponent(safeName).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    res.attachment(fallbackName);
    res.setHeader('Content-Disposition', `${res.getHeader('Content-Disposition')}; filename*=UTF-8''${encodedName}`);
    res.setHeader('Content-Type', doc.mime_type);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(doc.file_data);
  } catch (error) { next(error); }
});

router.get('/contracts/:uuid/pdf', async (req, res, next) => {
  try {
    const pool = req.app.get('db');
    const [[document]] = await pool.query(
      `SELECT d.id AS document_id, d.pdf_file, d.document_sha256, d.status,
              EXISTS(SELECT 1 FROM contract_signatures s WHERE s.contract_id = co.id AND s.signer_role = 'TITULAR') AS has_holder_signature,
              co.id AS contract_id, co.client_id,
              co.created_at, co.start_date, co.end_date, co.beneficiary_name,
              co.beneficiary_relationship, co.beneficiary_phone, co.lot_type,
              co.lot_code, co.sales_promoter, co.observations, co.total_amount,
              co.down_payment, co.installment_count, co.payment_frequency,
              c.contract_number, c.name, c.phone, c.email, c.identification_type,
              c.identification_number, c.address, c.neighborhood, c.city, c.state, c.postal_code,
              c.latitude, c.longitude, c.location_accuracy_m, u.name AS collector_name,
              p.name AS product_name
         FROM contract_documents d JOIN contracts co ON co.id = d.contract_id
         JOIN clients c ON c.id = co.client_id
         JOIN products p ON p.id = co.product_id
         JOIN users u ON u.id = c.collector_id
        WHERE co.uuid = ? LIMIT 1`,
      [req.params.uuid]
    );
    if (!document) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No se encontró el contrato.' } });
    // A signed bundle is the exact artifact accepted by the holder. Template,
    // provider or attachment markers may refresh only unsigned documents.
    const pdfFrozen = document.status === 'firmado' || Number(document.has_holder_signature) === 1;
    if (pdfFrozen) document.status = 'firmado';
    const attachments = pdfFrozen ? [] : await clientPdfAttachments(pool, document.client_id);
    const attachmentsMarker = pdfFrozen ? null : clientDocumentsMarker(attachments);
    let pdfFile = Buffer.from(document.pdf_file);
    // Los PDFs anteriores se guardaron sin los formatos originales. Se actualizan
    // al abrirlos, manteniendo el folio y la firma digital ya capturada.
    if (!pdfFrozen && (!pdfFile.includes(Buffer.from(contractPdfTemplateMarker)) || !pdfFile.includes(Buffer.from(attachmentsMarker)) || !pdfFile.includes(Buffer.from(printMapCacheMarker())))) {
      const [signatureRows] = await pool.query(
        `SELECT signer_role, signature_png, signed_at, accepted_privacy_notice FROM contract_signatures
          WHERE contract_id = ?`, [document.contract_id]
      );
      const holderSignature = signatureRows.find(row => row.signer_role === 'TITULAR');
      const promoterSignature = signatureRows.find(row => row.signer_role === 'PROMOTOR');
      const client = {
        name: document.name, contract_number: document.contract_number, phone: document.phone,
        email: document.email, identification_type: document.identification_type,
        identification_number: document.identification_number, address: document.address,
        neighborhood: document.neighborhood, city: document.city, state: document.state,
        postal_code: document.postal_code, latitude: document.latitude, longitude: document.longitude,
        location_accuracy_m: document.location_accuracy_m,
      };
      const contract = {
        ...document, created_at: document.created_at,
        start_date: toContractDate(document.start_date),
        end_date: toContractDate(document.end_date),
      };
      pdfFile = await contractPdf({
        client, contract, product: { name: document.product_name }, collector: { name: document.collector_name },
        holderSignature: holderSignature ? Buffer.from(holderSignature.signature_png) : undefined,
        holderSignedAt: holderSignature?.signed_at,
        promoterSignature: promoterSignature ? Buffer.from(promoterSignature.signature_png) : undefined,
        promoterSignedAt: promoterSignature?.signed_at,
        privacyAccepted: Boolean(holderSignature?.accepted_privacy_notice),
        attachments,
      });
      const hash = createHash('sha256').update(pdfFile).digest('hex');
      const [updated] = await pool.query(
        "UPDATE contract_documents SET pdf_file = ?, document_sha256 = ?, updated_at = NOW(6) WHERE id = ? AND document_sha256 = ? AND status = 'pendiente_firma'",
        [pdfFile, hash, document.document_id, document.document_sha256]
      );
      // A concurrent signing request must keep its own final PDF and status.
      // The signatures retain the hash accepted at signing, even when a later
      // template/attachment refresh produces a new downloadable bundle.
      if (!updated.affectedRows) {
        const [[latest]] = await pool.query('SELECT pdf_file, status FROM contract_documents WHERE id = ?', [document.document_id]);
        if (latest) { pdfFile = Buffer.from(latest.pdf_file); document.status = latest.status; }
      }
    }
    res.setHeader('Content-Type', 'application/pdf');
    const safeFolio = String(document.contract_number).replace(/[^a-z0-9_-]/gi, '_');
    res.setHeader('Content-Disposition', `inline; filename="contrato-${safeFolio}.pdf"`);
    res.setHeader('X-Contract-Signature-Status', document.status);
    res.setHeader('X-Contract-Document-Sha256', createHash('sha256').update(pdfFile).digest('hex'));
    res.setHeader('Access-Control-Expose-Headers', 'X-Contract-Document-Sha256, X-Contract-Signature-Status');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(pdfFile);
  } catch (error) { if (!sendAttachmentError(res, error)) next(error); }
});

router.post('/contracts/:uuid/signature', async (req, res, next) => {
  const parsed = z.object({
    signer_name: z.string().trim().min(2).max(140),
    signature_data: z.string().regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/).max(700000),
    accepted_terms: z.literal(true),
    accepted_privacy_notice: z.literal(true),
    expected_document_sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Confirma el contrato y el aviso de privacidad, y captura la firma del titular.' } });
  const conn = await req.app.get('db').getConnection();
  try {
    await conn.beginTransaction();
    const [[record]] = await conn.query(
      `SELECT co.id AS contract_id, co.client_id AS document_client_id, d.id AS document_id, d.status AS document_status, d.document_sha256 AS reviewed_document_sha256, co.uuid, co.*, p.name AS product_name, c.*, u.name AS collector_name
         FROM contracts co JOIN clients c ON c.id = co.client_id
         LEFT JOIN contract_documents d ON d.contract_id = co.id
         JOIN products p ON p.id = co.product_id
         JOIN users u ON u.id = c.collector_id
        WHERE co.uuid = ? LIMIT 1 FOR UPDATE`,
      [req.params.uuid]
    );
    if (!record) { await conn.rollback(); return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No se encontró el contrato.' } }); }
    const normalized = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
    if (normalized(parsed.data.signer_name) !== normalized(record.name)) {
      await conn.rollback();
      return res.status(400).json({ error: { code: 'SIGNER_NAME_MISMATCH', message: 'El nombre debe coincidir con el titular del contrato.' } });
    }
    const [[existing]] = await conn.query('SELECT id FROM contract_signatures WHERE contract_id = ? AND signer_role = \'TITULAR\' LIMIT 1 FOR UPDATE', [record.contract_id]);
    if (existing) {
      await conn.rollback();
      return res.status(409).json({ error: { code: 'ALREADY_SIGNED', message: 'El contrato ya cuenta con firma del titular.' } });
    }
    if (record.document_status === 'firmado') {
      await conn.rollback();
      return res.status(409).json({ error: { code: 'ALREADY_SIGNED', message: 'El expediente ya está firmado y su PDF original debe conservarse.' } });
    }
    if (!record.document_id) {
      await conn.rollback();
      return res.status(409).json({ error: { code: 'EXPEDIENTE_DOCUMENT_MISSING', message: 'El contrato no tiene un PDF disponible para firmar. Revisa el expediente antes de continuar.' } });
    }
    if (!parsed.data.expected_document_sha256) {
      await conn.rollback();
      return res.status(409).json({ error: { code: 'DOCUMENT_REVIEW_REQUIRED', message: 'Abre o descarga el PDF del expediente y revísalo antes de guardar la firma.' } });
    }
    if (parsed.data.expected_document_sha256 !== record.reviewed_document_sha256) {
      await conn.rollback();
      return res.status(409).json({ error: { code: 'EXPEDIENTE_CHANGED', message: 'El expediente cambió después de revisarlo. Abre el PDF actualizado y vuelve a revisarlo antes de firmar.' } });
    }
    const signature = Buffer.from(parsed.data.signature_data.split(',')[1], 'base64');
    if (signature.length > 512000) { await conn.rollback(); return res.status(400).json({ error: { code: 'SIGNATURE_TOO_LARGE', message: 'La firma es demasiado grande.' } }); }
    const signedAt = new Date();
    const product = { name: record.product_name };
    const contract = {
      ...record, created_at: record.created_at, start_date: toContractDate(record.start_date),
      end_date: toContractDate(record.end_date),
    };
    const client = {
      name: record.name, contract_number: record.contract_number, phone: record.phone, email: record.email,
      identification_type: record.identification_type, identification_number: record.identification_number,
      address: record.address, neighborhood: record.neighborhood, city: record.city, state: record.state, postal_code: record.postal_code,
      latitude: record.latitude, longitude: record.longitude, location_accuracy_m: record.location_accuracy_m,
    };
    const [[promoterRecord]] = await conn.query(
      `SELECT signature_png, signed_at FROM contract_signatures WHERE contract_id = ? AND signer_role = 'PROMOTOR' LIMIT 1`,
      [record.contract_id]
    );
    if (!promoterRecord) {
      await conn.rollback();
      return res.status(409).json({ error: { code: 'PROMOTER_SIGNATURE_REQUIRED', message: 'Captura la firma del promotor antes de guardar la firma del titular.' } });
    }
    const attachments = await clientPdfAttachments(conn, record.document_client_id);
    const requiredSlots = new Set(['ine/front', 'ine/back', 'proof_of_address/single']);
    const presentSlots = new Set(attachments.map(document => `${document.document_type}/${document.document_side}`));
    if (attachments.length !== requiredSlots.size || presentSlots.size !== requiredSlots.size ||
        [...requiredSlots].some(slot => !presentSlots.has(slot))) {
      await conn.rollback();
      return res.status(409).json({ error: { code: 'EXPEDIENTE_DOCUMENTS_REQUIRED', message: 'Completa la INE por ambos lados y el comprobante de domicilio antes de firmar.' } });
    }
    const [[reviewedAttachments]] = await conn.query(
      'SELECT LOCATE(?, pdf_file) AS marker_position FROM contract_documents WHERE id = ? LIMIT 1',
      [Buffer.from(clientDocumentsMarker(attachments)), record.document_id]
    );
    if (!reviewedAttachments || Number(reviewedAttachments.marker_position) <= 0) {
      await conn.rollback();
      return res.status(409).json({ error: { code: 'EXPEDIENTE_CHANGED', message: 'Los documentos adjuntos cambiaron. Abre el PDF actualizado y vuelve a revisarlo antes de firmar.' } });
    }
    const signedPdf = await contractPdf({
      client, contract, product, collector: { name: record.collector_name },
      holderSignature: signature, holderSignedAt: signedAt,
      promoterSignature: promoterRecord ? Buffer.from(promoterRecord.signature_png) : undefined,
      promoterSignedAt: promoterRecord?.signed_at,
      privacyAccepted: parsed.data.accepted_privacy_notice,
      attachments,
    });
    const signedPdfHash = createHash('sha256').update(signedPdf).digest('hex');
    const signatureHash = createHash('sha256').update(signature).digest('hex');
    await conn.query(
      `INSERT INTO contract_signatures (uuid, contract_id, signer_role, signer_name, signature_png, signature_sha256, signed_pdf_sha256, signed_at, requester_ip, accepted_terms, accepted_privacy_notice)
       VALUES (?, ?, 'TITULAR', ?, ?, ?, ?, ?, ?, 1, 1)`,
      [randomUUID(), record.contract_id, record.name, signature, signatureHash, signedPdfHash, signedAt, req.ip]
    );
    const [signedDocument] = await conn.query(
      `UPDATE contract_documents SET pdf_file = ?, document_sha256 = ?, status = 'firmado', updated_at = NOW(6)
        WHERE id = ? AND status = 'pendiente_firma'`,
      [signedPdf, signedPdfHash, record.document_id]
    );
    if (signedDocument.affectedRows !== 1) {
      await conn.rollback();
      return res.status(409).json({ error: { code: 'EXPEDIENTE_CHANGED', message: 'El expediente cambió antes de guardar la firma. Actualiza sus datos y vuelve a revisarlo.' } });
    }
    await conn.commit();
    res.json({ signature_status: 'firmado', signed_at: signedAt.toISOString(), pdf_url: `/api/v1/admin/contracts/${req.params.uuid}/pdf`, document_sha256: signedPdfHash });
  } catch (error) {
    try { await conn.rollback(); } catch {}
    if (!sendAttachmentError(res, error)) next(error);
  } finally { conn.release(); }
});

function requireSuperadmin(req, res, next) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.user.role !== 'SUPERADMIN') return res.status(403).json({ error: { code: 'SUPERADMIN_REQUIRED', message: 'Esta operación requiere acceso de superadministrador.' } });
  next();
}

async function lockedExpediente(conn, uuid) {
  const [[record]] = await conn.query(
    `SELECT co.id AS contract_id, co.uuid AS contract_uuid, co.status AS contract_status,
            co.created_at AS contract_created_at, co.start_date, co.end_date, co.beneficiary_name,
            co.beneficiary_relationship, co.beneficiary_phone, co.lot_type, co.lot_code, co.sales_promoter,
            co.observations, co.total_amount, co.down_payment, co.installment_count, co.payment_frequency,
            c.id AS client_id, c.uuid AS client_uuid, c.name, c.contract_number, c.phone, c.email,
            c.identification_type, c.identification_number, c.address, c.neighborhood, c.city, c.state,
            c.postal_code, c.latitude, c.longitude, c.location_accuracy_m, c.location_captured_at, c.location_source,
            d.id AS document_id, d.uuid AS document_uuid, d.status AS document_status, d.pdf_file, d.document_sha256,
            p.name AS product_name, u.name AS collector_name
       FROM contracts co JOIN clients c ON c.id = co.client_id
       LEFT JOIN contract_documents d ON d.contract_id = co.id
       JOIN products p ON p.id = co.product_id JOIN users u ON u.id = c.collector_id
      WHERE co.uuid = ? LIMIT 1 FOR UPDATE`, [uuid]
  );
  return record;
}

async function lockedSignatures(conn, contractId) {
  const [rows] = await conn.query(
    `SELECT uuid, signer_role, signer_name, signature_png, signature_sha256, signed_pdf_sha256,
            signed_at, requester_ip, accepted_terms, accepted_privacy_notice
       FROM contract_signatures WHERE contract_id = ? ORDER BY signer_role FOR UPDATE`, [contractId]
  );
  return rows;
}

function locationSnapshot(record) {
  return Object.fromEntries(['latitude', 'longitude', 'location_accuracy_m', 'location_captured_at', 'location_source'].map(key => [key, record[key] ?? null]));
}

async function draftPdf(record, signatures, attachments) {
  const holder = signatures.find(signature => signature.signer_role === 'TITULAR');
  const promoter = signatures.find(signature => signature.signer_role === 'PROMOTOR');
  return contractPdf({
    client: record,
    contract: { ...record, uuid: record.contract_uuid, created_at: record.contract_created_at,
      start_date: toContractDate(record.start_date), end_date: toContractDate(record.end_date) },
    product: { name: record.product_name }, collector: { name: record.collector_name },
    holderSignature: holder ? Buffer.from(holder.signature_png) : undefined, holderSignedAt: holder?.signed_at,
    promoterSignature: promoter ? Buffer.from(promoter.signature_png) : undefined, promoterSignedAt: promoter?.signed_at,
    privacyAccepted: Boolean(holder?.accepted_privacy_notice), attachments,
  });
}

router.get('/contracts/:uuid/revisions', requireSuperadmin, async (req, res, next) => {
  const uuid = z.string().uuid().safeParse(req.params.uuid);
  if (!uuid.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'La referencia del contrato no es válida.' } });
  try {
    const pool = req.app.get('db');
    const [[contract]] = await pool.query('SELECT uuid FROM contracts WHERE uuid = ? LIMIT 1', [uuid.data]);
    if (!contract) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No se encontró el contrato.' } });
    const [rows] = await pool.query(
      `SELECT r.uuid, r.created_at, r.reason, r.action_metadata, r.previous_document_status, r.previous_pdf_sha256,
              u.uuid AS actor_uuid, u.name AS actor_name, u.username AS actor_username
         FROM expediente_revisions r JOIN contracts co ON co.id = r.contract_id
         JOIN users u ON u.id = r.actor_user_id WHERE co.uuid = ? ORDER BY r.id DESC LIMIT 100`, [uuid.data]
    );
    res.json({ rows: rows.map(row => ({ uuid: row.uuid, created_at: row.created_at, reason: row.reason,
      action: typeof row.action_metadata === 'string' ? JSON.parse(row.action_metadata) : row.action_metadata,
      previous_document_status: row.previous_document_status, previous_pdf_sha256: row.previous_pdf_sha256,
      actor: { uuid: row.actor_uuid, name: row.actor_name, username: row.actor_username } })) });
  } catch (error) { next(error); }
});

router.get('/contracts/:uuid/revisions/:revisionUuid/pdf', requireSuperadmin, async (req, res, next) => {
  const params = z.object({ uuid: z.string().uuid(), revisionUuid: z.string().uuid() }).safeParse(req.params);
  if (!params.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'La referencia del expediente anterior no es válida.' } });
  try {
    const [[record]] = await req.app.get('db').query(
      `SELECT r.uuid, r.previous_pdf, r.previous_pdf_sha256, c.contract_number FROM expediente_revisions r
         JOIN contracts co ON co.id = r.contract_id JOIN clients c ON c.id = co.client_id
        WHERE co.uuid = ? AND r.uuid = ? LIMIT 1`, [params.data.uuid, params.data.revisionUuid]
    );
    if (!record) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No se encontró esa revisión del contrato.' } });
    const pdf = Buffer.from(record.previous_pdf);
    const actualHash = createHash('sha256').update(pdf).digest('hex');
    if (actualHash !== record.previous_pdf_sha256) return res.status(409).json({ error: { code: 'DOCUMENT_INTEGRITY_MISMATCH', message: 'No se pudo verificar la integridad del PDF anterior.' } });
    const folio = String(record.contract_number).replace(/[^a-z0-9_-]/gi, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="expediente-${folio}-revision-${params.data.revisionUuid}.pdf"`);
    res.setHeader('X-Contract-Document-Sha256', actualHash);
    res.setHeader('Access-Control-Expose-Headers', 'X-Contract-Document-Sha256');
    res.send(pdf);
  } catch (error) { next(error); }
});

router.post('/contracts/:uuid/reset', requireSuperadmin, async (req, res, next) => {
  const uuid = z.string().uuid().safeParse(req.params.uuid);
  const parsed = z.object({
    reset_holder_signature: z.boolean().default(false), reset_promoter_signature: z.boolean().default(false), reset_location: z.boolean().default(false),
    reason: z.string().trim().min(10).max(1000), confirmation_contract_number: z.string().trim().min(1).max(60),
    expected_document_sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  }).strict().refine(data => data.reset_holder_signature || data.reset_promoter_signature || data.reset_location).safeParse(req.body);
  if (!uuid.success || !parsed.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Selecciona qué reiniciar, escribe el motivo completo y confirma el número de contrato.' } });
  let conn;
  try {
    conn = await req.app.get('db').getConnection(); await conn.beginTransaction();
    const record = await lockedExpediente(conn, uuid.data);
    if (!record) { await conn.rollback(); return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No se encontró el contrato.' } }); }
    const [[actor]] = await conn.query('SELECT id, role, active FROM users WHERE uuid = ? LIMIT 1 FOR UPDATE', [req.user.sub]);
    if (!actor?.active || actor.role !== 'SUPERADMIN') {
      await conn.rollback(); return res.status(403).json({ error: { code: 'SUPERADMIN_REQUIRED', message: 'Se requiere una cuenta de superadministrador activa.' } });
    }
    if (parsed.data.confirmation_contract_number !== record.contract_number) {
      await conn.rollback(); return res.status(400).json({ error: { code: 'CONTRACT_CONFIRMATION_MISMATCH', message: 'El número escrito no coincide con el contrato.' } });
    }
    if (!record.document_id) { await conn.rollback(); return res.status(409).json({ error: { code: 'EXPEDIENTE_DOCUMENT_MISSING', message: 'El contrato no tiene un PDF para conservar antes del reinicio.' } }); }
    if (record.document_sha256 !== parsed.data.expected_document_sha256) {
      await conn.rollback(); return res.status(409).json({ error: { code: 'EXPEDIENTE_CHANGED', message: 'El expediente cambió. Actualiza sus datos antes de reiniciarlo.' } });
    }
    const previousPdf = Buffer.from(record.pdf_file);
    if (createHash('sha256').update(previousPdf).digest('hex') !== record.document_sha256) {
      await conn.rollback(); return res.status(409).json({ error: { code: 'DOCUMENT_INTEGRITY_MISMATCH', message: 'No se pudo verificar el PDF original; no se reinició el expediente.' } });
    }
    const signatures = await lockedSignatures(conn, record.contract_id);
    const holder = signatures.some(signature => signature.signer_role === 'TITULAR');
    const promoter = signatures.some(signature => signature.signer_role === 'PROMOTOR');
    const frozen = record.document_status === 'firmado' || holder;
    if (frozen && (parsed.data.reset_location || parsed.data.reset_promoter_signature) && !parsed.data.reset_holder_signature) {
      await conn.rollback(); return res.status(409).json({ error: { code: 'HOLDER_RESET_REQUIRED', message: 'Para modificar el pin o la firma del promotor de un expediente firmado, retira también la firma del titular.' } });
    }
    const oldLocation = locationSnapshot(record);
    if (!(parsed.data.reset_holder_signature && frozen) && !(parsed.data.reset_promoter_signature && promoter) &&
        !(parsed.data.reset_location && Object.values(oldLocation).some(value => value != null))) {
      await conn.rollback(); return res.status(409).json({ error: { code: 'RESET_NOT_APPLICABLE', message: 'Los elementos seleccionados ya están vacíos.' } });
    }
    const action = { reset_holder_signature: parsed.data.reset_holder_signature,
      reset_promoter_signature: parsed.data.reset_promoter_signature, reset_location: parsed.data.reset_location };
    const revisionUuid = randomUUID();
    const signatureSnapshot = signatures.map(({ signature_png, ...signature }) => ({ ...signature, signature_png_base64: Buffer.from(signature_png).toString('base64') }));
    await conn.query(
      `INSERT INTO expediente_revisions (uuid, contract_id, actor_user_id, reason, action_metadata, previous_pdf,
         previous_pdf_sha256, previous_document_status, previous_signatures, previous_location, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(6))`,
      [revisionUuid, record.contract_id, actor.id, parsed.data.reason, JSON.stringify(action), previousPdf,
        record.document_sha256, record.document_status, JSON.stringify(signatureSnapshot), JSON.stringify(oldLocation)]
    );
    const removedRoles = [parsed.data.reset_holder_signature && 'TITULAR', parsed.data.reset_promoter_signature && 'PROMOTOR'].filter(Boolean);
    if (removedRoles.length) await conn.query(
      `DELETE FROM contract_signatures WHERE contract_id = ? AND signer_role IN (${removedRoles.map(() => '?').join(', ')})`, [record.contract_id, ...removedRoles]
    );
    if (parsed.data.reset_location) {
      await conn.query(`UPDATE clients SET latitude = NULL, longitude = NULL, location_accuracy_m = NULL,
        location_captured_at = NULL, location_source = NULL, updated_at = NOW(6) WHERE id = ?`, [record.client_id]);
      Object.assign(record, { latitude: null, longitude: null, location_accuracy_m: null, location_captured_at: null, location_source: null });
    }
    const remaining = signatures.filter(signature => !removedRoles.includes(signature.signer_role));
    const attachments = await clientPdfAttachments(conn, record.client_id);
    const pdf = await draftPdf(record, remaining, attachments);
    const documentHash = createHash('sha256').update(pdf).digest('hex');
    const [updated] = await conn.query(
      `UPDATE contract_documents SET pdf_file = ?, document_sha256 = ?, status = 'pendiente_firma', updated_at = NOW(6)
        WHERE id = ? AND document_sha256 = ?`, [pdf, documentHash, record.document_id, parsed.data.expected_document_sha256]
    );
    if (updated.affectedRows !== 1) { await conn.rollback(); return res.status(409).json({ error: { code: 'EXPEDIENTE_CHANGED', message: 'El expediente cambió antes de completar el reinicio.' } }); }
    await conn.commit();
    res.json({ revision_uuid: revisionUuid, signature_status: 'pendiente_firma',
      has_holder_signature: remaining.some(signature => signature.signer_role === 'TITULAR'),
      has_promoter_signature: remaining.some(signature => signature.signer_role === 'PROMOTOR'),
      ...locationSnapshot(record), document_sha256: documentHash, contract_pdf_url: `/api/v1/admin/contracts/${uuid.data}/pdf` });
  } catch (error) {
    try { await conn?.rollback(); } catch {}
    if (!sendAttachmentError(res, error)) next(error);
  } finally { conn?.release(); }
});

router.post('/contracts/:uuid/promoter-signature', async (req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const uuid = z.string().uuid().safeParse(req.params.uuid);
  const parsed = z.object({ signer_name: z.string().trim().min(2).max(140),
    signature_data: z.string().regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/).max(700000),
    expected_document_sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  }).strict().safeParse(req.body);
  if (!uuid.success || !parsed.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Captura la firma y el nombre del promotor y revisa el PDF actual.' } });
  const signature = Buffer.from(parsed.data.signature_data.split(',')[1], 'base64');
  if (signature.length < 8 || signature.length > 512000 || !signature.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return res.status(400).json({ error: { code: 'INVALID_PROMOTER_SIGNATURE', message: 'La firma del promotor debe ser una imagen PNG válida.' } });
  }
  let conn;
  try {
    conn = await req.app.get('db').getConnection(); await conn.beginTransaction();
    const record = await lockedExpediente(conn, uuid.data);
    if (!record) { await conn.rollback(); return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No se encontró el contrato.' } }); }
    if (!record.document_id) { await conn.rollback(); return res.status(409).json({ error: { code: 'EXPEDIENTE_DOCUMENT_MISSING', message: 'El contrato no tiene un PDF disponible.' } }); }
    const signatures = await lockedSignatures(conn, record.contract_id);
    if (record.document_status === 'firmado' || signatures.some(item => item.signer_role === 'TITULAR')) {
      await conn.rollback(); return res.status(409).json({ error: { code: 'ALREADY_SIGNED', message: 'El expediente ya tiene aceptación del titular. Un superadministrador debe reiniciarlo antes de cambiar firmas.' } });
    }
    if (signatures.some(item => item.signer_role === 'PROMOTOR')) {
      await conn.rollback(); return res.status(409).json({ error: { code: 'PROMOTER_ALREADY_SIGNED', message: 'La firma del promotor ya está guardada.' } });
    }
    const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
    const missingPromoterName = !String(record.sales_promoter || '').trim();
    if (!missingPromoterName && normalize(parsed.data.signer_name) !== normalize(record.sales_promoter)) {
      await conn.rollback(); return res.status(400).json({ error: { code: 'SIGNER_NAME_MISMATCH', message: 'El nombre debe coincidir con el promotor asignado al contrato.' } });
    }
    if (record.document_sha256 !== parsed.data.expected_document_sha256) {
      await conn.rollback(); return res.status(409).json({ error: { code: 'EXPEDIENTE_CHANGED', message: 'El expediente cambió. Abre el PDF actualizado antes de capturar la firma.' } });
    }
    const attachments = await clientPdfAttachments(conn, record.client_id);
    const [[reviewed]] = await conn.query('SELECT LOCATE(?, pdf_file) AS marker_position FROM contract_documents WHERE id = ? LIMIT 1',
      [Buffer.from(clientDocumentsMarker(attachments)), record.document_id]);
    if (!reviewed || Number(reviewed.marker_position) <= 0) {
      await conn.rollback(); return res.status(409).json({ error: { code: 'EXPEDIENTE_CHANGED', message: 'Los archivos cambiaron. Abre el PDF actualizado antes de capturar la firma.' } });
    }
    if (missingPromoterName) {
      const [named] = await conn.query(
        `UPDATE contracts SET sales_promoter = ?, updated_at = NOW(6)
          WHERE id = ? AND (sales_promoter IS NULL OR TRIM(sales_promoter) = '')`,
        [parsed.data.signer_name, record.contract_id]
      );
      if (named.affectedRows !== 1) {
        await conn.rollback();
        return res.status(409).json({ error: { code: 'EXPEDIENTE_CHANGED', message: 'El nombre del promotor cambió. Actualiza el expediente antes de guardar su firma.' } });
      }
      record.sales_promoter = parsed.data.signer_name;
    }
    const signedAt = new Date();
    const promoter = { signer_role: 'PROMOTOR', signature_png: signature, signed_at: signedAt };
    const pdf = await draftPdf(record, [promoter], attachments);
    const documentHash = createHash('sha256').update(pdf).digest('hex');
    await conn.query(
      `INSERT INTO contract_signatures (uuid, contract_id, signer_role, signer_name, signature_png, signature_sha256,
         signed_pdf_sha256, signed_at, requester_ip, accepted_terms, accepted_privacy_notice)
       VALUES (?, ?, 'PROMOTOR', ?, ?, ?, ?, ?, ?, 0, 0)`,
      [randomUUID(), record.contract_id, record.sales_promoter, signature, createHash('sha256').update(signature).digest('hex'), documentHash, signedAt, req.ip]
    );
    const [updated] = await conn.query(
      `UPDATE contract_documents SET pdf_file = ?, document_sha256 = ?, updated_at = NOW(6)
        WHERE id = ? AND document_sha256 = ? AND status = 'pendiente_firma'`, [pdf, documentHash, record.document_id, parsed.data.expected_document_sha256]
    );
    if (updated.affectedRows !== 1) { await conn.rollback(); return res.status(409).json({ error: { code: 'EXPEDIENTE_CHANGED', message: 'El expediente cambió antes de guardar la firma del promotor.' } }); }
    await conn.commit();
    res.json({ signature_status: 'pendiente_firma', has_holder_signature: false, has_promoter_signature: true,
      document_sha256: documentHash, pdf_url: `/api/v1/admin/contracts/${uuid.data}/pdf` });
  } catch (error) {
    try { await conn?.rollback(); } catch {}
    if (!sendAttachmentError(res, error)) next(error);
  } finally { conn?.release(); }
});

router.put('/clients/:uuid/collector', async (req, res, next) => {
  const parsed = z.object({ collector_uuid: z.string().uuid() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Selecciona un cobrador válido.' } });
  try {
    const pool = req.app.get('db');
    const [[collector]] = await pool.query("SELECT id FROM users WHERE uuid = ? AND role = 'COBRADOR' AND active = 1 LIMIT 1", [parsed.data.collector_uuid]);
    if (!collector) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No se encontró el cobrador activo.' } });
    const [result] = await pool.query('UPDATE clients SET collector_id = ?, updated_at = NOW(6) WHERE uuid = ?', [collector.id, req.params.uuid]);
    if (!result.affectedRows) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No se encontró el cliente.' } });
    res.json({ updated: true });
  } catch (error) { next(error); }
});

router.get('/payments', async (req, res, next) => {
  try {
    const pool = req.app.get('db');
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 25));
    const offset = (page - 1) * limit;
    const [[summary]] = await pool.query(
      'SELECT COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total_amount FROM payments'
    );
    const [rows] = await pool.query(
      `SELECT p.uuid, p.ticket_series, p.ticket_number,
              CONCAT(p.ticket_series, '-', LPAD(p.ticket_number, 6, '0')) AS folio,
              p.server_ts, p.amount, p.notes, p.origin, c.contract_number, c.name AS client_name,
              u.name AS collector_name, pi.installment_number
         FROM payments p
         JOIN clients c ON c.id = p.client_id
         JOIN users u ON u.id = p.collector_id
         LEFT JOIN payment_items item ON item.payment_id = p.id
         LEFT JOIN receivables pi ON pi.id = item.receivable_id
        ORDER BY p.server_ts DESC, p.id DESC
        LIMIT ? OFFSET ?`,
      [limit, offset]
    );
    const count = Number(summary.count);
    res.json({
      rows,
      summary: { count, total_amount: Number(summary.total_amount) },
      pagination: { page, limit, total_pages: Math.max(1, Math.ceil(count / limit)) },
    });
  } catch (error) {
    next(error);
  }
});

router.get('/branch-payments', async (req, res, next) => {
  try {
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
    const [rows] = await req.app.get('db').query(
      `SELECT p.uuid, p.ticket_series, p.ticket_number,
              CONCAT(p.ticket_series, '-', LPAD(p.ticket_number, 6, '0')) AS folio,
              p.server_ts, p.amount, p.notes, c.contract_number, c.name AS client_name,
              assigned.name AS assigned_collector_name, receiver.name AS received_by,
              r.installment_number, r.concept
         FROM payments p
         JOIN clients c ON c.id = p.client_id
         JOIN users receiver ON receiver.id = p.collector_id
         LEFT JOIN users assigned ON assigned.id = c.collector_id
         LEFT JOIN payment_items item ON item.payment_id = p.id
         LEFT JOIN receivables r ON r.id = item.receivable_id
        WHERE p.origin = 'WEB'
        ORDER BY p.server_ts DESC, p.id DESC
        LIMIT ?`,
      [limit]
    );
    res.json(rows);
  } catch (error) { next(error); }
});

router.get('/receivables/overdue', async (req, res, next) => {
  try {
    const pool = req.app.get('db');
    const [rows] = await pool.query(
      `SELECT id, client_id, client_name, contract_number, collector_name,
              agreement_code, concept, product_name, folio, issue_date, due_date,
              currency, total, paid_amount, balance, days_past_due
         FROM v_receivables_overdue
        ORDER BY due_date ASC, client_name ASC`
    );
    const total_balance = rows.reduce((sum, row) => sum + Number(row.balance), 0);
    res.json({ rows, summary: { count: rows.length, total_balance } });
  } catch (error) {
    next(error);
  }
});

return router;
}

export default createAdminRouter();
