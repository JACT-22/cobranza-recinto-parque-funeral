import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Script } from 'node:vm';
import test from 'node:test';

const require = createRequire(new URL('../package.json', import.meta.url));
const { parse } = require('@babel/parser');
const source = readFileSync(new URL('../src/pages/AdminClientes.jsx', import.meta.url), 'utf8');
const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
const component = ast.program.body.find(node => node.type === 'ExportDefaultDeclaration' && node.declaration.id?.name === 'AdminClientes').declaration;
const handlers = ['releasePdfUrl', 'fetchContractPdf', 'openContractPdf', 'downloadContractPdf'].map(name => {
  const declaration = component.body.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === name);
  return source.slice(declaration.start, declaration.end);
});
const textDeclaration = ast.program.body.find(node => node.type === 'VariableDeclaration' && node.declarations.some(item => item.id.name === 'pdfProgressText'));
const cleanupEffect = component.body.body.find(node => node.type === 'ExpressionStatement'
  && node.expression.callee?.name === 'useEffect'
  && source.slice(node.start, node.end).includes('pdfObjectUrls.current.clear')).expression.arguments[0];
const actual = new Script([source.slice(textDeclaration.start, textDeclaration.end), ...handlers,
  `const cleanup = (${source.slice(cleanupEffect.start, cleanupEffect.end)})();`,
  '({fetchContractPdf,openContractPdf,downloadContractPdf,pdfProgressText,cleanup})'].join('\n'));

function setup() {
  const requests = [], previews = [], links = [], revoked = [], timers = [];
  let blobNumber = 0;
  const context = {
    correctingExpediente: false, expedienteRefreshRequired: false,
    pdfTransfers: {}, pdfInFlight: { current: new Set() }, pdfObjectUrls: { current: new Map() }, error: '', signatureError: '',
    expedienteLocationDirty: false, savingLocation: false,
    // Pending signing/recovery must be unaffected by PDF progress updates.
    signatureData: 'existing-holder-drawing', acceptedTerms: true, acceptedPrivacyNotice: true,
    createdContract: { client_uuid: 'client-1', contract_uuid: 'contract-1', signature_status: 'pendiente_firma', documents_uploaded: true },
    openedClient: { current: 'client-1' },
    setCreatedContract(update) { context.createdContract = typeof update === 'function' ? update(context.createdContract) : update; context.openedClient.current = context.createdContract?.client_uuid; },
    setAcceptedTerms(value) { context.acceptedTerms = value; },
    setAcceptedPrivacyNotice(value) { context.acceptedPrivacyNotice = value; },
    setError(value) { context.error = value; },
    setSignatureError(value) { context.signatureError = value; },
    setPdfTransfers(update) { context.pdfTransfers = update(context.pdfTransfers); },
    errorMessage: (_error, fallback) => fallback,
    api: { get(url, options) {
      return new Promise((resolve, reject) => requests.push({ url, options, resolve, reject }));
    } },
    window: { open() {
      const preview = { document: { title: '', body: { textContent: '' } }, location: null, closed: false,
        close() { this.closed = true; } };
      previews.push(preview); return preview;
    }, setTimeout(callback, delay) { timers.push({ callback, delay }); } },
    URL: { createObjectURL: () => `blob:fixture-${++blobNumber}`, revokeObjectURL(url) { revoked.push(url); } },
    document: { createElement() {
      return { click() { links.push({ href: this.href, download: this.download, target: this.target }); } };
    } },
  };
  return { context, requests, previews, links, revoked, timers, ...actual.runInNewContext(context) };
}
const mib = value => value * 1048576;
const reviewedHash = 'a'.repeat(64);
const complete = (request, size, hash = reviewedHash) => request.resolve({ data: { size, type: 'application/pdf' },
  headers: hash === undefined ? {} : { 'x-contract-document-sha256': hash } });

