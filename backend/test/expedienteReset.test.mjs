import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { createAdminRouter } from '../src/routes/admin.js';
import { clientDocumentsMarker } from '../src/lib/clientDocumentPdf.js';

const clientUuid = '11111111-1111-4111-8111-111111111111';
const contractUuid = '22222222-2222-4222-8222-222222222222';
const actorUuid = '33333333-3333-4333-8333-333333333333';
const unknownUuid = '44444444-4444-4444-8444-444444444444';
const digest = data => createHash('sha256').update(data).digest('hex');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yUioAAAAASUVORK5CYII=', 'base64');
function clone(value) {
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  if (value instanceof Date) return new Date(value);
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
  return value;
}

function fixture(options = {}) {
  const attachments = [['ine', 'front'], ['ine', 'back'], ['proof_of_address', 'single']].map(([document_type, document_side]) => ({ document_type, document_side, file_name: 'fixture.png', mime_type: 'image/png', file_data: png, file_sha256: digest(png) }));
  const originalPdf = Buffer.from(`%PDF-previous-signed-fixture\n${clientDocumentsMarker(attachments)}\n`);
  let state = {
    client: { id: 8, uuid: clientUuid, name: 'Titular ficticio', contract_number: 'QA-RESET', address: 'Domicilio ficticio', latitude: '27.1000000', longitude: '-104.9000000', location_accuracy_m: '8.5', location_captured_at: new Date('2026-11-01T12:00:00Z'), location_source: 'manual', collector_name: 'Cobrador ficticio', current_balance: '23000.00' },
    contract: { id: 7, uuid: contractUuid, client_id: 8, status: 'active', sales_promoter: 'Promotor ficticio', total_amount: '28000.00', down_payment: '5000.00', installment_count: 12, payment_frequency: 'monthly', start_date: '2026-11-01', end_date: '2027-10-31', created_at: new Date('2026-11-01T12:00:00Z'), product_name: 'Zona Rosas' },
    document: { id: 6, uuid: unknownUuid, status: options.pending ? 'pendiente_firma' : 'firmado', pdf_file: originalPdf, document_sha256: digest(originalPdf) },
    signatures: ['TITULAR', 'PROMOTOR'].map((signer_role, index) => ({ uuid: index ? actorUuid : clientUuid, signer_role, signer_name: index ? 'Promotor ficticio' : 'Titular ficticio', signature_png: Buffer.from(`original-${signer_role}-ink`), signature_sha256: digest(Buffer.from(`original-${signer_role}-ink`)), signed_pdf_sha256: index ? 'promoter-previously-accepted-hash' : digest(originalPdf), signed_at: new Date(`2026-11-0${index + 1}T12:00:00Z`), requester_ip: '192.0.2.1', accepted_terms: index ? 0 : 1, accepted_privacy_notice: index ? 0 : 1 })),
    actor: { id: 25, uuid: actorUuid, name: 'Superadministrador ficticio', username: 'superadmin_fixture', role: 'SUPERADMIN', active: 1 },
    attachments, revisions: [], financial: { payments: [{ id: 1, amount: 5000 }], payment_items: [{ payment_id: 1, amount_applied: 5000 }], receivables: [{ id: 1, paid_amount: 5000, total: 5000 }] },
  };
  if (options.emptyPromoterName) state.contract.sales_promoter = options.emptyPromoterName === 'spaces' ? '   ' : null;
  if (options.noHolder) state.signatures = state.signatures.filter(row => row.signer_role !== 'TITULAR');
  if (options.noPromoter) state.signatures = state.signatures.filter(row => row.signer_role !== 'PROMOTOR');
  if (options.noLocation) Object.assign(state.client, { latitude: null, longitude: null, location_accuracy_m: null, location_captured_at: null, location_source: null });
  if (options.role) state.actor.role = options.role;
  if (options.inactive) state.actor.active = 0;
  if (options.corruptPdf) state.document.pdf_file = Buffer.from('%PDF-corrupted-after-storage');
  if (options.unreviewedAttachment) state.attachments[0].file_data = Buffer.from('changed-after-review');
  const original = clone(state), events = [], queries = [];
  let working;
  function record() {
    if (options.missingContract) return null;
    return { ...clone(working.client), ...clone(working.contract), contract_id: 7, contract_uuid: contractUuid, contract_status: working.contract.status, contract_created_at: working.contract.created_at,
      client_id: 8, client_uuid: clientUuid, name: working.client.name, contract_number: working.client.contract_number, collector_name: working.client.collector_name,
      document_id: options.missingPdf ? null : 6, document_uuid: unknownUuid, document_status: working.document.status, pdf_file: clone(working.document.pdf_file), document_sha256: working.document.document_sha256,
      ...Object.fromEntries(['latitude', 'longitude', 'location_accuracy_m', 'location_captured_at', 'location_source'].map(key => [key, working.client[key]])) };
  }
  const db = {
    original, events, queries,
    get state() { return clone(state); },
    async query(sql, parameters = []) {
      queries.push(sql);
      assert.match(sql.trim(), /^SELECT/);
      if (sql.includes('SELECT role, active FROM users')) return [[{ role: state.actor.role, active: state.actor.active }]];
      if (sql.startsWith('SELECT uuid FROM contracts')) return [parameters[0] === contractUuid && !options.missingContract ? [{ uuid: contractUuid }] : []];
      if (sql.includes('r.action_metadata')) {
        events.push('history-metadata'); assert.deepEqual(parameters, [contractUuid]);
        assert.doesNotMatch(sql, /\br\.previous_pdf\b|previous_signatures|previous_location/);
        return [state.revisions.map(row => ({ ...clone(row), previous_pdf: undefined, previous_signatures: undefined, previous_location: undefined, actor_uuid: actorUuid, actor_name: state.actor.name, actor_username: state.actor.username }))];
      }
      if (sql.includes('SELECT r.uuid, r.previous_pdf,')) {
        const revision = state.revisions.find(row => parameters[0] === contractUuid && row.uuid === parameters[1]);
        return [revision ? [{ uuid: revision.uuid, previous_pdf: clone(revision.previous_pdf), previous_pdf_sha256: revision.previous_pdf_sha256, contract_number: 'QA-RESET' }] : []];
      }
      if (sql.includes('AS has_holder_signature')) {
        assert.match(sql, /d\.document_sha256/); assert.match(sql, /co\.sales_promoter/);
        return [[{ uuid: clientUuid, name: state.client.name, contract_number: 'QA-RESET', contract_uuid: contractUuid, contract_status: 'active', contract_document_uuid: unknownUuid, signature_status: state.document.status,
          document_sha256: state.document.document_sha256, sales_promoter: state.contract.sales_promoter,
          has_holder_signature: Number(state.signatures.some(row => row.signer_role === 'TITULAR')), has_promoter_signature: Number(state.signatures.some(row => row.signer_role === 'PROMOTOR')) }]];
      }
      assert.fail('Unexpected fixture pool query');
    },
    async getConnection() {
      events.push('connection');
      return {
        async beginTransaction() { events.push('begin'); working = clone(state); },
        async commit() { events.push('commit'); if (options.failure === 'commit') throw new Error('PRIVATE fixture commit failure'); state = clone(working); },
        async rollback() { events.push('rollback'); working = clone(state); },
        release() { events.push('release'); },
        async query(sql, parameters = []) {
          queries.push(sql);
          if (/^(INSERT|UPDATE|DELETE)/.test(sql.trim())) assert.match(sql.trim(), /^(INSERT INTO expediente_revisions|DELETE FROM contract_signatures|UPDATE clients|UPDATE contract_documents|UPDATE contracts|INSERT INTO contract_signatures)\b/, 'No financial or attachment DML is permitted');
          if (sql.includes('co.id AS contract_id, co.client_id AS document_client_id')) {
            return [[{ ...record(), document_client_id: 8, reviewed_document_sha256: working.document.document_sha256 }]];
          }
          if (sql.startsWith('SELECT id FROM contract_signatures')) return [working.signatures.filter(row => row.signer_role === 'TITULAR').map(() => ({ id: 99 }))];
          if (sql.startsWith('SELECT signature_png, signed_at')) return [clone(working.signatures.filter(row => row.signer_role === 'PROMOTOR'))];
          if (sql.includes('co.id AS contract_id, co.uuid AS contract_uuid')) { events.push('lock-expediente'); assert.match(sql, /FOR UPDATE/); assert.deepEqual(parameters, [contractUuid]); const row = record(); return [row ? [row] : []]; }
          if (sql.startsWith('SELECT id, role, active FROM users')) { events.push('lock-actor'); assert.match(sql, /FOR UPDATE/); return [[options.revokedInTransaction ? { id: 25, role: 'ADMIN', active: 1 } : working.actor]]; }
          if (sql.includes('ORDER BY signer_role FOR UPDATE')) { events.push('lock-signatures'); return [clone(working.signatures)]; }
          if (sql.startsWith('INSERT INTO expediente_revisions')) {
            events.push('archive');
            if (options.failure === 'archive') throw new Error('PRIVATE archive failure');
            const [uuid, contract_id, actor_user_id, reason, action_metadata, previous_pdf, previous_pdf_sha256, previous_document_status, previous_signatures, previous_location] = parameters;
            assert.equal(contract_id, 7); assert.equal(actor_user_id, 25);
            assert.equal(digest(previous_pdf), previous_pdf_sha256);
            working.revisions.push({ uuid, created_at: new Date('2026-11-18T18:00:00Z'), reason, action_metadata: JSON.parse(action_metadata), previous_pdf: clone(previous_pdf), previous_pdf_sha256, previous_document_status, previous_signatures: JSON.parse(previous_signatures), previous_location: JSON.parse(previous_location) });
            return [{ insertId: 100 }];
          }
          if (sql.startsWith('DELETE FROM contract_signatures')) {
            events.push('delete-signatures');
            if (options.failure === 'delete') throw new Error('PRIVATE delete failure');
            assert.equal(parameters[0], 7); assert.ok(parameters.slice(1).every(role => ['TITULAR', 'PROMOTOR'].includes(role)));
            working.signatures = working.signatures.filter(row => !parameters.slice(1).includes(row.signer_role));
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('UPDATE clients')) {
            events.push('reset-location'); assert.match(sql, /latitude = NULL, longitude = NULL/); assert.deepEqual(parameters, [8]);
            if (options.failure === 'location') throw new Error('PRIVATE location failure');
            Object.assign(working.client, { latitude: null, longitude: null, location_accuracy_m: null, location_captured_at: null, location_source: null }); return [{ affectedRows: 1 }];
          }
          if (sql.includes('FROM client_documents WHERE client_id')) { events.push('read-attachments'); return [clone(working.attachments)]; }
          if (sql.startsWith('SELECT LOCATE(')) { assert.deepEqual(parameters, [Buffer.from(clientDocumentsMarker(working.attachments)), 6]); return [[{ marker_position: working.document.pdf_file.indexOf(parameters[0]) + 1 }]]; }
          if (sql.startsWith('UPDATE contracts')) {
            events.push('fill-promoter-name');
            assert.match(sql, /^UPDATE contracts SET sales_promoter = \?, updated_at = NOW\(6\)/);
            assert.match(sql, /sales_promoter IS NULL OR TRIM\(sales_promoter\) = ''/);
            assert.deepEqual(parameters, ['Promotor ficticio', 7]);
            assert.ok(!String(working.contract.sales_promoter || '').trim());
            working.contract.sales_promoter = parameters[0]; working.contract.updated_at = 'promoter-name-completed';
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('UPDATE contract_documents')) {
            events.push('write-pdf');
            assert.equal(parameters[2], 6); if (parameters.length === 4) assert.equal(parameters[3], working.document.document_sha256);
            if (options.failure === 'pdf') throw new Error('PRIVATE PDF write failure');
            if (options.conflict) return [{ affectedRows: 0 }];
            working.document.pdf_file = clone(parameters[0]); working.document.document_sha256 = parameters[1];
            if (sql.includes("status = 'pendiente_firma',")) working.document.status = 'pendiente_firma';
            if (sql.includes("status = 'firmado',")) working.document.status = 'firmado';
            return [{ affectedRows: 1 }];
          }
          if (sql.startsWith('INSERT INTO contract_signatures')) {
            const signer_role = sql.includes("'TITULAR'") ? 'TITULAR' : 'PROMOTOR';
            events.push(signer_role === 'TITULAR' ? 'insert-holder' : 'insert-promoter');
            if (options.failure === 'signature') throw new Error('PRIVATE signature insert failure');
            const [uuid, contract_id, signer_name, signature_png, signature_sha256, signed_pdf_sha256, signed_at, requester_ip] = parameters;
            assert.equal(contract_id, 7); assert.equal(signature_sha256, digest(signature_png));
            working.signatures.push({ uuid, signer_role, signer_name, signature_png: clone(signature_png), signature_sha256, signed_pdf_sha256, signed_at, requester_ip, accepted_terms: Number(signer_role === 'TITULAR'), accepted_privacy_notice: Number(signer_role === 'TITULAR') });
            return [{ insertId: 50 }];
          }
          assert.fail('Unexpected fixture transaction query');
        },
      };
    },
  };
  return db;
}

