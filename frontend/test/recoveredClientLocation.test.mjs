import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Script } from 'node:vm';
import test from 'node:test';
import { clientLocationPoint } from '../src/lib/clientLocation.mjs';

const require = createRequire(new URL('../package.json', import.meta.url));
const { parse } = require('@babel/parser');
const source = readFileSync(new URL('../src/pages/AdminClientes.jsx', import.meta.url), 'utf8');
const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
const component = ast.program.body.find(node => node.type === 'ExportDefaultDeclaration'
  && node.declaration.id?.name === 'AdminClientes').declaration;
const helpers = ['today', 'initial', 'documentSlots', 'storedDocument', 'documentsComplete'].map(name => {
  const node = ast.program.body.find(item => item.type === 'VariableDeclaration'
    && item.declarations.some(declaration => declaration.id.name === name));
  return source.slice(node.start, node.end);
});
const names = ['resumeContract', 'changeExpedienteLocation', 'discardExpedienteLocation', 'saveExpedienteLocation',
  'releasePdfUrl', 'fetchContractPdf', 'openContractPdf', 'downloadContractPdf', 'refreshContractDocuments',
  'saveSignature', 'startNewRecord', 'refreshCorrectedExpediente'];
const handlers = names.map(name => {
  const node = component.body.body.find(item => item.type === 'FunctionDeclaration' && item.id.name === name);
  assert.ok(node, `Actual component handler ${name} exists`);
  return source.slice(node.start, node.end);
});
// Read the actual derived expressions too: state transitions must not use a
// second implementation of signed/dirty/busy eligibility in the fixture.
const derived = ['expedienteSigned', 'expedienteBusy', 'expedientePdfBusy', 'expedienteCanSign', 'expedientePdfBlocked'].map(name => {
  const node = component.body.body.flatMap(item => item.declarations || []).find(item => item.id.name === name);
  return `Object.defineProperty(globalThis, '${name}', { get() { return (${source.slice(node.init.start, node.init.end)}); } });`;
});
const script = new Script([...helpers, ...derived, ...handlers, `({${names.join(',')}})`].join('\n'));
const plain = value => JSON.parse(JSON.stringify(value));
const savedDate = '2026-11-18T12:00:00.000Z';
const clientA = { uuid: 'client-a', name: 'CLIENTE FICTICIO A', contract_number: 'QA-A',
  contract_uuid: 'contract-a', contract_document_uuid: 'document-a', signature_status: 'pendiente_firma',
  has_holder_signature: false, latitude: '27.1300000', longitude: '-104.9100000',
  location_accuracy_m: '5.00', location_source: 'manual', location_captured_at: savedDate,
  total_amount: 28000, down_payment: 5000, installment_count: 12, payment_frequency: 'monthly' };
const clientB = { ...clientA, uuid: 'client-b', name: 'CLIENTE FICTICIO B', contract_number: 'QA-B',
  contract_uuid: 'contract-b', contract_document_uuid: 'document-b', latitude: '0', longitude: '0' };
const docs = [{ document_type: 'ine', document_side: 'front' }, { document_type: 'ine', document_side: 'back' },
  { document_type: 'proof_of_address', document_side: 'single' }];
const moved = { latitude: 27.14, longitude: -104.92, accuracy_m: null, captured_at: savedDate, source: 'manual' };
const submitEvent = { preventDefault() {} };
const reviewedHash = 'a'.repeat(64);

