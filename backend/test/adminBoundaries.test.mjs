import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import express from 'express';
import { PDFDocument, PDFArray, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import adminRouter from '../src/routes/admin.js';
import { contractPdfTemplateMarker } from '../src/lib/contractPdf.js';
import { createTicketsRouter } from '../src/routes/tickets.js';

const collectorUuid = '11111111-1111-4111-8111-111111111111';
const signature = 'data:image/png;base64,AA==';
const holderBody = () => ({ signer_name: 'Titular ficticio', signature_data: signature,
  accepted_terms: true, accepted_privacy_notice: true, expected_document_sha256: '0'.repeat(64) });
const clientBody = () => ({ name: 'Titular ficticio', contract_number: 'QA-FIXTURE', collector_uuid: collectorUuid,
  product_id: 1, start_date: '2026-09-01', down_payment: 5000, payment_frequency: 'monthly', installment_count: 12,
  sales_promoter: 'Promotor ficticio', promoter_signature_data: signature });

async function serve(t, db, { role = 'ADMIN', router = adminRouter, mount = '/admin' } = {}) {
  const app = express();
  app.set('db', db);
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { sub: 'fixture-actor', role }; next(); });
  app.use(mount, router);
  app.use((_error, _req, res, _next) => res.status(500).json({ error: { code: 'INTERNAL_ERROR' } }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections(); await closed;
  });
  return `http://127.0.0.1:${server.address().port}${mount}`;
}
const jsonRequest = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

function fixtureDatabase({ actor = { role: 'ADMIN', active: 1 }, signed = false, attachments = [], failure, storedPdf } = {}) {
  const events = [];
  const db = {
    events,
    async query(sql) {
      if (sql.includes('SELECT role, active FROM users')) return [[actor]];
      if (storedPdf && sql.includes('d.id AS document_id')) return [[{ document_id: 6, status: 'firmado', pdf_file: storedPdf, contract_number: 'QA-FIXTURE' }]];
      if (sql.startsWith('SELECT id FROM clients')) return [[{ id: 8 }]];
      assert.fail('Unexpected pool query; private content must not be read on a denied request');
    },
    async getConnection() {
      events.push('connection');
      return {
        async beginTransaction() { events.push('begin'); },
        async commit() { events.push('commit'); },
        async rollback() { events.push('rollback'); },
        release() { events.push('release'); },
        async query(sql) {
          if (sql.includes('SELECT id, name FROM users')) return [[{ id: 9, name: 'Cobrador ficticio' }]];
          if (sql.includes('SELECT id, name, price FROM products')) return [[{ id: 1, name: 'Zona Rosas', price: '28000.00' }]];
          if (sql.startsWith('INSERT INTO clients')) {
            events.push('insert-client');
            if (failure === 'duplicate') throw Object.assign(new Error('Fixture only'), { code: 'ER_DUP_ENTRY' });
            return [{ insertId: 8 }];
          }
          if (sql.startsWith('INSERT INTO contracts')) { events.push('insert-contract'); return [{ insertId: 7 }]; }
          if (sql.startsWith('INSERT INTO receivables')) { events.push('insert-receivable'); throw new Error('Fixture receivable failure'); }
          if (sql.startsWith('SELECT id FROM contracts')) { events.push('lock-contract'); assert.match(sql, /FOR UPDATE/); return [[{ id: 7 }]]; }
          if (sql.includes("signer_role = 'TITULAR'")) { events.push('check-holder'); return [[...(signed ? [{ id: 99 }] : [])]]; }
          if (sql.startsWith('SELECT id FROM users')) return [[{ id: 1 }]];
          if (sql.startsWith('INSERT INTO client_documents')) {
            events.push('insert-attachment');
            if (failure === 'upload') throw new Error('Fixture upload failure');
            return [{ affectedRows: 1 }];
          }
          if (sql.includes('co.id AS contract_id')) return [[{ contract_id: 7, document_client_id: 8, document_id: 6, document_status: 'pendiente_firma', reviewed_document_sha256: '0'.repeat(64), name: 'Titular ficticio',
            start_date: new Date('2026-09-01T00:00:00Z'), end_date: new Date('2027-08-31T00:00:00Z'), total_amount: 28000,
            down_payment: 5000, installment_count: 12, payment_frequency: 'monthly' }]];
          if (sql.includes("signer_role = 'PROMOTOR'")) return [[{ signature_png: Buffer.from('fixture-promoter-ink'), signed_at: new Date('2026-09-01T12:00:00Z') }]];
          if (sql.includes('FROM client_documents WHERE client_id')) return [attachments];
          assert.fail('Unexpected transaction query');
        },
      };
    },
  };
  return db;
}

let attachmentPdf;
async function uploadRequest() {
  if (!attachmentPdf) {
    const pdf = await PDFDocument.create(); pdf.addPage([612, 792]);
    attachmentPdf = Buffer.from(await pdf.save());
  }
  return { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: attachmentPdf };
}

