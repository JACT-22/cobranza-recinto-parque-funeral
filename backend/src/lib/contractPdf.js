import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { renderClientMap, printMapCacheMarker } from './clientMapImage.js';
import { installmentAmountsFor } from './paymentSchedule.js';
import { appendClientDocuments, clientDocumentsMarker } from './clientDocumentPdf.js';
import { logError } from './logError.js';
import { preparePngForPdf } from './pdfImage.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const templates = path.resolve(here, '../../assets/templates');
export const contractPdfTemplateMarker = '% RECINTO_PRINT_TEMPLATE=12';
const ink = rgb(0.08, 0.08, 0.08);
const peso = value => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 2 }).format(Number(value || 0));
const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
const dateParts = value => {
  if (!value) return '';
  const parsed = value instanceof Date ? value : new Date(`${String(value).slice(0, 10)}T12:00:00`);
  return Number.isNaN(parsed.getTime()) ? '' : new Intl.DateTimeFormat('es-MX', {
    timeZone: 'America/Chihuahua', day: '2-digit', month: '2-digit', year: 'numeric',
  }).format(parsed);
};

function drawFitted(page, text, { x, top, width, font, size = 8, minSize = 6.2, color = ink }) {
  let value = clean(text);
  if (!value) return;
  let fontSize = size;
  while (fontSize > minSize && font.widthOfTextAtSize(value, fontSize) > width) fontSize -= 0.25;
  if (font.widthOfTextAtSize(value, fontSize) > width) {
    while (value.length && font.widthOfTextAtSize(`${value}…`, fontSize) > width) value = value.slice(0, -1);
    value = value ? `${value.trimEnd()}…` : '';
  }
  if (value) page.drawText(value, { x, y: page.getHeight() - top - fontSize, size: fontSize, font, color });
}

function tick(page, x, top, font) {
  // The source form's checkbox glyph is about 5 pt square. Center the smaller X
  // in that box; the previous baseline placed it visibly below the box.
  page.drawText('X', { x: x + 0.6, y: page.getHeight() - top - 5, size: 7, font, color: ink });
}

function clearField(page, x, top, width, height) {
  page.drawRectangle({ x, y: page.getHeight() - top - height, width, height, color: rgb(1, 1, 1) });
}

function drawParagraph(page, text, { x, top, width, font, size = 8.4, lineHeight = 11.5, color = ink }) {
  const words = clean(text).split(' ').filter(Boolean);
  let line = '';
  let lineTop = top;
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(candidate, size) > width) {
      page.drawText(line, { x, y: page.getHeight() - lineTop - size, size, font, color });
      lineTop += lineHeight;
      line = word;
    } else line = candidate;
  }
  if (line) page.drawText(line, { x, y: page.getHeight() - lineTop - size, size, font, color });
  return lineTop + lineHeight;
}

function drawCheckbox(page, x, top, checked, font) {
  const side = 6;
  page.drawRectangle({ x, y: page.getHeight() - top - side, width: side, height: side, borderColor: ink, borderWidth: 0.7 });
  if (checked) page.drawText('X', { x: x + 0.4, y: page.getHeight() - top - 5.6, size: 6.2, font, color: ink });
}

function fullAddress(client) {
  return [client.address, client.neighborhood, client.city, client.state, client.postal_code].map(clean).filter(Boolean).join(', ');
}

function lotChoice(product, lotType) {
  const label = `${clean(lotType)} ${clean(product?.name)}`.toLowerCase();
  if (/preferencial\s*1/.test(label)) return [255, 636];
  if (/preferencial\s*2/.test(label)) return [316, 636];
  if (/tradicional/.test(label)) return [255, 648];
  if (/rosas/.test(label)) return [375, 648];
  if (/americano\s*1/.test(label)) return [375, 636];
  if (/americano\s*2/.test(label)) return [426, 636];
  if (/murales/.test(label)) return [482, 648];
  if (/nichos/.test(label)) return [518, 648];
  return null;
}