async function serve(t, db, options = {}) {
  const generated = [];
  const app = express(); app.set('db', db); app.use(express.json());
  app.use((req, _res, next) => { req.user = { sub: actorUuid, role: options.tokenRole ?? db.state.actor.role }; next(); });
  app.use('/admin', createAdminRouter({ contractPdf: async payload => {
    generated.push(clone(payload));
    if (options.failure === 'generate') throw new Error('PRIVATE PDF generation failure');
    return Buffer.from(`%PDF-new-draft-${generated.length}\n${JSON.stringify({ latitude: payload.client.latitude, holder: Boolean(payload.holderSignature), promoter: Boolean(payload.promoterSignature) })}\n${clientDocumentsMarker(payload.attachments)}\n`);
  } }));
  app.use((_error, _req, res, _next) => res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected error' } }));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { const done = new Promise(resolve => server.close(resolve)); server.closeAllConnections(); await done; });
  return { base: `http://127.0.0.1:${server.address().port}/admin`, generated };
}
const json = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const resetBody = (db, changes = {}) => ({ reset_holder_signature: true, reset_promoter_signature: false, reset_location: false, reason: 'Corrección solicitada en expediente ficticio', confirmation_contract_number: 'QA-RESET', expected_document_sha256: db.state.document.document_sha256, ...changes });
const promoterBody = db => ({ signer_name: 'Promotor ficticio', signature_data: `data:image/png;base64,${png.toString('base64')}`, expected_document_sha256: db.state.document.document_sha256 });
const resetUrl = base => `${base}/contracts/${contractUuid}/reset`;
function unchangedBusiness(db) {
  assert.deepEqual(db.state.contract, db.original.contract); assert.deepEqual(db.state.financial, db.original.financial); assert.deepEqual(db.state.attachments, db.original.attachments);
  for (const field of ['id', 'uuid', 'name', 'contract_number', 'address', 'collector_name', 'current_balance']) assert.deepEqual(db.state.client[field], db.original.client[field]);
}

test('reset and history require active SUPERADMIN; ADMIN cannot access them but retains administrative metadata', async t => {
  for (const options of [{ role: 'ADMIN' }, { role: 'COBRADOR' }, { inactive: true }, { role: 'ADMIN', tokenRole: 'SUPERADMIN' }]) {
    const db = fixture(options); const { base } = await serve(t, db, options);
    const status = options.inactive || options.tokenRole ? 401 : 403;
    assert.equal((await fetch(resetUrl(base), json(resetBody(db)))).status, status);
    assert.equal((await fetch(`${base}/contracts/${contractUuid}/revisions`)).status, status);
    assert.equal((await fetch(`${base}/contracts/${contractUuid}/revisions/${unknownUuid}/pdf`)).status, status);
    assert.deepEqual(db.state, db.original); assert.deepEqual(db.events, []);
    if (options.role === 'ADMIN' && !options.tokenRole) assert.equal((await fetch(`${base}/clients/${clientUuid}/expediente`)).status, 200);
  }
});

test('SUPERADMIN archives exact PDF, real SHA, complete signature images/metadata and location before an all-fields reset', async t => {
  const db = fixture(); const { base, generated } = await serve(t, db);
  const response = await fetch(resetUrl(base), json(resetBody(db, { reset_promoter_signature: true, reset_location: true })));
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const body = await response.json(); assert.equal(body.signature_status, 'pendiente_firma'); assert.equal(body.has_holder_signature, false); assert.equal(body.has_promoter_signature, false);
  assert.equal(body.latitude, null); assert.equal(body.longitude, null); assert.equal(db.state.revisions.length, 1);
  const archived = db.state.revisions[0]; assert.equal(body.revision_uuid, archived.uuid);
  assert.deepEqual(archived.previous_pdf, db.original.document.pdf_file); assert.equal(archived.previous_pdf_sha256, digest(archived.previous_pdf)); assert.equal(archived.previous_document_status, 'firmado');
  archived.previous_signatures.forEach((row, index) => {
    assert.deepEqual(Buffer.from(row.signature_png_base64, 'base64'), db.original.signatures[index].signature_png);
    assert.equal(row.signature_sha256, db.original.signatures[index].signature_sha256); assert.equal(row.signed_pdf_sha256, db.original.signatures[index].signed_pdf_sha256);
    assert.equal(row.requester_ip, '192.0.2.1'); assert.equal(row.accepted_terms, db.original.signatures[index].accepted_terms); assert.equal(row.accepted_privacy_notice, db.original.signatures[index].accepted_privacy_notice);
  });
  assert.equal(archived.previous_location.latitude, '27.1000000'); assert.equal(archived.previous_location.longitude, '-104.9000000'); assert.equal(archived.previous_location.location_captured_at, db.original.client.location_captured_at.toISOString());
  assert.ok(db.events.indexOf('archive') < db.events.indexOf('delete-signatures')); assert.ok(db.events.indexOf('archive') < db.events.indexOf('reset-location'));
  assert.equal(generated.length, 1); assert.equal(generated[0].holderSignature, undefined); assert.equal(generated[0].promoterSignature, undefined); assert.equal(generated[0].client.latitude, null);
  assert.equal(db.state.document.status, 'pendiente_firma'); assert.equal(body.document_sha256, digest(db.state.document.pdf_file)); assert.notEqual(body.document_sha256, db.original.document.document_sha256); unchangedBusiness(db);
});

test('holder-only reset preserves the promoter image, consent hash and pin exactly', async t => {
  const db = fixture(); const { base, generated } = await serve(t, db);
  assert.equal((await fetch(resetUrl(base), json(resetBody(db)))).status, 200);
  assert.deepEqual(db.state.signatures, db.original.signatures.filter(row => row.signer_role === 'PROMOTOR'));
  assert.deepEqual(generated[0].promoterSignature, db.original.signatures[1].signature_png);
  assert.equal(generated[0].holderSignature, undefined); assert.equal(db.state.client.latitude, db.original.client.latitude); unchangedBusiness(db);
});

test('changing pin or promoter in either signed state requires resetting the holder too', async t => {
  for (const state of [{}, { pending: true }]) {
    for (const action of [{ reset_location: true }, { reset_promoter_signature: true }]) {
      const db = fixture(state); const { base, generated } = await serve(t, db);
      const response = await fetch(resetUrl(base), json(resetBody(db, { reset_holder_signature: false, ...action })));
      assert.equal(response.status, 409); assert.equal((await response.json()).error.code, 'HOLDER_RESET_REQUIRED');
      assert.deepEqual(db.state, db.original); assert.equal(generated.length, 0); assert.ok(!db.events.includes('archive'));
    }
  }
});

test('unsigned promoter-only or pin-only reset is allowed and preserves unselected content', async t => {
  for (const action of [{ reset_location: true }, { reset_promoter_signature: true }]) {
    const db = fixture({ pending: true, noHolder: true }); const { base } = await serve(t, db);
    const response = await fetch(resetUrl(base), json(resetBody(db, { reset_holder_signature: false, ...action })));
    assert.equal(response.status, 200); assert.equal(db.state.revisions.length, 1);
    if (action.reset_location) { assert.equal(db.state.client.latitude, null); assert.deepEqual(db.state.signatures, db.original.signatures); }
    else { assert.equal(db.state.signatures.length, 0); assert.equal(db.state.client.latitude, db.original.client.latitude); }
    unchangedBusiness(db);
  }
});

test('reset validates reason, strict flags, confirmation, SHA and existing content before any archive or destructive DML', async t => {
  const changes = [
    [{ reason: 'short' }, 400, 'VALIDATION_ERROR'], [{ reset_holder_signature: false }, 400, 'VALIDATION_ERROR'], [{ reset_holder_signature: 'true' }, 400, 'VALIDATION_ERROR'],
    [{ confirmation_contract_number: 'OTHER' }, 400, 'CONTRACT_CONFIRMATION_MISMATCH'], [{ expected_document_sha256: '0'.repeat(64) }, 409, 'EXPEDIENTE_CHANGED'],
    [{ expected_document_sha256: 'bad' }, 400, 'VALIDATION_ERROR'], [{ amount: 1 }, 400, 'VALIDATION_ERROR'],
  ];
  for (const [change, status, code] of changes) {
    const db = fixture(); const { base } = await serve(t, db);
    const response = await fetch(resetUrl(base), json(resetBody(db, change))); assert.equal(response.status, status); assert.equal((await response.json()).error.code, code);
    assert.deepEqual(db.state, db.original); assert.ok(!db.events.includes('archive')); assert.ok(!db.events.includes('delete-signatures'));
  }
  const empty = fixture({ pending: true, noHolder: true, noPromoter: true, noLocation: true }); const { base } = await serve(t, empty);
  const response = await fetch(resetUrl(base), json(resetBody(empty)));
  assert.equal(response.status, 409); assert.equal((await response.json()).error.code, 'RESET_NOT_APPLICABLE'); assert.deepEqual(empty.state, empty.original);
});

test('corrupt PDF, missing PDF/contract and a revoked transaction actor never create a revision or erase data', async t => {
  for (const [options, status, code] of [[{ corruptPdf: true }, 409, 'DOCUMENT_INTEGRITY_MISMATCH'], [{ missingPdf: true }, 409, 'EXPEDIENTE_DOCUMENT_MISSING'], [{ missingContract: true }, 404, 'NOT_FOUND'], [{ revokedInTransaction: true }, 403, 'SUPERADMIN_REQUIRED']]) {
    const db = fixture(options); const { base } = await serve(t, db);
    const response = await fetch(resetUrl(base), json(resetBody(db))); assert.equal(response.status, status); assert.equal((await response.json()).error.code, code);
    assert.deepEqual(db.state, db.original); assert.ok(!db.events.includes('archive'));
  }
});

test('every reset failure rolls back audit, deleted signatures, location and PDF together; stale conditional update is 409', async t => {
  for (const failure of ['archive', 'delete', 'location', 'generate', 'pdf', 'commit']) {
    const db = fixture({ failure }); const { base } = await serve(t, db, { failure });
    const response = await fetch(resetUrl(base), json(resetBody(db, { reset_promoter_signature: true, reset_location: true })));
    assert.equal(response.status, 500); assert.doesNotMatch(await response.text(), /PRIVATE/); assert.deepEqual(db.state, db.original);
    assert.ok(db.events.includes('rollback')); assert.equal(db.events.at(-1), 'release');
  }
  const db = fixture({ conflict: true }); const { base } = await serve(t, db);
  const response = await fetch(resetUrl(base), json(resetBody(db))); assert.equal(response.status, 409); assert.deepEqual(db.state, db.original);
});

test('history exposes metadata only and downloads the preserved original with its real SHA, scoped to the same contract', async t => {
  const db = fixture(); const { base } = await serve(t, db);
  const reset = await fetch(resetUrl(base), json(resetBody(db))); const { revision_uuid } = await reset.json();
  const response = await fetch(`${base}/contracts/${contractUuid}/revisions`); assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const body = await response.json(); assert.equal(body.rows.length, 1); assert.equal(body.rows[0].uuid, revision_uuid); assert.equal(body.rows[0].actor.uuid, actorUuid);
  assert.doesNotMatch(JSON.stringify(body), /signature_png|previous_signatures|previous_location|previous_pdf"|actor_user_id|contract_id/);
  const pdf = await fetch(`${base}/contracts/${contractUuid}/revisions/${revision_uuid}/pdf`);
  assert.equal(pdf.status, 200); assert.equal(pdf.headers.get('cache-control'), 'private, no-store'); assert.equal(pdf.headers.get('x-contract-document-sha256'), digest(db.original.document.pdf_file));
  assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), db.original.document.pdf_file);
  assert.equal((await fetch(`${base}/contracts/${unknownUuid}/revisions/${revision_uuid}/pdf`)).status, 404);
  assert.equal((await fetch(`${base}/contracts/${unknownUuid}/revisions`)).status, 404);
  assert.equal((await fetch(`${base}/contracts/bad/revisions`)).status, 400);
  assert.equal((await fetch(`${base}/contracts/${contractUuid}/revisions/bad/pdf`)).status, 400); unchangedBusiness(db);
});

