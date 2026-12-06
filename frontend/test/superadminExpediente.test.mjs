import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Script } from 'node:vm';
import test from 'node:test';
import { componentHarness } from './helpers/jsxHarness.mjs';
import { isAdminRole, isSuperadminRole } from '../src/lib/roles.mjs';
import { resetPayload } from '../src/lib/expedienteReset.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const source = read('../src/components/ExpedienteSuperadmin.jsx');
const promoterSource = read('../src/components/ExpedientePromoterSignature.jsx');
const contract = { client_uuid: 'client-a', contract_uuid: 'contract-a', contract_number: 'QA-EXACT-01',
  signature_status: 'firmado', has_holder_signature: true, has_promoter_signature: true,
  document_sha256: 'a'.repeat(64), sales_promoter: 'PROMOTOR FICTICIO', latitude: 27.13, longitude: -104.91 };
const plain = value => JSON.parse(JSON.stringify(value));
function nodes(tree, match) { return tree && typeof tree === 'object' ? [...(match(tree) ? [tree] : []), ...(tree.children || []).flatMap(child => nodes(child, match))] : []; }
const text = tree => tree == null ? '' : typeof tree === 'object' ? (tree.children || []).map(text).join(' ') : String(tree);
const button = (tree, value) => nodes(tree, node => node.type === 'button' && text(node) === value)[0];
const event = { preventDefault() {} };
const tick = async harness => { for (let index = 0; index < 5; index++) await Promise.resolve(); harness.render(); };

function setup({ role = 'SUPERADMIN', current = contract, post, changed, revisions = [], promoter = false } = {}) {
  const requests = [], refreshes = [], busy = [], links = [], revoked = [], timers = [];
  function Pad() {}
  const props = { role, contract: { ...current }, onBusyChange: value => busy.push(value),
    async onChanged(uuid) { refreshes.push(uuid); if (changed) return changed(uuid); } };
  const api = {
    async get(url, options) {
      requests.push({ method: 'GET', url });
      return url.endsWith('/pdf') ? { data: { type: 'application/pdf', size: 1000 } } : { data: { rows: revisions } };
    },
    async post(url, body) { requests.push({ method: 'POST', url, body: plain(body) }); return post ? post(url, body) : { data: {} }; },
  };
  // Browser APIs are supplied as imported globals by the helper's VM context.
  const imports = { '../api/client': { api, errorMessage: (reason, fallback) => reason.response?.data?.error?.message || fallback },
    '../lib/roles.mjs': { isAdminRole, isSuperadminRole }, '../lib/expedienteReset.mjs': { resetPayload }, './SignaturePad.jsx': Pad };
  const globals = { URL: { createObjectURL: () => 'blob:history-fixture', revokeObjectURL: url => revoked.push(url) },
    document: { createElement: () => ({ click() { links.push({ href: this.href, download: this.download }); } }) },
    window: { setTimeout(callback) { timers.push(callback); } } };
  const harness = componentHarness(promoter ? promoterSource : source, imports, props, undefined, globals);
  harness.render();
  return { harness, props, requests, refreshes, busy, links, revoked, timers, Pad };
}
function fill(view, { choice = 0, reason = 'Corrección ficticia autorizada', confirmation = contract.contract_number } = {}) {
  const start = button(view.harness.tree, 'Corregir firmas o ubicación') || button(view.harness.tree, 'Hacer otra corrección');
  if (start) { start.props.onClick(); view.harness.render(); }
  const checkboxes = nodes(view.harness.tree, node => node.type === 'input' && node.props.type === 'checkbox');
  checkboxes[choice].props.onChange({ target: { checked: true } }); view.harness.render();
  nodes(view.harness.tree, node => node.type === 'textarea')[0].props.onChange({ target: { value: reason } }); view.harness.render();
  nodes(view.harness.tree, node => node.type === 'input' && node.props.type !== 'checkbox')[0].props.onChange({ target: { value: confirmation } }); view.harness.render();
}
function review(view) { nodes(view.harness.tree, node => node.type === 'form')[0].props.onSubmit(event); view.harness.render(); }