function setup({ records = [clientA, clientB], put, get, post } = {}) {
  let responseHash = reviewedHash;
  const metadata = new Map(records.map(row => [row.uuid, { ...row }]));
  const requests = [], revoked = [], previews = [];
  const context = {
    correctingExpediente: false, expedienteRefreshRequired: false,
    openedClient: { current: null },
    createdContract: null, clients: records.map(row => ({ ...row })),
    saving: false, signing: false, uploadingDocuments: false, resumingClient: '',
    expedienteLocation: null, expedienteLocationDirty: false, savingLocation: false,
    expedienteLocationError: '', expedienteMapVisible: false, locationSaveInFlight: { current: false },
    clientLocation: { latitude: 55, longitude: 66 }, mapVisible: true, locationError: 'old-new-client-error',
    signatureData: 'old-test-drawing', signatureReset: 0, signatureError: '', acceptedTerms: true, acceptedPrivacyNotice: true,
    promoterSignatureData: 'old-promoter-test-drawing', promoterSignatureReset: 0,
    clientFiles: { ine_front: { name: 'ficticio.pdf' }, ine_back: null, proof_of_address: null },
    fileInputReset: 0, clientDocuments: { old: true }, formStep: 3,
    form: { name: 'OLD DRAFT', collector_uuid: 'collector-fixture', product_id: '1' },
    pdfTransfers: {}, pdfInFlight: { current: new Set() }, pdfObjectUrls: { current: new Map() },
    error: '', message: '', clientLocationPoint,
    load: async () => {}, errorMessage: (reason, fallback) => reason.response?.data?.error?.message || fallback,
    URL: { revokeObjectURL(url) { revoked.push(url); }, createObjectURL: () => 'blob:fixture-new' },
    window: { scrollTo() {}, open() { const preview = { document: { body: {} }, close() { this.closed = true; } }; previews.push(preview); return preview; } },
    document: { createElement() { return { click() {} }; } },
    api: {
      async get(url, options) {
        requests.push({ method: 'GET', url });
        if (get) return get(url, options);
        if (/^\/api\/v1\/admin\/contracts\/[^/]+\/pdf$/.test(url)) return {
          data: { size: 1000, type: 'application/pdf' }, headers: { 'x-contract-document-sha256': responseHash },
        };
        const match = /^\/api\/v1\/admin\/clients\/([^/]+)\/(expediente|documents)$/.exec(url);
        assert.ok(match, 'Fixture only permits metadata and attachment reads');
        assert.ok(metadata.has(match[1]));
        return { data: match[2] === 'expediente' ? { ...metadata.get(match[1]) } : docs.map(row => ({ ...row })) };
      },
      async put(url, body, options) {
        requests.push({ method: 'PUT', url, body: plain(body), options: plain(options) });
        if (put) return put(url, body, options);
        const match = /^\/api\/v1\/admin\/clients\/([^/]+)\/location$/.exec(url);
        assert.ok(match && metadata.has(match[1]));
        const old = metadata.get(match[1]);
        const signed = old.signature_status === 'firmado' || Boolean(old.has_holder_signature);
        const data = { ...old, latitude: String(body.latitude), longitude: String(body.longitude),
          location_accuracy_m: body.accuracy_m, location_captured_at: body.captured_at, location_source: body.source,
          pdf_preserved: signed, pdf_refreshed: !signed };
        metadata.set(match[1], data);
        return { data };
      },
      async post(url, body, options) {
        requests.push({ method: 'POST', url, body: plain(body) });
        if (post) return post(url, body, options);
        assert.equal(url, '/api/v1/admin/contracts/contract-a/signature', 'No client or payment creation is permitted');
        return { data: {} };
      },
    },
  };
  for (const state of ['createdContract', 'clients', 'saving', 'signing', 'uploadingDocuments', 'resumingClient', 'correctingExpediente', 'expedienteRefreshRequired',
    'expedienteLocation', 'expedienteLocationDirty', 'savingLocation', 'expedienteLocationError', 'expedienteMapVisible',
    'clientLocation', 'mapVisible', 'locationError', 'signatureData', 'signatureReset', 'signatureError', 'acceptedTerms', 'acceptedPrivacyNotice',
    'promoterSignatureData', 'promoterSignatureReset', 'clientFiles', 'fileInputReset', 'clientDocuments', 'form', 'formStep',
    'pdfTransfers', 'error', 'message']) {
    context[`set${state[0].toUpperCase()}${state.slice(1)}`] = value => {
      context[state] = typeof value === 'function' ? value(context[state]) : value;
      if (state === 'createdContract') context.openedClient.current = context.createdContract?.client_uuid;
    };
  }
  return { context, metadata, requests, revoked, previews, setResponseHash(hash) { responseHash = hash; },
    handlers: script.runInNewContext(context) };
}
async function open(view, row = clientA) { await view.handlers.resumeContract(row); assert.ok(view.context.createdContract); }
async function review(view, contract = 'contract-a') { await view.handlers.fetchContractPdf(contract); }
function cache(view, contract = 'contract-a', url = 'blob:old-unsigned') {
  view.context.pdfObjectUrls.current.set(contract, url);
  view.context.pdfTransfers[contract] = { busy: false, downloadUrl: url, fileName: 'old.pdf' };
}

