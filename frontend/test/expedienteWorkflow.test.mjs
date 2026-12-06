import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { componentHarness } from './helpers/jsxHarness.mjs';
import { clientLocationPath, clientLocationPoint } from '../src/lib/clientLocation.mjs';
import { isAdminRole, isSuperadminRole } from '../src/lib/roles.mjs';
import { resetPayload } from '../src/lib/expedienteReset.mjs';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const adminSource = read('../src/pages/AdminClientes.jsx');
const promoterSource = read('../src/components/ExpedientePromoterSignature.jsx');
const resetSource = read('../src/components/ExpedienteSuperadmin.jsx');
const plain = value => JSON.parse(JSON.stringify(value));
const event = { preventDefault() {} };
const hashes = Object.fromEntries(['initial', 'pin', 'pdf', 'promoter', 'signed', 'reset', 'conflict'].map((name, index) => [name, String(index + 1).repeat(64)]));
const docs = [{ uuid: 'front', document_type: 'ine', document_side: 'front' },
  { uuid: 'back', document_type: 'ine', document_side: 'back' },
  { uuid: 'address', document_type: 'proof_of_address', document_side: 'single' }];
function nodes(tree, predicate) {
  return tree && typeof tree === 'object' ? [...(predicate(tree) ? [tree] : []), ...(tree.children || []).flatMap(child => nodes(child, predicate))] : [];
}
const text = node => node == null ? '' : typeof node === 'object' ? (node.children || []).map(text).join(' ') : String(node);
const namedButton = (tree, label) => nodes(tree, node => node.type === 'button' && text(node) === label)[0];
const forms = tree => nodes(tree, node => node.type === 'form');
async function settle(view) { for (let n = 0; n < 8; n++) await Promise.resolve(); view.render(); }

