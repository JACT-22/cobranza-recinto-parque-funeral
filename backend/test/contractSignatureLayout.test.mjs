import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { PDFArray, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { createContractPdf } from '../src/lib/contractPdf.js';

const require = createRequire(import.meta.url);
const upngModule = require('@pdf-lib/upng');
const upng = upngModule.default || upngModule;

// Artificial diagonal strokes reaching all four edges, with a transparent
// background. These are geometry fixtures, not a person's signature.
function syntheticStroke(width, height) {
  const pixels = new Uint8Array(width * height * 4);
  for (let x = 0; x < width; x++) {
    const y = Math.round(x * (height - 1) / (width - 1));
    for (const row of [y, height - 1 - y]) {
      const offset = (row * width + x) * 4;
      pixels.set([20, 30, 40, 255], offset);
    }
  }
  return Buffer.from(upng.encode([pixels.buffer], width, height, 0));
}

const identity = () => [1, 0, 0, 1, 0, 0];
function concatenate([a, b, c, d, e, f], [g, h, i, j, k, l]) {
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j,
    a * k + c * l + e, b * k + d * l + f];
}

// Inspect the actual PDF image transform, rather than assuming that the area
// constants used by the renderer describe where the exported ink was placed.
function imagePlacements(page, width, height) {
  const resources = page.node.Resources().lookup(PDFName.of('XObject'));
  const names = new Set([...(resources?.entries() || [])].filter(([, reference]) => {
    const image = page.doc.context.lookup(reference);
    return image.dict.get(PDFName.of('Subtype'))?.toString() === '/Image'
      && image.dict.get(PDFName.of('Width'))?.asNumber() === width
      && image.dict.get(PDFName.of('Height'))?.asNumber() === height
      && image.dict.get(PDFName.of('SMask'));
  }).map(([name]) => name.toString()));
  const contents = page.node.Contents();
  const streams = contents instanceof PDFArray
    ? Array.from({ length: contents.size() }, (_, i) => contents.lookup(i, PDFRawStream))
    : [contents];
  const matrices = [];
  let matrix = identity();
  let clipped = false;
  const stack = [];
  for (const stream of streams) {
    const decoded = Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
    const tokens = decoded.match(/%[^\r\n]*|\((?:\\[\s\S]|[^\\)])*\)|<(?!<)[^>]*>|\/[^\s()[\]<>/%]+|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|[^\s()[\]<>/%]+|[\[\]<>]/g) || [];
    let operands = [];
    for (const token of tokens) {
      if (token.startsWith('%')) continue;
      if (token.startsWith('/') || /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(token)) {
        operands.push(token); continue;
      }
      if (token === 'q') stack.push({ matrix: [...matrix], clipped });
      else if (token === 'Q') ({ matrix, clipped } = stack.pop());
      else if (token === 'cm') matrix = concatenate(matrix, operands.slice(-6).map(Number));
      else if (token === 'W' || token === 'W*') clipped = true;
      else if (token === 'Do' && names.has(operands.at(-1))) matrices.push({ matrix: [...matrix], clipped });
      operands = [];
    }
  }
  return matrices;
}

for (const [label, width, height] of [['wide', 640, 120], ['tall', 120, 640]]) {
  test(`${label} holder and promoter signatures clear their names and remain complete inside the solicitud columns`, async () => {
    const signature = syntheticStroke(width, height);
    const bytes = await createContractPdf({
      client: { name: 'TITULAR FICTICIO', contract_number: 'QA-GEOMETRIA', address: 'FICTICIO' },
      contract: { start_date: '2026-11-01', total_amount: 28000, down_payment: 5000,
        installment_count: 12, payment_frequency: 'monthly', sales_promoter: 'PROMOTOR FICTICIO' },
      product: { name: 'Zona Rosas' }, collector: { name: 'COBRADOR FICTICIO' },
      holderSignature: signature, holderSignedAt: '2026-11-18',
      promoterSignature: signature, promoterSignedAt: '2026-11-18',
    });
    const pdf = await PDFDocument.load(bytes);
    const page = pdf.getPage(1);
    const placements = imagePlacements(page, width, height).sort((left, right) => left.matrix[4] - right.matrix[4]);
    assert.equal(placements.length, 2, 'the solicitud draws each role exactly once, even with matching raster dimensions');
    for (const [index, { matrix: [a, b, c, d, x, y], clipped }] of placements.entries()) {
      const role = index === 0 ? 'titular' : 'promoter';
      assert.equal(b, 0); assert.equal(c, 0);
      assert.ok(a > 0 && d > 0);
      assert.ok(Math.abs(a / d - width / height) < 1e-8, `${role}: the PNG aspect ratio is unchanged`);
      assert.equal(x, index === 0 ? 118 : 280, `${role}: the image starts after its Firma label`);
      const top = page.getHeight() - y - d;
      const bottom = page.getHeight() - y;
      assert.ok(top >= 674 - 1e-8, `${role}: the complete raster clears the name row`);
      assert.ok(bottom <= 716 + 1e-8, `${role}: the complete raster clears the bottom table rule`);
      assert.ok(x + a <= (index === 0 ? 248 : 514) + 1e-8, `${role}: the full raster stays in its own column`);
      assert.equal(clipped, false, `${role}: the complete image is fitted, without a clipping path`);
    }
    assert.deepEqual(imagePlacements(pdf.getPage(2), width, height), [], 'page3 retains dates without duplicating either signature');
  });
}
