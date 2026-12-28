// Reviewed, deliberately narrow synthetic CSV profile. Never an AV verdict. A
// healthy scanner by itself cannot elevate an unsupported format into this one.
export const CSV_PROFILE = 'CSV-ASCII-1';
export const CSV_LIMIT = 256 * 1024;
const MAX_ROWS = 2048;
const MAX_COLUMNS = 32;
const MAX_FIELD = 1024;
const MAX_CELLS = 32768;

const letter = (b: number) => (b >= 65 && b <= 90) || (b >= 97 && b <= 122);
const digit = (b: number) => b >= 48 && b <= 57;

// Single pass, never holds complete file or a data row. Dialect: comma;
// exactly one newline convention; optional last newline; ASCII word headers,
// unique ignoring case; data starts with an alphanumeric (no formula prefixes).
export class M46CsvProfile {
  private size = 0;
  private rows = 0;
  private columns = 0;
  private width = 0;
  private cells = 0;
  private fieldLength = 0;
  private header = '';
  private readonly names = new Set<string>();
  private cr = false;
  private separator: 'LF' | 'CRLF' | undefined;
  private valid = true;
  private done = false;

  append(chunk: Uint8Array) {
    if (!this.valid || this.done) {
      this.valid = false;
      return;
    }
    this.size += chunk.byteLength;
    if (this.size > CSV_LIMIT) {
      this.valid = false;
      return;
    }
    for (const byte of chunk) {
      if (!this.valid) return;
      if (this.cr) {
        this.cr = false;
        if (byte !== 10) {
          this.valid = false;
          return;
        }
        this.line('CRLF');
      } else if (byte === 13) this.cr = true;
      else if (byte === 10) this.line('LF');
      else if (byte === 44) this.fieldEnd();
      else {
        const first = this.fieldLength === 0;
        this.fieldLength++;
        const alnum = letter(byte) || digit(byte);
        if (this.rows === 0) {
          this.valid =
            this.fieldLength <= 63 &&
            (first
              ? letter(byte)
              : alnum || byte === 32 || byte === 45 || byte === 95);
          if (this.valid) this.header += String.fromCharCode(byte);
        } else {
          this.valid =
            this.fieldLength <= MAX_FIELD &&
            (first
              ? alnum
              : alnum || [32, 40, 41, 43, 45, 46, 47, 95].includes(byte));
        }
      }
    }
  }

  private fieldEnd() {
    this.cells++;
    this.columns++;
    if (
      this.fieldLength === 0 ||
      this.cells > MAX_CELLS ||
      this.columns > MAX_COLUMNS
    )
      this.valid = false;
    if (this.rows === 0) {
      const name = this.header.toLowerCase();
      if (this.names.has(name)) this.valid = false;
      this.names.add(name);
      this.header = '';
    }
    this.fieldLength = 0;
  }

  private lineEnd() {
    this.fieldEnd();
    if (!this.rows) this.width = this.columns;
    this.rows++;
    if (this.width < 2 || this.width !== this.columns || this.rows > MAX_ROWS)
      this.valid = false;
    this.columns = 0;
  }

  private line(separator: 'LF' | 'CRLF') {
    if (this.separator && this.separator !== separator) this.valid = false;
    this.separator = separator;
    this.lineEnd();
  }

  finish() {
    if (this.done || this.cr) return false;
    this.done = true;
    if (this.fieldLength || this.columns) this.lineEnd();
    return this.valid && this.size > 0 && this.rows >= 2;
  }
}