function setup({ promoterMissing = true, holderConflict = false } = {}) {
  const requests = [], onScreen = [], writes = [];
  let nextPdfHash = null, rejectHolder = holderConflict;
  let record = { uuid: 'client-a', client_uuid: 'client-a', name: 'TITULAR FICTICIO', client_name: 'TITULAR FICTICIO',
    contract_uuid: 'contract-a', contract_document_uuid: 'document-a', contract_number: 'QA-FLOW',
    signature_status: 'pendiente_firma', has_holder_signature: false, has_promoter_signature: !promoterMissing,
    sales_promoter: 'PROMOTOR FICTICIO', document_sha256: hashes.initial, latitude: 27.13, longitude: -104.91,
    location_captured_at: '2026-11-19T16:00:00.000Z', location_source: 'manual',
    total_amount: 28000, down_payment: 5000, installment_count: 12, payment_frequency: 'monthly',
    start_date: '2026-11-01', end_date: '2027-10-31', product_name: 'Zona Rosas', collector_uuid: 'collector-a', collector_name: 'COBRADOR FICTICIO' };
  const api = {
    async get(url) {
      requests.push(['GET', url]);
      if (url === '/api/v1/admin/clients') return { data: [{ ...record }] };
      if (url === '/api/v1/admin/products') return { data: [{ id: 1, name: 'Zona Rosas', price: 28000 }] };
      if (url === '/api/v1/admin/collectors') return { data: [{ uuid: 'collector-a', name: 'COBRADOR FICTICIO' }] };
      if (url === '/api/v1/admin/clients/client-a/expediente') return { data: { ...record } };
      if (url === '/api/v1/admin/clients/client-a/documents') return { data: docs.map(row => ({ ...row })) };
      if (url === '/api/v1/admin/contracts/contract-a/revisions') return { data: { rows: [] } };
      if (url === '/api/v1/admin/contracts/contract-a/pdf') {
        if (nextPdfHash) { record.document_sha256 = nextPdfHash; nextPdfHash = null; }
        return { data: { size: 1000, type: 'application/pdf' }, headers: {
          'x-contract-document-sha256': record.document_sha256, 'x-contract-signature-status': record.signature_status } };
      }
      throw new Error(`Unexpected read ${url}`);
    },
    async put(url, body) {
      requests.push(['PUT', url]); writes.push({ method: 'PUT', url, body: plain(body) });
      assert.equal(url, '/api/v1/admin/clients/client-a/location');
      record = { ...record, latitude: body.latitude, longitude: body.longitude, document_sha256: hashes.pin };
      return { data: { ...record, pdf_refreshed: true, pdf_preserved: false } };
    },
    async post(url, body) {
      requests.push(['POST', url]); writes.push({ method: 'POST', url, body: plain(body) });
      if (url === '/api/v1/admin/contracts/contract-a/signature' && rejectHolder) {
        rejectHolder = false; record.document_sha256 = hashes.conflict;
        throw { response: { status: 409, data: { error: { code: 'EXPEDIENTE_CHANGED', message: 'El expediente cambió. Revisa el PDF actualizado.' } } } };
      }
      assert.equal(body.expected_document_sha256, record.document_sha256, 'the real handler submits the current server document version');
      if (url === '/api/v1/admin/contracts/contract-a/promoter-signature') {
        record = { ...record, has_promoter_signature: true, document_sha256: hashes.promoter };
      } else if (url === '/api/v1/admin/contracts/contract-a/signature') {
        assert.equal(body.accepted_terms, true); assert.equal(body.accepted_privacy_notice, true);
        record = { ...record, signature_status: 'firmado', has_holder_signature: true, document_sha256: hashes.signed };
      } else if (url === '/api/v1/admin/contracts/contract-a/reset') {
        record = { ...record, signature_status: 'pendiente_firma', has_holder_signature: false, document_sha256: hashes.reset };
      } else throw new Error(`Client creation and payment endpoints are forbidden: ${url}`);
      return { data: { signature_status: record.signature_status, document_sha256: record.document_sha256 } };
    },
  };
  function Pad() {} function Map() {} function Superadmin() {} function Promoter() {}
  const errorMessage = (reason, fallback) => reason.response?.data?.error?.message || fallback;
  const globals = { URL: { createObjectURL: () => 'blob:fixture-preview', revokeObjectURL() {} },
    window: { scrollTo() {}, open() { return { document: { body: {} }, close() {} }; }, setTimeout() {} },
    document: { createElement() { return { click() {} }; }, getElementById(id) { return { scrollIntoView() { onScreen.push(id); } }; } } };
  const apiImports = { '../api/client': { api, errorMessage }, '../lib/roles.mjs': { isAdminRole, isSuperadminRole },
    '../lib/expedienteReset.mjs': { resetPayload }, './SignaturePad.jsx': Pad };
  const imports = { ...apiImports, '../lib/money': { money: value => `$${Number(value || 0).toFixed(2)}` },
    '../components/EditableClientMap.jsx': Map, '../components/SignaturePad.jsx': Pad,
    '../lib/clientLocation.mjs': { clientLocationPath, clientLocationPoint },
    '../lib/session': { readSession: () => ({ user: { role: 'ADMIN' } }) },
    '../components/ExpedienteSuperadmin.jsx': Superadmin, '../components/ExpedientePromoterSignature.jsx': Promoter };
  const page = componentHarness(adminSource, imports, {}, undefined, globals); page.render();
  return { page, api, apiImports, globals, Pad, Map, Superadmin, Promoter, requests, writes,
    nextPdf(hash) { nextPdfHash = hash; }, get record() { return record; },
    child(source, props) { const view = componentHarness(source, apiImports, props, undefined, globals); view.render(); return view; } };
}
function holderPad(view) { return nodes(view.page.tree, node => node.type === view.Pad && node.props.title === 'Firma digital del titular')[0]; }
function holderForm(view) { return forms(view.page.tree).find(node => nodes(node, item => item.type === view.Pad).length || namedButton(node, 'Guardar firmas del expediente')); }
function contract(view) { return nodes(view.page.tree, node => node.type === view.Superadmin)[0].props.contract; }
async function open(view) {
  await settle(view.page);
  await namedButton(view.page.tree, 'Abrir expediente').props.onClick(); view.page.render();
}
async function prepare(view) {
  await namedButton(view.page.tree, 'Preparar PDF para firmar').props.onClick(); view.page.render();
}
function accept(view) {
  for (const input of nodes(holderForm(view), node => node.type === 'input' && node.props.type === 'checkbox')) input.props.onChange({ target: { checked: true } });
  view.page.render();
}