test('inactive, changed-role and collector accounts cannot read administrative private attachments', async t => {
  for (const [actor, role, status] of [
    [{ role: 'ADMIN', active: 0 }, 'ADMIN', 401],
    [{ role: 'COBRADOR', active: 1 }, 'ADMIN', 401],
    [{ role: 'COBRADOR', active: 1 }, 'COBRADOR', 403],
  ]) {
    const db = fixtureDatabase({ actor }); const base = await serve(t, db, { role });
    for (const suffix of ['/clients/fixture/documents', '/clients/fixture/documents/ine/front', '/contracts/fixture/pdf']) {
      const response = await fetch(base + suffix);
      assert.equal(response.status, status);
    }
    assert.equal(db.events.length, 0);
  }
});

test('a signed PDF with obsolete markers is returned byte-for-byte without attachment reads or DML', async t => {
  const storedPdf = Buffer.from('%PDF-1.7\nfixture-original-signed-bytes\n% RECINTO_PRINT_TEMPLATE=1\n');
  const db = fixtureDatabase({ storedPdf }); const base = await serve(t, db);
  const response = await fetch(base + '/contracts/fixture/pdf');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-contract-signature-status'), 'firmado');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('x-contract-document-sha256'), createHash('sha256').update(storedPdf).digest('hex'));
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), storedPdf);
  assert.deepEqual(db.events, []);
});

function unsignedRefreshDatabase({ concurrentSignedPdf } = {}) {
  const events = [];
  const originalHash = '0'.repeat(64);
  return {
    events,
    async query(sql, parameters) {
      if (sql.includes('SELECT role, active FROM users')) return [[{ role: 'ADMIN', active: 1 }]];
      if (sql.includes('d.id AS document_id')) return [[{
        document_id: 6, contract_id: 7, client_id: 8, status: 'pendiente_firma',
        pdf_file: Buffer.from('%PDF-1.7\nobsolete-unsigned-fixture\n'), document_sha256: originalHash,
        contract_number: 'QA-FIXTURE', name: 'Titular ficticio', product_name: 'Zona Rosas',
        collector_name: 'Cobrador ficticio', created_at: null,
        start_date: new Date('2026-09-01T00:00:00Z'), end_date: new Date('2027-08-31T00:00:00Z'),
        total_amount: 28000, down_payment: 5000, installment_count: 12, payment_frequency: 'monthly',
        latitude: null, longitude: null,
      }]];
      if (sql.includes('FROM client_documents WHERE client_id')) return [[]];
      if (sql.includes('FROM contract_signatures')) return [[]];
      if (sql.startsWith('UPDATE contract_documents')) {
        assert.match(sql, /document_sha256 = \?.*status = 'pendiente_firma'/);
        assert.equal(parameters[3], originalHash);
        events.push('conditional-refresh');
        return [{ affectedRows: concurrentSignedPdf ? 0 : 1 }];
      }
      if (sql.startsWith('SELECT pdf_file, status FROM contract_documents')) {
        assert.ok(concurrentSignedPdf);
        events.push('read-concurrent-signed');
        return [[{ pdf_file: concurrentSignedPdf, status: 'firmado' }]];
      }
      assert.fail('Unexpected refresh fixture query');
    },
  };
}

test('an obsolete unsigned PDF refreshes with the current template and SQL DATE normalized for its fallback date', async t => {
  const db = unsignedRefreshDatabase(); const base = await serve(t, db);
  const response = await fetch(base + '/contracts/fixture/pdf');
  assert.equal(response.status, 200);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.ok(bytes.includes(Buffer.from(contractPdfTemplateMarker)));
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getPageCount(), 16);
  const content = pdf.getPage(0).node.Contents();
  const refs = content instanceof PDFArray ? content.asArray() : [content];
  const operators = refs.map(reference => {
    const stream = pdf.context.lookup(reference);
    assert.ok(stream instanceof PDFRawStream);
    return Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
  }).join('\n');
  assert.ok(operators.toLowerCase().includes(Buffer.from('01/09/2026').toString('hex')));
  assert.deepEqual(db.events, ['conditional-refresh']);
});

test('an unsigned refresh that loses a race to signing returns the accepted signed bytes', async t => {
  const signed = Buffer.from('%PDF-1.7\nconcurrently-accepted-signed-fixture\n');
  const db = unsignedRefreshDatabase({ concurrentSignedPdf: signed }); const base = await serve(t, db);
  const response = await fetch(base + '/contracts/fixture/pdf');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-contract-signature-status'), 'firmado');
  assert.equal(response.headers.get('x-contract-document-sha256'), createHash('sha256').update(signed).digest('hex'));
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), signed);
  assert.deepEqual(db.events, ['conditional-refresh', 'read-concurrent-signed']);
});

