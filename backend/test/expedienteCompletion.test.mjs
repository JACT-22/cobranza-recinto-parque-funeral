import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import express from 'express';
import { createAdminRouter } from '../src/routes/admin.js';
import { clientDocumentsMarker } from '../src/lib/clientDocumentPdf.js';

const clientUuid = '11111111-1111-4111-8111-111111111111';
const contractUuid = '22222222-2222-4222-8222-222222222222';
const documentUuid = '33333333-3333-4333-8333-333333333333';
const point = () => ({ latitude: 0, longitude: 0, accuracy_m: 0, captured_at: '2026-11-18T12:00:00-06:00', source: 'gps' });
const signatureBody = () => ({ signer_name: 'Titular ficticio', signature_data: 'data:image/png;base64,AA==', accepted_terms: true, accepted_privacy_notice: true, expected_document_sha256: hash(initialPdf()) });
const hash = value => createHash('sha256').update(value).digest('hex');
const attachmentFixtures = () => [['ine', 'front'], ['ine', 'back'], ['proof_of_address', 'single']].map(([document_type, document_side]) => ({ document_type, document_side, file_name: 'fixture.pdf', mime_type: 'application/pdf', file_data: Buffer.from('%PDF-attachment-fixture'), file_sha256: 'attachment-fixture-hash' }));
const initialPdf = () => Buffer.from(`%PDF-original-fixture\n${clientDocumentsMarker(attachmentFixtures())}\n`);

function copy(value) {
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  if (value instanceof Date) return new Date(value);
  if (Array.isArray(value)) return value.map(copy);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)]));
  return value;
}