test('opening reports preparing, percentage and received MB before the blob is available', async () => {
  const view = setup();
  const opening = view.openContractPdf('contract-1');
  assert.equal(view.requests.length, 1);
  assert.equal(view.context.pdfTransfers['contract-1'].busy, true);
  assert.match(view.pdfProgressText(view.context.pdfTransfers['contract-1']), /Preparando/);
  assert.match(view.previews[0].document.body.textContent, /progreso/);
  view.requests[0].options.onDownloadProgress({ loaded: mib(1), total: mib(10) });
  assert.match(view.pdfProgressText(view.context.pdfTransfers['contract-1']), /10%.*1\.0 MB de 10\.0 MB/);
  assert.equal(view.previews[0].location, null);
  complete(view.requests[0], mib(10));
  await opening;
  assert.equal(view.previews[0].location, 'blob:fixture-1');
  assert.equal(view.context.pdfTransfers['contract-1'].busy, false);
  assert.match(view.pdfProgressText(view.context.pdfTransfers['contract-1']), /PDF listo.*10\.0 MB/);
  assert.equal(view.context.signatureData, 'existing-holder-drawing');
  assert.equal(view.context.acceptedTerms, false, 'a first PDF review never inherits acceptance from an unreviewed fixture');
  assert.equal(view.context.createdContract.signature_status, 'pendiente_firma');
});

test('open and download share a synchronous guard that prevents duplicate requests for one contract', async () => {
  const view = setup();
  const opening = view.openContractPdf('contract-1');
  await view.downloadContractPdf('contract-1', 'FOLIO-1');
  await view.openContractPdf('contract-1');
  assert.equal(view.requests.length, 1);
  assert.equal(view.previews.length, 1);
  assert.equal(view.links.length, 0);
  complete(view.requests[0], mib(11.5));
  await opening;
  assert.equal(view.context.pdfInFlight.current.size, 0);
});

test('different contracts keep independent progress and completion state', async () => {
  const view = setup();
  const first = view.downloadContractPdf('contract-1', 'FOLIO-1');
  const second = view.downloadContractPdf('contract-2', 'FOLIO-2');
  assert.equal(view.requests.length, 2);
  view.requests[0].options.onDownloadProgress({ loaded: mib(2) });
  assert.match(view.pdfProgressText(view.context.pdfTransfers['contract-1']), /2\.0 MB recibidos/);
  complete(view.requests[0], mib(3));
  await first;
  assert.equal(view.context.pdfTransfers['contract-1'].busy, false);
  assert.equal(view.context.pdfTransfers['contract-2'].busy, true);
  complete(view.requests[1], mib(4));
  await second;
  assert.equal(view.links[0].download, 'contrato-FOLIO-1.pdf');
  assert.equal(view.links[1].download, 'contrato-FOLIO-2.pdf');
});

test('failed transfer closes its blank preview, announces stopped progress and permits retry without resetting signatures', async () => {
  const view = setup();
  const opening = view.openContractPdf('contract-1');
  view.requests[0].options.onDownloadProgress({ loaded: mib(2), total: mib(10) });
  view.requests[0].reject(new Error('Timeout fixture'));
  await opening;
  assert.equal(view.previews[0].closed, true);
  assert.equal(view.context.pdfTransfers['contract-1'].busy, false);
  assert.match(view.pdfProgressText(view.context.pdfTransfers['contract-1']), /No se pudo completar.*2\.0 MB/);
  assert.equal(view.context.pdfInFlight.current.size, 0);
  const retry = view.downloadContractPdf('contract-1', 'FOLIO-1');
  assert.equal(view.requests.length, 2);
  complete(view.requests[1], mib(10));
  await retry;
  assert.equal(view.context.pdfTransfers['contract-1'].error, false);
  assert.equal(view.context.signatureData, 'existing-holder-drawing');
  assert.equal(view.context.acceptedPrivacyNotice, false);
});