test('fresh metadata exposes the current reset token and promoter name for SUPERADMIN', async t => {
  const db = fixture(); const { base } = await serve(t, db);
  const response = await fetch(`${base}/clients/${clientUuid}/expediente`); assert.equal(response.status, 200);
  const body = await response.json(); assert.equal(body.document_sha256, db.state.document.document_sha256); assert.equal(body.sales_promoter, 'Promotor ficticio');
});

test('missing promoter can be recaptured by ADMIN or SUPERADMIN without changing finance, attachments or holder consent', async t => {
  for (const role of ['ADMIN', 'SUPERADMIN']) {
    const db = fixture({ role, pending: true, noHolder: true, noPromoter: true }); const { base, generated } = await serve(t, db);
    const response = await fetch(`${base}/contracts/${contractUuid}/promoter-signature`, json(promoterBody(db)));
    assert.equal(response.status, 200); const body = await response.json(); assert.equal(body.has_promoter_signature, true); assert.equal(body.has_holder_signature, false);
    assert.equal(db.state.signatures.length, 1); assert.deepEqual(db.state.signatures[0].signature_png, png); assert.equal(db.state.signatures[0].signed_pdf_sha256, digest(db.state.document.pdf_file));
    assert.equal(db.state.signatures[0].accepted_terms, 0); assert.equal(db.state.signatures[0].accepted_privacy_notice, 0);
    assert.deepEqual(generated[0].promoterSignature, png); assert.equal(generated[0].holderSignature, undefined); assert.equal(db.state.revisions.length, 0); unchangedBusiness(db);
  }
});