test('SUPERADMIN shares the actual administrator guard, home and menu while collectors do not', () => {
  const require = createRequire(new URL('../package.json', import.meta.url)); const { parse } = require('@babel/parser');
  const main = read('../src/main.jsx'), ast = parse(main, { sourceType: 'module', plugins: ['jsx'] });
  const guard = ast.program.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === 'RequireAdmin');
  for (const role of ['ADMIN', 'SUPERADMIN', 'COBRADOR', undefined]) {
    const make = new Script(main.slice(guard.start, guard.end).replace('return <Navigate to="/" replace />', 'return "denied"') + '; RequireAdmin({children:"allowed"})');
    assert.equal(make.runInNewContext({ readSession: () => ({ user: { role } }), isAdminRole }), isAdminRole(role) ? 'allowed' : 'denied');
    for (const [file, dependencies] of [['../src/App.jsx', {}], ['../src/layouts/Shell.jsx', { '../assets/logos/logo-recinto.png': 'fixture-logo' }]]) {
      const view = componentHarness(read(file), { ...dependencies,
        'react-router-dom': { Link: 'Link', NavLink: 'NavLink', Outlet: 'Outlet', useNavigate: () => () => {} },
        './lib/session': { readSession: () => ({ user: { role } }) }, '../lib/session': { readSession: () => ({ user: { role } }), clearSession() {} },
        './lib/roles.mjs': { isAdminRole }, '../lib/roles.mjs': { isAdminRole },
      }); view.render();
      assert.equal(nodes(view.tree, node => node.props.to === '/cobranza-sucursal').length > 0, isAdminRole(role)); view.cleanup();
    }
  }
  const cobranza = read('../src/pages/Cobranza.jsx'), parsed = parse(cobranza, { sourceType: 'module', plugins: ['jsx'] });
  const component = parsed.program.body.find(node => node.type === 'ExportDefaultDeclaration').declaration;
  const declaration = component.body.body.flatMap(node => node.declarations || []).find(node => node.id.name === 'branchCollection');
  for (const role of ['ADMIN', 'SUPERADMIN', 'COBRADOR']) assert.equal(new Script(cobranza.slice(declaration.init.start, declaration.init.end)).runInNewContext({
    readSession: () => ({ user: { role } }), isAdminRole, location: { state: { source: 'sucursal' } },
  }), isAdminRole(role));
});

test('ordinary administrators and collectors see no reset controls and make no history requests', async t => {
  for (const role of ['ADMIN', 'COBRADOR', null]) {
    const view = setup({ role }); t.after(() => view.harness.cleanup()); await tick(view.harness);
    assert.equal(view.harness.tree, null); assert.deepEqual(view.requests, []);
  }
});

test('reset needs an exact contract, sufficient reason and a separate visible final confirmation', async t => {
  const view = setup(); t.after(() => view.harness.cleanup()); await tick(view.harness);
  fill(view, { reason: 'corto', confirmation: 'OTRO' }); review(view);
  assert.match(text(view.harness.tree), /entre 10 y 1000/); assert.equal(button(view.harness.tree, 'Confirmar y retirar datos seleccionados'), undefined);
  fill(view, { confirmation: 'qa-exact-01' }); review(view);
  assert.match(text(view.harness.tree), /exactamente/); assert.equal(view.requests.filter(row => row.method === 'POST').length, 0);
  fill(view); review(view);
  assert.match(text(view.harness.tree), /Confirma la corrección del contrato\s+QA-EXACT-01/);
  assert.equal(view.requests.filter(row => row.method === 'POST').length, 0);
  await button(view.harness.tree, 'Confirmar y retirar datos seleccionados').props.onClick(); view.harness.render();
  const [write] = view.requests.filter(row => row.method === 'POST');
  assert.equal(write.url, '/api/v1/admin/contracts/contract-a/reset');
  assert.equal(write.body.expected_document_sha256, contract.document_sha256);
  assert.equal(write.body.confirmation_contract_number, contract.contract_number); assert.deepEqual(view.refreshes, ['client-a']);
});

