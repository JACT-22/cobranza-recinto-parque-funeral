import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Script } from 'node:vm';
import test from 'node:test';
import { isDefinitivePaymentRejection } from '../src/lib/paymentRejection.mjs';
import { parseAmount } from '../src/lib/money.js';

const rejection = (status, code) => ({ response: { status, data: { error: { code, message: 'Rechazo de prueba' } } } });
const terminal = [
  [400, 'VALIDATION_ERROR'], [400, 'RECEIVABLE_REQUIRED'], [400, 'AMOUNT_EXCEEDS_RECEIVABLE'],
  [404, 'RECEIVABLE_NOT_FOUND'], [404, 'CLIENT_NOT_FOUND'],
  [409, 'CONTRACT_NOT_ACTIVE'], [409, 'NO_PENDING_RECEIVABLES'],
];
const uncertain = [
  rejection(401, 'UNAUTHORIZED'), rejection(403, 'FORBIDDEN'),
  rejection(409, 'IDEMPOTENCY_CONFLICT'), rejection(409, 'UNKNOWN_CONFLICT'),
  rejection(400, 'UNKNOWN_ERROR'), rejection(404, 'NOT_FOUND'),
  rejection(500, 'INTERNAL_ERROR'), rejection(503, 'VALIDATION_ERROR'),
  { code: 'ECONNABORTED' }, new Error('Network error'),
];

test('only known rollback or pre-insertion rejections are definitive', () => {
  terminal.forEach(([status, code]) => assert.equal(isDefinitivePaymentRejection(rejection(status, code)), true));
  assert.equal(isDefinitivePaymentRejection({ response: { status: 404, data: { error: 'Client not found' } } }), true);
  uncertain.forEach(error => assert.equal(isDefinitivePaymentRejection(error), false));
  assert.equal(isDefinitivePaymentRejection(null), false);
});

const require = createRequire(new URL('../package.json', import.meta.url));
const { parse } = require('@babel/parser');
const source = readFileSync(new URL('../src/pages/Cobranza.jsx', import.meta.url), 'utf8');
const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
const component = ast.program.body.find(node => node.type === 'ExportDefaultDeclaration' && node.declaration.id?.name === 'Cobranza').declaration;
const handler = component.body.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === 'save');
const actualSave = new Script(`(${source.slice(handler.start, handler.end)})`, { filename: 'Cobranza.jsx:save' });

function setup({ error, result = { ticket_folio: 'A-12' }, recovering = false } = {}) {
  const reference = { amount: '500', receivable_id: 12, notes: '', idempotencyKey: 'original-reference' };
  const storage = new Map(recovering ? [['payment-key', JSON.stringify(reference)]] : []);
  const requests = [], navigation = [];
  const context = {
    busy: { current: false }, operationKey: 'payment-key', clientId: 'client-1',
    amount: '500', notes: '', selectedReceivable: { id: 12 },
    pending: recovering ? reference : null, confirming: true, sending: false, error: '', paymentRejected: false,
    parseAmount, isDefinitivePaymentRejection,
    crypto: { randomUUID: () => 'new-reference' },
    localStorage: { setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    async createPayment(operation) { requests.push(operation); if (error) throw error; return result; },
    errorMessage: (value, fallback) => value.response?.data?.error?.message || fallback,
    navigate: (...args) => navigation.push(args),
  };
  for (const state of ['pending', 'confirming', 'sending', 'error', 'paymentRejected']) {
    context['set' + state[0].toUpperCase() + state.slice(1)] = value => { context[state] = value; };
  }
  return { context, storage, requests, navigation, save: actualSave.runInNewContext(context) };
}

test('actual save unlocks editing and removes persisted operation on terminal rejection', async () => {
  for (const [status, code] of terminal) {
    const view = setup({ error: rejection(status, code) });
    await view.save();
    assert.equal(view.context.pending, null);
    assert.equal(view.storage.has('payment-key'), false);
    assert.equal(view.context.confirming, false);
    assert.equal(view.context.paymentRejected, true);
    assert.equal(view.context.sending, false);
    assert.equal(view.context.busy.current, false);
    assert.match(view.context.error, /No se registró este abono/);
    assert.doesNotMatch(view.context.error, /queda guardada/);
    assert.equal(view.navigation.length, 0);
  }
});

test('actual save retains the original reference on every uncertain outcome', async () => {
  for (const error of uncertain) {
    const view = setup({ error, recovering: true });
    await view.save();
    assert.equal(view.context.pending.idempotencyKey, 'original-reference');
    assert.equal(JSON.parse(view.storage.get('payment-key')).idempotencyKey, 'original-reference');
    assert.equal(view.requests[0].idempotencyKey, 'original-reference');
    assert.equal(view.context.paymentRejected, false);
    assert.match(view.context.error, /queda guardada/);
    assert.equal(view.context.sending, false);
    assert.equal(view.navigation.length, 0);
  }
});

test('a successful response without a usable folio still preserves recovery instead of losing the operation', async () => {
  const view = setup({ result: { payment_uuid: 'saved-payment', ticket_folio: null } });
  await view.save();
  assert.equal(view.context.pending.idempotencyKey, 'new-reference');
  assert.equal(JSON.parse(view.storage.get('payment-key')).idempotencyKey, 'new-reference');
  assert.equal(view.context.paymentRejected, false);
  assert.equal(view.navigation.length, 0);
});

test('a confirmed valid folio clears recovery and opens the receipt', async () => {
  const view = setup({ recovering: true });
  await view.save();
  assert.equal(view.context.pending, null);
  assert.equal(view.storage.has('payment-key'), false);
  assert.equal(view.navigation[0][0], '/ticket/A/12');
});
