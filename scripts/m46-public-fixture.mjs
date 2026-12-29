// Generated-only fixed negative fixture. No user file, no authority.
// Minimal image-only PDF (no font, text operator or OCR). A one-pixel image,
// actual xref offsets and stream lengths; no active content or real data.
export function imagePdf() {
  const content = Buffer.from('q 20 0 0 20 0 0 cm /Im0 Do Q\n', 'ascii');
  const objs = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>',
    ),
    Buffer.concat([
      Buffer.from('<< /Length ' + content.length + ' >>\nstream\n'),
      content,
      Buffer.from('endstream'),
    ]),
    Buffer.concat([
      Buffer.from(
        '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\n',
      ),
      Buffer.from([128]),
      Buffer.from('\nendstream'),
    ]),
  ];
  const pieces = [Buffer.from('%PDF-1.7\n')],
    offsets = [];
  let length = pieces[0].length;
  for (const [i, obj] of objs.entries()) {
    offsets.push(length);
    const part = Buffer.concat([
      Buffer.from(i + 1 + ' 0 obj\n'),
      obj,
      Buffer.from('\nendobj\n'),
    ]);
    pieces.push(part);
    length += part.length;
  }
  pieces.push(
    Buffer.from(
      [
        'xref',
        '0 6',
        '0000000000 65535 f ',
        ...offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n '),
        'trailer',
        '<< /Size 6 /Root 1 0 R >>',
        'startxref',
        String(length),
        '%%EOF',
        '',
      ].join('\n'),
    ),
  );
  return Buffer.concat(pieces);
}