test('opening an existing expediente trusts fresh metadata and resets another draft without creating records', async () => {
  const view = setup();
  await open(view, { ...clientA, name: 'STALE NAME', latitude: null, signature_status: 'firmado' });
  assert.equal(view.context.createdContract.client_name, clientA.name);
  assert.equal(view.context.createdContract.contract_uuid, clientA.contract_uuid);
  assert.equal(view.context.createdContract.signature_status, 'pendiente_firma');
  assert.deepEqual(plain(view.context.expedienteLocation), { latitude: 27.13, longitude: -104.91,
    accuracy_m: 5, captured_at: savedDate, source: 'manual' });
  assert.equal(view.context.clientLocation, null); assert.equal(view.context.mapVisible, false);
  assert.equal(view.context.signatureData, ''); assert.equal(view.context.acceptedTerms, false);
  assert.deepEqual(view.requests.map(row => [row.method, row.url]), [
    ['GET', '/api/v1/admin/clients/client-a/expediente'], ['GET', '/api/v1/admin/clients/client-a/documents'],
  ]);
});

test('zero coordinates load as a saved pin while missing coordinates remain empty', async () => {
  const view = setup(); await open(view, clientB);
  assert.equal(view.context.expedienteLocation.latitude, 0); assert.equal(view.context.expedienteLocation.longitude, 0);
  const missing = setup({ records: [{ ...clientA, latitude: null, longitude: null }] }); await open(missing);
  assert.equal(missing.context.expedienteLocation, null); assert.equal(missing.context.expedienteLocationDirty, false);
});

test('reopening fresh metadata revokes only that contract cached PDF while preserving other downloads', async () => {
  const view = setup(); await open(view); await review(view);
  assert.equal(view.context.createdContract.expected_document_sha256, reviewedHash);
  cache(view, 'contract-a', 'blob:stale-before-reopen'); cache(view, 'contract-b', 'blob:other-contract');
  await open(view, { ...clientA, contract_uuid: 'stale-contract-reference' });
  assert.deepEqual(view.revoked, ['blob:stale-before-reopen']);
  assert.equal(view.context.pdfObjectUrls.current.has('contract-a'), false);
  assert.equal(view.context.pdfTransfers['contract-a'], undefined);
  assert.equal(view.context.pdfObjectUrls.current.get('contract-b'), 'blob:other-contract');
  assert.equal(view.context.pdfTransfers['contract-b'].downloadUrl, 'blob:other-contract');
  assert.equal(view.context.createdContract.contract_uuid, 'contract-a');
  assert.equal(view.context.createdContract.expected_document_sha256, undefined);
  assert.equal(view.requests.filter(row => row.method !== 'GET').length, 0);
});

test('a changed pending pin clears acceptance and blocks signature and PDF requests until saved or discarded', async () => {
  const view = setup(); await open(view); cache(view);
  view.context.signatureData = 'new-test-drawing'; view.context.acceptedTerms = true; view.context.acceptedPrivacyNotice = true;
  view.handlers.changeExpedienteLocation(moved);
  assert.equal(view.context.expedienteLocationDirty, true); assert.equal(view.context.expedientePdfBlocked, true);
  assert.equal(view.context.acceptedTerms, false); assert.equal(view.context.acceptedPrivacyNotice, false);
  const count = view.requests.length;
  await view.handlers.saveSignature(submitEvent);
  assert.match(view.context.error, /Guarda o descarta/);
  assert.equal(await view.handlers.fetchContractPdf('contract-a'), null);
  await view.handlers.openContractPdf('contract-a');
  assert.equal(view.previews[0].closed, true);
  assert.equal(view.requests.length, count); assert.deepEqual(view.revoked, []);
});

