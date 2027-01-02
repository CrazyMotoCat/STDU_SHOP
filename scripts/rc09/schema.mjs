// Canonical order for *whole* PostgreSQL TOC entries. We never split SQL into
// lines for equality, rewrite DDL, drop ACLs, or execute the rendered SQL.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { hash } from './bundle.mjs';
import { temp, cleanup, put } from './storage.mjs';
export function orderToc(list) {
  const entries = [],
    ids = new Set(),
    labels = new Set();
  for (const line of list.split('\n')) {
    if (line.startsWith(';') || line === '') continue;
    const match = /^([1-9][0-9]*); [0-9]+ [0-9]+ (.+)$/.exec(line);
    assert(
      match && !ids.has(match[1]) && !labels.has(match[2]),
      'ambiguous PostgreSQL TOC',
    );
    ids.add(match[1]);
    labels.add(match[2]);
    entries.push({ line, label: match[2] });
  }
  assert(entries.length > 0, 'empty schema TOC');
  const sorted = [...entries].sort((a, b) =>
    a.label < b.label ? -1 : a.label > b.label ? 1 : 0,
  );
  return {
    original: entries.map((x) => x.line).join('\n') + '\n',
    ordered: sorted.map((x) => x.line).join('\n') + '\n',
    labels: sorted.map((x) => x.label).join('\n'),
    count: entries.length,
  };
}
export async function canonicalSchema(archive, restore, canClean) {
  const tempDir = temp('schema');
  try {
    const list = orderToc(
      (await restore(['--schema-only', '--list'], archive)).toString('utf8'),
    );
    put(tempDir, 'original.list', Buffer.from(list.original));
    put(tempDir, 'canonical.list', Buffer.from(list.ordered));
    const args = ['--schema-only', '--file=-', '--restrict-key=RC09TESTSCHEMA'];
    const normal = await restore(args, archive);
    // Verify that the list covers absolutely everything emitted by native
    // pg_restore, including session framing and original object definitions.
    const original = await restore(
      [...args, '-L', join(tempDir.path, 'original.list')],
      archive,
    );
    assert(
      normal.equals(original),
      'native list replay lost or changed schema contents',
    );
    const sql = await restore(
      [...args, '-L', join(tempDir.path, 'canonical.list')],
      archive,
    );
    return {
      shape: { ddl: hash(sql), entries: list.count, toc: hash(list.labels) },
      sql: sql.toString('utf8'),
    };
  } finally {
    if (canClean()) cleanup(tempDir);
  }
}
export function schemaDifference(a, b) {
  const aa = a.split('\n'),
    bb = b.split('\n');
  let i = 0;
  while (i < aa.length && i < bb.length && aa[i] === bb[i]) i++;
  // Only print an allowlisted object label and a SQL command category, not
  // function bodies, application data, IDs, key material or archive contents.
  const info = (lines) => {
    const h =
      lines
        .slice(0, i + 1)
        .reverse()
        .find((s) => s.startsWith('-- Name: ')) ?? 'schema framing';
    const label = h.replace(/[^A-Za-z0-9_ :;().,*-]/g, '?').slice(0, 200);
    const kind =
      /^\s*(CREATE|ALTER|GRANT|REVOKE|SET|COMMENT|CONSTRAINT|SELECT)\b/i.exec(
        lines[i] ?? '',
      )?.[1] ?? 'other';
    return label + ' / ' + kind;
  };
  return (
    'different native schema definitions at rendered line ' +
    (i + 1) +
    '; source ' +
    info(aa) +
    '; target ' +
    info(bb)
  );
}
