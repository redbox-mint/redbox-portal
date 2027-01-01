import type { FigsharePublishingConfigData } from '../../configmodels/FigsharePublishing.js';
import {
  type AnyRecord,
  type FigshareRunContext,
  type RecordModel,
  getRecordField,
} from '../../services/figshare-v2/types.js';
import type { BrandingModel } from '../../model/storage/BrandingModel.js';

/**
 * Ambient information a binding may need that cannot be read off its evaluation
 * target. Author lookup rules, for example, evaluate against a contributor object
 * rather than the record, so the brand has to be carried alongside.
 */
export interface BindingContext {
  brandId: string;
  record: AnyRecord;
}

/**
 * Resolve the brand a record belongs to. `metaMetadata.brandId` wins; `branding`
 * is the fallback. Either may hold an ID or a name, so both are probed against
 * BrandingService before giving up and returning the raw value.
 */
export interface FigshareContextInput {
  brandName(record?: Record<string, unknown>): string;
  readonly branding: {
    getBrandById(value: string): BrandingModel | undefined;
    getBrand(value: string): BrandingModel | undefined;
  };
}
export function createFigshareContext(input: FigshareContextInput) {
  function resolveBrandId(record: RecordModel): string {
    const rawBrand = String(
      record?.metaMetadata?.brandId ?? (record as Record<string, unknown>)?.branding ?? ''
    ).trim();
    if (rawBrand === '') {
      return '';
    }
    const brandingService = input.branding;
    if (brandingService?.getBrandById?.(rawBrand)?.id != null) {
      return rawBrand;
    }
    const byName = brandingService?.getBrand?.(rawBrand);
    return byName?.id == null ? rawBrand : String(byName.id);
  }

  /** Build the binding context once per payload so BrandingService is hit only once. */
  function createBindingContext(record: RecordModel): BindingContext {
    return { brandId: resolveBrandId(record), record: record as AnyRecord };
  }

  function inferRecordOid(record: RecordModel, jobId?: string): string {
    const rm = record as RecordModel & { redboxOid?: unknown; id?: unknown; oid?: unknown };
    const fromRecord = String(rm.redboxOid ?? rm.id ?? rm.oid ?? '').trim();
    if (fromRecord) {
      return fromRecord;
    }
    const fromJobId = String(jobId ?? '').match(/^([^:]+):/)?.[1] ?? '';
    return fromJobId.trim();
  }

  function createRunContext(
    record: RecordModel,
    config: FigsharePublishingConfigData,
    jobId?: string,
    triggerSource: string = 'manual'
  ): FigshareRunContext {
    const rm = record as RecordModel;
    const recordOid = inferRecordOid(rm, jobId);
    const articleId = getRecordField(rm, config.record.articleIdPath);
    const correlationId = jobId || `${recordOid || 'record'}-${Date.now()}`;
    return {
      recordOid: String(recordOid),
      brandId: String(rm.metaMetadata?.brandId ?? (record as Record<string, unknown>).branding ?? 'default'),
      brandName: input.brandName(record),
      articleId: articleId == null || articleId === '' ? undefined : String(articleId),
      jobId,
      correlationId,
      triggerSource,
    };
  }

  return { resolveBrandId, createBindingContext, createRunContext };
}
