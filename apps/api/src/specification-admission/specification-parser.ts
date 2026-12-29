import { createHash } from 'node:crypto';
import { request, type IncomingMessage } from 'node:http';
import { M46CsvProfile } from '../scan-worker/m46-profile.js';
import { verifyNarrowCsvProjection } from './csv-candidate-verification.js';
import { specificationRowRefs } from '../specifications/specification-matching.js';
import type { SourceExtraction } from '../specifications/specification-match-types.js';
import { isolatedM46, MAX_SOURCE_BYTES, PROCESS_POLICY } from './profile.js';
import type { VerifiedSource } from './processing-broker.js';

export const MAX_EXTRACTION_RESPONSE = 16 * 1024 * 1024;
const invalid = () => new Error('SPECIFICATION_PARSER_RESPONSE_INVALID');
const unavailable = () => new Error('SPECIFICATION_PARSER_UNAVAILABLE');

// The parser is a candidate producer. Reuse the previously verified deep
// lexical/structural projection validator and compare the entire physical row
// inventory independently with the exact broker-authorized bytes.
export function validatePersistableExtraction(
  runId: string,
  bytes: Buffer,
  source: VerifiedSource,
  value: unknown,
): SourceExtraction {
  if (
    source.mime !== 'text/csv' ||
    source.policy !== PROCESS_POLICY ||
    !Number.isSafeInteger(source.size) ||
    source.size < 1 ||
    source.size > MAX_SOURCE_BYTES ||
    bytes.length !== source.size ||
    createHash('sha256').update(bytes).digest('hex') !== source.sha256
  )
    throw invalid();
  const profile = new M46CsvProfile();
  profile.append(bytes);
  if (!profile.finish()) throw invalid();
  const extraction = value as SourceExtraction;
  try {
    specificationRowRefs(runId, extraction);
    if (
      extraction.original.format !== 'CSV' ||
      extraction.original.sha256 !== source.sha256 ||
      extraction.original.size_bytes !== source.size ||
      extraction.csv_encoding !== 'UTF-8' ||
      extraction.csv_delimiter !== ',' ||
      extraction.decimal_separator !== '.' ||
      extraction.sheet_names.length !== 0 ||
      extraction.page_count !== null ||
      extraction.candidates.length < 2 ||
      extraction.candidates.length > 2048
    )
      throw invalid();
    const raw = bytes.toString('ascii').match(/[^\n]*\n|[^\n]+$/g) ?? [];
    if (
      raw.length !== extraction.candidates.length ||
      extraction.candidates.some(
        (candidate, i) =>
          candidate.ordinal !== i + 1 ||
          candidate.coordinate.row_start !== i + 1 ||
          candidate.coordinate.row_end !== i + 1 ||
          candidate.coordinate.sheet !== null ||
          candidate.coordinate.page !== null ||
          candidate.original_text !== raw[i] ||
          candidate.original_cells.length < 2 ||
          candidate.original_cells.length > 32,
      )
    )
      throw invalid();
    verifyNarrowCsvProjection(extraction);
    return extraction;
  } catch {
    // No original value, raw service response, or parser error in exception.
    throw invalid();
  }
}

function parserEndpoint(env: NodeJS.ProcessEnv) {
  if (!isolatedM46(env)) throw unavailable();
  const token = env.M46_PARSER_TOKEN;
  const endpoint = env.M46_PARSER_URL;
  // No caller URL, redirects, file names, DNS-selected custom host or proxy.
  if (
    !token ||
    !/^[A-Za-z0-9_-]{43}$/.test(token) ||
    !['http://m46-parser:8000', 'http://127.0.0.1:8000'].includes(
      endpoint ?? '',
    )
  )
    throw unavailable();
  return {
    token,
    hostname:
      endpoint === 'http://m46-parser:8000' ? 'm46-parser' : '127.0.0.1',
  };
}

export async function extractPersistableCandidates(
  runId: string,
  bytes: Buffer,
  source: VerifiedSource,
  parent: AbortSignal,
): Promise<SourceExtraction> {
  const { token, hostname } = parserEndpoint(process.env);
  if (
    bytes.length !== source.size ||
    bytes.length < 1 ||
    bytes.length > MAX_SOURCE_BYTES
  )
    throw invalid();
  const signal = AbortSignal.any([parent, AbortSignal.timeout(6000)]);
  let response: IncomingMessage | undefined;
  try {
    response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = request(
        {
          hostname,
          port: 8000,
          path: '/internal/v1/m46/extract',
          method: 'POST',
          agent: false,
          signal,
          maxHeaderSize: 4096,
          headers: {
            authorization: 'Bearer ' + token,
            'content-type': 'application/octet-stream',
            'content-length': bytes.length,
            'x-source-sha256': source.sha256,
            'x-source-policy': PROCESS_POLICY,
            accept: 'application/json',
            connection: 'close',
          },
        },
        resolve,
      );
      req.once('error', () => reject(unavailable()));
      req.end(bytes);
    });
    const length = response.headers['content-length'];
    if (
      response.statusCode !== 200 ||
      response.headers['content-type'] !== 'application/json' ||
      response.headers['content-encoding'] !== undefined ||
      (length !== undefined &&
        (!/^[1-9][0-9]{0,8}$/.test(length) ||
          Number(length) > MAX_EXTRACTION_RESPONSE))
    )
      throw unavailable();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const part of response) {
      signal.throwIfAborted();
      if (!(part instanceof Uint8Array)) throw invalid();
      const chunk = Buffer.from(part);
      size += chunk.length;
      if (size > MAX_EXTRACTION_RESPONSE) throw invalid();
      chunks.push(chunk);
    }
    if (
      !response.complete ||
      !size ||
      (length !== undefined && size !== Number(length))
    )
      throw invalid();
    signal.throwIfAborted();
    const json: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        Buffer.concat(chunks, size),
      ),
    );
    return validatePersistableExtraction(runId, bytes, source, json);
  } catch {
    throw unavailable();
  } finally {
    response?.destroy();
  }
}
