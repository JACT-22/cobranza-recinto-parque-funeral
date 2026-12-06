import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { deflateSync } from 'node:zlib';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { preparePngForPdf } from '../src/lib/pdfImage.js';
import { appendClientDocuments, validateClientDocument, clientDocumentsMarker } from '../src/lib/clientDocumentPdf.js';
import { createContractPdf } from '../src/lib/contractPdf.js';

const require = createRequire(import.meta.url);
const jpeg = require('jpeg-js');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const text = Buffer.from(type), size = Buffer.alloc(4), crc = Buffer.alloc(4);
  size.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([text, data])));
  return Buffer.concat([size, text, data, crc]);
}
// Completely synthetic photo-like noise, with black/white blocks as a text-edge
// contrast target. No actual identity, photograph, address or signature is used.
function syntheticPng(width, height, alpha = 255) {
  const rows = Buffer.alloc((width * 4 + 1) * height);
  let state = 135791357;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * (width * 4 + 1) + 1 + x * 4;
      for (let c = 0; c < 3; c++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        rows[p + c] = 150 + (state >>> 24) % 100;
      }
      if (y >= 100 && y < 220 && x >= 100 && x < 500) {
        const value = Math.floor((x - 100) / 40) % 2 ? 255 : 0;
        rows[p] = value; rows[p + 1] = value; rows[p + 2] = value;
      }
      rows[p + 3] = alpha;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}
const photo = syntheticPng(2400, 1600);
const originalHash = digest(photo);
const attachment = { document_type: 'ine', document_side: 'front', mime_type: 'image/png', file_name: 'ficticio.png', file_data: photo };
const resources = page => [...page.node.Resources().lookup(PDFName.of('XObject')).entries()].map(([, value]) => page.doc.context.lookup(value));

 test('large photo-like PNG becomes a smaller high-quality JPEG, with aspect and document contrast preserved', () => {
  const optimized = preparePngForPdf(photo);
  assert.equal(optimized.format, 'jpeg'); assert.equal(optimized.optimized, true);
  assert.ok(optimized.bytes.length < photo.length * 0.65);
  const image = jpeg.decode(optimized.bytes, { useTArray: true });
  assert.equal(image.width, 2000); assert.equal(image.height, 1333);
  assert.ok(Math.abs(image.width / image.height - 1.5) < 0.001);
  const pixel = (x, y) => image.data[(Math.round(y * image.height / 1600) * image.width + Math.round(x * image.width / 2400)) * 4];
  assert.ok(pixel(120, 160) < 30, 'black text interior remains dark');
  assert.ok(pixel(160, 160) > 225, 'white text gap remains light');
  assert.equal(digest(photo), originalHash, 'the original upload bytes are unchanged');
});

test('small PNGs stay lossless; transparent document backgrounds flatten white only in the derived JPEG', () => {
  const small = syntheticPng(20, 20, 0);
  assert.equal(preparePngForPdf(small).bytes, small);
  const transparent = syntheticPng(400, 400, 0);
  const converted = preparePngForPdf(transparent, { minBytes: 0 });
  assert.equal(converted.format, 'jpeg');
  const decoded = jpeg.decode(converted.bytes, { useTArray: true });
  assert.ok(decoded.data[0] >= 250 && decoded.data[1] >= 250 && decoded.data[2] >= 250);
});

test('derived annex PDF is smaller, preserves page count and original attachment manifest', async () => {
  const originalManifest = clientDocumentsMarker([attachment]);
  const unoptimized = await PDFDocument.create();
  await appendClientDocuments(unoptimized, [attachment], { optimizeImages: false });
  const before = await unoptimized.save();
  const optimized = await PDFDocument.create();
  await appendClientDocuments(optimized, [attachment]);
  const after = await optimized.save();
  assert.equal((await PDFDocument.load(after)).getPageCount(), 1);
  assert.ok(after.length < before.length * 0.65);
  const image = resources(optimized.getPage(0)).find(value => value.dict.get(PDFName.of('Subtype'))?.toString() === '/Image');
  assert.equal(image.dict.get(PDFName.of('Filter')).toString(), '/DCTDecode');
  assert.equal(image.dict.get(PDFName.of('Width')).asNumber(), 2000);
  assert.equal(clientDocumentsMarker([attachment]), originalManifest);
  assert.equal(digest(photo), originalHash);
});

test('PDF and JPEG annexes retain their page order, dimensions and uploaded bytes', async () => {
  const source = await PDFDocument.create(); source.addPage([400, 300]); source.addPage([500, 600]);
  const sourceBytes = Buffer.from(await source.save());
  const jpg = preparePngForPdf(photo).bytes;
  const documents = [
    { ...attachment, mime_type: 'application/pdf', file_data: sourceBytes },
    { ...attachment, document_side: 'back', mime_type: 'image/jpeg', file_data: jpg },
  ];
  const hashes = documents.map(doc => digest(doc.file_data));
  const target = await PDFDocument.create(); await appendClientDocuments(target, documents);
  assert.equal(target.getPageCount(), 3);
  assert.deepEqual(target.getPages().slice(0, 2).map(page => page.getSize()), [{ width: 400, height: 300 }, { width: 500, height: 600 }]);
  assert.deepEqual(documents.map(doc => digest(doc.file_data)), hashes);
});

test('invalid PNG/PDF fixtures still fail validation and unsupported types do not become accepted', async () => {
  for (const [mime, bytes] of [['image/png', Buffer.alloc(600000)], ['application/pdf', Buffer.from('%PDF-1.7 invalid')], ['image/gif', Buffer.from('GIF89a')]]) {
    await assert.rejects(validateClientDocument({ ...attachment, mime_type: mime, file_data: bytes }), { code: 'INVALID_EXPEDIENTE_ATTACHMENT' });
  }
});

test('large transparent signatures remain PNG with alpha in solicitud, contract and privacy pages', async () => {
  const signature = syntheticPng(500, 500, 128);
  assert.ok(signature.length > 500 * 1024, 'signature would qualify by size if passed to optimizer');
  const bytes = await createContractPdf({
    client: { name: 'CLIENTE FICTICIO QA', contract_number: 'SIN-VALIDEZ', address: 'FICTICIO', city: 'FICTICIA' },
    contract: { start_date: '2026-11-02', end_date: '2027-10-31', total_amount: 28000, down_payment: 5000, installment_count: 12, payment_frequency: 'monthly', sales_promoter: 'PROMOTOR FICTICIO' },
    product: { name: 'Zona Rosas' }, collector: { name: 'COBRADOR FICTICIO' },
    holderSignature: signature, promoterSignature: signature,
  });
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getPageCount(), 16);
  for (const index of [1, 11, 15]) {
    const signatures = resources(pdf.getPage(index)).filter(value => value.dict.get(PDFName.of('Width'))?.asNumber() === 500);
    assert.equal(signatures.length, index === 1 ? 2 : 1);
    assert.ok(signatures.every(image => image.dict.get(PDFName.of('SMask'))));
  }
});