test('saving a pending pin updates only its existing client and invalidates only its unsigned PDF', async () => {
  const view = setup(); await open(view); await review(view); cache(view); cache(view, 'contract-b', 'blob:other');
  const finances = [view.context.createdContract.total_amount, view.context.createdContract.down_payment, view.context.createdContract.installment_count];
  view.context.signatureData = 'test-drawing-to-clear'; view.handlers.changeExpedienteLocation(moved);
  await view.handlers.saveExpedienteLocation();
  const writes = view.requests.filter(row => row.method !== 'GET');
  assert.equal(writes.length, 1); assert.equal(writes[0].method, 'PUT');
  assert.equal(writes[0].url, '/api/v1/admin/clients/client-a/location');
  assert.deepEqual(writes[0].body, moved);
  assert.equal(view.context.createdContract.client_uuid, 'client-a'); assert.equal(view.context.createdContract.contract_uuid, 'contract-a');
  assert.deepEqual([view.context.createdContract.total_amount, view.context.createdContract.down_payment, view.context.createdContract.installment_count], finances);
  assert.equal(view.context.clients[0].latitude, String(moved.latitude)); assert.equal(view.context.clients[1].latitude, '0');
  assert.equal(view.context.expedienteLocationDirty, false); assert.equal(view.context.savingLocation, false);
  assert.equal(view.context.locationSaveInFlight.current, false); assert.deepEqual(view.revoked, ['blob:old-unsigned']);
  assert.equal(view.context.pdfTransfers['contract-a'], undefined); assert.equal(view.context.pdfTransfers['contract-b'].downloadUrl, 'blob:other');
  assert.equal(view.context.signatureData, ''); assert.equal(view.context.acceptedTerms, false);
  assert.equal(view.context.createdContract.expected_document_sha256, undefined);
  assert.match(view.context.message, /PDF actualizado/);
});

test('a signed expediente can save its location while preserving its canonical PDF and rejecting another holder signature', async () => {
  const view = setup({ records: [{ ...clientA, has_holder_signature: true }] }); await open(view); await review(view); cache(view, 'contract-a', 'blob:signed');
  assert.equal(view.context.createdContract.signature_status, 'firmado'); assert.equal(view.context.expedienteCanSign, false);
  view.handlers.changeExpedienteLocation(moved); await view.handlers.saveExpedienteLocation();
  assert.equal(view.context.createdContract.signature_status, 'firmado');
  assert.equal(view.context.expedienteLocationDirty, false); assert.deepEqual(view.revoked, []);
  assert.equal(view.context.pdfObjectUrls.current.get('contract-a'), 'blob:signed');
  assert.equal(view.context.pdfTransfers['contract-a'].downloadUrl, 'blob:signed');
  assert.equal(view.context.createdContract.expected_document_sha256, reviewedHash);
  assert.match(view.context.message, /PDF firmado original se conserva/);
  const count = view.requests.length;
  view.context.signatureData = 'test-replacement'; view.context.acceptedTerms = true; view.context.acceptedPrivacyNotice = true;
  await view.handlers.saveSignature(submitEvent);
  assert.equal(view.requests.length, count); assert.match(view.context.error, /no admite una nueva firma/);
});