function addSolicitudData(page, { client, contract, product, collector, font, holderSignature, holderSignedAt, promoterSignature }) {
  // Los fondos son el formato original de la solicitud; solo se escriben datos
  // en los espacios de captura para conservar tablas, encabezados y saltos.
  clearField(page, 144, 196, 135, 24);
  clearField(page, 375, 196, 143, 24);
  clearField(page, 375, 225, 143, 21);
  drawFitted(page, client.contract_number, { x: 145, top: 199, width: 128, font, size: 8.5 });
  drawFitted(page, dateParts(contract.created_at || contract.start_date), { x: 376, top: 199, width: 136, font, size: 8.5 });
  drawFitted(page, contract.sales_promoter, { x: 378, top: 227, width: 136, font, size: 8.5 });
  drawFitted(page, `Cobrador asignado: ${collector?.name || '—'}`, { x: 94, top: 254, width: 420, font, size: 7.5, minSize: 6.5 });

  drawFitted(page, client.name, { x: 244, top: 290, width: 318, font });
  drawFitted(page, fullAddress(client), { x: 244, top: 319, width: 318, font });
  drawFitted(page, client.phone, { x: 244, top: 348, width: 318, font });
  drawFitted(page, client.email, { x: 244, top: 377, width: 318, font });
  drawFitted(page, [client.identification_type, client.identification_number].filter(Boolean).join(' · '), { x: 244, top: 405, width: 318, font });

  drawFitted(page, contract.beneficiary_name, { x: 244, top: 480, width: 318, font });
  drawFitted(page, contract.beneficiary_relationship, { x: 244, top: 509, width: 318, font });
  drawFitted(page, contract.beneficiary_phone, { x: 244, top: 538, width: 318, font });

  const choice = lotChoice(product, contract.lot_type);
  if (choice) tick(page, choice[0], choice[1], font);
  clearField(page, 253, 664, 267, 22);
  clearField(page, 253, 690, 67, 16);
  drawFitted(page, contract.lot_code, { x: 254, top: 668, width: 262, font });
  drawFitted(page, peso(contract.total_amount), { x: 254, top: 691, width: 64, font });

}

