import { createHash } from 'node:crypto';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { preparePngForPdf } from './pdfImage.js';

const slots = [
  { key: 'ine/front', label: 'INE - frente' },
  { key: 'ine/back', label: 'INE - reverso' },
  { key: 'proof_of_address/single', label: 'Comprobante de domicilio' },
];

export class ClientDocumentPdfError extends Error {
  constructor(label, cause) {
    super(`No se pudo integrar ${label} al expediente. Sube un PDF sin contraseña o una imagen JPG/PNG válida.`, { cause });
    this.name = 'ClientDocumentPdfError';
    this.code = 'INVALID_EXPEDIENTE_ATTACHMENT';
  }
}

function orderedDocuments(documents = []) {
  const ordered = [];
  for (const slot of slots) {
    const matches = documents.filter(document => `${document.document_type}/${document.document_side}` === slot.key);
    if (matches.length > 1) throw new ClientDocumentPdfError(slot.label);
    if (matches.length) ordered.push({ ...matches[0], label: slot.label });
  }
  if (ordered.length !== documents.length) throw new ClientDocumentPdfError('un documento adjunto');
  return ordered;
}

// A content marker makes an uploaded/replaced attachment invalidate the cached
// bundle, without changing the hash of the PDF originally accepted by a signer.
export function clientDocumentsMarker(documents = []) {
  const manifest = orderedDocuments(documents).map(document => ({
    slot: `${document.document_type}/${document.document_side}`,
    mime: document.mime_type,
    name: document.file_name,
    hash: createHash('sha256').update(Buffer.from(document.file_data)).digest('hex'),
  }));
  return `% RECINTO_CLIENT_DOCUMENTS=${createHash('sha256').update(JSON.stringify(manifest)).digest('hex')}`;
}

export async function appendClientDocuments(pdf, documents = [], { optimizeImages = true } = {}) {
  let headingFont;
  for (const document of orderedDocuments(documents)) {
    try {
      const bytes = Buffer.from(document.file_data);
      if (!bytes.length) throw new Error('Empty document');
      if (document.mime_type === 'application/pdf') {
        const source = await PDFDocument.load(bytes, { updateMetadata: false });
        if (source.isEncrypted || !source.getPageCount()) throw new Error('Encrypted or empty PDF');
        const pages = await pdf.copyPages(source, source.getPageIndices());
        pages.forEach(page => pdf.addPage(page));
      } else {
        const png = document.mime_type === 'image/png' && optimizeImages ? preparePngForPdf(bytes) : null;
        const image = document.mime_type === 'image/png'
          ? png?.format === 'jpeg' ? await pdf.embedJpg(png.bytes) : await pdf.embedPng(bytes)
          : document.mime_type === 'image/jpeg'
            ? await pdf.embedJpg(bytes)
            : null;
        if (!image || image.width <= 0 || image.height <= 0) throw new Error('Unsupported image');
        headingFont ||= await pdf.embedFont(StandardFonts.HelveticaBold);
        const page = pdf.addPage([612, 792]);
        page.drawText(`DOCUMENTO ANEXO - ${document.label}`, {
          x: 36, y: 748, size: 12, font: headingFont, color: rgb(0.08, 0.08, 0.08),
        });
        const area = { x: 36, y: 36, width: 540, height: 680 };
        const fit = image.scaleToFit(area.width, area.height);
        page.drawImage(image, {
          x: area.x + (area.width - fit.width) / 2,
          y: area.y + (area.height - fit.height) / 2,
          ...fit,
        });
      }
    } catch (error) {
      if (error instanceof ClientDocumentPdfError) throw error;
      throw new ClientDocumentPdfError(document.label, error);
    }
  }
}

export async function validateClientDocument(document) {
  const validation = await PDFDocument.create();
  await appendClientDocuments(validation, [document], { optimizeImages: false });
  await validation.save();
}
