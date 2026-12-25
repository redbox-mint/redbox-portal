import { currentRequestChronicle } from '../utilities/RequestChronicleContext';
import { firstValueFrom } from 'rxjs';
import { Services as services } from '../CoreService';
import { getExportJobRepository } from '../persistence/export-job/runtime';
import { BackgroundExports } from '../exports/BackgroundExports';
import type { ExportRequestContext, ExportAgendaJob } from '../exports/BackgroundExports';
import type { ExportJobRequest } from '@researchdatabox/sails-ng-common';

export { ExportServiceError, EXPORT_HEARTBEAT_MS, EXPORT_STALE_MS, EXPORT_METADATA_RETENTION_MS } from '../exports/BackgroundExports';
export type { ExportRequestContext, ExportAgendaJob } from '../exports/BackgroundExports';

export namespace Services {
  /** Background CSV lifecycle. All binary I/O stays behind the configured StorageManager disk. */
  export class Export extends services.Core.Service {
    protected override _exportedMethods = [
      'init',
      'createJob',
      'listJobs',
      'getJob',
      'deleteJob',
      'cancelJob',
      'openDownload',
      'generateCsvJob',
      'maintenanceJob',
    ];

    private readonly domain = new BackgroundExports({
      repository: () => getExportJobRepository(),
      settings: () => sails.config.record.export.background,
      disks: () => StorageManagerService,
      user: id => firstValueFrom(UsersService.getEffectiveUser(id)),
      brand: id => BrandingService.getBrandById(id),
      canRead: (path, brand, roles) => {
        const rules = PathRulesService.getRulesFromPath(path, brand);
        return rules ? PathRulesService.canRead(rules, roles, brand.name) : null;
      },
      recordType: (brand, name) => firstValueFrom(RecordTypesService.get(brand, name)),
      enqueue: (name, data) => AgendaQueueService.now(name, data),
      produce: (...args) => RecordsService.exportAllPlans(...args),
      report: (info, errors) => {
        if (currentRequestChronicle()?.isRunning) return this.updateChronicle(info, errors);
        // Return any asynchronous transport result to the shared reporting guard.
        return this.logger.error('Background export operation failed.');
      },
      accepted: operation => operation(),
    });

    public override async init() { await this.domain.init(); }
    public createJob(context: ExportRequestContext, input: ExportJobRequest, filename: string) {
      return this.domain.createJob(context, input, filename);
    }
    public listJobs(context: ExportRequestContext) { return this.domain.listJobs(context); }
    public getJob(context: ExportRequestContext, id: string) { return this.domain.getJob(context, id); }
    public deleteJob(context: ExportRequestContext, id: string) { return this.domain.deleteJob(context, id); }
    public cancelJob(context: ExportRequestContext, id: string) { return this.domain.cancelJob(context, id); }
    public openDownload(context: ExportRequestContext, id: string) { return this.domain.openDownload(context, id); }
    public generateCsvJob(job: ExportAgendaJob) { return this.domain.generateCsvJob(job); }
    public maintenanceJob(job?: ExportAgendaJob) { return this.domain.maintenanceJob(job); }
  }
}

declare global {
  const ExportService: Services.Export;
}