function database(options = {}) {
  let state = {
    client: { id: 8, uuid: clientUuid, name: 'Titular ficticio', contract_number: 'QA-COMPLETION', address: 'Domicilio ficticio', neighborhood: 'Centro', city: 'Jiménez', state: 'Chihuahua', postal_code: '33980', latitude: null, longitude: null, location_accuracy_m: null, location_captured_at: null, location_source: null, current_balance: '23000.00', collector_name: 'Cobrador ficticio' },
    contract: { id: 7, uuid: contractUuid, client_id: 8, status: 'active', product_name: 'Zona Rosas', sales_promoter: 'Promotor ficticio', created_at: new Date('2026-11-01T12:00:00Z'), start_date: '2026-11-01', end_date: '2027-10-31', total_amount: '28000.00', down_payment: '5000.00', installment_count: 12, payment_frequency: 'monthly' },
    document: { id: 6, uuid: documentUuid, status: 'pendiente_firma', pdf_file: initialPdf(), document_sha256: hash(initialPdf()) },
    signatures: [{ signer_role: 'PROMOTOR', signature_png: Buffer.from('promoter-fixture'), signed_at: new Date('2026-11-01T12:01:00Z'), signed_pdf_sha256: 'promoter-accepted-original', accepted_privacy_notice: 0 }],
    attachments: attachmentFixtures(),
    financial: { payments: [{ id: 1, amount: 5000 }], receivables: [{ id: 1, total: 5000, paid_amount: 5000 }, { id: 2, total: 1916.66, paid_amount: 0 }], payment_items: [{ payment_id: 1, amount_applied: 5000 }] },
  };
  if (options.noPromoter) state.signatures = [];
  if (options.missingClient) state.client = null;
  if (options.noContract) state.contract = null;
  if (options.inactiveContract) state.contract.status = 'completed';
  if (options.missingPdf) state.document = null;
  if (options.signedStatus) state.document.status = 'firmado';
  if (options.holderSignature) state.signatures.push({ signer_role: 'TITULAR', signature_png: Buffer.from('holder-fixture'), signed_pdf_sha256: state.document?.document_sha256 ?? 'legacy', signed_at: new Date('2026-11-02T12:00:00Z') });
  const original = copy(state), events = [], statements = [];
  if (options.unreviewedAttachment) {
    state.attachments[0].file_data = Buffer.from('%PDF-replaced-after-review');
    state.attachments[0].file_sha256 = hash(state.attachments[0].file_data);
  }
  let working;
  const actor = options.actor ?? { role: 'ADMIN', active: 1 };
  function metadata() {
    if (!state.client) return null;
    const client = state.client, co = state.contract?.status === 'active' ? state.contract : null, doc = co ? state.document : null;
    return {
      uuid: client.uuid, name: client.name, contract_number: client.contract_number, address: client.address, neighborhood: client.neighborhood, city: client.city, state: client.state, postal_code: client.postal_code,
      latitude: client.latitude, longitude: client.longitude, location_accuracy_m: client.location_accuracy_m, location_captured_at: client.location_captured_at, location_source: client.location_source,
      contract_uuid: co?.uuid ?? null, contract_status: co?.status ?? null, contract_document_uuid: doc?.uuid ?? null, signature_status: doc?.status ?? null,
      document_sha256: doc?.document_sha256 ?? null, sales_promoter: co?.sales_promoter ?? null,
      product_name: co?.product_name ?? null, total_amount: co?.total_amount ?? null, down_payment: co?.down_payment ?? null, installment_count: co?.installment_count ?? null, payment_frequency: co?.payment_frequency ?? null,
      start_date: co?.start_date ?? null, end_date: co?.end_date ?? null, collector_name: client.collector_name,
      has_holder_signature: Number(Boolean(co && state.signatures.some(row => row.signer_role === 'TITULAR'))), has_promoter_signature: Number(Boolean(co && state.signatures.some(row => row.signer_role === 'PROMOTOR'))), current_balance: client.current_balance,
    };
  }
  const pool = {
    original, events, statements,
    get state() { return copy(state); },
    async query(sql, parameters) {
      statements.push(sql);
      assert.match(sql.trim(), /^SELECT /);
      if (sql.includes('SELECT role, active FROM users')) return [[actor]];
      if (sql.includes('d.id AS document_id') && sql.includes('FROM contract_documents d')) {
        events.push('read-existing-pdf');
        assert.match(sql, /EXISTS\(SELECT 1 FROM contract_signatures/);
        return [[{ ...copy(state.client), ...copy(state.contract), ...copy(state.document), document_id: 6, contract_id: 7, client_id: 8,
          has_holder_signature: Number(state.signatures.some(row => row.signer_role === 'TITULAR')) }]];
      }
      if (sql.includes('AS has_holder_signature')) {
        events.push('metadata'); assert.deepEqual(parameters, [clientUuid]);
        assert.match(sql, /co\.status = 'active'/);
        assert.doesNotMatch(sql, /signature_png|pdf_file|file_data|identification_number|signed_pdf_sha256/);
        if (options.metadataFailure) throw new Error('PRIVATE fixture SQL failure');
        const row = metadata(); return [row ? [row] : []];
      }
      assert.fail('Unexpected pool query');
    },
    async getConnection() {
      events.push('connection');
      return {
        async beginTransaction() { events.push('begin'); working = copy(state); },
        async commit() { events.push('commit'); if (options.commitFailure) throw new Error('PRIVATE commit failure'); state = copy(working); },
        async rollback() { events.push('rollback'); working = copy(state); },
        release() { events.push('release'); },
        async query(sql, parameters = []) {
          statements.push(sql);
          if (/^(INSERT|UPDATE|DELETE)/.test(sql.trim())) assert.match(sql.trim(), /^(?:UPDATE clients|UPDATE contract_documents|INSERT INTO contract_signatures)\b/, 'No financial DML is allowed');
          if (sql.startsWith('SELECT id FROM clients')) { events.push('find-client'); return [working.client ? [{ id: working.client.id }] : []]; }
          if (sql.startsWith('SELECT co.*, p.name')) {
            events.push('lock-contract'); assert.match(sql, /co\.status = 'active'/); assert.match(sql, /ORDER BY co\.id DESC LIMIT 1 FOR UPDATE/);
            if (options.signedWhileWaiting) {
              working.document.status = 'firmado'; working.document.pdf_file = Buffer.from('%PDF-concurrently-signed'); working.document.document_sha256 = hash(working.document.pdf_file);
              working.signatures.push({ signer_role: 'TITULAR', signature_png: Buffer.from('concurrent-holder'), signed_at: new Date() });
              state = copy(working);
            }
            return [working.contract?.status === 'active' ? [copy(working.contract)] : []];
          }
          if (sql.startsWith('SELECT c.*, u.name')) { events.push('lock-client'); assert.match(sql, /FOR UPDATE/); return [working.client ? [copy(working.client)] : []]; }
          if (sql.startsWith('SELECT id, uuid, status')) { events.push('lock-document'); assert.match(sql, /FOR UPDATE/); return [working.document ? [copy(working.document)] : []]; }
          if (sql.startsWith('SELECT signer_role FROM contract_signatures')) { events.push('lock-signature-flags'); assert.match(sql, /FOR UPDATE/); return [working.signatures.map(({ signer_role }) => ({ signer_role }))]; }
          if (sql.startsWith('UPDATE clients')) {
            events.push('update-location');
            assert.equal(parameters.length, 6); assert.equal(parameters[5], 8);
            const [latitude, longitude, location_accuracy_m, location_captured_at, location_source] = parameters;
            Object.assign(working.client, { latitude, longitude, location_accuracy_m, location_captured_at, location_source, updated_at: 'updated-by-location' });
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('SELECT signer_role, signature_png')) { events.push('read-promoter'); return [copy(working.signatures)]; }
          if (sql.startsWith('SELECT uuid, signer_role, signer_name')) { events.push('lock-signatures'); return [copy(working.signatures)]; }
          if (sql.includes('FROM client_documents WHERE client_id')) { events.push('read-attachments'); return [copy(working.attachments)]; }
          if (sql.startsWith('SELECT LOCATE(')) {
            events.push('check-reviewed-attachments');
            assert.deepEqual(parameters, [Buffer.from(clientDocumentsMarker(working.attachments)), working.document.id]);
            return [[{ marker_position: Buffer.from(working.document.pdf_file).indexOf(parameters[0]) + 1 }]];
          }
          if (sql.startsWith('UPDATE contract_documents')) {
            if (sql.includes("SET pdf_file = ?, document_sha256 = ?, status = 'firmado'")) {
              events.push('sign-document'); assert.match(sql, /WHERE id = \? AND status = 'pendiente_firma'/);
              if (options.signatureUpdateConflict) return [{ affectedRows: 0 }];
              Object.assign(working.document, { pdf_file: parameters[0], document_sha256: parameters[1], status: 'firmado' });
            } else {
              events.push('refresh-document');
              assert.match(sql, /status = 'pendiente_firma'/);
              assert.match(sql, /document_sha256 = \?/);
              assert.equal(parameters[2], working.document.id); assert.equal(parameters[3], working.document.document_sha256);
              if (options.pdfWriteFailure) throw new Error('PRIVATE PDF write failure');
              if (options.refreshConflict) return [{ affectedRows: 0 }];
              Object.assign(working.document, { pdf_file: parameters[0], document_sha256: parameters[1] });
            }
            return [{ affectedRows: 1 }];
          }
          if (sql.includes('SELECT co.id AS contract_id')) {
            return [[{ ...copy(working.contract), ...copy(working.client), contract_id: 7,
              contract_uuid: working.contract.uuid, contract_status: working.contract.status, contract_created_at: working.contract.created_at,
              client_id: 8, client_uuid: clientUuid, document_client_id: 8, document_id: working.document?.id ?? null,
              document_status: working.document?.status ?? null, document_sha256: working.document?.document_sha256 ?? null,
              reviewed_document_sha256: working.document?.document_sha256 ?? null }]];
          }
          if (sql.startsWith('SELECT id FROM contract_signatures')) return [[...working.signatures.filter(row => row.signer_role === 'TITULAR').map(() => ({ id: 99 }))]];
          if (sql.startsWith('SELECT signature_png, signed_at')) return [copy(working.signatures.filter(row => row.signer_role === 'PROMOTOR'))];
          if (sql.startsWith('INSERT INTO contract_signatures')) {
            const role = sql.includes("'PROMOTOR'") ? 'PROMOTOR' : 'TITULAR';
            events.push(role === 'PROMOTOR' ? 'insert-promoter' : 'insert-holder');
            working.signatures.push({ signer_role: role, signature_png: Buffer.from(parameters[3]),
              signed_pdf_sha256: parameters[5], accepted_terms: role === 'PROMOTOR' ? 0 : 1,
              accepted_privacy_notice: role === 'PROMOTOR' ? 0 : 1 }); return [{ insertId: 99 }];
          }
          assert.fail('Unexpected transaction query');
        },
      };
    },
  };
  return pool;
}

async function serve(t, db, { role = 'ADMIN', pdfFailure = false, differentPromoterPdf = false } = {}) {
  const generated = [];
  const pdf = Buffer.from(`%PDF-refreshed-fixture\n${clientDocumentsMarker(db.original.attachments)}\n`);
  const promoterPdf = Buffer.from(`%PDF-with-promoter-fixture\n${clientDocumentsMarker(db.original.attachments)}\n`);
  const router = createAdminRouter({ contractPdf: async payload => {
    generated.push(copy(payload)); if (pdfFailure) throw new Error('PRIVATE generator failure');
    return differentPromoterPdf && payload.promoterSignature ? promoterPdf : pdf;
  } });
  const app = express(); app.set('db', db); app.use(express.json());
  app.use((req, _res, next) => { req.user = { sub: 'actor-fixture', role }; next(); });
  app.use('/admin', router);
  app.use((_error, _req, res, _next) => res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected error' } }));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { const done = new Promise(resolve => server.close(resolve)); server.closeAllConnections(); await done; });
  return { base: `http://127.0.0.1:${server.address().port}/admin`, generated, pdf, promoterPdf };
}
const request = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

function unchangedNonLocation(db) {
  assert.deepEqual(db.state.financial, db.original.financial);
  assert.deepEqual(db.state.contract, db.original.contract);
  assert.deepEqual(db.state.signatures, db.original.signatures);
  assert.deepEqual(db.state.attachments, db.original.attachments);
  for (const field of ['id', 'uuid', 'name', 'contract_number', 'address', 'neighborhood', 'city', 'state', 'postal_code', 'current_balance', 'collector_name']) assert.deepEqual(db.state.client?.[field], db.original.client?.[field]);
}

test('fresh expediente metadata is private, contains current financial values and no internal IDs or blobs', async t => {
  const db = database(); const { base } = await serve(t, db);
  const response = await fetch(`${base}/clients/${clientUuid}/expediente`);
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const body = await response.json();
  assert.equal(body.uuid, clientUuid); assert.equal(body.contract_uuid, contractUuid);
  assert.equal(body.total_amount, '28000.00'); assert.equal(body.down_payment, '5000.00'); assert.equal(body.current_balance, '23000.00');
  assert.equal(body.has_holder_signature, false); assert.equal(body.has_promoter_signature, true); assert.equal(body.expediente_status, 'pendiente_firma');
  assert.ok(!Object.keys(body).some(key => ['id', 'client_id', 'contract_id', 'pdf_file', 'signature_png', 'file_data'].includes(key)));
  assert.deepEqual(db.events, ['metadata']);
});

test('ADMIN permissions are enforced before private metadata reads or mutation for collectors, inactive and changed-role accounts', async t => {
  for (const [actor, role, status] of [[{ role: 'COBRADOR', active: 1 }, 'COBRADOR', 403], [{ role: 'ADMIN', active: 0 }, 'ADMIN', 401], [{ role: 'COBRADOR', active: 1 }, 'ADMIN', 401]]) {
    const db = database({ actor }); const { base } = await serve(t, db, { role });
    assert.equal((await fetch(`${base}/clients/${clientUuid}/expediente`)).status, status);
    assert.equal((await fetch(`${base}/clients/${clientUuid}/location`, request('PUT', point()))).status, status);
    assert.deepEqual(db.events, []); assert.deepEqual(db.state, db.original);
  }
});

test('bad UUIDs, invalid coordinates/timestamps and unexpected financial fields reject before a transaction', async t => {
  const db = database(); const { base } = await serve(t, db);
  assert.equal((await fetch(`${base}/clients/not-a-uuid/expediente`)).status, 400);
  assert.equal((await fetch(`${base}/clients/not-a-uuid/location`, request('PUT', point()))).status, 400);
  for (const change of [{ latitude: null }, { latitude: 91 }, { longitude: -181 }, { accuracy_m: -1 }, { accuracy_m: 100001 }, { captured_at: 'not-a-date' }, { captured_at: '2026-02-30T12:00:00Z' }, { source: 'other' }, { total_amount: 1 }, { latitude: '0' }]) {
    assert.equal((await fetch(`${base}/clients/${clientUuid}/location`, request('PUT', { ...point(), ...change }))).status, 400);
  }
  const invalidFinite = JSON.stringify(point()).replace('"latitude":0', '"latitude":1e999');
  assert.equal((await fetch(`${base}/clients/${clientUuid}/location`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: invalidFinite })).status, 400);
  assert.deepEqual(db.events, []); assert.deepEqual(db.state, db.original);
});

test('pending location and PDF update commit atomically, accept zero coordinates, preserve promoter and financial data', async t => {
  const db = database(); const { base, generated, pdf } = await serve(t, db);
  const response = await fetch(`${base}/clients/${clientUuid}/location`, request('PUT', point()));
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const body = await response.json();
  assert.equal(body.latitude, 0); assert.equal(body.longitude, 0); assert.equal(body.location_accuracy_m, 0);
  assert.equal(body.location_captured_at, '2026-11-18T18:00:00.000Z'); assert.equal(body.location_source, 'gps');
  assert.equal(body.pdf_refreshed, true); assert.equal(body.pdf_preserved, false);
  assert.equal(body.document_sha256, hash(pdf)); assert.notEqual(body.document_sha256, db.original.document.document_sha256);
  assert.equal(Object.hasOwn(body, 'expected_document_sha256'), false);
  assert.equal(generated.length, 1); assert.equal(generated[0].client.latitude, 0); assert.equal(generated[0].client.longitude, 0);
  assert.deepEqual(generated[0].promoterSignature, db.original.signatures[0].signature_png);
  assert.deepEqual(generated[0].attachments, db.original.attachments);
  assert.equal(generated[0].contract.start_date, '2026-11-01'); assert.equal(generated[0].contract.end_date, '2027-10-31');
  assert.deepEqual(db.state.document.pdf_file, pdf); assert.equal(db.state.document.document_sha256, hash(pdf));
  assert.ok(db.events.indexOf('lock-contract') < db.events.indexOf('lock-client'));
  assert.ok(db.events.indexOf('lock-signature-flags') < db.events.indexOf('update-location'));
  assert.deepEqual(db.events.slice(-2), ['commit', 'release']); unchangedNonLocation(db);
});

test('a frozen PDF or existing holder signature preserves original bytes, hash, signatures and attachments while storing the pin', async t => {
  for (const options of [{ signedStatus: true }, { holderSignature: true }, { signedStatus: true, holderSignature: true }]) {
    const db = database(options); const { base, generated } = await serve(t, db);
    const response = await fetch(`${base}/clients/${clientUuid}/location`, request('PUT', { ...point(), source: 'manual', accuracy_m: null }));
    assert.equal(response.status, 200); const body = await response.json();
    assert.equal(body.pdf_preserved, true); assert.equal(body.pdf_refreshed, false); assert.equal(body.expediente_status, 'firmado');
    assert.equal(body.document_sha256, db.original.document.document_sha256);
    assert.equal(db.state.client.location_source, 'manual'); assert.equal(db.state.client.location_accuracy_m, null);
    assert.equal(generated.length, 0); assert.deepEqual(db.state.document, db.original.document); unchangedNonLocation(db);
    assert.ok(!db.events.includes('read-attachments')); assert.ok(!db.events.includes('refresh-document')); assert.ok(!db.events.includes('read-promoter'));
  }
});

test('a signature committed while waiting for the contract lock is observed and never overwritten', async t => {
  const db = database({ signedWhileWaiting: true }); const { base, generated } = await serve(t, db);
  const response = await fetch(`${base}/clients/${clientUuid}/location`, request('PUT', point()));
  assert.equal(response.status, 200); const result = await response.json(); assert.equal(result.pdf_preserved, true);
  assert.equal(result.document_sha256, hash(Buffer.from('%PDF-concurrently-signed')));
  assert.equal(generated.length, 0); assert.equal(db.state.document.status, 'firmado');
  assert.deepEqual(db.state.document.pdf_file, Buffer.from('%PDF-concurrently-signed'));
  assert.equal(db.state.signatures.filter(row => row.signer_role === 'TITULAR').length, 1);
  assert.ok(!db.events.includes('refresh-document')); assert.equal(db.state.client.latitude, 0);
});

test('generation, PDF write and commit failures roll back the pin and PDF together without leaking errors', async t => {
  for (const options of [{ pdfFailure: true }, { pdfWriteFailure: true }, { commitFailure: true }]) {
    const db = database(options); const { base } = await serve(t, db, options);
    const response = await fetch(`${base}/clients/${clientUuid}/location`, request('PUT', point()));
    assert.equal(response.status, 500); assert.doesNotMatch(await response.text(), /PRIVATE/);
    assert.deepEqual(db.state, db.original); assert.ok(db.events.includes('rollback')); assert.equal(db.events.at(-1), 'release');
  }
});

test('conditional draft refresh conflicts roll back the client location rather than publishing a stale PDF', async t => {
  const db = database({ refreshConflict: true }); const { base } = await serve(t, db);
  const response = await fetch(`${base}/clients/${clientUuid}/location`, request('PUT', point()));
  assert.equal(response.status, 409); assert.equal((await response.json()).error.code, 'EXPEDIENTE_CHANGED');
  assert.deepEqual(db.state, db.original); assert.ok(!db.events.includes('commit')); assert.equal(db.events.at(-1), 'release');
});

test('legacy missing PDFs and absent or inactive contracts store location without creating contracts, PDFs or financial records', async t => {
  for (const options of [{ missingPdf: true }, { noContract: true }, { inactiveContract: true }]) {
    const db = database(options); const { base, generated } = await serve(t, db);
    const before = await fetch(`${base}/clients/${clientUuid}/expediente`); const metadata = await before.json();
    assert.equal(metadata.expediente_status, options.missingPdf ? 'missing_pdf' : 'no_active_contract');
    const response = await fetch(`${base}/clients/${clientUuid}/location`, request('PUT', point()));
    assert.equal(response.status, 200); const body = await response.json();
    assert.equal(body.pdf_refreshed, false); assert.equal(generated.length, 0); assert.equal(db.state.client.latitude, 0);
    assert.equal(body.document_sha256, null);
    assert.deepEqual(db.state.document, db.original.document); unchangedNonLocation(db);
    assert.ok(!db.statements.some(sql => /^INSERT|^DELETE/.test(sql)));
  }
});

test('unknown clients return 404 and metadata DB errors stay generic', async t => {
  const db = database({ missingClient: true }); const { base } = await serve(t, db);
  assert.equal((await fetch(`${base}/clients/${clientUuid}/expediente`)).status, 404);
  assert.equal((await fetch(`${base}/clients/${clientUuid}/location`, request('PUT', point()))).status, 404);
  assert.ok(db.events.includes('rollback')); assert.ok(!db.events.includes('commit'));
  const broken = database({ metadataFailure: true }); const view = await serve(t, broken);
  const response = await fetch(`${view.base}/clients/${clientUuid}/expediente`);
  assert.equal(response.status, 500); assert.doesNotMatch(await response.text(), /PRIVATE/);
});

test('holder signing refuses a signed document without a holder row and a missing document without inserting a signature', async t => {
  for (const [options, code] of [[{ signedStatus: true }, 'ALREADY_SIGNED'], [{ missingPdf: true }, 'EXPEDIENTE_DOCUMENT_MISSING']]) {
    const db = database(options); const { base, generated } = await serve(t, db);
    const response = await fetch(`${base}/contracts/${contractUuid}/signature`, request('POST', signatureBody()));
    assert.equal(response.status, 409); assert.equal((await response.json()).error.code, code);
    assert.equal(generated.length, 0); assert.deepEqual(db.state, db.original);
    assert.ok(!db.events.includes('insert-holder')); assert.ok(!db.events.includes('commit'));
  }
});

test('holder signing still succeeds for an existing draft and rolls back its signature if the conditional PDF update fails', async t => {
  for (const conflict of [false, true]) {
    const db = database({ signatureUpdateConflict: conflict }); const { base, generated } = await serve(t, db);
    const response = await fetch(`${base}/contracts/${contractUuid}/signature`, request('POST', signatureBody()));
    assert.equal(response.status, conflict ? 409 : 200); assert.equal(generated.length, 1);
    if (conflict) { assert.deepEqual(db.state, db.original); assert.ok(db.events.includes('rollback')); }
    else { assert.equal(db.state.document.status, 'firmado'); assert.equal(db.state.signatures.filter(row => row.signer_role === 'TITULAR').length, 1); assert.deepEqual(db.state.financial, db.original.financial); }
  }
});


test('a legacy pending-status PDF with a holder signature stays byte-identical and is reported signed on download', async t => {
  const db = database({ holderSignature: true }); const { base, generated } = await serve(t, db);
  const response = await fetch(`${base}/contracts/${contractUuid}/pdf`);
  assert.equal(response.status, 200); assert.equal(response.headers.get('x-contract-signature-status'), 'firmado');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('x-contract-document-sha256'), hash(db.original.document.pdf_file));
  assert.match(response.headers.get('access-control-expose-headers'), /X-Contract-Document-Sha256/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), db.original.document.pdf_file);
  assert.equal(generated.length, 0); assert.deepEqual(db.state, db.original);
  assert.deepEqual(db.events, ['read-existing-pdf']);
  assert.ok(!db.statements.some(sql => /^(INSERT|UPDATE|DELETE)/.test(sql.trim())));
});


