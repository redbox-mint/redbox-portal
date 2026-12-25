import { resolveDoiPublishingBrand } from './config';
import * as domain from './owned-context';
export { createBindingContext, createRunContext } from './owned-context';

type Mapping = Parameters<typeof domain.createDoiMappingRecord>;
export function createDoiMappingRecord(record: Mapping[0], options: Mapping[1], dependencies?: Mapping[2]) {
  return domain.createDoiMappingRecord(record, options, dependencies ?? {
    brand: resolveDoiPublishingBrand,
    enrich: (...args) => RecordsService.enrichWithRelatedMetadata(...args),
  });
}
