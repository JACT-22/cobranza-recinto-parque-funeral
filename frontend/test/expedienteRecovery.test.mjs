import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { Script } from 'node:vm';
import { clientLocationPoint } from '../src/lib/clientLocation.mjs';

const require = createRequire(new URL('../package.json', import.meta.url));
const { parse } = require('@babel/parser');
const source = readFileSync(new URL('../src/pages/AdminClientes.jsx', import.meta.url), 'utf8');
const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
const component = ast.program.body.find(node => node.type === 'ExportDefaultDeclaration'
  && node.declaration.id?.name === 'AdminClientes').declaration;
const helpers = ['documentSlots', 'storedDocument', 'documentsComplete'].map(name => {
  const declaration = ast.program.body.find(node => node.type === 'VariableDeclaration'
    && node.declarations.some(item => item.id.name === name));
  return source.slice(declaration.start, declaration.end);
});
const names = ['refreshContractDocuments', 'uploadClientDocuments', 'retryDocumentUpload', 'resumeContract', 'saveSignature', 'releasePdfUrl', 'fetchContractPdf'];
const handlers = names.map(name => {
  const declaration = component.body.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === name);
  return source.slice(declaration.start, declaration.end);
});
// Execute the real component handlers against an in-memory API; never a database.
const derived = ['expedienteSigned', 'expedienteCanSign'].map(name => {
  const node = component.body.body.flatMap(item => item.declarations || []).find(item => item.id.name === name);
  return `Object.defineProperty(globalThis, '${name}', { get() { return (${source.slice(node.init.start, node.init.end)}); } });`;
});
const script = new Script([...helpers, ...derived, ...handlers, `({${names.join(',')}})`].join('\n'));
const client = { uuid: 'client-1', name: 'CLIENTE FICTICIO', contract_uuid: 'contract-1',
  contract_document_uuid: 'document-1', contract_number: 'QA-RECOVERY', signature_status: 'pendiente_firma', total_amount: 28000 };
const front = { uuid: 'doc-front', document_type: 'ine', document_side: 'front', file_name: 'frente.pdf' };
const back = { uuid: 'doc-back', document_type: 'ine', document_side: 'back', file_name: 'reverso.pdf' };
const proof = { uuid: 'doc-proof', document_type: 'proof_of_address', document_side: 'single', file_name: 'domicilio.pdf' };
const selectedFile = name => ({ name, type: 'application/pdf', size: 1000 });
const reviewedHash = 'a'.repeat(64);

function setup(initialDocuments) {
  let stored = [...initialDocuments];
  const requests = [];
  const context = {
    correctingExpediente: false, expedienteRefreshRequired: false,
    createdContract: null, openedClient: { current: null }, resumingClient: '', saving: false, signing: false, uploadingDocuments: false,
    savingLocation: false, expedienteLocationDirty: false, expedienteLocation: null, expedienteMapVisible: false,
    expedienteLocationError: '', clientLocation: null, mapVisible: false, locationError: '',
    pdfTransfers: {}, pdfObjectUrls: { current: new Map() }, pdfInFlight: { current: new Set() }, clientLocationPoint,
    URL: { revokeObjectURL() {} },
    signatureData: 'old-local-drawing', signatureReset: 0, signatureError: '', fileInputReset: 0,
    acceptedTerms: true, acceptedPrivacyNotice: true, clientDocuments: null,
    clientFiles: { ine_front: selectedFile('otro-frente.pdf'), ine_back: null, proof_of_address: null },
    error: '', message: '', window: { scrollTo() {} }, load: async () => {},
    errorMessage: (error, fallback) => error.response?.data?.error?.message || fallback,
    api: {
      async get(url) {
        requests.push(['GET', url]);
        if (url.endsWith('/pdf')) return { data: { size: 1000, type: 'application/pdf' },
          headers: { 'x-contract-document-sha256': reviewedHash } };
        return { data: url.endsWith('/expediente') ? { ...client } : [...stored] };
      },
      async post(url, file) {
        requests.push(['POST', url]);
        if (url.includes('/documents/')) {
          const [kind, side] = url.split('/documents/')[1].split('/');
          stored.push({ uuid: kind + side, document_type: kind, document_side: side, file_name: file.name });
        }
        return { data: {} };
      },
    },
  };
  for (const state of ['createdContract', 'clientFiles', 'signatureData', 'signatureReset', 'signatureError', 'fileInputReset',
    'acceptedTerms', 'acceptedPrivacyNotice', 'clientDocuments', 'resumingClient', 'uploadingDocuments',
    'signing', 'error', 'message', 'expedienteLocation', 'expedienteLocationDirty', 'expedienteMapVisible',
    'expedienteLocationError', 'clientLocation', 'mapVisible', 'locationError', 'pdfTransfers']) {
    context['set' + state[0].toUpperCase() + state.slice(1)] = update => {
      context[state] = typeof update === 'function' ? update(context[state]) : update;
      if (state === 'createdContract') context.openedClient.current = context.createdContract?.client_uuid;
    };
  }
  return { context, requests, handlers: script.runInNewContext(context) };
}