async function fillSolicitudPages(pdf, data) {
  const pages = pdf.getPages();
  const [first, second, third] = pages;
  const { client, contract, product, font, fontBold, holderSignature, holderSignedAt, promoterSignature, promoterSignedAt } = data;
  addSolicitudData(first, data);

  // Cover the entire original currency symbol and underline, inside the cell.
  clearField(second, 253, 74, 67, 16);
  clearField(second, 253, 100, 264, 20);
  drawFitted(second, peso(contract.down_payment), { x: 254, top: 75, width: 64, font });
  drawFitted(second, contract.observations, { x: 254, top: 107, width: 260, font, size: 7.5, minSize: 6.2 });
  // Rebuild IV-VI with ordinary left alignment. The source template used
  // distributed text alignment, which stretched spaces across each line.
  clearField(second, 88, 143, 470, 337);
  const left = 90;
  let sectionTop = 151;
  const heading = (text, top) => second.drawText(text, {
    x: left, y: second.getHeight() - top - 10, size: 10, font: fontBold, color: ink,
  });
  const body = (text, top, width = 452) => drawParagraph(second, text, {
    x: left, top, width, font, size: 8.4, lineHeight: 11.5,
  });
  const option = (text, top, selected = false) => {
    drawCheckbox(second, left, top + 1, selected, font);
    second.drawText(text, { x: left + 12, y: second.getHeight() - top - 9.2, size: 9.2, font: fontBold, color: ink });
  };

  heading('IV. MODALIDAD DE CONTRATACIÓN', sectionTop); sectionTop += 17;
  body('El solicitante elige la siguiente modalidad (marcar una):', sectionTop); sectionTop += 20;
  option('A) PAGO DE CONTADO / INMEDIATO', sectionTop, contract.payment_frequency === 'cash'); sectionTop += 14;
  body('El derecho de uso del lote se otorgará una vez realizado el pago total del monto establecido.', sectionTop); sectionTop += 18;
  option('B) PAGO A PLAZOS', sectionTop, contract.payment_frequency !== 'cash'); sectionTop += 14;
  sectionTop = body('La operación se formalizará mediante un calendario de pagos, sujeto a las condiciones pactadas en el contrato y/o convenio de pago.', sectionTop) + 2;

  heading('V. CONDICIONES DE PAGO (APLICABLE SOLO SI ES PAGO A PLAZOS)', sectionTop); sectionTop += 19;
  second.drawText('Periodicidad:', { x: left, y: second.getHeight() - sectionTop - 8.4, size: 8.4, font, color: ink }); sectionTop += 14;
  const frequencies = [
    { key: 'weekly', label: 'Semanal', x: 90 },
    { key: 'biweekly', label: 'Quincenal', x: 174 },
    { key: 'monthly', label: 'Mensual', x: 276 },
  ];
  frequencies.forEach(({ key, label, x }) => {
    drawCheckbox(second, x, sectionTop + 1, contract.payment_frequency === key, font);
    second.drawText(label, { x: x + 10, y: second.getHeight() - sectionTop - 8.4, size: 8.4, font, color: ink });
  });
  sectionTop += 20;
  if (contract.payment_frequency !== 'cash') {
    const paymentAmount = installmentAmountsFor({
      financedCents: Math.round(Number(contract.total_amount || 0) * 100) - Math.round(Number(contract.down_payment || 0) * 100),
      installmentCount: Math.max(1, Number(contract.installment_count || 1)),
    })[0] / 100;
    const termInMonths = contract.payment_frequency === 'biweekly'
      ? Math.ceil(Number(contract.installment_count || 0) / 2)
      : Number(contract.installment_count || 0);
    second.drawText(`Monto de abono: ${peso(paymentAmount)} MXN`, { x: left, y: second.getHeight() - sectionTop - 8.4, size: 8.4, font, color: ink }); sectionTop += 15;
    second.drawText(`Plazo máximo para liquidar: ${termInMonths} meses.`, { x: left, y: second.getHeight() - sectionTop - 8.4, size: 8.4, font, color: ink }); sectionTop += 20;
  } else sectionTop += 10;
  sectionTop = body('El lote se considerará apartado únicamente cuando el solicitante haya cubierto el porcentaje mínimo del monto total y éste haya sido validado por RECINTO PARQUE FUNERAL S.A. DE C.V.', sectionTop, 452) + 3;

  heading('VI. SERVICIOS INCLUIDOS', sectionTop); sectionTop += 17;
  [
    'Espacio funerario conforme al tipo de lote adquirido.',
    'Derecho de sepultura una vez liquidado el total del lote.',
    'Primer año de mantenimiento básico sin costo.',
    'Primer destape sin costo.',
    'Respaldo (solo en lote Preferencial).',
  ].forEach(service => {
    second.drawText(`- ${service}`, { x: left, y: second.getHeight() - sectionTop - 8.1, size: 8.1, font, color: ink });
    sectionTop += 12;
  });
  second.drawText('Todos los servicios están sujetos al Reglamento Interno del panteón.', {
    x: left, y: second.getHeight() - sectionTop - 8.1, size: 8.1, font, color: ink,
  });

  // Rebuild only IX inside the original signing columns. The declaration
  // above ends at top 612.64 and the page number begins below top 731.
  // Give names and ink separate rows instead of laying ink over the names.
  clearField(second, 88, 620, 470, 102);
  drawFitted(second, 'IX. FIRMAS', { x: 90.4, top: 622, width: 430.5, font: fontBold, size: 9 });
  second.drawRectangle({
    x: 90.4, y: second.getHeight() - 719, width: 430.5, height: 81,
    borderColor: ink, borderWidth: 0.65,
  });
  second.drawLine({
    start: { x: 252.3, y: second.getHeight() - 638 },
    end: { x: 252.3, y: second.getHeight() - 719 },
    color: ink, thickness: 0.65,
  });
  second.drawLine({
    start: { x: 90.4, y: second.getHeight() - 654 },
    end: { x: 520.9, y: second.getHeight() - 654 },
    color: ink, thickness: 0.5,
  });
  drawFitted(second, 'EL SOLICITANTE', { x: 94, top: 642, width: 154, font: fontBold, size: 8.5 });
  drawFitted(second, 'POR RECINTO PARQUE FUNERAL S.A. DE C.V.', { x: 256, top: 642, width: 258, font: fontBold, size: 8.5 });
  drawFitted(second, `Nombre: ${client.name}`, { x: 94, top: 656, width: 154, font, size: 7.5, minSize: 6 });
  drawFitted(second, 'Firma: __________________', { x: 94, top: 709, width: 154, font, size: 7.2, minSize: 6.5 });
  drawFitted(second, `Promotor: ${contract.sales_promoter || '—'}`, { x: 256, top: 656, width: 258, font, size: 7.5, minSize: 6.2 });
  drawFitted(second, 'Firma: ______________________________', { x: 256, top: 709, width: 258, font, size: 7.2, minSize: 6.2 });
  if (holderSignature) {
    const image = await pdf.embedPng(holderSignature);
    // Keep the complete proportional PNG below the name, to the right of
    // “Firma:”, and above the table's lower border.
    const area = { x: 118, top: 674, width: 130, height: 42 };
    const dimensions = image.scaleToFit(area.width, area.height);
    second.drawImage(image, {
      x: area.x,
      y: second.getHeight() - area.top - (area.height + dimensions.height) / 2,
      ...dimensions,
    });
  }
  if (promoterSignature) {
    const image = await pdf.embedPng(promoterSignature);
    const area = { x: 280, top: 674, width: 234, height: 42 };
    const dimensions = image.scaleToFit(area.width, area.height);
    second.drawImage(image, {
      x: area.x,
      y: second.getHeight() - area.top - (area.height + dimensions.height) / 2,
      ...dimensions,
    });
  }

  // La firma digital aparece una sola vez en la solicitud (IX. FIRMAS) y una
  // vez al cierre del contrato. La página intermedia conserva su fecha, pero
  // no repite el trazo del titular.
  const signedDate = dateParts(holderSignedAt);
  drawFitted(third, signedDate, { x: 132, top: 99, width: 115, font, size: 7.5 });
  drawFitted(third, dateParts(promoterSignedAt), { x: 294, top: 99, width: 115, font, size: 7.5 });
}

