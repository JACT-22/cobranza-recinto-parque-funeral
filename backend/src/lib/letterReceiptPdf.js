import PDFDocument from 'pdfkit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { paymentApplicationLabel } from './receiptFinancialSnapshot.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const logoPath = path.resolve(here, '../../assets/logo-recinto.png');
const ink = '#17212b';
const muted = '#526174';
const green = '#0f766e';
const rule = '#d9e0e7';
const pesos = value => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(value || 0));
const dateTime = value => value ? new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Chihuahua',
}).format(new Date(value)) : '—';
const dateOnly = value => value ? new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'medium', timeZone: 'UTC',
}).format(new Date(`${(value instanceof Date ? value.toISOString() : String(value)).slice(0, 10)}T12:00:00Z`)) : '—';
const display = value => String(value || '').trim() || '—';

function fitText(doc, text, x, y, width, options = {}) {
  const value = display(text);
  let size = options.size || 9;
  const minSize = options.minSize || 7;
  while (size > minSize && doc.widthOfString(value, { size }) > width) size -= 0.25;
  doc.font(options.font || 'Helvetica').fontSize(size).fillColor(options.color || ink)
    .text(value, x, y, { width, lineBreak: false, ellipsis: true });
}

function labeledValue(doc, label, value, x, y, width, opts = {}) {
  doc.font('Helvetica').fontSize(opts.labelSize || 7.5).fillColor(muted).text(label, x, y, { lineBreak: false });
  fitText(doc, value, x, y + 11, width, { size: opts.size || 9, minSize: opts.minSize || 7.5, font: opts.font || 'Helvetica-Bold' });
}

function line(doc, y) {
  doc.moveTo(40, y).lineTo(572, y).lineWidth(0.7).strokeColor(rule).stroke();
}

function frequencyText(contract) {
  if (contract.payment_frequency === 'cash') return 'Contado';
  if (contract.payment_frequency === 'biweekly') return `Quincenal · ${contract.installment_count} pagos`;
  return `Mensual · ${contract.installment_count} mensualidades`;
}

