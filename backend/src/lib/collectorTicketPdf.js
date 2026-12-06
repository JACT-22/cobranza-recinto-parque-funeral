import PDFDocument from 'pdfkit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { paymentApplicationLabel } from './receiptFinancialSnapshot.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const logoPath = path.resolve(here, '../../assets/logo-recinto.png');
const pageWidth = 226.77;
const pageHeight = 580;
const margin = 12;
const contentWidth = pageWidth - margin * 2;
const pesos = value => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(value || 0));
const dateTime = value => value ? new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Chihuahua',
}).format(new Date(value)) : '—';
const dateOnly = value => value ? new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'medium', timeZone: 'UTC',
}).format(new Date(`${(value instanceof Date ? value.toISOString() : String(value)).slice(0, 10)}T12:00:00Z`)) : '—';
const valueOrDash = value => String(value || '').trim() || '—';

function divider(doc) {
  doc.moveDown(0.25);
  doc.moveTo(margin, doc.y).lineTo(pageWidth - margin, doc.y).lineWidth(0.6).strokeColor('#000000').stroke();
  doc.moveDown(0.35);
}

function field(doc, label, value, { bold = false } = {}) {
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#000000').text(label.toUpperCase(), { width: contentWidth });
  doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor('#000000')
    .text(valueOrDash(value), { width: contentWidth, lineGap: 1 });
  doc.moveDown(0.28);
}

export function createCollectorTicketPdf({ payment, client, collector, contract, balance, nextDue, company }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: [pageWidth, pageHeight], margin, info: {
      Title: `Ticket ${payment.ticket_series}-${payment.ticket_number} · ${client.name}`,
      Author: company.name,
    } });
    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));

    try { doc.image(logoPath, (pageWidth - 86) / 2, margin, { fit: [86, 44], align: 'center' }); } catch {}
    doc.y = margin + 48;
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#000000').text(valueOrDash(company.name), { align: 'center', width: contentWidth });
    doc.font('Helvetica').fontSize(7.2).fillColor('#000000');
    if (company.website) doc.text(company.website, { align: 'center', width: contentWidth });
    if (company.phone) doc.text(`Tel. ${company.phone}`, { align: 'center', width: contentWidth });
    if (company.email) doc.text(company.email, { align: 'center', width: contentWidth });
    if (company.address) doc.text(company.address, { align: 'center', width: contentWidth, lineGap: 1 });
    doc.moveDown(0.4);
    divider(doc);

    doc.font('Helvetica-Bold').fontSize(9).fillColor('#000000')
      .text('COMPROBANTE DE ABONO', { align: 'center', width: contentWidth });
    doc.moveDown(0.35);
    field(doc, 'Folio', `${payment.ticket_series}-${String(payment.ticket_number).padStart(6, '0')}`);
    field(doc, 'Fecha y hora', dateTime(payment.server_ts));
    field(doc, 'Cobrador', collector.name);
    field(doc, 'Cliente', client.name, { bold: true });
    field(doc, 'Contrato', client.contract_number);
    field(doc, 'Producto / lote', [contract.product_name, contract.lot_type, contract.lot_code].filter(Boolean).join(' · '));
    field(doc, 'Domicilio del cliente', [client.address, client.neighborhood, client.city, client.state, client.postal_code].filter(Boolean).join(', '));

    divider(doc);
    doc.roundedRect(margin, doc.y, contentWidth, 42, 5).lineWidth(0.7).strokeColor('#000000').stroke();
    const paymentTop = doc.y + 6;
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#000000')
      .text('ABONO RECIBIDO · EFECTIVO', margin + 8, paymentTop, { width: contentWidth - 16 });
    doc.font('Helvetica-Bold').fontSize(14).fillColor('#000000')
      .text(pesos(payment.amount), margin + 8, paymentTop + 13, { width: contentWidth - 16 });
    doc.y += 48;
    doc.moveDown(0.2);

    field(doc, 'Abono aplicado a', paymentApplicationLabel(payment.appliedInstallmentNumber, contract.payment_frequency), { bold: true });
    field(doc, 'Valor del contrato', pesos(contract.total_amount), { bold: true });
    field(doc, 'Saldo después de este abono', pesos(balance), { bold: true });
    if (nextDue) {
      const installment = Number(nextDue.installment_number) > 0 ? `Cuota #${nextDue.installment_number}` : 'Abono pendiente';
      field(doc, 'Siguiente vencimiento', `${dateOnly(nextDue.due_date)} · ${installment} · ${pesos(nextDue.balance)}`, { bold: true });
    } else {
      field(doc, 'Siguiente vencimiento', 'Sin cuotas periódicas pendientes');
    }
    if (payment.notes) field(doc, 'Notas', payment.notes);

    divider(doc);
    doc.font('Helvetica').fontSize(7.2).fillColor('#000000')
      .text('Saldo y vencimientos al registrar este pago. Conserve este comprobante.', { align: 'center', width: contentWidth });
    doc.moveDown(0.25);
    doc.font('Helvetica-Bold').fontSize(7.2).fillColor('#000000')
      .text(company.website || '', { align: 'center', width: contentWidth });
    doc.end();
  });
}