test('save failure retains the draft and original metadata/cache, blocks signing and can retry the same client', async () => {
  let fail = true;
  const view = setup({ put: async () => {
    if (fail) throw { response: { data: { error: { message: 'Fallo ficticio de guardado' } } } };
    return { data: { ...clientA, latitude: moved.latitude, longitude: moved.longitude, pdf_preserved: false, pdf_refreshed: true } };
  } });
  await open(view); cache(view); view.handlers.changeExpedienteLocation(moved); await view.handlers.saveExpedienteLocation();
  assert.equal(view.context.createdContract.latitude, clientA.latitude); assert.equal(view.context.expedienteLocationDirty, true);
  assert.equal(view.context.expedienteLocation.latitude, moved.latitude); assert.equal(view.context.savingLocation, false);
  assert.equal(view.context.locationSaveInFlight.current, false); assert.deepEqual(view.revoked, []);
  assert.match(view.context.expedienteLocationError, /Fallo ficticio/);
  await view.handlers.saveSignature(submitEvent);
  assert.equal(view.requests.filter(row => row.method === 'POST').length, 0);
  fail = false; await view.handlers.saveExpedienteLocation();
  assert.equal(view.context.expedienteLocationDirty, false); assert.equal(view.context.expedienteLocationError, '');
  assert.deepEqual(view.requests.filter(row => row.method === 'PUT').map(row => row.url), [
    '/api/v1/admin/clients/client-a/location', '/api/v1/admin/clients/client-a/location',
  ]);
});

test('an unconfirmed save response cannot clear the pending pin or revoke the last valid PDF', async () => {
  const view = setup({ put: async () => ({ data: { latitude: null, longitude: null } }) });
  await open(view); cache(view); view.handlers.changeExpedienteLocation(moved); await view.handlers.saveExpedienteLocation();
  assert.equal(view.context.expedienteLocationDirty, true); assert.equal(view.context.createdContract.latitude, clientA.latitude);
  assert.deepEqual(view.revoked, []); assert.match(view.context.expedienteLocationError, /No se pudo guardar/);
});

test('one save in flight prevents duplicate PUTs, switching clients, closing and signing', async () => {
  let resolve;
  const view = setup({ put: () => new Promise(done => { resolve = done; }) });
  await open(view); view.handlers.changeExpedienteLocation(moved);
  const saving = view.handlers.saveExpedienteLocation();
  await view.handlers.saveExpedienteLocation(); await view.handlers.resumeContract(clientB); view.handlers.startNewRecord();
  await view.handlers.saveSignature(submitEvent);
  assert.equal(view.requests.filter(row => row.method === 'PUT').length, 1);
  assert.equal(view.requests.filter(row => row.method === 'GET').length, 2);
  assert.equal(view.context.createdContract.client_uuid, 'client-a'); assert.equal(view.context.savingLocation, true);
  resolve({ data: { ...clientA, latitude: moved.latitude, longitude: moved.longitude, pdf_refreshed: true } });
  await saving; assert.equal(view.context.savingLocation, false);
});

test('dirty changes cannot be silently abandoned; discarding restores saved coordinates before another client opens', async () => {
  const view = setup(); await open(view); view.handlers.changeExpedienteLocation(moved);
  await view.handlers.resumeContract(clientB); view.handlers.startNewRecord();
  assert.equal(view.context.createdContract.client_uuid, 'client-a'); assert.equal(view.requests.length, 2);
  view.handlers.discardExpedienteLocation();
  assert.equal(view.context.expedienteLocation.latitude, 27.13); assert.equal(view.context.expedienteLocation.longitude, -104.91);
  assert.equal(view.context.expedienteLocationDirty, false);
  await view.handlers.resumeContract(clientB);
  assert.equal(view.context.createdContract.client_uuid, 'client-b'); assert.equal(view.context.expedienteLocation.latitude, 0);
  assert.equal(view.context.signatureData, ''); assert.equal(view.context.expedienteLocationError, '');
});