test('promoter recapture refuses existing or frozen signatures, wrong name, stale review and unreviewed attachments', async t => {
  for (const [options, change, status, code] of [[{ pending: true, noHolder: true }, {}, 409, 'PROMOTER_ALREADY_SIGNED'], [{}, {}, 409, 'ALREADY_SIGNED'], [{ pending: true }, {}, 409, 'ALREADY_SIGNED'],
    [{ pending: true, noHolder: true, noPromoter: true }, { signer_name: 'Otro promotor' }, 400, 'SIGNER_NAME_MISMATCH'],
    [{ pending: true, noHolder: true, noPromoter: true }, { expected_document_sha256: '0'.repeat(64) }, 409, 'EXPEDIENTE_CHANGED'],
    [{ pending: true, noHolder: true, noPromoter: true, unreviewedAttachment: true }, {}, 409, 'EXPEDIENTE_CHANGED']]) {
    const db = fixture(options); const { base, generated } = await serve(t, db);
    const response = await fetch(`${base}/contracts/${contractUuid}/promoter-signature`, json({ ...promoterBody(db), ...change }));
    assert.equal(response.status, status); assert.equal((await response.json()).error.code, code); assert.equal(generated.length, 0); assert.deepEqual(db.state, db.original);
  }
});

test('promoter capture validates PNG and rolls back insert/generation/PDF failures without partial signature', async t => {
  const invalid = fixture({ pending: true, noHolder: true, noPromoter: true }); const view = await serve(t, invalid);
  const response = await fetch(`${view.base}/contracts/${contractUuid}/promoter-signature`, json({ ...promoterBody(invalid), signature_data: 'data:image/png;base64,AA==' }));
  assert.equal(response.status, 400); assert.deepEqual(invalid.state, invalid.original); assert.deepEqual(invalid.events, []);
  for (const failure of ['generate', 'signature', 'pdf', 'commit']) {
    const db = fixture({ pending: true, noHolder: true, noPromoter: true, failure }); const { base } = await serve(t, db, { failure });
    const result = await fetch(`${base}/contracts/${contractUuid}/promoter-signature`, json(promoterBody(db)));
    assert.equal(result.status, 500); assert.deepEqual(db.state, db.original); assert.ok(db.events.includes('rollback'));
  }
});