test('saving a reset pin and reviewing a regenerated PDF passes the new version through promoter, holder and the next reset', async t => {
  const view = setup(); t.after(() => view.page.cleanup()); await open(view);
  await namedButton(view.page.tree, 'Ver o ajustar ubicación').props.onClick(); view.page.render();
  nodes(view.page.tree, node => node.type === view.Map)[0].props.onLocationChange({ latitude: 27.14, longitude: -104.92, accuracy_m: null, captured_at: '2026-11-19T16:01:00.000Z', source: 'manual' }); view.page.render();
  assert.equal(holderPad(view), undefined, 'a pending pin does not invite the user to draw a signature that saving it would discard');
  await namedButton(view.page.tree, 'Guardar ubicación').props.onClick(); view.page.render();
  assert.equal(contract(view).document_sha256, hashes.pin); assert.equal(contract(view).expected_document_sha256, undefined);
  assert.equal(view.writes.filter(row => row.method === 'POST').length, 0, 'saving a pin never submits a signature or acceptance');
  view.nextPdf(hashes.pdf);
  await namedButton(view.page.tree, 'Abrir expediente PDF').props.onClick(); view.page.render();
  assert.equal(contract(view).document_sha256, hashes.pdf, 'a cache/template refresh also updates the optimistic version used by promoter and reset');
  const promoterProps = nodes(view.page.tree, node => node.type === view.Promoter)[0].props;
  const promoter = view.child(promoterSource, promoterProps); t.after(() => promoter.cleanup());
  nodes(promoter.tree, node => node.type === view.Pad)[0].props.onChange('FICTITIOUS-PROMOTER-INK'); promoter.render();
  await forms(promoter.tree)[0].props.onSubmit(event); view.page.render();
  const promoterWrite = view.writes.find(row => row.url.endsWith('/promoter-signature'));
  assert.equal(promoterWrite.body.expected_document_sha256, hashes.pdf);
  assert.equal(contract(view).document_sha256, hashes.promoter); assert.equal(contract(view).expected_document_sha256, undefined);
  assert.equal(holderPad(view), undefined, 'holder capture waits for review of the PDF containing the saved promoter');
  assert.equal(view.writes.filter(row => row.url.endsWith('/signature')).length, 0);
  await prepare(view);
  assert.equal(holderPad(view).props.value, '');
  assert.ok(nodes(holderForm(view), node => node.type === 'input' && node.props.type === 'checkbox').every(node => !node.props.checked));
  holderPad(view).props.onChange('FICTITIOUS-HOLDER-INK'); view.page.render(); accept(view);
  await holderForm(view).props.onSubmit(event); view.page.render();
  assert.equal(contract(view).signature_status, 'firmado'); assert.equal(contract(view).document_sha256, hashes.signed);
  assert.equal(contract(view).expected_document_sha256, undefined);
  const reset = view.child(resetSource, { ...nodes(view.page.tree, node => node.type === view.Superadmin)[0].props, role: 'SUPERADMIN' }); t.after(() => reset.cleanup());
  namedButton(reset.tree, 'Corregir firmas o ubicación').props.onClick(); reset.render();
  nodes(reset.tree, node => node.type === 'input' && node.props.type === 'checkbox')[0].props.onChange({ target: { checked: true } }); reset.render();
  nodes(reset.tree, node => node.type === 'textarea')[0].props.onChange({ target: { value: 'Nueva corrección ficticia autorizada' } }); reset.render();
  nodes(reset.tree, node => node.type === 'input' && node.props.type !== 'checkbox')[0].props.onChange({ target: { value: 'QA-FLOW' } }); reset.render();
  forms(reset.tree)[0].props.onSubmit(event); reset.render();
  await namedButton(reset.tree, 'Confirmar y retirar datos seleccionados').props.onClick(); view.page.render(); reset.render();
  const resetWrite = view.writes.find(row => row.url.endsWith('/reset'));
  assert.equal(resetWrite.body.expected_document_sha256, hashes.signed, 'the first reset after signing succeeds with the canonical signed PDF version');
  assert.equal(forms(reset.tree).length, 0); assert.match(text(reset.tree), /Corrección guardada/);
  assert.ok(namedButton(reset.tree, 'Hacer otra corrección'));
  assert.ok(view.writes.every(row => !/\/payments|\/clients$|\/contracts$/.test(row.url)));
  assert.equal(view.record.total_amount, 28000); assert.equal(view.record.installment_count, 12);
});

