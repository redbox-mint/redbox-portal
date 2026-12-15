import { RBValidationError } from '../model/RBValidationError';
import type { RecordModel } from '../model/storage/RecordModel';

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function identity(
  record: Record<string, unknown> | undefined,
  captured?: { meta: object; brandId: string; type: string }
) {
  const oid = record?.redboxOid;
  const meta = record?.metaMetadata;
  if (!record || !meta || typeof meta !== 'object' || !('brandId' in meta) || !('type' in meta)) return;
  const { brandId, type } = captured?.meta === meta ? captured : meta;
  if (!identifier(brandId) || !identifier(type)) return;

  // Lodash paths may resolve a literal dotted key before the nested property.
  const literals: Record<string, string> = {};
  for (const [key, value] of Object.entries({ 'metaMetadata.brandId': brandId, 'metaMetadata.type': type })) {
    if (!Object.hasOwn(record, key)) continue;
    if (record[key] !== value) return;
    literals[key] = value;
  }
  return { oid, meta, brandId, type, literals };
}

// Retain other fields without invoking their getters or rereading identity accessors.
function snapshot<T extends object>(source: T, values: Record<string, unknown>): T {
  const descriptors: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(source);
  for (const [key, value] of Object.entries(values)) {
    descriptors[key] = { value, enumerable: descriptors[key]?.enumerable ?? true, writable: true, configurable: true };
  }
  return Object.create(Object.getPrototypeOf(source), descriptors);
}

export function checkedSavedRecord(
  oid: string,
  record: Record<string, unknown>,
  saved: RecordModel | undefined,
  translate: (key: string) => string,
  unavailableErrorLanguageCode = '@record-unavailable'
): RecordModel {
  const original = identity(saved);
  const candidate = saved === record || !original ? original : identity(record, original);
  if (
    !identifier(oid) ||
    !saved ||
    !original ||
    !candidate ||
    original.oid !== oid ||
    (candidate.oid !== undefined && candidate.oid !== oid) ||
    original.brandId !== candidate.brandId ||
    original.type !== candidate.type
  ) {
    const detail = translate(unavailableErrorLanguageCode);
    throw new RBValidationError({
      message: detail,
      problemKind: 'processing',
      displayErrors: [
        {
          code: 'record-unavailable',
          title: unavailableErrorLanguageCode.startsWith('@')
            ? unavailableErrorLanguageCode
            : '@record-save-pre-save-processing-failed',
          detail,
        },
      ],
    });
  }
  const { meta, brandId, type, literals } = original;
  return snapshot(saved, { ...literals, redboxOid: oid, metaMetadata: snapshot(meta, { brandId, type }) });
}