async function fillContratoPages(pdf, { client, contract, font, holderSignature, holderSignedAt }) {
  const pages = pdf.getPages();
  const finalPage = pages.at(-1);
  const signerName = client.name;
  const signedDate = dateParts(holderSignedAt);
  // Alinea nombre y fecha con sus espacios impresos, limpiando solo las líneas
  // donde va el texto. La firma se dibuja al final y sin fondo para que cruce
  // naturalmente los tres renglones, como una firma hecha con pluma.
  clearField(finalPage, 122, 381, 194, 13);
  clearField(finalPage, 90, 420, 30, 20);
  clearField(finalPage, 116, 420, 146, 20);
  drawFitted(finalPage, 'Fecha:', { x: 90, top: 424, width: 30, font, size: 8 });
  drawFitted(finalPage, signerName, { x: 123, top: 387, width: 250, font, size: 8 });
  drawFitted(finalPage, signedDate, { x: 123, top: 424, width: 150, font, size: 8 });
  if (holderSignature) {
    const image = await pdf.embedPng(holderSignature);
    // Keep the pen strokes to the right of the printed “Firma:” label.
    const area = { x: 122, top: 388, width: 205, height: 56 };
    const dimensions = image.scaleToFit(area.width, area.height);
    finalPage.drawImage(image, {
      x: area.x + (area.width - dimensions.width) / 2,
      y: finalPage.getHeight() - area.top - (area.height + dimensions.height) / 2,
      ...dimensions,
    });
  }
}