test('a holder version conflict preserves the drawing, displays an inline reason and requires fresh review and both manual acceptances', async t => {
  const view = setup({ promoterMissing: false, holderConflict: true }); t.after(() => view.page.cleanup()); await open(view);
  assert.equal(holderPad(view), undefined); assert.match(text(view.page.tree), /PDF/);
  await prepare(view);
  holderPad(view).props.onChange('RETAIN-THIS-FICTITIOUS-INK'); view.page.render(); accept(view);
  await holderForm(view).props.onSubmit(event); view.page.render();
  assert.equal(contract(view).document_sha256, hashes.conflict); assert.equal(contract(view).expected_document_sha256, undefined);
  const alerts = nodes(holderForm(view), node => node.props.role === 'alert');
  assert.ok(alerts.some(node => /expediente cambió/.test(text(node))), 'the save error remains beside the actual holder form');
  assert.equal(view.writes.filter(row => row.method === 'POST').length, 1, 'refresh never retries a signature automatically');
  await prepare(view);
  assert.equal(holderPad(view).props.value, 'RETAIN-THIS-FICTITIOUS-INK');
  const checkboxes = nodes(holderForm(view), node => node.type === 'input' && node.props.type === 'checkbox');
  assert.ok(checkboxes.every(node => node.props.checked === false));
  assert.equal(namedButton(holderForm(view), 'Guardar firmas del expediente').props.disabled, true);
  await holderForm(view).props.onSubmit(event); view.page.render();
  assert.equal(view.writes.filter(row => row.method === 'POST').length, 1, 'freshly reviewing does not imply legal acceptance');
  accept(view); await holderForm(view).props.onSubmit(event); view.page.render();
  assert.equal(view.writes.filter(row => row.method === 'POST').length, 2);
  assert.equal(contract(view).signature_status, 'firmado');
});

test('reopening a changed PDF keeps the drawing but requires both acceptances again; reopening the same version keeps them', async t => {
  const view = setup({ promoterMissing: false }); t.after(() => view.page.cleanup()); await open(view);
  await prepare(view);
  holderPad(view).props.onChange('HOLDER-INK-TO-PRESERVE'); view.page.render(); accept(view);
  const submit = () => namedButton(holderForm(view), 'Guardar firmas del expediente');
  assert.equal(submit().props.disabled, false);
  await namedButton(view.page.tree, 'Abrir expediente PDF').props.onClick(); view.page.render();
  assert.equal(submit().props.disabled, false, 'reviewing identical bytes does not discard the existing explicit acceptances');
  assert.ok(nodes(holderForm(view), node => node.type === 'input' && node.props.type === 'checkbox').every(node => node.props.checked));

  view.nextPdf(hashes.conflict);
  await namedButton(view.page.tree, 'Abrir expediente PDF').props.onClick(); view.page.render();
  assert.equal(contract(view).document_sha256, hashes.conflict);
  assert.equal(contract(view).expected_document_sha256, hashes.conflict);
  assert.equal(holderPad(view).props.value, 'HOLDER-INK-TO-PRESERVE');
  const checkboxes = nodes(holderForm(view), node => node.type === 'input' && node.props.type === 'checkbox');
  assert.ok(checkboxes.every(node => node.props.checked === false), 'a new PDF never inherits legal acceptances from the previous document');
  assert.equal(submit().props.disabled, true);
  await holderForm(view).props.onSubmit(event); view.page.render();
  assert.equal(view.writes.filter(row => row.method === 'POST').length, 0, 'the retained drawing never triggers a signature by itself');
  accept(view); await holderForm(view).props.onSubmit(event); view.page.render();
  assert.equal(view.writes.filter(row => row.url.endsWith('/signature')).length, 1);
  assert.equal(contract(view).signature_status, 'firmado');
});