export function createLetterReceiptPdf({ payment, client, contract, collector, company, schedule }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'LETTER', margins: { top: 34, right: 40, bottom: 32, left: 40 }, bufferPages: true,
      info: { Title: `Recibo ${payment.ticket_series}-${payment.ticket_number} · ${client.name}`, Author: company.name } });
    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));

    try {
      doc.image(logoPath, 40, 34, { fit: [116, 58] });
    } catch {}
    doc.font('Helvetica-Bold').fontSize(12).fillColor(ink).text(company.name, 180, 40, { width: 250 });
    doc.font('Helvetica').fontSize(8).fillColor(muted)
      .text(company.address, 180, 57, { width: 270 })
      .text(`${company.phone || ''}${company.website ? ` · ${company.website}` : ''}`, 180, 75, { width: 280 });
    doc.font('Helvetica-Bold').fontSize(8).fillColor(green).text('RECIBO', 470, 42, { width: 102, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(12).fillColor(ink).text(`${payment.ticket_series}-${String(payment.ticket_number).padStart(6, '0')}`, 430, 57, { width: 142, align: 'right' });
    doc.font('Helvetica').fontSize(8).fillColor(muted).text(dateTime(payment.server_ts), 430, 77, { width: 142, align: 'right' });
    line(doc, 105);

    doc.font('Helvetica-Bold').fontSize(17).fillColor(ink).text('COMPROBANTE DE COBRANZA', 40, 118, { width: 532 });
    doc.font('Helvetica').fontSize(8.5).fillColor(muted).text('Recibo del pago recibido y estado financiero del contrato a la fecha de esta operación.', 40, 141, { width: 532 });

    labeledValue(doc, 'CLIENTE', client.name, 40, 169, 250, { size: 10 });
    labeledValue(doc, 'CONTRATO', client.contract_number, 310, 169, 120, { size: 9.5 });
    labeledValue(doc, 'TELÉFONO', client.phone, 440, 169, 132);
    labeledValue(doc, 'DOMICILIO', [client.address, client.neighborhood, client.city, client.state, client.postal_code].filter(Boolean).join(', '), 40, 210, 532, { size: 8.5, minSize: 7 });
    labeledValue(doc, 'PRODUCTO / DERECHO', contract.product_name, 40, 251, 250, { size: 9.5 });
    labeledValue(doc, 'LOTE / UBICACIÓN', [contract.lot_type, contract.lot_code].filter(Boolean).join(' · '), 310, 251, 262);
    labeledValue(doc, 'INICIO DEL CONTRATO', dateOnly(contract.start_date), 40, 292, 170);
    labeledValue(doc, 'VENCIMIENTO FINAL ESTIMADO', dateOnly(contract.end_date), 230, 292, 185);
    labeledValue(doc, 'MODALIDAD', frequencyText(contract), 430, 292, 142);
    line(doc, 330);

    doc.roundedRect(40, 344, 532, 69, 8).fill('#eef7f4');
    doc.font('Helvetica-Bold').fontSize(8).fillColor(green).text('IMPORTE DE ESTE PAGO', 56, 356);
    doc.font('Helvetica-Bold').fontSize(22).fillColor(ink).text(pesos(payment.payment_amount), 56, 373);
    const appliedLabel = paymentApplicationLabel(payment.installment_number ?? payment.appliedInstallmentNumber, contract.payment_frequency);
    doc.font('Helvetica').fontSize(8).fillColor(muted)
      .text(`${payment.forma_pago || 'Efectivo'} · ${dateTime(payment.server_ts)}`, 365, 362, { width: 190, align: 'right' })
      .text(payment.origin === 'WEB' ? 'Recibido en sucursal' : `Aplicado a: ${appliedLabel}`, 365, 379, { width: 190, align: 'right' });
    if (payment.origin === 'WEB') {
      doc.font('Helvetica').fontSize(8).fillColor(muted)
        .text(`Aplicado a: ${appliedLabel}`, 365, 394, { width: 190, align: 'right' });
    }

    doc.font('Helvetica-Bold').fontSize(10).fillColor(ink).text('RESUMEN FINANCIERO', 40, 430);
    const total = Number(contract.total_amount || 0);
    const down = Number(contract.down_payment || 0);
    const amortized = Number(payment.amortized_after_payment || 0);
    const remaining = Math.max(0, total - amortized);
    const downPaid = Number(payment.down_paid_after || 0);
    const cells = [
      ['Valor total del contrato', pesos(total)],
      ['Abonado a la fecha', pesos(amortized)],
      ['Saldo pendiente', pesos(remaining)],
      ['Enganche pactado / pendiente', `${pesos(down)} / ${pesos(Math.max(0, down - downPaid))}`],
    ];
    const cellX = [40, 176, 312, 448];
    cells.forEach(([label, value], index) => {
      const isBalance = index === 2;
      doc.roundedRect(cellX[index], 451, 124, 52, 6)
        .fillAndStroke(isBalance ? '#eef7f4' : '#ffffff', isBalance ? green : rule);
      labeledValue(doc, label, value, cellX[index] + 8, 460, 108, {
        size: isBalance ? 10 : 9,
        minSize: 7,
        labelSize: isBalance ? 7.8 : 7.5,
      });
    });

    doc.font('Helvetica-Bold').fontSize(10).fillColor(ink).text('PLAN Y PRÓXIMOS VENCIMIENTOS', 40, 521);
    if (contract.payment_frequency === 'cash') {
      doc.font('Helvetica').fontSize(8.5).fillColor(muted)
        .text('Pago de contado. No hay mensualidades o quincenas programadas.', 40, 541, { width: 532 });
    } else {
      const periodLabel = contract.payment_frequency === 'biweekly' ? 'quincenal' : 'mensual';
      const paidCount = Number(contract.paid_installments || 0);
      const remainingCount = Math.max(0, Number(contract.installment_count || 0) - paidCount);
      doc.font('Helvetica').fontSize(8.2).fillColor(muted)
        .text(`${contract.installment_count} pagos ${periodLabel} · ${paidCount} liquidados · ${remainingCount} pendientes. Cuota ordinaria: ${pesos(contract.period_amount || schedule[0]?.total)}. Próximo vencimiento: ${dateOnly(schedule[0]?.due_date)}.`, 40, 541, { width: 532 });
      const tableTop = 561;
      doc.rect(40, tableTop, 532, 17).fill('#f3f6f8');
      doc.font('Helvetica-Bold').fontSize(7.2).fillColor(muted)
        .text('CUOTA', 48, tableTop + 5).text('VENCIMIENTO', 150, tableTop + 5).text('IMPORTE', 450, tableTop + 5, { width: 110, align: 'right' });
      const upcoming = schedule.slice(0, 4);
      upcoming.forEach((row, index) => {
        const y = tableTop + 21 + index * 16;
        doc.font('Helvetica').fontSize(8).fillColor(ink)
          .text(row.installment_number == null ? '—' : `#${row.installment_number}`, 48, y)
          .text(dateOnly(row.due_date), 150, y)
          .text(pesos(row.balance ?? row.total), 450, y, { width: 110, align: 'right' });
        if (index < upcoming.length - 1) doc.moveTo(40, y + 13).lineTo(572, y + 13).lineWidth(0.35).strokeColor(rule).stroke();
      });
      if (!upcoming.length) doc.font('Helvetica').fontSize(8).fillColor(muted).text('No hay cuotas periódicas pendientes.', 48, tableTop + 24);
    }

    const lower = contract.payment_frequency === 'cash' ? 575 : 647;
    line(doc, lower);
    labeledValue(doc, 'COBRADOR ASIGNADO', collector.name, 40, lower + 10, 220);
    labeledValue(doc, 'CONCEPTO / NOTAS', payment.notes || 'Abono al contrato', 280, lower + 10, 292, { size: 8.5, minSize: 7 });
    doc.moveTo(190, 708).lineTo(422, 708).lineWidth(0.7).strokeColor('#718096').stroke();
    doc.font('Helvetica').fontSize(7.5).fillColor(muted)
      .text('Firma del titular', 190, 714, { width: 232, align: 'center' });
    doc.font('Helvetica').fontSize(7).fillColor(muted)
      .text('Este comprobante acredita únicamente la recepción del importe indicado en este recibo.', 40, 741, { width: 532, align: 'center' });

    doc.end();
  });
}