test('missing document review and malformed hashes cannot write a signature or generate a PDF', async t => {
  for (const malformed of [false, true]) {
    const db = database(); const { base, generated } = await serve(t, db);
    const body = signatureBody();
    if (malformed) body.expected_document_sha256 = 'invalid-hash'; else delete body.expected_document_sha256;
    const response = await fetch(`${base}/contracts/${contractUuid}/signature`, request('POST', body));
    assert.equal(response.status, malformed ? 400 : 409);
    assert.equal((await response.json()).error.code, malformed ? 'VALIDATION_ERROR' : 'DOCUMENT_REVIEW_REQUIRED');
    assert.equal(generated.length, 0); assert.deepEqual(db.state, db.original);
    assert.ok(!db.statements.some(sql => /^(INSERT|UPDATE|DELETE)/.test(sql.trim())));
  }
});

test('a location/PDF update after document review invalidates the old hash without writing or generating at signing', async t => {
  const db = database(); const { base, generated } = await serve(t, db);
  const reviewed = signatureBody();
  assert.equal((await fetch(`${base}/clients/${clientUuid}/location`, request('PUT', point()))).status, 200);
  const afterLocation = db.state, statementCount = db.statements.length, generationCount = generated.length;
  assert.notEqual(reviewed.expected_document_sha256, afterLocation.document.document_sha256);
  const response = await fetch(`${base}/contracts/${contractUuid}/signature`, request('POST', reviewed));
  assert.equal(response.status, 409); assert.equal((await response.json()).error.code, 'EXPEDIENTE_CHANGED');
  assert.deepEqual(db.state, afterLocation); assert.equal(generated.length, generationCount);
  assert.ok(!db.statements.slice(statementCount).some(sql => /^(INSERT|UPDATE|DELETE)/.test(sql.trim())));
  reviewed.expected_document_sha256 = afterLocation.document.document_sha256;
  assert.equal((await fetch(`${base}/contracts/${contractUuid}/signature`, request('POST', reviewed))).status, 200);
  assert.equal(db.state.document.status, 'firmado');
});