async function appendPrivacyNotice(pdf, { client, holderSignature, holderSignedAt, privacyAccepted, font }) {
  const source = await PDFDocument.load(await fs.readFile(path.join(templates, 'aviso-privacidad.pdf')));
  // LibreOffice leaves one trailing page containing only a page number; keep
  // the three substantive pages from the supplied notice.
  const pages = await pdf.copyPages(source, source.getPageIndices().slice(0, 3));
  pages.forEach(page => pdf.addPage(page));
  const page = pdf.getPages().at(-1);
  clearField(page, 89.6, 476.8, 9, 10);
  drawCheckbox(page, 90.5, 478.5, privacyAccepted, font);
  drawFitted(page, client.name, { x: 157, top: 523, width: 355, font, size: 8.5 });
  const signedDate = dateParts(holderSignedAt);
  if (signedDate) {
    clearField(page, 114, 623, 132, 15);
    drawFitted(page, signedDate, { x: 123, top: 625, width: 150, font, size: 8.5 });
  }
  if (holderSignature) {
    const image = await pdf.embedPng(holderSignature);
    const width = 280;
    const height = 48;
    const dimensions = image.scaleToFit(width, height);
    page.drawImage(image, {
      x: 120 + (width - dimensions.width) / 2,
      y: 195 + (height - dimensions.height) / 2,
      ...dimensions,
    });
  }
}

async function addClientMapPage(pdf, { client, font, mapRender }) {
  const page = pdf.addPage([612, 792]);
  const width = page.getWidth();
  const logo = await fs.readFile(path.resolve(templates, '../logo-recinto.png'));
  const logoImage = await pdf.embedPng(logo);
  const logoWidth = 86;
  const logoHeight = logoImage.height * (logoWidth / logoImage.width);
  page.drawImage(logoImage, {
    x: 48, y: page.getHeight() - 32 - logoHeight, width: logoWidth, height: logoHeight,
  });
  page.drawText('MAPA DEL DOMICILIO GEOREFERENCIADO', {
    x: 48, y: page.getHeight() - 96 - 17, size: 16, font, color: ink,
  });
  drawFitted(page, fullAddress(client), { x: 48, top: 119, width: width - 96, font, size: 9, minSize: 7 });
  if (mapRender?.image) {
    drawFitted(page, mapRender.mode === 'satellite' ? 'Vista satelital' : 'Mapa de calles', {
      x: 48, top: 142, width: width - 96, font, size: 9,
    });
    if (mapRender.notice) drawParagraph(page, mapRender.notice, {
      x: 48, top: 156, width: width - 96, font, size: 8, lineHeight: 10,
    });
  }
  const box = { x: 24, y: 300, width: width - 48, height: 312 };
  let locationNotesTop = 537;
  page.drawRectangle({ ...box, borderColor: rgb(0.72, 0.76, 0.8), borderWidth: 1, color: rgb(0.97, 0.98, 0.98) });
  if (mapRender?.image) {
    const mapImage = preparePngForPdf(mapRender.image, { quality: 94 });
    const image = mapImage.format === 'jpeg' ? await pdf.embedJpg(mapImage.bytes) : await pdf.embedPng(mapImage.bytes);
    const fit = image.scaleToFit(box.width, box.height);
    page.drawImage(image, { x: box.x + (box.width - fit.width) / 2, y: box.y + (box.height - fit.height) / 2, ...fit });
    const attributionBottom = drawParagraph(page, mapRender.attribution, {
      x: 24, top: 508, width: width - 48, font, size: 7, lineHeight: 9,
      color: rgb(0.3, 0.34, 0.38),
    });
    const coordinatesTop = Math.max(522, attributionBottom + 5);
    drawFitted(page, `Pin rojo · Coordenadas: ${Number(client.latitude).toFixed(6)}, ${Number(client.longitude).toFixed(6)}`, {
      x: 24, top: coordinatesTop, width: width - 48, font, size: 8,
    });
    locationNotesTop = coordinatesTop + 15;
  } else {
    const notice = client.latitude == null || client.longitude == null
      ? 'No se capturó una ubicación georreferenciada para este domicilio.'
      : 'El mapa no está disponible ahora. La ubicación capturada se conserva en el expediente.';
    const noticeWidth = font.widthOfTextAtSize(notice, 11);
    page.drawText(notice, {
      x: Math.max(box.x + 16, (width - noticeWidth) / 2),
      y: box.y + box.height / 2, size: 11, font, color: rgb(0.28, 0.32, 0.36),
    });
    if (client.latitude != null && client.longitude != null) {
      drawFitted(page, `Coordenadas capturadas: ${Number(client.latitude).toFixed(6)}, ${Number(client.longitude).toFixed(6)}`, {
        x: 24, top: 522, width: width - 48, font, size: 8,
      });
    }
  }
  if (client.location_accuracy_m != null) {
    drawFitted(page, `Precisión GPS reportada: ${Math.round(Number(client.location_accuracy_m))} m`, {
      x: 24, top: locationNotesTop, width: width - 48, font, size: 8,
    });
  }
}