test('resetting a signed pin also retires the holder and never submits client creation or payment endpoints', async t => {
  const view = setup(); t.after(() => view.harness.cleanup());
  fill(view, { choice: 2 }); review(view);
  assert.match(text(view.harness.tree), /También se retirará la firma del titular/);
  const holder = nodes(view.harness.tree, node => node.type === 'input' && node.props.type === 'checkbox')[0];
  assert.equal(holder.props.checked, true); assert.equal(holder.props.disabled, true);
  await button(view.harness.tree, 'Confirmar y retirar datos seleccionados').props.onClick();
  const writes = view.requests.filter(row => row.method === 'POST'); assert.equal(writes.length, 1);
  assert.equal(writes[0].body.reset_holder_signature, true); assert.equal(writes[0].body.reset_location, true);
  assert.equal(writes[0].body.reset_promoter_signature, false);
});

test('double confirmation submits once and an unmounted panel cannot refresh a different client', async t => {
  let resolve;
  const view = setup({ post: () => new Promise(done => { resolve = done; }) }); t.after(() => view.harness.cleanup());
  fill(view); review(view); const submit = button(view.harness.tree, 'Confirmar y retirar datos seleccionados').props.onClick;
  const saving = submit(); await submit();
  assert.equal(view.requests.filter(row => row.method === 'POST').length, 1); assert.deepEqual(view.busy, [true]);
  view.harness.cleanup(); resolve({ data: {} }); await saving;
  assert.deepEqual(view.refreshes, []);
});

test('a stale reset conflict closes confirmation and refreshes metadata without an automatic second POST', async t => {
  const view = setup({ post: async () => { throw { response: { status: 409, data: { error: { code: 'EXPEDIENTE_CHANGED', message: 'El expediente cambió.' } } } }; } });
  t.after(() => view.harness.cleanup()); fill(view); review(view);
  await button(view.harness.tree, 'Confirmar y retirar datos seleccionados').props.onClick(); view.harness.render();
  assert.deepEqual(view.refreshes, ['client-a']); assert.equal(view.requests.filter(row => row.method === 'POST').length, 1);
  assert.match(text(view.harness.tree), /El expediente cambió/); assert.equal(button(view.harness.tree, 'Confirmar y retirar datos seleccionados'), undefined);
});

test('historical PDFs download from the selected revision without reviewing or changing the current PDF', async t => {
  const view = setup({ revisions: [{ uuid: 'revision-a', reason: 'Motivo ficticio', created_at: '2026-11-18T12:00:00Z', actor: { name: 'SUPERADMIN FICTICIO' } }] });
  t.after(() => view.harness.cleanup()); await tick(view.harness);
  await button(view.harness.tree, 'Descargar PDF anterior').props.onClick();
  assert.ok(view.requests.some(row => row.url === '/api/v1/admin/contracts/contract-a/revisions/revision-a/pdf'));
  assert.deepEqual(view.refreshes, []); assert.equal(view.requests.filter(row => row.method === 'POST').length, 0);
  assert.equal(view.props.contract.document_sha256, contract.document_sha256); assert.equal(view.links[0].href, 'blob:history-fixture');
  view.timers[0](); assert.deepEqual(view.revoked, ['blob:history-fixture']);
});

test('missing promoter can be recaptured by either administrator before the holder with exact stored name and version', async t => {
  for (const role of ['ADMIN', 'SUPERADMIN']) {
    const view = setup({ role, promoter: true, current: { ...contract, has_promoter_signature: false, has_holder_signature: false, signature_status: 'pendiente_firma' } });
    t.after(() => view.harness.cleanup());
    nodes(view.harness.tree, node => node.type === view.Pad)[0].props.onChange('test-promoter-drawing'); view.harness.render();
    await nodes(view.harness.tree, node => node.type === 'form')[0].props.onSubmit(event);
    const [write] = view.requests.filter(row => row.method === 'POST');
    assert.equal(write.url, '/api/v1/admin/contracts/contract-a/promoter-signature');
    assert.deepEqual(write.body, { signer_name: contract.sales_promoter, signature_data: 'test-promoter-drawing', expected_document_sha256: contract.document_sha256 });
    assert.deepEqual(view.refreshes, ['client-a']);
  }
});