test('all-field reset followed by fresh promoter capture preserves the original audit revision and requires a new holder signature', async t => {
  const db = fixture(); const { base } = await serve(t, db);
  assert.equal((await fetch(resetUrl(base), json(resetBody(db, { reset_promoter_signature: true, reset_location: true })))).status, 200);
  const revision = clone(db.state.revisions[0]);
  assert.equal((await fetch(`${base}/contracts/${contractUuid}/promoter-signature`, json(promoterBody(db)))).status, 200);
  assert.deepEqual(db.state.revisions, [revision]); assert.equal(db.state.signatures.length, 1); assert.equal(db.state.signatures[0].signer_role, 'PROMOTOR'); assert.equal(db.state.document.status, 'pendiente_firma'); unchangedBusiness(db);
});

test('schema and migration append SUPERADMIN and define transactional revision storage without resetting business records', async () => {
  const [schema, migration] = await Promise.all([readFile(new URL('../schema_recinto.sql', import.meta.url), 'utf8'), readFile(new URL('../migrations/014_superadmin_expediente_resets.sql', import.meta.url), 'utf8')]);
  for (const sql of [schema, migration]) {
    assert.match(sql, /role ENUM\('COBRADOR','ASISTENTE','ADMIN','SUPERADMIN'\) NOT NULL/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS expediente_revisions/); assert.match(sql, /previous_pdf LONGBLOB NOT NULL/); assert.match(sql, /previous_signatures JSON NOT NULL/); assert.match(sql, /previous_location JSON NOT NULL/);
    assert.match(sql, /fk_expediente_revisions_actor FOREIGN KEY \(actor_user_id\) REFERENCES users \(id\)/); assert.match(sql, /ENGINE=InnoDB/);
  }
  assert.doesNotMatch(migration, /\b(?:DELETE|INSERT|UPDATE|DROP|TRUNCATE)\s+(?:FROM|INTO|TABLE|users|payments|contracts|receivables)/i);
});


