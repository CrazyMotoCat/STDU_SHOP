// Parse bounded JSON before conventional JSON.parse can erase duplicate member names.
// The depth cap is above every permitted DTO shape, including nested BOM references.
export function strictJson(bytes: Uint8Array): unknown {
  const input = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  let i = 0;
  const fail = (): never => {
    throw new Error('Invalid JSON');
  };
  const white = () => {
    while (i < input.length && ' \t\r\n'.includes(input[i]!)) i++;
  };
  function string(): string {
    if (input[i++] !== '"') return fail();
    const start = i - 1;
    while (i < input.length) {
      const c = input[i++];
      if (c === '\\') {
        i++;
        continue;
      }
      if (c === '"') {
        const value = JSON.parse(input.slice(start, i)) as string;
        if (/[\uD800-\uDFFF]/u.test(value)) return fail();
        return value;
      }
    }
    return fail();
  }
  function value(depth: number): unknown {
    if (depth > 20) return fail();
    white();
    if (input[i] === '"') return string();
    if (input[i] === '{') {
      i++;
      white();
      const result = Object.create(null) as Record<string, unknown>;
      if (input[i] === '}') {
        i++;
        return result;
      }
      for (;;) {
        white();
        const key = string();
        if (Object.hasOwn(result, key)) return fail();
        white();
        if (input[i++] !== ':') return fail();
        result[key] = value(depth + 1);
        white();
        const c = input[i++];
        if (c === '}') return result;
        if (c !== ',') return fail();
      }
    }
    if (input[i] === '[') {
      i++;
      white();
      const out: unknown[] = [];
      if (input[i] === ']') {
        i++;
        return out;
      }
      for (;;) {
        out.push(value(depth + 1));
        white();
        const c = input[i++];
        if (c === ']') return out;
        if (c !== ',') return fail();
      }
    }
    const start = i;
    while (i < input.length && !',]} \r\n\t'.includes(input[i]!)) i++;
    if (i === start) return fail();
    const token = input.slice(start, i);
    const atom: unknown = JSON.parse(token);
    if (typeof atom === 'number') {
      // All numeric wire fields are integers. Retain 1.0/1e0, but not a
      // mathematically fractional literal that IEEE-754 silently rounds to 1.
      if (!Number.isSafeInteger(atom)) return fail();
      const m = /^-?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token);
      if (!m) return fail();
      const frac = m[2] ?? '',
        digits = m[1]! + frac,
        exponent = Number(m[3] ?? '0');
      let trailingZeros = 0;
      for (let j = digits.length - 1; j >= 0 && digits[j] === '0'; j--)
        trailingZeros++;
      if (
        trailingZeros !== digits.length &&
        frac.length - exponent > trailingZeros
      )
        return fail();
    }
    if (
      atom !== null &&
      typeof atom !== 'boolean' &&
      (typeof atom !== 'number' || !Number.isFinite(atom))
    )
      return fail();
    return atom;
  }
  const out = value(0);
  white();
  if (i !== input.length) return fail();
  return out;
}
