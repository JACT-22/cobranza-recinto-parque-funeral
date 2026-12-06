import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { mkdir, writeFile } from 'node:fs/promises';

const dir = new URL('../assets/templates/', import.meta.url);
await mkdir(dir, { recursive: true });
for (const [file, label, count] of [
  ['solicitud-original.pdf', 'Solicitud de muestra', 3],
  ['contrato-original.pdf', 'Contrato de muestra', 9],
  ['aviso-privacidad.pdf', 'Aviso de muestra', 3],
]) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= count; i++) {
    const page = doc.addPage([612, 792]);
    page.drawText(label + '  |  ' + i + ' / ' + count, {x: 32, y: 761, size: 12, font});
    page.drawText('DEMOSTRACION SIN VALIDEZ   |   Usar solo datos ficticios.', {x: 32, y: 18, size: 10, font, color: rgb(0.5,0.15,0.15)});
  }
  await writeFile(new URL(file, dir), await doc.save());
}
