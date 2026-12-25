import { ownedService } from './ownedService';
import { Services as Domain, type ReportsInput } from '../queries/Reports';
import { getReferenceRepositories } from '../persistence/runtime';
import type { SearchService } from '../SearchService';
export type { ReportConfigDto } from '../queries/Reports';
const Service = ownedService(Domain.Reports, (): ReportsInput => ({
  get graphExecution() { return RecordGraphqlService; },
  get log() { return sails.log; },
  get config() { return sails.config; },
  get reports() { return getReferenceRepositories().reports; },
  get namedQueries() { return NamedQueryService; },
  get editor() { return NamedQueryEditorService; },
  get search() { return sails.services[sails.config.search.serviceName] as unknown as SearchService; },
  portalUrl: req => BrandingService.getFullPath(req),
}));

export namespace Services {
  export import ReportConfigServiceError = Domain.ReportConfigServiceError;
  export class Reports extends Service {
    protected override _exportedMethods: string[] = [
      'bootstrapData',
      'create',
      'findAllReportsForBrand',
      'get',
      'getResults',
      'getCSVResult',
      'getReportDto',
      'listConfigs',
      'getConfig',
      'createConfig',
      'updateConfig',
      'deleteConfig',
      'previewConfig',
      'validateConfig',
      'describeQuery',
      'extractReportTemplates',
      //exported only for unit testing
      'getDataRows',
      'getCSVHeaderRow'
    ];
  }
}

declare global {
  let ReportsService: Services.Reports;
}
