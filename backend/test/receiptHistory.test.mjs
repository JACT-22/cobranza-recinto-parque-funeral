import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { PDFDocument } from 'pdf-lib';
import { loadReceiptFinancialSnapshot, paymentApplicationLabel } from '../src/lib/receiptFinancialSnapshot.js';
import { createTicketsRouter } from '../src/routes/tickets.js';
import { createLetterReceiptPdf } from '../src/lib/letterReceiptPdf.js';
import { createCollectorTicketPdf } from '../src/lib/collectorTicketPdf.js';

const contract = { id: 7, total_amount: '28000.00', down_payment: '5000.00', installment_count: 12, payment_frequency: 'monthly', product_name: 'Zona Rosas' };
const client = { id: 8, name: 'Cliente ficticio', contract_number: 'HIST-001', current_balance: '0.00' };
const collector = { id: 9, name: 'Cobrador 02' };
const receivables = [
  { id: 100, contract_id: 7, installment_number: 0, due_date: '2026-11-01', total: '5000.00' },
  ...Array.from({ length: 12 }, (_, index) => {
    const due = new Date(Date.UTC(2026, 11 + index, 0));
    return { id: 101 + index, contract_id: 7, installment_number: index + 1,
      due_date: due.toISOString().slice(0, 10), total: index === 11 ? '1916.74' : '1916.66' };
  }),
];
const applications = [
  { payment_id: 10, receivable_id: 100, amount_applied: 5000 },
  { payment_id: 11, receivable_id: 101, amount_applied: 500 },
  { payment_id: 12, receivable_id: 101, amount_applied: 1416.66 },
  ...Array.from({ length: 11 }, (_, index) => ({ payment_id: 13 + index, receivable_id: 102 + index, amount_applied: index === 10 ? 1916.74 : 1916.66 })),
];

test('application label distinguishes installment0 down payment, cash and ordinary installments', () => {
  assert.equal(paymentApplicationLabel(0, 'monthly'), 'Enganche');
  assert.equal(paymentApplicationLabel('0', 'biweekly'), 'Enganche');
  assert.equal(paymentApplicationLabel(0, 'cash'), 'Pago de contado');
  assert.equal(paymentApplicationLabel(1, 'monthly'), 'Cuota #1');
  assert.equal(paymentApplicationLabel(null, 'monthly'), 'Abono al contrato');
});

