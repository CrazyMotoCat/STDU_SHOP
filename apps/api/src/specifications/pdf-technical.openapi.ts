import type { OpenAPIObject } from '@nestjs/swagger';
import { SPEC_SCHEMAS } from './specifications.openapi.js';
type Schema = NonNullable<
  NonNullable<OpenAPIObject['components']>['schemas']
>[string];
const hash: Schema = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const range = (minimum: number, maximum: number): Schema => ({
  type: 'integer',
  minimum,
  maximum,
});
const ref = (name: string): Schema =>
  ({ $ref: '#/components/schemas/' + name }) as Schema;
const obj = (properties: Record<string, Schema>): Schema => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
function props(name: string): Record<string, Schema> {
  const shape = SPEC_SCHEMAS[name];
  if (!shape || !('properties' in shape) || !shape.properties)
    throw new Error('Missing isolated baseline schema');
  return shape.properties;
}
export const PDF_TECHNICAL_SCHEMAS: Record<string, Schema> = {
  SpecPdfMatchRow: obj({
    ...props('SpecMatchRow'),
    candidate: ref('SpecPdfCandidate'),
  }),
  SpecPdfPhysicalOrigin: obj({
    page: range(1, 2),
    rowStart: range(2, 2),
    rowEnd: range(2, 2),
    streamOrdinal: range(1, 2),
    objectId: range(1, 256),
    rawOffset: range(0, 967),
    rawSize: range(1, 262144),
    rawSha256: hash,
    decodedSize: range(1, 262144),
    decodedSha256: hash,
  }),
  SpecPdfHandoffSource: obj({
    ...props('SpecHandoffSource'),
    sha256: {
      ...hash,
      enum: [
        '93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1',
      ],
    },
    sizeBytes: { type: 'integer', enum: [967] },
    format: { type: 'string', enum: ['PDF'] },
    profile: { type: 'string', enum: ['PDF-TEXT-1'] },
    candidateCount: { type: 'integer', enum: [4] },
    scanReceiptSha256: hash,
    manifestSha256: hash,
    rowOriginDigest: hash,
  }),
  SpecPdfHandoffLine: obj({
    ...props('SpecHandoffLine'),
    ordinal: { type: 'integer', enum: [2, 4] },
    originGroupId: { type: 'string', nullable: true, enum: [null] },
    origin: ref('SpecPdfPhysicalOrigin'),
  }),
  SpecPdfTechnicalHandoff: obj({
    ...props('SpecTechnicalHandoff'),
    schema: {
      type: 'string',
      enum: ['R1-013-pdf-technical-handoff-isolated-v1'],
    },
    source: ref('SpecPdfHandoffSource'),
    lines: {
      type: 'array',
      items: ref('SpecPdfHandoffLine'),
      minItems: 2,
      maxItems: 2,
    },
  }),
};
