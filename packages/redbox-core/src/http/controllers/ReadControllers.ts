import type { DatastreamReadInput } from '../actions/datastreamReads';
import { datastreamReadAction } from '../fastify/datastreamReads';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { defineController } from '../controllers';
import { readAction } from '../fastify/readActions';
import { resolvedRequestContract } from '../fastify/validation';
import { requestPathname } from '../fastify/router';
import * as r from '../actions/recordReads';
import * as q from '../actions/queryReads';
import * as s from '../actions/recordSchemaReads';
import { RecordController, type RecordControllerInput, recordController } from './webservice/RecordController';
import {
  RecordReferenceController,
  type RecordReferenceControllerInput,
  recordReferenceController,
} from './ReferenceControllers';

import { executeGraphql, explore, type ExplorerReadInput, type GraphqlReadInput } from '../actions/editorReads';

function dispatchQuery(request: FastifyRequest, reply: FastifyReply, target: q.QueryTarget) {
  return readAction(request, reply,
    (facts, valid) => q.queryRead(facts, valid, target),
    (facts, error) => q.queryReadFailure(facts, error, target));
}

export type ApiRecordGraphqlReadControllerInput = GraphqlReadInput;
export class ApiRecordGraphqlReadController {
  constructor(protected readonly input: ApiRecordGraphqlReadControllerInput) {}
  async execute(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(request, reply, facts => executeGraphql(this.input, facts, resolvedRequestContract(request)), undefined, true);
  }
}
export const apiRecordGraphqlReadController = defineController({
  name: 'webservice/RecordGraphqlController',
  actions: ['execute'],
  create: (input: ApiRecordGraphqlReadControllerInput) => new ApiRecordGraphqlReadController(input),
});

export type ApiReportReadControllerInput = q.ApiReportReadInput;
export class ApiReportReadController {
  constructor(protected readonly input: ApiReportReadControllerInput) {}
  async executeNamedQuery(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/ReportController', action: 'executeNamedQuery', input: this.input });
  }
  async listConfigs(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/ReportController', action: 'listConfigs', input: this.input });
  }
  async previewConfig(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/ReportController', action: 'previewConfig', input: this.input });
  }
  async getConfig(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/ReportController', action: 'getConfig', input: this.input });
  }
  async validateConfig(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/ReportController', action: 'validateConfig', input: this.input });
  }
}
export const apiReportReadController = defineController({
  name: 'webservice/ReportController',
  actions: ['executeNamedQuery', 'listConfigs', 'previewConfig', 'getConfig', 'validateConfig'],
  create: (input: ApiReportReadControllerInput) => new ApiReportReadController(input),
});

export type ReportReadControllerInput = q.ReportReadInput;
export class ReportReadController {
  constructor(protected readonly input: ReportReadControllerInput) {}
  async listConfigs(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'ReportController', action: 'listConfigs', input: this.input });
  }
  async previewConfig(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'ReportController', action: 'previewConfig', input: this.input });
  }
  async getConfig(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'ReportController', action: 'getConfig', input: this.input });
  }
  async get(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'ReportController', action: 'get', input: this.input });
  }
  async getResults(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'ReportController', action: 'getResults', input: this.input });
  }
  async downloadCSV(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'ReportController', action: 'downloadCSV', input: this.input });
  }
}
export const reportReadController = defineController({
  name: 'ReportController',
  actions: ['listConfigs', 'previewConfig', 'getConfig', 'get', 'getResults', 'downloadCSV'],
  create: (input: ReportReadControllerInput) => new ReportReadController(input),
});

export type ApiNamedQueryReadControllerInput = q.ApiNamedQueryReadInput & ExplorerReadInput;
export class ApiNamedQueryReadController {
  constructor(protected readonly input: ApiNamedQueryReadControllerInput) {}
  async listQueries(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/NamedQueryController', action: 'listQueries', input: this.input });
  }
  async getCollections(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/NamedQueryController', action: 'getCollections', input: this.input });
  }
  async getQuery(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/NamedQueryController', action: 'getQuery', input: this.input });
  }
  async savedExplorations(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(request, reply, facts => explore(this.input, facts, resolvedRequestContract(request), 'savedExplorations'), undefined, true);
  }
  async prepareSavedExploration(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(request, reply, facts => explore(this.input, facts, resolvedRequestContract(request), 'prepareSavedExploration'), undefined, true);
  }
  async preparePromotion(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(request, reply, facts => explore(this.input, facts, resolvedRequestContract(request), 'preparePromotion'), undefined, true);
  }
}
export const apiNamedQueryReadController = defineController({
  name: 'webservice/NamedQueryController',
  actions: ['listQueries', 'getCollections', 'getQuery', 'savedExplorations', 'prepareSavedExploration', 'preparePromotion'],
  create: (input: ApiNamedQueryReadControllerInput) => new ApiNamedQueryReadController(input),
});