test('resume after a page reload restores the existing contract and its complete attachments without creating records', async () => {
  const view = setup([front, back, proof]);
  await view.handlers.resumeContract(client);
  assert.equal(view.context.createdContract.contract_uuid, 'contract-1');
  assert.equal(view.context.createdContract.client_uuid, 'client-1');
  assert.equal(view.context.createdContract.documents_uploaded, true);
  assert.equal(view.context.signatureData, '');
  assert.equal(view.context.acceptedTerms, false);
  assert.equal(view.context.acceptedPrivacyNotice, false);
  assert.equal(view.context.clientFiles.ine_front, null);
  assert.deepEqual(view.requests, [
    ['GET', '/api/v1/admin/clients/client-1/expediente'],
    ['GET', '/api/v1/admin/clients/client-1/documents'],
  ]);
});

test('an interrupted upload resumes only missing slots and keeps attachments already stored', async () => {
  const view = setup([front]);
  await view.handlers.resumeContract(client);
  assert.equal(view.context.createdContract.documents_uploaded, false);
  await view.handlers.fetchContractPdf('contract-1');
  assert.equal(view.context.createdContract.expected_document_sha256, reviewedHash);
  view.context.clientFiles.ine_back = selectedFile('nuevo-reverso.pdf');
  view.context.clientFiles.proof_of_address = selectedFile('nuevo-domicilio.pdf');
  await view.handlers.retryDocumentUpload();
  const posts = view.requests.filter(row => row[0] === 'POST');
  assert.deepEqual(posts, [
    ['POST', '/api/v1/admin/clients/client-1/documents/ine/back'],
    ['POST', '/api/v1/admin/clients/client-1/documents/proof_of_address/single'],
  ]);
  assert.equal(view.context.createdContract.documents_uploaded, true);
  assert.equal(view.context.createdContract.expected_document_sha256, undefined);
  assert.equal(view.context.createdContract.documents.find(row => row.document_side === 'front').uuid, front.uuid);
});

test('recovery does not upload anything when a missing file has not been selected', async () => {
  const view = setup([front]);
  await view.handlers.resumeContract(client);
  view.context.clientFiles.ine_back = selectedFile('reverso.pdf');
  await view.handlers.retryDocumentUpload();
  assert.equal(view.requests.filter(row => row[0] === 'POST').length, 0);
  assert.match(view.context.error, /Comprobante de domicilio/);
  assert.equal(view.context.createdContract.documents_uploaded, false);
  assert.equal(view.context.uploadingDocuments, false);
});

test('signature submission rechecks server attachments and does not post a signature if one is missing', async () => {
  const view = setup([front, back]);
  await view.handlers.resumeContract(client);
  await view.handlers.fetchContractPdf('contract-1');
  view.context.signatureData = 'unit-test-drawing';
  view.context.acceptedTerms = true;
  view.context.acceptedPrivacyNotice = true;
  await view.handlers.saveSignature({ preventDefault() {} });
  assert.equal(view.requests.filter(row => row[0] === 'POST').length, 0);
  assert.match(view.context.error, /tres documentos/);
  assert.equal(view.context.signing, false);
});

test('a completed recovered contract submits its signature only to that existing contract', async () => {
  const view = setup([front, back, proof]);
  await view.handlers.resumeContract(client);
  await view.handlers.fetchContractPdf('contract-1');
  view.context.signatureData = 'unit-test-drawing';
  view.context.acceptedTerms = true;
  view.context.acceptedPrivacyNotice = true;
  await view.handlers.saveSignature({ preventDefault() {} });
  assert.deepEqual(view.requests.filter(row => row[0] === 'POST'), [
    ['POST', '/api/v1/admin/contracts/contract-1/signature'],
  ]);
  assert.equal(view.context.createdContract.signature_status, 'firmado');
});