test('promoter capture stays unavailable for a collector, an existing promoter or a holder-signed PDF', t => {
  for (const [role, current] of [['COBRADOR', { ...contract, has_promoter_signature: false, has_holder_signature: false }],
    ['ADMIN', { ...contract, signature_status: 'pendiente_firma', has_holder_signature: false }],
    ['SUPERADMIN', { ...contract, has_promoter_signature: false }]]) {
    const view = setup({ role, current, promoter: true }); t.after(() => view.harness.cleanup());
    assert.equal(view.harness.tree, null); assert.deepEqual(view.requests, []);
  }
});

test('promoter capture sends one request in flight and stale rejection refreshes the same client', async t => {
  let reject;
  const view = setup({ role: 'ADMIN', promoter: true,
    current: { ...contract, has_promoter_signature: false, has_holder_signature: false, signature_status: 'pendiente_firma' },
    post: () => new Promise((_resolve, fail) => { reject = fail; }),
  }); t.after(() => view.harness.cleanup());
  nodes(view.harness.tree, node => node.type === view.Pad)[0].props.onChange('test-drawing'); view.harness.render();
  const save = nodes(view.harness.tree, node => node.type === 'form')[0].props.onSubmit;
  const first = save(event); await save(event);
  assert.equal(view.requests.filter(row => row.method === 'POST').length, 1);
  reject({ response: { status: 409, data: { error: { code: 'EXPEDIENTE_CHANGED', message: 'Actualiza la versión.' } } } });
  await first; view.harness.render();
  assert.deepEqual(view.refreshes, ['client-a']); assert.match(text(view.harness.tree), /Tu trazo se conserva/);
  assert.equal(nodes(view.harness.tree, node => node.type === view.Pad)[0].props.value, 'test-drawing');
  assert.equal(view.requests.filter(row => row.method === 'POST').length, 1);
});

test('an unmounted promoter form cannot apply its response to a different client', async t => {
  let resolve;
  const view = setup({ role: 'SUPERADMIN', promoter: true,
    current: { ...contract, has_promoter_signature: false, has_holder_signature: false, signature_status: 'pendiente_firma' },
    post: () => new Promise(done => { resolve = done; }),
  }); t.after(() => view.harness.cleanup());
  nodes(view.harness.tree, node => node.type === view.Pad)[0].props.onChange('test-drawing'); view.harness.render();
  const saving = nodes(view.harness.tree, node => node.type === 'form')[0].props.onSubmit(event);
  view.harness.cleanup(); resolve({ data: {} }); await saving;
  assert.deepEqual(view.refreshes, []);
});

test('a missing legacy promoter name must be captured and validated before saving that signature', async t => {
  for (const sales_promoter of [null, '   ']) {
    const view = setup({ role: 'ADMIN', promoter: true, current: { ...contract, sales_promoter,
      has_promoter_signature: false, has_holder_signature: false, signature_status: 'pendiente_firma' } });
    t.after(() => view.harness.cleanup());
    assert.equal(nodes(view.harness.tree, node => node.type === 'input')[0].props.readOnly, false);
    nodes(view.harness.tree, node => node.type === view.Pad)[0].props.onChange('test-legacy-drawing'); view.harness.render();
    for (const value of ['', 'A', 'X'.repeat(141)]) {
      nodes(view.harness.tree, node => node.type === 'input')[0].props.onChange({ target: { value } }); view.harness.render();
      await nodes(view.harness.tree, node => node.type === 'form')[0].props.onSubmit(event); view.harness.render();
      assert.match(text(view.harness.tree), /entre 2 y 140/);
    }
    assert.equal(view.requests.filter(row => row.method === 'POST').length, 0);
    nodes(view.harness.tree, node => node.type === 'input')[0].props.onChange({ target: { value: '  PROMOTOR CAPTURADO FICTICIO  ' } }); view.harness.render();
    await nodes(view.harness.tree, node => node.type === 'form')[0].props.onSubmit(event);
    const [write] = view.requests.filter(row => row.method === 'POST');
    assert.equal(write.url, '/api/v1/admin/contracts/contract-a/promoter-signature');
    assert.equal(write.body.signer_name, 'PROMOTOR CAPTURADO FICTICIO');
    assert.equal(write.body.signature_data, 'test-legacy-drawing');
  }
});