test('signed attachments cannot be replaced and the contract lock precedes the signature check', async t => {
  const db = fixtureDatabase({ signed: true }); const base = await serve(t, db);
  const response = await fetch(base + '/clients/fixture/documents/ine/front?name=fixture.pdf', await uploadRequest());
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error.code, 'EXPEDIENTE_ALREADY_SIGNED');
  assert.deepEqual(db.events, ['connection', 'begin', 'lock-contract', 'check-holder', 'rollback', 'release']);
});

test('an unsigned partial attachment upload remains allowed and commits only its own file', async t => {
  const db = fixtureDatabase(); const base = await serve(t, db);
  const response = await fetch(base + '/clients/fixture/documents/ine/front?name=fixture.pdf', await uploadRequest());
  assert.equal(response.status, 201);
  assert.equal((await response.json()).uploaded, true);
  assert.deepEqual(db.events, ['connection', 'begin', 'lock-contract', 'check-holder', 'insert-attachment', 'commit', 'release']);
});

test('a failed unsigned upload rolls back and releases its connection without committing', async t => {
  const db = fixtureDatabase({ failure: 'upload' }); const base = await serve(t, db);
  assert.equal((await fetch(base + '/clients/fixture/documents/ine/front?name=fixture.pdf', await uploadRequest())).status, 500);
  assert.ok(db.events.includes('rollback')); assert.equal(db.events.at(-1), 'release');
  assert.ok(!db.events.includes('commit'));
});

test('holder signing requires all three distinct attachment slots and rolls back incomplete sets', async t => {
  for (const attachments of [[], [{ document_type: 'ine', document_side: 'front' }],
    [{ document_type: 'ine', document_side: 'front' }, { document_type: 'ine', document_side: 'back' }],
    [{ document_type: 'ine', document_side: 'front' }, { document_type: 'ine', document_side: 'back' }, { document_type: 'ine', document_side: 'back' }]]) {
    const db = fixtureDatabase({ attachments }); const base = await serve(t, db);
    const response = await fetch(base + '/contracts/fixture/signature', jsonRequest(holderBody()));
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, 'EXPEDIENTE_DOCUMENTS_REQUIRED');
    assert.ok(db.events.includes('rollback')); assert.ok(!db.events.includes('commit'));
    assert.equal(db.events.at(-1), 'release');
  }
});

test('a second holder signature is rejected without overwriting the first', async t => {
  const db = fixtureDatabase({ signed: true }); const base = await serve(t, db);
  const response = await fetch(base + '/contracts/fixture/signature', jsonRequest(holderBody()));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error.code, 'ALREADY_SIGNED');
  assert.ok(db.events.includes('rollback')); assert.ok(!db.events.includes('commit'));
});

test('missing acceptance or privacy consent is rejected before opening a signing transaction', async t => {
  const db = fixtureDatabase(); const base = await serve(t, db);
  for (const changed of [{ accepted_terms: false }, { accepted_privacy_notice: false }]) {
    assert.equal((await fetch(base + '/contracts/fixture/signature', jsonRequest({ ...holderBody(), ...changed }))).status, 400);
  }
  assert.deepEqual(db.events, []);
});

test('duplicate registration returns conflict and rolls back without creating a second contract', async t => {
  const db = fixtureDatabase({ failure: 'duplicate' }); const base = await serve(t, db);
  const response = await fetch(base + '/clients', jsonRequest(clientBody()));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error.code, 'DUPLICATE_CONTRACT');
  assert.deepEqual(db.events, ['connection', 'begin', 'insert-client', 'rollback', 'release']);
});

test('failure after client and contract insertion rolls back the complete registration transaction', async t => {
  const db = fixtureDatabase(); const base = await serve(t, db);
  assert.equal((await fetch(base + '/clients', jsonRequest(clientBody()))).status, 500);
  assert.deepEqual(db.events, ['connection', 'begin', 'insert-client', 'insert-contract', 'insert-receivable', 'rollback', 'release']);
});

test('inactive and changed-role actors are denied both receipt formats before PDF generation', async t => {
  for (const actor of [{ id: 9, role: 'COBRADOR', active: 0 }, { id: 9, role: 'ADMIN', active: 1 }]) {
    const db = { query: async sql => {
      if (sql.startsWith('SELECT id, role, active FROM users')) return [[actor]];
      if (sql.includes('p.id AS payment_id')) return [[{ payment_id: 1, contract_id: 7, collector_id: 9 }]];
      if (sql.startsWith('SELECT * FROM payments')) return [[{ id: 1, client_id: 8, collector_id: 9 }]];
      assert.fail('No further private queries should occur');
    } };
    const rejectRender = async () => assert.fail('An unauthorized actor must not render a PDF');
    const base = await serve(t, db, { role: 'COBRADOR', mount: '/tickets', router: createTicketsRouter({ letterPdf: rejectRender, thermalPdf: rejectRender }) });
    assert.equal((await fetch(base + '/folio/A/1/letter.pdf')).status, 401);
    assert.equal((await fetch(base + '/folio/A/1/pdf')).status, 401);
  }
});