export type ApiHarvestRunReadControllerInput = q.ApiHarvestRunReadInput;
export class ApiHarvestRunReadController {
  constructor(protected readonly input: ApiHarvestRunReadControllerInput) {}
  async listRuns(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/HarvestRunController', action: 'listRuns', input: this.input });
  }
  async getRun(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/HarvestRunController', action: 'getRun', input: this.input });
  }
  async listRunEvents(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/HarvestRunController', action: 'listRunEvents', input: this.input });
  }
  async getStatistics(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/HarvestRunController', action: 'getStatistics', input: this.input });
  }
  async listRunChunks(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/HarvestRunController', action: 'listRunChunks', input: this.input });
  }
}
export const apiHarvestRunReadController = defineController({
  name: 'webservice/HarvestRunController',
  actions: ['listRuns', 'getRun', 'listRunEvents', 'getStatistics', 'listRunChunks'],
  create: (input: ApiHarvestRunReadControllerInput) => new ApiHarvestRunReadController(input),
});

export type ApiSiemReadControllerInput = q.ApiSiemReadInput;
export class ApiSiemReadController {
  constructor(protected readonly input: ApiSiemReadControllerInput) {}
  async getConfig(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/SiemController', action: 'getConfig', input: this.input });
  }
  async getEvents(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/SiemController', action: 'getEvents', input: this.input });
  }
  async getDeliveryStatus(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/SiemController', action: 'getDeliveryStatus', input: this.input });
  }
}
export const apiSiemReadController = defineController({
  name: 'webservice/SiemController',
  actions: ['getConfig', 'getEvents', 'getDeliveryStatus'],
  create: (input: ApiSiemReadControllerInput) => new ApiSiemReadController(input),
});

export type ApiSearchReadControllerInput = q.ApiSearchReadInput;
export class ApiSearchReadController {
  constructor(protected readonly input: ApiSearchReadControllerInput) {}
  async search(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/SearchController', action: 'search', input: this.input });
  }
}
export const apiSearchReadController = defineController({
  name: 'webservice/SearchController',
  actions: ['search'],
  create: (input: ApiSearchReadControllerInput) => new ApiSearchReadController(input),
});

export type ApiIntegrationAuditReadControllerInput = q.ApiIntegrationAuditReadInput;
export class ApiIntegrationAuditReadController {
  constructor(protected readonly input: ApiIntegrationAuditReadControllerInput) {}
  async getAuditLog(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'webservice/IntegrationAuditController', action: 'getAuditLog', input: this.input });
  }
}
export const apiIntegrationAuditReadController = defineController({
  name: 'webservice/IntegrationAuditController',
  actions: ['getAuditLog'],
  create: (input: ApiIntegrationAuditReadControllerInput) => new ApiIntegrationAuditReadController(input),
});

export type RecordAuditReadControllerInput = q.RecordAuditReadInput;
export class RecordAuditReadController {
  constructor(protected readonly input: RecordAuditReadControllerInput) {}
  async getAuditData(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'RecordAuditController', action: 'getAuditData', input: this.input });
  }
  async getPermissionsData(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'RecordAuditController', action: 'getPermissionsData', input: this.input });
  }
  async getIntegrationAuditData(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'RecordAuditController', action: 'getIntegrationAuditData', input: this.input });
  }
  async getIntegrationStatusData(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return dispatchQuery(request, reply, { controller: 'RecordAuditController', action: 'getIntegrationStatusData', input: this.input });
  }
}
export const recordAuditReadController = defineController({
  name: 'RecordAuditController',
  actions: ['getAuditData', 'getPermissionsData', 'getIntegrationAuditData', 'getIntegrationStatusData'],
  create: (input: RecordAuditReadControllerInput) => new RecordAuditReadController(input),
});

export type ApiRecordReadControllerInput = r.RecordReadInput &
  RecordControllerInput & { readonly downloads: DatastreamReadInput };
export class ApiRecordReadController extends RecordController {
  constructor(protected readonly input: ApiRecordReadControllerInput) {
    super(input);
  }
  listDatastreams(request: FastifyRequest, reply: FastifyReply) {
    return datastreamReadAction(request, reply, this.input.downloads, 'listDatastreams', false);
  }
  getDataStream(request: FastifyRequest, reply: FastifyReply) {
    return datastreamReadAction(request, reply, this.input.downloads, 'getDataStream', false);
  }
  async listRecords(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) => r.listRecords(this.input, facts, valid),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      false
    );
  }
  async listDeletedRecords(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) => r.listDeletedRecords(this.input, facts, valid),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      false
    );
  }
  async getRecordAudit(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) => r.getRecordAudit(this.input, facts, valid, false),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      false
    );
  }
  async getDeletedRecord(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) => r.getDeletedRecord(this.input, facts, valid, false),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      false
    );
  }
  async getObjectMeta(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) => r.getObjectMeta(this.input, facts, valid, false),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      false
    );
  }
  async getPermissions(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) => r.getPermissions(this.input, facts, valid, false),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      false
    );
  }
}
export const apiRecordReadController = defineController({
  name: 'webservice/RecordController',
  actions: [
    ...recordController.actions,
    'listDatastreams',
    'getDataStream',
    'listRecords',
    'listDeletedRecords',
    'getRecordAudit',
    'getDeletedRecord',
    'getObjectMeta',
    'getPermissions',
  ],
  create: (input: ApiRecordReadControllerInput) => new ApiRecordReadController(input),
});

