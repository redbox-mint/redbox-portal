import _ from 'lodash';
import numeral from 'numeral';
import { momentShim as moment } from '../shims/momentShim';
import { createRecordMetadataDelta, type RecordsService } from '../RecordsService';
import { RBValidationError } from '../model/RBValidationError';
import type { BrandingModel } from '../model/storage/BrandingModel';

type Document = Record<string, unknown>;
type Chronicle = (info: Document, errors?: unknown[], level?: 'debug' | 'warn') => void;

interface Dependencies {
  readonly records: Pick<RecordsService, 'getMeta' | 'updateMetaInternal'>;
  brand(id: string): BrandingModel;
}

function canonical(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function invalidIdentity(): never {
  throw new RBValidationError({ message: 'Invalid related record identity', displayErrors: [{ title: 'Processing failed' }] });
}

// Capture identity without evaluating unrelated getters on a potentially foreign record.
function snapshot<T extends object>(source: T, values: Document): T {
  const descriptors: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(source);
  for (const [key, value] of Object.entries(values)) {
    descriptors[key] = { value, enumerable: descriptors[key]?.enumerable ?? true, writable: true, configurable: true };
  }
  return Object.create(Object.getPrototypeOf(source), descriptors);
}

const literalBrand = 'metaMetadata.brandId';
const serverFields = ['revision', 'incarnationId', 'lifecycleOperationId'] as const;

function identify(record: Document, oid: string) {
  const { redboxOid, metaMetadata } = record;
  if (!canonical(oid) || (redboxOid !== undefined && redboxOid !== oid)) invalidIdentity();
  const brandId = metaMetadata && typeof metaMetadata === 'object' && 'brandId' in metaMetadata
    ? metaMetadata.brandId : undefined;
  if (brandId !== undefined && !canonical(brandId)) invalidIdentity();
  const values: Document = {};
  if ('redboxOid' in record) values.redboxOid = redboxOid;
  if (literalBrand in record) {
    if (!brandId || record[literalBrand] !== brandId) invalidIdentity();
    values[literalBrand] = brandId;
  }
  if (metaMetadata && typeof metaMetadata === 'object') {
    values.metaMetadata = snapshot(metaMetadata, brandId ? { brandId } : {});
  }
  return { redboxOid, brandId, record: snapshot(record, values) };
}

function references(source: Document, options: Document): string[] {
  const path = options.pathToRelatedOid;
  const inner = options.innerPathToRelatedOid;
  if (!canonical(path)) return [];
  const value: unknown = _.get(source, _.toPath(path));
  if (!Array.isArray(value)) return canonical(value) ? [value] : [];
  if (inner === undefined || inner === '') return value.filter(canonical);
  if (!canonical(inner)) return [];
  const segments = _.toPath(inner);
  return value.map(item => _.get(item, segments)).filter(canonical);
}

function applyTemplate(config: Document, data: { oid: string; record: Document; user: Document; options: Document }, parse: boolean) {
  const { template, field } = config;
  const render = typeof template === 'string' ? _.template(template, { imports: { imports: { moment, numeral } } }) : template;
  if (typeof render !== 'function' || typeof field !== 'string') throw new Error('Invalid related template');
  const result = render(data);
  _.set(data.record, _.toPath(field), parse ? JSON.parse(result) : result);
}

function errorType(error: unknown) {
  if (error instanceof RBValidationError) return 'RBValidationError';
  if (error instanceof SyntaxError) return 'SyntaxError';
  if (error instanceof TypeError) return 'TypeError';
  return error instanceof Error ? 'Error' : typeof error;
}

export async function runRelatedTemplates(
  input: Dependencies, relatedOid: string, source: Document, options: Document, user: Document, chronicle: Chronicle
) {
  const configured = options.templates;
  const templates: Document[] = Array.isArray(configured) ? configured : [];
  chronicle({ triggerRelatedRecordOid: relatedOid, triggerTemplateCount: templates.length });
  let oid: string | undefined;
  let phase: 'lookup' | 'brand' | 'template' | 'save' = 'lookup';
  let templateIndex: number | undefined;
  let saveOutcome: string | undefined;
  try {
    const origin = identify(source, relatedOid);
    const ids = references(origin.record, options);
    if (!ids.length) {
      chronicle({ triggerTemplateOutcome: 'no-related-records' });
      return source;
    }
    const records = input.records;
    const pre = Boolean(options.runPreSaveTriggers);
    const post = Boolean(options.runPostSaveTriggers);
    const parse = Boolean(options.parseObject);
    for (const id of ids) {
      oid = id;
      phase = 'lookup';
      saveOutcome = undefined;
      const found = await records.getMeta(oid);
      if (!found || typeof found !== 'object') {
        chronicle({ triggerTemplateOutcome: 'record-missing' });
        continue;
      }
      phase = 'brand';
      const target = identify(found, oid);
      const { brandId } = target;
      if (!brandId || (origin.brandId && origin.brandId !== brandId)) invalidIdentity();
      const resolved = input.brand(brandId);
      if (resolved?.id !== brandId) invalidIdentity();
      const brand = snapshot(resolved, { id: brandId });

      phase = 'template';
      // The internal writer uses the candidate revision for its concurrency check.
      // Capture server-owned fields before running code supplied by a template.
      const serverValues: Document = {};
      for (const field of serverFields) {
        if (field in target.record) serverValues[field] = target.record[field];
      }
      const record = snapshot(target.record, { ...serverValues, metadata: target.record.metadata });
      const serverPresence = serverFields.map(field => Object.prototype.hasOwnProperty.call(record, field));
      const previous = _.cloneDeep(record.metadata);
      for (const [index, config] of templates.entries()) {
        templateIndex = index;
        applyTemplate(config, { oid, record, user, options }, parse);
      }
      templateIndex = undefined;
      const metadata = createRecordMetadataDelta(previous, record.metadata);
      // A function template can mutate identity directly, independent of its configured field.
      phase = 'brand';
      const checked = identify(record, oid);
      if (checked.brandId !== brandId || checked.redboxOid !== target.redboxOid) invalidIdentity();
      for (const [index, field] of serverFields.entries()) {
        const descriptor = Object.getOwnPropertyDescriptor(record, field);
        if (Boolean(descriptor) !== serverPresence[index] ||
            (descriptor && (!('value' in descriptor) || !Object.is(descriptor.value, serverValues[field]))) ||
            (!descriptor && field in record)) invalidIdentity();
      }

      phase = 'save';
      const response = await records.updateMetaInternal({
        actor: { kind: 'service', id: 'TriggerService.runTemplatesOnRelatedRecord' },
        authorization: { kind: 'service' },
        mutationClass: 'full-record',
        brand, oid, record: snapshot(checked.record, serverValues), user,
        triggerPreSaveTriggers: pre, triggerPostSaveTriggers: post,
        metadata, metadataMode: 'pre-applied',
      });
      const outcome = response.outcome;
      if (outcome === 'saved' || outcome === 'saved-with-warnings' || outcome === 'not-saved' || outcome === 'unknown') {
        saveOutcome = outcome;
      }
      if (response.wasPersisted() !== true || outcome === 'not-saved' || outcome === 'unknown') {
        throw new Error('Related record was not persisted');
      }
      if (outcome === 'saved-with-warnings') {
        chronicle({
          triggerRelatedRecordOid: oid, triggerTemplateOutcome: outcome, triggerSaveRequestId: response.requestId,
        }, [], 'warn');
      }
    }
    return source;
  } catch (cause) {
    // Never propagate template text, record data or provider exception details.
    const error = new RBValidationError({
      message: phase === 'template'
        ? `Failed to run one of the string templates for oid ${oid} relatedOid ${relatedOid}`
        : `Failed to process related record for oid ${oid} relatedOid ${relatedOid} during ${phase}`,
      displayErrors: [{ title: 'Processing failed', meta: { oid, relatedOid } }],
    });
    chronicle({
      triggerRelatedRecordOid: oid, triggerTemplateSourceOid: relatedOid, triggerTemplateOutcome: 'failed',
      triggerTemplatePhase: phase, triggerTemplateIndex: templateIndex, triggerTemplateErrorType: errorType(cause),
      triggerTemplateSaveOutcome: saveOutcome,
    }, [error]);
    throw error;
  }
}
