// Independent full-document grammar check for the verifier's own bounded,
// locally generated corpus. No shared scanner parser/state machine and no AV
// or DB authority here. It cannot certify arbitrary customer originals.
import { createHash } from 'node:crypto';

export function verifySyntheticCsv(
  input: Uint8Array,
): { sha: Buffer; size: number } | null {
  if (input.length === 0 || input.length > 262144) return null;
  const bytes = Buffer.from(input);
  const text = bytes.toString('latin1'); // lossless byte mapping, NOT ASCII high-bit masking
  const eol = text.includes('\r') ? '\r\n' : '\n';
  const lines = text.split(eol);
  if (lines.at(-1) === '') lines.pop();
  if (lines.length < 2 || lines.length > 2048) return null;
  const headers = lines[0]!.split(',');
  const count = headers.length;
  if (count < 2 || count > 32 || count * lines.length > 32768) return null;
  const validHeader = /^[A-Za-z][A-Za-z0-9 _-]{0,62}$(?![\s\S])/;
  const validValue = /^[A-Za-z0-9][A-Za-z0-9 ._()+/-]{0,1023}$(?![\s\S])/;
  if (
    !headers.every((v) => validHeader.test(v)) ||
    new Set(headers.map((v) => v.toLowerCase())).size !== count
  )
    return null;
  for (const row of lines.slice(1)) {
    const cells = row.split(',');
    if (cells.length !== count || !cells.every((v) => validValue.test(v)))
      return null;
  }
  return {
    sha: createHash('sha256').update(bytes).digest(),
    size: bytes.length,
  };
}