export type RecordReadControllerInput = r.RecordReadInput &
  RecordReferenceControllerInput & { readonly downloads: DatastreamReadInput };
export class RecordReadController extends RecordReferenceController {
  constructor(protected readonly input: RecordReadControllerInput) {
    super(input);
  }
  protected attachmentNotFound(_request: FastifyRequest, _reply: FastifyReply): (() => Promise<unknown>) | undefined {
    return undefined;
  }
  doAttachment(request: FastifyRequest, reply: FastifyReply) {
    return datastreamReadAction(
      request,
      reply,
      this.input.downloads,
      'doAttachment',
      true,
      this.attachmentNotFound(request, reply)
    );
  }
  getAttachments(request: FastifyRequest, reply: FastifyReply) {
    return datastreamReadAction(request, reply, this.input.downloads, 'getAttachments', true);
  }
  getDataStream(request: FastifyRequest, reply: FastifyReply) {
    return datastreamReadAction(
      request,
      reply,
      this.input.downloads,
      'getDataStream',
      true,
      this.attachmentNotFound(request, reply)
    );
  }
  async getRecordList(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) => r.getRecordList(this.input, facts, valid),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      false
    );
  }
  async getDeletedRecordList(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      facts => r.getDeletedRecordList(this.input, facts, resolvedRequestContract(request)),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      true
    );
  }
  async getMeta(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) => r.getMeta(this.input, facts, valid, true),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      false
    );
  }
  async getMetaDefault(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) => r.getMetaDefault(this.input, facts, valid, true),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      false
    );
  }
  async getDeletedRecord(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) => r.getDeletedRecord(this.input, facts, valid, true),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      false
    );
  }
  async getPermissions(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) => r.getPermissions(this.input, facts, valid, true),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      false
    );
  }
  async getRelatedRecords(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) => r.getRelatedRecords(this.input, facts, valid, true),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      false
    );
  }
  async search(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) => r.search(this.input, facts, valid, true),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      false
    );
  }
  async listWorkspaces(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) => r.listWorkspaces(this.input, facts, valid, true),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      false
    );
  }
}
export const recordReadController = defineController({
  name: 'RecordController',
  actions: [
    ...recordReferenceController.actions,
    'doAttachment',
    'getAttachments',
    'getDataStream',
    'getRecordList',
    'getDeletedRecordList',
    'getMeta',
    'getMetaDefault',
    'getDeletedRecord',
    'getPermissions',
    'getRelatedRecords',
    'search',
    'listWorkspaces',
  ],
  create: (input: RecordReadControllerInput) => new RecordReadController(input),
});

export type ApiExportReadControllerInput = r.RecordReadInput;
export class ApiExportReadController {
  constructor(protected readonly input: ApiExportReadControllerInput) {}
  async downloadRecs(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) => r.downloadRecs(this.input, facts, valid, false),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      false
    );
  }
}
export const apiExportReadController = defineController({
  name: 'webservice/ExportController',
  actions: ['downloadRecs'],
  create: (input: ApiExportReadControllerInput) => new ApiExportReadController(input),
});

export type ExportReadControllerInput = r.RecordReadInput;
export class ExportReadController {
  constructor(protected readonly input: ExportReadControllerInput) {}
  async downloadRecs(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) => r.downloadRecs(this.input, facts, valid, false),
      (facts, error) => r.recordReadFailure(this.input, facts, error),
      false
    );
  }
}
export const exportReadController = defineController({
  name: 'ExportController',
  actions: ['downloadRecs'],
  create: (input: ExportReadControllerInput) => new ExportReadController(input),
});

export type ApiRecordSchemaReadControllerInput = s.RecordSchemaReadInput;
export class ApiRecordSchemaReadController {
  constructor(protected readonly input: ApiRecordSchemaReadControllerInput) {}
  async create(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) =>
        s.create(
          this.input,
          { ...facts, path: requestPathname(request.raw.url ?? request.url)! },
          resolvedRequestContract(request)
        ),
      undefined,
      true
    );
  }
  async update(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) =>
        s.update(
          this.input,
          { ...facts, path: requestPathname(request.raw.url ?? request.url)! },
          resolvedRequestContract(request)
        ),
      undefined,
      true
    );
  }
  async immutable(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    return readAction(
      request,
      reply,
      (facts, valid) =>
        s.immutable(
          this.input,
          { ...facts, path: requestPathname(request.raw.url ?? request.url)! },
          resolvedRequestContract(request)
        ),
      undefined,
      true
    );
  }
}
export const apiRecordSchemaReadController = defineController({
  name: 'webservice/RecordSchemaController',
  actions: ['create', 'update', 'immutable'],
  create: (input: ApiRecordSchemaReadControllerInput) => new ApiRecordSchemaReadController(input),
});