test('closing a clean expediente clears both recovered and new-client pins, files and acceptance', async () => {
  const view = setup(); await open(view);
  view.context.clientLocation = moved; view.context.mapVisible = true; view.context.locationError = 'old error';
  view.context.signatureData = 'test-drawing'; view.context.acceptedTerms = true;
  view.handlers.startNewRecord();
  for (const state of ['createdContract', 'clientLocation', 'expedienteLocation']) assert.equal(view.context[state], null);
  for (const state of ['mapVisible', 'expedienteMapVisible', 'expedienteLocationDirty', 'acceptedTerms', 'acceptedPrivacyNotice']) assert.equal(view.context[state], false);
  for (const state of ['locationError', 'expedienteLocationError', 'signatureData', 'promoterSignatureData']) assert.equal(view.context[state], '');
  assert.equal(view.context.form.collector_uuid, 'collector-fixture'); assert.equal(view.context.form.product_id, '1');
  assert.deepEqual(plain(view.context.clientFiles), { ine_front: null, ine_back: null, proof_of_address: null });
});

test('successful signing after location save uses the same contract and discards the cached unsigned download', async () => {
  const view = setup(); await open(view); view.handlers.changeExpedienteLocation(moved); await view.handlers.saveExpedienteLocation();
  await review(view);
  cache(view, 'contract-a', 'blob:reviewed-pending');
  view.context.signatureData = 'test-holder-drawing'; view.context.acceptedTerms = true; view.context.acceptedPrivacyNotice = true;
  await view.handlers.saveSignature(submitEvent);
  const posts = view.requests.filter(row => row.method === 'POST');
  assert.equal(posts.length, 1); assert.equal(posts[0].url, '/api/v1/admin/contracts/contract-a/signature');
  assert.equal(posts[0].body.signer_name, clientA.name);
  assert.equal(posts[0].body.expected_document_sha256, reviewedHash);
  assert.equal(view.context.createdContract.signature_status, 'firmado'); assert.equal(view.context.createdContract.has_holder_signature, true);
  assert.equal(view.context.pdfTransfers['contract-a'], undefined); assert.deepEqual(view.revoked, ['blob:reviewed-pending']);
});

test('a signature drawing and acceptance cannot submit without an explicit PDF review response', async () => {
  const view = setup(); await open(view);
  view.context.signatureData = 'test-holder-drawing'; view.context.acceptedTerms = true; view.context.acceptedPrivacyNotice = true;
  const count = view.requests.length;
  await view.handlers.saveSignature(submitEvent);
  assert.equal(view.requests.length, count); assert.match(view.context.error, /Abre o descarga/);
  assert.equal(view.context.createdContract.signature_status, 'pendiente_firma');
});

test('document hash conflicts discard review and cached links and require a new PDF review before retrying', async () => {
  for (const code of ['EXPEDIENTE_CHANGED', 'DOCUMENT_REVIEW_REQUIRED']) {
    let rejectFirst = true;
    const view = setup({ post: async () => {
      if (rejectFirst) { rejectFirst = false; throw { response: { status: 409, data: { error: { code, message: 'Revisa la versión actualizada.' } } } }; }
      return { data: {} };
    } });
    await open(view); await review(view); cache(view, 'contract-a', 'blob:obsolete-review');
    view.context.signatureData = 'test-holder-drawing'; view.context.acceptedTerms = true; view.context.acceptedPrivacyNotice = true;
    await view.handlers.saveSignature(submitEvent);
    assert.equal(view.context.createdContract.expected_document_sha256, undefined);
    assert.equal(view.context.acceptedTerms, false); assert.equal(view.context.acceptedPrivacyNotice, false);
    assert.equal(view.context.pdfTransfers['contract-a'], undefined); assert.deepEqual(view.revoked, ['blob:obsolete-review']);
    assert.equal(view.context.createdContract.signature_status, 'pendiente_firma');
    view.context.acceptedTerms = true; view.context.acceptedPrivacyNotice = true;
    await view.handlers.saveSignature(submitEvent);
    assert.equal(view.requests.filter(row => row.method === 'POST').length, 1);
    view.setResponseHash('b'.repeat(64)); await review(view);
    view.context.acceptedTerms = true; view.context.acceptedPrivacyNotice = true;
    await view.handlers.saveSignature(submitEvent);
    const attempts = view.requests.filter(row => row.method === 'POST');
    assert.deepEqual(attempts.map(row => row.body.expected_document_sha256), [reviewedHash, 'b'.repeat(64)]);
    assert.ok(attempts.every(row => row.url === '/api/v1/admin/contracts/contract-a/signature'));
    assert.equal(view.context.createdContract.signature_status, 'firmado');
  }
});

