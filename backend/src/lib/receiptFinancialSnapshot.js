const cents = value => Math.round(Number(value || 0) * 100);
const pesos = value => value / 100;

export function paymentApplicationLabel(installmentNumber, paymentFrequency) {
  if (installmentNumber == null || installmentNumber === '') return 'Abono al contrato';
  const number = Number(installmentNumber);
  if (number === 0) return paymentFrequency === 'cash' ? 'Pago de contado' : 'Enganche';
  return Number.isInteger(number) && number > 0 ? `Cuota #${number}` : 'Abono al contrato';
}

/**
 * Reconstruct the financial position immediately after this payment, including
 * its application but excluding all later payments. Never use the mutable
 * receivables.paid_amount/status to decide which installments were paid then.
 * Payment IDs follow registration order; the payment transaction serializes
 * folios before inserting the payment and its application.
 */
export async function loadReceiptFinancialSnapshot(pool, { contractId, paymentId, totalAmount }) {
  const [rows] = await pool.query(
    `SELECT r.id, r.installment_number, r.due_date, r.total,
            COALESCE(SUM(item.amount_applied), 0) AS paid_at_payment
       FROM receivables r
       LEFT JOIN payment_items item
         ON item.receivable_id = r.id AND item.payment_id <= ?
      WHERE r.contract_id = ? AND r.status <> 'cancelado'
      GROUP BY r.id, r.installment_number, r.due_date, r.total
      ORDER BY r.due_date ASC, r.installment_number ASC, r.id ASC`,
    [paymentId, contractId],
  );
  let amortizedCents = 0;
  let downPaidCents = 0;
  let paidInstallments = 0;
  let scheduledInstallments = 0;
  let periodAmount = 0;
  const schedule = [];
  for (const row of rows) {
    const paidCents = cents(row.paid_at_payment);
    const totalCents = cents(row.total);
    const balanceCents = Math.max(0, totalCents - paidCents);
    const number = Number(row.installment_number);
    amortizedCents += paidCents;
    if (number === 0) downPaidCents += paidCents;
    if (number > 0) {
      scheduledInstallments += 1;
      if (number === 1) periodAmount = pesos(totalCents);
      if (!balanceCents) paidInstallments += 1;
      else schedule.push({
        installment_number: number, due_date: row.due_date,
        total: pesos(totalCents), balance: pesos(balanceCents),
      });
    }
  }
  return {
    amortizedAfterPayment: pesos(amortizedCents),
    downPaidAfterPayment: pesos(downPaidCents),
    balanceAfterPayment: pesos(Math.max(0, cents(totalAmount) - amortizedCents)),
    paidInstallments, scheduledInstallments, periodAmount,
    schedule: schedule.slice(0, 4), nextDue: schedule[0] || null,
  };
}