test('an existing promoter name stays read-only and cannot be replaced by an input event', async t => {
  const view = setup({ role: 'SUPERADMIN', promoter: true, current: { ...contract,
    has_promoter_signature: false, has_holder_signature: false, signature_status: 'pendiente_firma' } });
  t.after(() => view.harness.cleanup());
  const input = nodes(view.harness.tree, node => node.type === 'input')[0];
  assert.equal(input.props.readOnly, true); assert.equal(input.props.value, contract.sales_promoter);
  input.props.onChange({ target: { value: 'OTRA PERSONA' } }); view.harness.render();
  nodes(view.harness.tree, node => node.type === view.Pad)[0].props.onChange('test-drawing'); view.harness.render();
  await nodes(view.harness.tree, node => node.type === 'form')[0].props.onSubmit(event);
  assert.equal(view.requests.find(row => row.method === 'POST').body.signer_name, contract.sales_promoter);
});

test('switching a legacy contract clears its entered promoter name and drawing', t => {
  const current = { ...contract, sales_promoter: null, has_promoter_signature: false,
    has_holder_signature: false, signature_status: 'pendiente_firma' };
  const view = setup({ role: 'ADMIN', promoter: true, current }); t.after(() => view.harness.cleanup());
  nodes(view.harness.tree, node => node.type === 'input')[0].props.onChange({ target: { value: 'CLIENT A PROMOTER' } });
  nodes(view.harness.tree, node => node.type === view.Pad)[0].props.onChange('client-a-drawing'); view.harness.render();
  view.harness.render({ ...view.props, contract: { ...current, client_uuid: 'client-b', contract_uuid: 'contract-b' } });
  assert.equal(nodes(view.harness.tree, node => node.type === 'input')[0].props.value, '');
  assert.equal(nodes(view.harness.tree, node => node.type === view.Pad)[0].props.value, '');
  assert.equal(view.requests.filter(row => row.method === 'POST').length, 0);
});

test('a completed correction leaves a clear success state and requires an explicit action to open another reset', async t => {
  const view = setup(); t.after(() => view.harness.cleanup()); await tick(view.harness);
  assert.equal(nodes(view.harness.tree, node => node.type === 'form').length, 0);
  assert.ok(button(view.harness.tree, 'Corregir firmas o ubicación'));
  fill(view); review(view);
  await button(view.harness.tree, 'Confirmar y retirar datos seleccionados').props.onClick(); view.harness.render();
  assert.match(text(view.harness.tree), /Corrección guardada/);
  assert.equal(nodes(view.harness.tree, node => node.type === 'form').length, 0);
  assert.equal(button(view.harness.tree, 'Confirmar y retirar datos seleccionados'), undefined);
  assert.ok(button(view.harness.tree, 'Hacer otra corrección'));
  assert.equal(view.requests.filter(row => row.method === 'POST').length, 1);
  button(view.harness.tree, 'Hacer otra corrección').props.onClick(); view.harness.render();
  assert.equal(nodes(view.harness.tree, node => node.type === 'form').length, 1);
  assert.equal(nodes(view.harness.tree, node => node.type === 'textarea')[0].props.value, '');
  assert.equal(nodes(view.harness.tree, node => node.type === 'input' && node.props.type !== 'checkbox')[0].props.value, '');
  assert.ok(nodes(view.harness.tree, node => node.type === 'input' && node.props.type === 'checkbox').every(node => !node.props.checked));
  assert.equal(view.requests.filter(row => row.method === 'POST').length, 1, 'opening another correction does not submit it');
});