export async function createContractPdf({ client, contract, product, collector, holderSignature, holderSignedAt, promoterSignature, promoterSignedAt, privacyAccepted = false, attachments = [] }) {
  const [solicitudBytes, contractBytes] = await Promise.all([
    fs.readFile(path.join(templates, 'solicitud-original.pdf')),
    fs.readFile(path.join(templates, 'contrato-original.pdf')),
  ]);
  const solicitud = await PDFDocument.load(solicitudBytes);
  const agreement = await PDFDocument.load(contractBytes);
  const output = await PDFDocument.create();
  const font = await output.embedFont(StandardFonts.TimesRoman);
  const fontBold = await output.embedFont(StandardFonts.TimesRomanBold);
  let mapRender = null;
  if (client.latitude != null && client.longitude != null) {
    try { mapRender = await renderClientMap(client); }
    catch (error) { logError('contract-map', error); }
  }
  const solicitudPages = await output.copyPages(solicitud, solicitud.getPageIndices());
  const agreementPages = await output.copyPages(agreement, agreement.getPageIndices());
  solicitudPages.forEach(page => output.addPage(page));
  agreementPages.forEach(page => output.addPage(page));

  await fillSolicitudPages(output, { client, contract, product, collector, font, fontBold, holderSignature, holderSignedAt, promoterSignature, promoterSignedAt });
  await fillContratoPages(output, { client, contract, font, holderSignature, holderSignedAt });
  await addClientMapPage(output, { client, font, mapRender });
  await appendPrivacyNotice(output, { client, holderSignature, holderSignedAt, privacyAccepted, font });
  await appendClientDocuments(output, attachments);
  output.setTitle(`Expediente ${client.contract_number} · Recinto Parque Funeral`);
  output.setSubject('Solicitud, contrato, mapa, aviso de privacidad, identificación y comprobante de domicilio');
  output.setAuthor('Recinto Parque Funeral, S.A. de C.V.');
  const bytes = Buffer.from(await output.save());
  const hasCoordinates = client.latitude != null && client.longitude != null;
  const mapMarker = !hasCoordinates || (mapRender?.image && !mapRender.notice)
    ? printMapCacheMarker()
    : '% RECINTO_PRINT_MAP=retry';
  return Buffer.concat([bytes, Buffer.from(`\n${contractPdfTemplateMarker}\n${clientDocumentsMarker(attachments)}\n${mapMarker}\n`)]);
}