test('ADMIN and SUPERADMIN use the new location response hash to recapture promoter after draft changes without holder consent', async t => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yUioAAAAASUVORK5CYII=', 'base64');
  for (const role of ['ADMIN', 'SUPERADMIN']) {
    const db = database({ noPromoter: true, actor: { role, active: 1 } });
    const { base, pdf, promoterPdf, generated } = await serve(t, db, { role, differentPromoterPdf: true });
    const metadata = await fetch(`${base}/clients/${clientUuid}/expediente`);
    assert.equal(metadata.status, 200); const original = await metadata.json();
    assert.equal(original.document_sha256, hash(initialPdf())); assert.equal(original.has_promoter_signature, false);
    const location = await fetch(`${base}/clients/${clientUuid}/location`, request('PUT', point()));
    assert.equal(location.status, 200); const saved = await location.json();
    assert.equal(saved.document_sha256, hash(pdf)); assert.notEqual(saved.document_sha256, original.document_sha256);
    assert.equal(saved.has_holder_signature, false); assert.equal(Object.hasOwn(saved, 'expected_document_sha256'), false);
    assert.equal(db.state.signatures.length, 0, 'saving the pin creates neither acceptance nor signature');
    const body = { signer_name: 'Promotor ficticio', signature_data: `data:image/png;base64,${png.toString('base64')}`,
      expected_document_sha256: original.document_sha256 };
    const beforeStale = db.state;
    const stale = await fetch(`${base}/contracts/${contractUuid}/promoter-signature`, request('POST', body));
    assert.equal(stale.status, 409); assert.equal((await stale.json()).error.code, 'EXPEDIENTE_CHANGED');
    assert.deepEqual(db.state, beforeStale);
    const captured = await fetch(`${base}/contracts/${contractUuid}/promoter-signature`, request('POST', {
      ...body, expected_document_sha256: saved.document_sha256,
    }));
    assert.equal(captured.status, 200); const current = await captured.json();
    assert.equal(current.document_sha256, hash(promoterPdf)); assert.notEqual(current.document_sha256, saved.document_sha256);
    assert.equal(current.has_promoter_signature, true); assert.equal(current.has_holder_signature, false);
    assert.equal(db.state.document.status, 'pendiente_firma');
    assert.equal(db.state.signatures.length, 1); assert.equal(db.state.signatures[0].signer_role, 'PROMOTOR');
    assert.equal(db.state.signatures[0].accepted_terms, 0); assert.equal(db.state.signatures[0].accepted_privacy_notice, 0);
    assert.equal(generated.length, 2); assert.equal(generated[1].holderSignature, undefined);
    assert.deepEqual(generated[1].promoterSignature, png);
    assert.deepEqual(db.state.financial, db.original.financial); assert.deepEqual(db.state.attachments, db.original.attachments);
    assert.deepEqual(db.state.contract, db.original.contract);
  }
});


test('an attachment replaced after review rejects signing even when the saved PDF hash still matches', async t => {
  const db = database({ unreviewedAttachment: true }); const beforeSigning = db.state;
  const { base, generated } = await serve(t, db);
  assert.equal(signatureBody().expected_document_sha256, beforeSigning.document.document_sha256);
  const response = await fetch(`${base}/contracts/${contractUuid}/signature`, request('POST', signatureBody()));
  assert.equal(response.status, 409); assert.equal((await response.json()).error.code, 'EXPEDIENTE_CHANGED');
  assert.equal(generated.length, 0); assert.deepEqual(db.state, beforeSigning);
  assert.ok(db.events.includes('check-reviewed-attachments')); assert.ok(db.events.includes('rollback'));
  assert.ok(!db.statements.some(sql => /^(INSERT|UPDATE|DELETE)/.test(sql.trim())));
});