test('after deleting promoter and holder signatures, API blocks holder signing until promoter is recaptured', async t => {
  const db = fixture(); const { base, generated } = await serve(t, db);
  assert.equal((await fetch(resetUrl(base), json(resetBody(db, { reset_promoter_signature: true })))).status, 200);
  const holderBody = () => ({ signer_name: 'Titular ficticio', signature_data: `data:image/png;base64,${png.toString('base64')}`, expected_document_sha256: db.state.document.document_sha256, accepted_terms: true, accepted_privacy_notice: true });
  const afterReset = db.state; const generationCount = generated.length;
  const blocked = await fetch(`${base}/contracts/${contractUuid}/signature`, json(holderBody()));
  assert.equal(blocked.status, 409); assert.equal((await blocked.json()).error.code, 'PROMOTER_SIGNATURE_REQUIRED');
  assert.deepEqual(db.state, afterReset); assert.equal(generated.length, generationCount);
  assert.equal((await fetch(`${base}/contracts/${contractUuid}/promoter-signature`, json(promoterBody(db)))).status, 200);
  assert.equal((await fetch(`${base}/contracts/${contractUuid}/signature`, json(holderBody()))).status, 200);
  assert.equal(db.state.document.status, 'firmado'); assert.equal(db.state.signatures.length, 2); unchangedBusiness(db);
});