test('a late Axios progress event cannot reactivate a finished transfer', async () => {
  const view = setup();
  const downloading = view.downloadContractPdf('contract-1', 'FOLIO-1');
  complete(view.requests[0], mib(10));
  await downloading;
  view.requests[0].options.onDownloadProgress({ loaded: mib(5), total: mib(10) });
  assert.equal(view.context.pdfTransfers['contract-1'].busy, false);
  assert.equal(view.context.pdfTransfers['contract-1'].loaded, mib(10));
});

test('a ready native download link reuses the fetched blob when the automatic click is blocked', async () => {
  const view = setup();
  const downloading = view.downloadContractPdf('contract-1', 'FOLIO / 1');
  complete(view.requests[0], mib(11.5));
  await downloading;
  const transfer = view.context.pdfTransfers['contract-1'];
  assert.equal(transfer.downloadUrl, view.links[0].href);
  assert.equal(transfer.fileName, 'contrato-FOLIO___1.pdf');
  assert.equal(view.requests.length, 1);
  assert.equal(view.timers.length, 0, 'The ready link must not expire after 60 seconds');
  assert.equal(view.revoked.length, 0);
  const status = ast.program.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === 'PdfTransferStatus');
  const markup = source.slice(status.start, status.end);
  assert.match(markup, /<a[^>]*href=\{transfer\.downloadUrl\}[^>]*download=\{transfer\.fileName\}>Guardar PDF<\/a>/);
});

test('old blob URLs are released only on a new request for that contract or component cleanup', async () => {
  const view = setup();
  const first = view.downloadContractPdf('contract-1', 'FOLIO-1');
  complete(view.requests[0], mib(10));
  await first;
  const second = view.openContractPdf('contract-1', 'FOLIO-1');
  assert.deepEqual(view.revoked, ['blob:fixture-1']);
  assert.equal(view.context.pdfTransfers['contract-1'].downloadUrl, undefined);
  complete(view.requests[1], mib(10));
  await second;
  assert.equal(view.context.pdfTransfers['contract-1'].downloadUrl, 'blob:fixture-2');
  assert.equal(view.context.pdfTransfers['contract-1'].fileName, 'contrato-FOLIO-1.pdf');
  view.cleanup();
  assert.deepEqual(view.revoked, ['blob:fixture-1', 'blob:fixture-2']);
  assert.equal(view.context.pdfObjectUrls.current.size, 0);
});

test('the current contract becomes reviewed only after the real PDF response supplies its valid hash', async () => {
  const view = setup();
  const downloading = view.downloadContractPdf('contract-1', 'QA-1');
  assert.equal(view.context.createdContract.expected_document_sha256, undefined);
  complete(view.requests[0], mib(2), reviewedHash);
  await downloading;
  assert.equal(view.context.createdContract.expected_document_sha256, reviewedHash);
  assert.equal(view.context.signatureData, 'existing-holder-drawing');
  assert.equal(view.links[0].href, view.context.pdfTransfers['contract-1'].downloadUrl);
});

test('opening another contract cannot attach its reviewed hash to the currently open expediente', async () => {
  const view = setup();
  const current = view.downloadContractPdf('contract-1', 'QA-1');
  complete(view.requests[0], mib(2), reviewedHash); await current;
  const other = view.openContractPdf('contract-2', 'QA-2');
  complete(view.requests[1], mib(3), 'b'.repeat(64)); await other;
  assert.equal(view.context.createdContract.contract_uuid, 'contract-1');
  assert.equal(view.context.createdContract.expected_document_sha256, reviewedHash);
  assert.equal(view.context.pdfTransfers['contract-2'].busy, false);
  assert.equal(view.previews[0].location, 'blob:fixture-2');
});

test('missing or malformed PDF hash headers do not mark an unreviewed contract as reviewed', async () => {
  for (const hash of [null, '', 'short', 'g'.repeat(64)]) {
    const view = setup();
    const downloading = view.downloadContractPdf('contract-1', 'QA-1');
    complete(view.requests[0], mib(1), hash); await downloading;
    assert.equal(view.context.createdContract.expected_document_sha256, undefined);
  }
});
