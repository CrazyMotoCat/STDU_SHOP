export type FilterRow = {
  code: string;
  operator: 'eq' | 'contains' | 'range';
  value: string;
  upper: string;
};
export const emptyFilter: FilterRow = {
  code: '',
  operator: 'eq',
  value: '',
  upper: '',
};
export const filterLimit = 40;

export function readFilters(filters: string[]) {
  const rows: FilterRow[] = [];
  for (const raw of filters) {
    const match = /^([^:]+):(eq|contains|gte|lte):([\s\S]+)$/.exec(raw);
    if (!match) {
      // Keep malformed conditions visible until the visitor repairs or removes them.
      rows.push({ ...emptyFilter, code: raw });
      continue;
    }
    const [, code = '', op, value = ''] = match;
    if (op === 'eq' || op === 'contains') {
      rows.push({ ...emptyFilter, code, operator: op, value });
      continue;
    }
    const field = op === 'gte' ? 'value' : 'upper';
    const existing = rows.find(
      (row) => row.code === code && row.operator === 'range' && !row[field],
    );
    if (existing) existing[field] = value;
    else rows.push({ ...emptyFilter, code, operator: 'range', [field]: value });
  }
  return rows;
}

// Keep decimal bounds as strings, including values beyond Number precision.
function decimal(raw: string) {
  const parts = /^(-?)([0-9]+)(?:[.,]([0-9]+))?$/.exec(raw);
  if (!parts) return undefined;
  const integer = (parts[2] ?? '').replace(/^0+(?=\d)/, '');
  const fraction = parts[3]?.replace(/0+$/, '');
  const sign = integer === '0' && !fraction ? '' : (parts[1] ?? '');
  return sign + integer + (fraction ? '.' + fraction : '');
}

function scaled(value: string) {
  const [whole = '', fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(64, '0'));
}

export type FilterError = {
  index: number;
  field: keyof FilterRow;
  message: string;
};
export function buildFilters(
  rows: FilterRow[],
): { filters: string[] } | { error: FilterError } {
  const filters: string[] = [];
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const fail = (field: keyof FilterRow, message: string) => ({
      error: { index, field, message },
    });
    const code = row.code.trim();
    if (!/^[a-z][a-z0-9_]{1,79}$/.test(code))
      return fail(
        'code',
        'Введите от 2 до 80 символов. Начните со строчной латинской буквы, далее допустимы строчные буквы, цифры и знак _.',
      );
    const entries: [string, string][] = [];
    if (row.operator === 'range') {
      const from = row.value.trim();
      const to = row.upper.trim();
      if (!from && !to)
        return fail('value', 'Укажите хотя бы одну границу диапазона.');
      const lower = decimal(from);
      const upper = decimal(to);
      const hint =
        'Введите число без единицы измерения, например 6,5. Допустимо до 64 символов.';
      if (from && (!lower || lower.length > 64)) return fail('value', hint);
      if (to && (!upper || upper.length > 64)) return fail('upper', hint);
      if (lower && upper && scaled(lower) > scaled(upper))
        return fail(
          'upper',
          'Верхняя граница меньше нижней. Проверьте значения «От» и «До».',
        );
      if (lower) entries.push(['gte', lower]);
      if (upper) entries.push(['lte', upper]);
    } else {
      if (!row.value.trim())
        return fail('value', 'Введите значение или удалите условие.');
      entries.push([row.operator, row.value.trim()]);
    }
    for (const [operator, value] of entries) {
      const key = code + ':' + operator;
      if (seen.has(key))
        return fail(
          'code',
          'Это условие уже задано для того же кода. Измените или удалите повтор.',
        );
      seen.add(key);
      const filter = key + ':' + value;
      if (filter.length > 240)
        return fail(
          'value',
          'Сократите значение. В условии допускается до 240 символов вместе с кодом и оператором.',
        );
      if (filters.length >= filterLimit)
        return fail(
          'code',
          'Допустимо до 40 условий. Каждая граница диапазона считается отдельно.',
        );
      filters.push(filter);
    }
  }
  return { filters };
}
