export function strictJson(bytes: Uint8Array): unknown {
  const input = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  let i = 0;
  const fail = (): never => {
    throw Error('Invalid JSON');
  };
  const ws = () => {
    while (i < input.length && ' \r\n\t'.includes(input[i]!)) i++;
  };
  function string() {
    if (input[i++] !== '"') return fail();
    const start = i - 1;
    while (i < input.length) {
      const c = input[i++];
      if (c === '\\') {
        i++;
        continue;
      }
      if (c === '"') {
        const v = JSON.parse(input.slice(start, i)) as string;
        if (/[\uD800-\uDFFF]/u.test(v)) return fail();
        return v;
      }
    }
    return fail();
  }
  function value(d: number): unknown {
    if (d > 20) return fail();
    ws();
    if (input[i] === '"') return string();
    if (input[i] === '{') {
      i++;
      ws();
      const r = Object.create(null) as Record<string, unknown>;
      if (input[i] === '}') {
        i++;
        return r;
      }
      for (;;) {
        ws();
        const k = string();
        if (Object.hasOwn(r, k)) return fail();
        ws();
        if (input[i++] !== ':') return fail();
        r[k] = value(d + 1);
        ws();
        const c = input[i++];
        if (c === '}') return r;
        if (c !== ',') return fail();
      }
    }
    if (input[i] === '[') {
      i++;
      ws();
      const a: unknown[] = [];
      if (input[i] === ']') {
        i++;
        return a;
      }
      for (;;) {
        a.push(value(d + 1));
        ws();
        const c = input[i++];
        if (c === ']') return a;
        if (c !== ',') return fail();
      }
    }
    const start = i;
    while (i < input.length && !',]} \r\n\t'.includes(input[i]!)) i++;
    if (i === start) return fail();
    const token = input.slice(start, i),
      v: unknown = JSON.parse(token);
    if (typeof v === 'number') {
      if (!Number.isSafeInteger(v)) return fail();
      const m = /^-?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token);
      if (!m) return fail();
      const frac = m[2] ?? '',
        digits = m[1]! + frac;
      let zeros = 0;
      for (let j = digits.length - 1; j >= 0 && digits[j] === '0'; j--) zeros++;
      if (zeros !== digits.length && frac.length - Number(m[3] ?? '0') > zeros)
        return fail();
    }
    if (v !== null && typeof v !== 'boolean' && typeof v !== 'number')
      return fail();
    return v;
  }
  const result = value(0);
  ws();
  if (i !== input.length) return fail();
  return result;
}