test('failure or mismatched metadata opening another client preserves the current expediente and its drawing', async () => {
  const view = setup(); await open(view); view.context.signatureData = 'current-test-drawing';
  view.context.api.get = async url => {
    view.requests.push({ method: 'GET', url });
    return { data: url.endsWith('/expediente') ? { ...clientA } : docs };
  };
  await view.handlers.resumeContract(clientB);
  assert.equal(view.context.createdContract.client_uuid, 'client-a'); assert.equal(view.context.signatureData, 'current-test-drawing');
  assert.equal(view.context.expedienteLocation.latitude, 27.13); assert.equal(view.context.resumingClient, '');
  assert.match(view.context.error, /No se pudo abrir/);
});

test('refresh after correction discards signatures, pin and cached review using fresh metadata for that same client', async () => {
  const view = setup(); await open(view); await review(view); cache(view);
  view.context.signatureData = 'obsolete-drawing'; view.context.acceptedTerms = true;
  view.metadata.set('client-a', { ...clientA, has_holder_signature: false, has_promoter_signature: false,
    latitude: null, longitude: null, document_sha256: 'b'.repeat(64) });
  await view.handlers.refreshCorrectedExpediente('client-a');
  assert.equal(view.context.createdContract.client_uuid, 'client-a'); assert.equal(view.context.createdContract.has_promoter_signature, false);
  assert.equal(view.context.createdContract.expected_document_sha256, undefined); assert.equal(view.context.expedienteCanSign, false);
  assert.equal(view.context.signatureData, ''); assert.equal(view.context.expedienteLocation, null);
  assert.equal(view.context.acceptedTerms, false); assert.equal(view.context.expedienteRefreshRequired, false);
  assert.equal(view.context.createdContract.documents_uploaded, true); assert.deepEqual(view.revoked, ['blob:old-unsigned']);
});

test('failed refresh after correction locks subsequent writes and PDF review until fresh metadata succeeds', async () => {
  const view = setup(); await open(view);
  const get = view.context.api.get;
  view.context.api.get = async () => { throw new Error('fixture metadata failure'); };
  await assert.rejects(view.handlers.refreshCorrectedExpediente('client-a'));
  assert.equal(view.context.expedienteRefreshRequired, true); assert.equal(view.context.correctingExpediente, false);
  const count = view.requests.length;
  await view.handlers.saveSignature(submitEvent); await view.handlers.resumeContract(clientB);
  assert.equal(await view.handlers.fetchContractPdf('contract-a'), null);
  view.handlers.changeExpedienteLocation(moved);
  assert.equal(view.context.expedienteLocationDirty, false); assert.equal(view.requests.length, count);
  view.context.api.get = get; await view.handlers.refreshCorrectedExpediente('client-a');
  assert.equal(view.context.expedienteRefreshRequired, false); assert.equal(view.context.error, '');
});

test('a late correction refresh cannot overwrite another opened client or its drawing', async () => {
  const view = setup(); await open(view);
  const pending = [];
  view.context.api.get = url => new Promise(resolve => pending.push({ url, resolve }));
  const refresh = view.handlers.refreshCorrectedExpediente('client-a');
  view.context.setCreatedContract({ ...clientB, client_uuid: 'client-b' });
  view.context.signatureData = 'client-b-test-drawing'; view.context.expedienteLocation = { latitude: 0, longitude: 0 };
  for (const request of pending) request.resolve({ data: request.url.endsWith('/expediente') ? { ...clientA } : docs });
  await refresh;
  assert.equal(view.context.createdContract.client_uuid, 'client-b'); assert.equal(view.context.signatureData, 'client-b-test-drawing');
  assert.deepEqual(plain(view.context.expedienteLocation), { latitude: 0, longitude: 0 });
});