test('legacy null or blank promoter name can be filled once with the new signature and is passed to PDF generation', async t => {
  for (const emptyPromoterName of [true, 'spaces']) {
    const db = fixture({ pending: true, noHolder: true, noPromoter: true, emptyPromoterName }); const { base, generated } = await serve(t, db);
    const response = await fetch(`${base}/contracts/${contractUuid}/promoter-signature`, json(promoterBody(db)));
    assert.equal(response.status, 200); assert.equal(db.state.contract.sales_promoter, 'Promotor ficticio');
    assert.equal(generated[0].contract.sales_promoter, 'Promotor ficticio'); assert.equal(db.state.signatures[0].signer_name, 'Promotor ficticio');
    for (const field of ['id', 'uuid', 'client_id', 'status', 'total_amount', 'down_payment', 'installment_count', 'payment_frequency', 'start_date', 'end_date', 'created_at', 'product_name']) assert.deepEqual(db.state.contract[field], db.original.contract[field]);
    assert.deepEqual(db.state.financial, db.original.financial); assert.deepEqual(db.state.attachments, db.original.attachments);
  }
});

test('existing promoter names cannot be changed and a failed legacy capture rolls back the new name too', async t => {
  const db = fixture({ pending: true, noHolder: true, noPromoter: true }); const { base } = await serve(t, db);
  const response = await fetch(`${base}/contracts/${contractUuid}/promoter-signature`, json({ ...promoterBody(db), signer_name: 'Otro promotor' }));
  assert.equal(response.status, 400); assert.equal((await response.json()).error.code, 'SIGNER_NAME_MISMATCH'); assert.deepEqual(db.state, db.original); assert.ok(!db.events.includes('fill-promoter-name'));
  const legacy = fixture({ pending: true, noHolder: true, noPromoter: true, emptyPromoterName: true }); const view = await serve(t, legacy, { failure: 'generate' });
  assert.equal((await fetch(`${view.base}/contracts/${contractUuid}/promoter-signature`, json(promoterBody(legacy)))).status, 500);
  assert.ok(legacy.events.includes('fill-promoter-name')); assert.deepEqual(legacy.state, legacy.original);
});