function fakeDatabase({ items = applications, actor = { id: 9, role: 'COBRADOR', active: 1 } } = {}) {
  return {
    async query(sql, parameters) {
      if (sql.includes('AS paid_at_payment')) {
        assert.match(sql, /item\.payment_id <= \?/);
        assert.match(sql, /WHERE r\.contract_id = \?/);
        assert.doesNotMatch(sql, /r\.paid_amount|r\.status\s*(?:=|IN)\s*\(?['"]pagado/);
        const [paymentId, contractId] = parameters;
        return [receivables.filter(row => row.contract_id === contractId).map(row => ({
          ...row,
          // All current accounts are paid, deliberately unlike historical state.
          paid_amount: row.total, status: 'pagado',
          paid_at_payment: items.filter(item => item.receivable_id === row.id && item.payment_id <= paymentId)
            .reduce((total, item) => total + item.amount_applied, 0).toFixed(2),
        }))];
      }
      if (sql.startsWith('SELECT id, role, active FROM users')) return [[actor]];
      if (sql.startsWith('SELECT collector_id FROM payments')) return [[{ collector_id: collector.id }]];
      if (sql.includes('p.id AS payment_id')) {
        const paymentId = Number(parameters[1]);
        const item = items.find(row => row.payment_id === paymentId);
        return [[{
          ...contract, ...client, contract_id: contract.id, client_id: client.id,
          client_name: client.name, assigned_collector_name: collector.name,
          payment_id: paymentId, payment_amount: item.amount_applied, amount_applied: item.amount_applied,
          collector_id: collector.id, ticket_series: 'A', ticket_number: paymentId,
          server_ts: '2026-11-30T18:00:00Z', origin: 'APP',
        }]];
      }
      if (sql.startsWith('SELECT * FROM payments')) {
        const paymentId = Number(parameters[1]);
        const item = items.find(row => row.payment_id === paymentId);
        return [[{ id: paymentId, amount: item.amount_applied, collector_id: collector.id,
          client_id: client.id, ticket_series: 'A', ticket_number: paymentId, server_ts: '2026-11-30T18:00:00Z' }]];
      }
      if (sql.startsWith('SELECT * FROM clients')) return [[client]];
      if (sql.startsWith('SELECT * FROM users')) return [[collector]];
      if (sql.includes('SELECT r.installment_number')) {
        const item = items.find(row => row.payment_id === parameters[0]);
        return [[{ installment_number: receivables.find(row => row.id === item.receivable_id).installment_number }]];
      }
      if (sql.includes('SELECT co.id, co.total_amount')) return [[contract]];
      if (sql.includes('FROM tickets_config')) return [[{ header_name: 'RECINTO' }]];
      throw new Error('Unexpected fixture query');
    },
  };
}

test('down payment receipt preserves the first installment even after later settlement', async () => {
  const state = await loadReceiptFinancialSnapshot(fakeDatabase(), { contractId: 7, paymentId: 10, totalAmount: 28000 });
  assert.equal(state.amortizedAfterPayment, 5000);
  assert.equal(state.downPaidAfterPayment, 5000);
  assert.equal(state.balanceAfterPayment, 23000);
  assert.equal(state.paidInstallments, 0);
  assert.equal(state.scheduledInstallments, 12);
  assert.deepEqual(state.nextDue, { installment_number: 1, due_date: '2026-11-30', total: 1916.66, balance: 1916.66 });
});

test('partial payment reprint keeps the same partially unpaid installment', async () => {
  const state = await loadReceiptFinancialSnapshot(fakeDatabase(), { contractId: 7, paymentId: 11, totalAmount: 28000 });
  assert.equal(state.balanceAfterPayment, 22500);
  assert.equal(state.amortizedAfterPayment, 5500);
  assert.equal(state.paidInstallments, 0);
  assert.equal(state.nextDue.installment_number, 1);
  assert.equal(state.nextDue.balance, 1416.66);
});

test('completed first installment reprint retains installment2 and historical balance', async () => {
  const beforeLaterPayments = fakeDatabase({ items: applications.filter(item => item.payment_id <= 12) });
  const afterAllLaterPayments = fakeDatabase();
  const request = { contractId: 7, paymentId: 12, totalAmount: 28000 };
  const before = await loadReceiptFinancialSnapshot(beforeLaterPayments, request);
  const after = await loadReceiptFinancialSnapshot(afterAllLaterPayments, request);
  assert.deepEqual(after, before);
  assert.equal(after.balanceAfterPayment, 21083.34);
  assert.equal(after.amortizedAfterPayment, 6916.66);
  assert.equal(after.paidInstallments, 1);
  assert.equal(after.periodAmount, 1916.66);
  assert.deepEqual(after.schedule.map(row => row.installment_number), [2, 3, 4, 5]);
  assert.equal(after.nextDue.due_date, '2026-12-31');
});

test('last installment includes adjusted cents and leaves no pending due date', async () => {
  const state = await loadReceiptFinancialSnapshot(fakeDatabase(), { contractId: 7, paymentId: 23, totalAmount: 28000 });
  assert.equal(state.balanceAfterPayment, 0);
  assert.equal(state.amortizedAfterPayment, 28000);
  assert.equal(state.paidInstallments, 12);
  assert.deepEqual(state.schedule, []);
  assert.equal(state.nextDue, null);
});

test('cash contract is fully paid without creating periodic installments', async () => {
  const pool = { query: async () => [[{ id: 1, installment_number: 0, due_date: '2026-11-01', total: '28000.00', paid_at_payment: '28000.00' }]] };
  const state = await loadReceiptFinancialSnapshot(pool, { contractId: 7, paymentId: 10, totalAmount: 28000 });
  assert.equal(state.balanceAfterPayment, 0);
  assert.equal(state.scheduledInstallments, 0);
  assert.equal(state.nextDue, null);
});

async function serve(t, db, actorId = 9, role = 'COBRADOR') {
  const app = express();
  app.set('db', db);
  app.use((req, _res, next) => { req.user = { sub: 'fake-user', role, id: actorId }; next(); });
  const encode = async input => Buffer.from(JSON.stringify(input));
  app.use('/tickets', createTicketsRouter({ letterPdf: encode, thermalPdf: encode }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  });
  return `http://127.0.0.1:${server.address().port}/tickets/folio/A/12`;
}

test('both PDF routes receive the same historical financial position on reprint', async t => {
  const base = await serve(t, fakeDatabase());
  const letterResponse = await fetch(`${base}/letter.pdf`);
  const thermalResponse = await fetch(`${base}/pdf`);
  assert.equal(letterResponse.status, 200);
  assert.equal(thermalResponse.status, 200);
  assert.equal(letterResponse.headers.get('cache-control'), 'private, no-store');
  assert.equal(thermalResponse.headers.get('cache-control'), 'private, no-store');
  const letter = JSON.parse(await letterResponse.text());
  const thermal = JSON.parse(await thermalResponse.text());
  assert.equal(letter.payment.amortized_after_payment, 6916.66);
  assert.equal(Number(letter.contract.total_amount) - letter.payment.amortized_after_payment, thermal.balance);
  assert.equal(thermal.balance, 21083.34);
  assert.deepEqual(letter.schedule[0], thermal.nextDue);
  assert.equal(letter.contract.paid_installments, 1);
  assert.equal(thermal.nextDue.installment_number, 2);
});

test('another collector cannot access either historical format', async t => {
  const base = await serve(t, fakeDatabase({ actor: { id: 1000, role: 'COBRADOR', active: 1 } }));
  assert.equal((await fetch(`${base}/letter.pdf`)).status, 403);
  assert.equal((await fetch(`${base}/pdf`)).status, 403);
});

test('legacy print validates references before interpolating HTML or querying the database', async t => {
  const base = await serve(t, { query: async () => assert.fail('Invalid references must not query the database') });
  const prefix = base.slice(0, base.indexOf('/folio/'));
  for (const suffix of [`/${encodeURIComponent('<script>')}/12/print`, '/A/0/print', '/A/9007199254740993/print']) {
    assert.equal((await fetch(`${prefix}/folio${suffix}`)).status, 400);
  }
});

test('legacy print requires an active owner just like the PDFs', async t => {
  const denied = await serve(t, fakeDatabase({ actor: { id: 1000, role: 'COBRADOR', active: 1 } }));
  assert.equal((await fetch(`${denied}/print`)).status, 403);
  const inactive = await serve(t, fakeDatabase({ actor: { id: 9, role: 'COBRADOR', active: 0 } }));
  assert.equal((await fetch(`${inactive}/print`)).status, 401);
  const allowed = await serve(t, fakeDatabase());
  const response = await fetch(`${allowed}/print`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.match(await response.text(), /Imprimiendo ticket A-12/);
});

test('real PDF generators preserve one carta page and one 80mm page for the historical fixture', async () => {
  const state = await loadReceiptFinancialSnapshot(fakeDatabase(), { contractId: 7, paymentId: 12, totalAmount: 28000 });
  const company = { name: 'RECINTO PARQUE FUNERAL', address: 'Carretera Estatal Jiménez-Camargo km 77, Jiménez, Chihuahua', phone: '+52 629 101 7230', website: 'recintoparquefuneral.com.mx' };
  const payment = { ticket_series: 'A', ticket_number: 12, amount: 1416.66, payment_amount: 1416.66,
    server_ts: '2026-11-30T18:00:00Z', installment_number: 1, appliedInstallmentNumber: 1,
    amortized_after_payment: state.amortizedAfterPayment, down_paid_after: state.downPaidAfterPayment };
  const letter = await createLetterReceiptPdf({ payment, client, company, collector,
    contract: { ...contract, period_amount: state.periodAmount, paid_installments: state.paidInstallments }, schedule: state.schedule });
  const thermal = await createCollectorTicketPdf({ payment, client, company, collector, contract,
    balance: state.balanceAfterPayment, nextDue: state.nextDue });
  assert.equal((await PDFDocument.load(letter)).getPageCount(), 1);
  const thermalDocument = await PDFDocument.load(thermal);
  assert.equal(thermalDocument.getPageCount(), 1);
  assert.equal(thermalDocument.getPage(0).getWidth(), 226.77);
});

test('SUPERADMIN and ADMIN reprint another collectors carta, thermal and legacy receipts', async t => {
  for (const role of ['SUPERADMIN', 'ADMIN']) {
    const base = await serve(t, fakeDatabase({ actor: { id: 29, role, active: 1 } }), 29, role);
    for (const route of ['/letter.pdf', '/pdf', '/print']) {
      const response = await fetch(base + route);
      assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'private, no-store');
    }
  }
});

test('inactive SUPERADMIN and database/JWT role mismatch cannot read any receipt format', async t => {
  for (const [actor, tokenRole] of [
    [{ id: 29, role: 'SUPERADMIN', active: 0 }, 'SUPERADMIN'],
    [{ id: 29, role: 'ADMIN', active: 1 }, 'SUPERADMIN'],
    [{ id: 29, role: 'SUPERADMIN', active: 1 }, 'ADMIN'],
    [{ id: 29, role: 'COBRADOR', active: 1 }, 'SUPERADMIN'],
  ]) {
    const base = await serve(t, fakeDatabase({ actor }), 29, tokenRole);
    for (const route of ['/letter.pdf', '/pdf', '/print']) assert.equal((await fetch(base + route)).status, 401);
  }
});
