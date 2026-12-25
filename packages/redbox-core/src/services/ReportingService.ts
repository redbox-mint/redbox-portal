import { Services as services } from '../CoreService';
import { ReportingEngine, type ReportingServiceDependencies } from '../reporting/engine';
import { projectReportingMetadata, runtimeReportingRegistry } from '../reporting/runtime';
import { ReportingError, type ReportingApi, type ReportingProvider, type ReportingPrincipal } from '../reporting/types';
import type { ReportingQuery } from '../reporting/query';

export type { ReportingServiceDependencies } from '../reporting/engine';

function runtimeDependencies(): ReportingServiceDependencies {
  return {
    registry: runtimeReportingRegistry,
    provider: () => {
      const provider = sails.services[sails.config.storage.serviceName];
      if (typeof provider?.executeReporting !== 'function') throw new ReportingError('UNAVAILABLE');
      return provider as unknown as ReportingProvider;
    },
    get records() { return RecordsService; },
    project: projectReportingMetadata,
    search: (principal, core, recordType, text, offset, limit) =>
      SolrSearchService.searchReportingText(principal, core, recordType, text, offset, limit),
  };
}
export namespace Services {
  /** Safe reporting engine shared by direct callers, REST and MCP. */
  export class Reporting extends services.Core.Service implements ReportingApi {
    protected override _exportedMethods = [
      'getReportingSchema',
      'execute',
      'count',
      'group',
      'timeSeries',
      'search',
      'getRecord',
    ];
    constructor(private readonly dependencies?: ReportingServiceDependencies) {
      super();
    }
    private get engine() {
      return new ReportingEngine(this.dependencies ?? runtimeDependencies(), this.logger);
    }
    public async getReportingSchema(...args: Parameters<ReportingApi['getReportingSchema']>) {
      return this.engine.getReportingSchema(...args);
    }
    public async execute(...args: Parameters<ReportingApi['execute']>) {
      return this.engine.execute(...args);
    }
    public count(
      principal: ReportingPrincipal,
      input: Omit<Extract<ReportingQuery, { operation: 'count' }>, 'operation'>
    ) {
      return this.execute(principal, { ...input, operation: 'count' });
    }
    public group(
      principal: ReportingPrincipal,
      input: Omit<Extract<ReportingQuery, { operation: 'group' }>, 'operation'>
    ) {
      return this.execute(principal, { ...input, operation: 'group' });
    }
    public timeSeries(
      principal: ReportingPrincipal,
      input: Omit<Extract<ReportingQuery, { operation: 'time_series' }>, 'operation'>
    ) {
      return this.execute(principal, { ...input, operation: 'time_series' });
    }
    public search(
      principal: ReportingPrincipal,
      input: Omit<Extract<ReportingQuery, { operation: 'search' }>, 'operation'>
    ) {
      return this.execute(principal, { ...input, operation: 'search' });
    }
    public getRecord(
      principal: ReportingPrincipal,
      input: Omit<Extract<ReportingQuery, { operation: 'get_record' }>, 'operation'>
    ) {
      return this.execute(principal, { ...input, operation: 'get_record' });
    }
  }
}
declare global {
  let ReportingService: Services.Reporting;
}
