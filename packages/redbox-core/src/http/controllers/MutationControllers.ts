import { nativeExportJob } from '../fastify/exportJobs';
import type { ExportJobsInput } from '../actions/exportJobs';
import { nativeGeneration, type NativeGenerationInput } from '../fastify/generationLaunch';
import { nativeFormGrants } from '../fastify/formDelivery';
import { formRowSigner } from '../../utilities/FormSaveMetadata';
import { bulk } from '../actions/bulkDeletedRecords';
import { related, party, partyActionFailure, type RelatedInput, type PartyInput, type PartyTicket } from '../actions/recordActions';
import { assist, type NamedAssistance, type ReportAssistance } from '../actions/queryAssistance';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { defineController } from '../controllers';
import { readAction } from '../fastify/readActions';
import { resolvedRequestContract } from '../fastify/validation';
import * as r from '../actions/recordMutations';
import * as c from '../actions/configurationWrites';
import * as q from '../actions/queryWrites';
import * as h from '../actions/harvestMutations';
import * as a from '../actions/configuredActions';
import * as reads from './ReadControllers';
import * as refs from './ReferenceControllers';

export type ApiRecordMutationControllerInput = r.RecordMutationInput & RelatedInput &
  h.HarvestMutationInput &
  reads.ApiRecordReadControllerInput;
export class ApiRecordMutationController extends reads.ApiRecordReadController {
  constructor(protected readonly input: ApiRecordMutationControllerInput) {
    super(input);
  }
  create(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'create', false),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  updateObjectMeta(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'updateObjectMeta', false),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  deleteRecord(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'deleteRecord', false),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  restoreRecord(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'restoreRecord', false),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  destroyDeletedRecord(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'destroyDeletedRecord', false),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  transitionWorkflow(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'transitionWorkflow', false),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  addUserEdit(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'addUserEdit', false),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  removeUserEdit(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'removeUserEdit', false),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  addUserView(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'addUserView', false),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  removeUserView(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'removeUserView', false),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  addRoleEdit(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'addRoleEdit', false),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  removeRoleEdit(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'removeRoleEdit', false),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  addRoleView(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'addRoleView', false),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  removeRoleView(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'removeRoleView', false),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  harvest(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => h.harvest(this.input, facts, contract),
      (facts, error) => h.harvestMutationFailure(this.input, facts, error),
      true
    );
  }
  legacyHarvest(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => h.legacyHarvest(this.input, facts, contract),
      (facts, error) => h.harvestMutationFailure(this.input, facts, error),
      true
    );
  }
  getResolved(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(request, reply, facts => related(facts, this.input, contract, false), undefined, true);
  }
}
export const apiRecordMutationController = defineController({
  name: 'webservice/RecordController',
  actions: [
    ...reads.apiRecordReadController.actions,
    'getResolved',
    'create',
    'updateObjectMeta',
    'deleteRecord',
    'restoreRecord',
    'destroyDeletedRecord',
    'transitionWorkflow',
    'addUserEdit',
    'removeUserEdit',
    'addUserView',
    'removeUserView',
    'addRoleEdit',
    'removeRoleEdit',
    'addRoleView',
    'removeRoleView',
    'harvest',
    'legacyHarvest',
  ],
  create: (input: ApiRecordMutationControllerInput) => new ApiRecordMutationController(input),
});

export type RecordMutationControllerInput = r.RecordMutationInput & RelatedInput & reads.RecordReadControllerInput;
export class RecordMutationController extends reads.RecordReadController {
  constructor(protected readonly input: RecordMutationControllerInput) {
    super(input);
  }
  create(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'create', true, {
        grants: () => nativeFormGrants(request, this.input.routeForms),
        sign: oid => formRowSigner({ session: request.session }, oid),
      }),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  update(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'updateMeta', true, {
        grants: () => nativeFormGrants(request, this.input.routeForms),
        sign: oid => formRowSigner({ session: request.session }, oid),
      }),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  delete(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'deleteRecord', true, {
        grants: () => nativeFormGrants(request, this.input.routeForms),
        sign: oid => formRowSigner({ session: request.session }, oid),
      }),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  restoreRecord(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'restoreRecord', true, {
        grants: () => nativeFormGrants(request, this.input.routeForms),
        sign: oid => formRowSigner({ session: request.session }, oid),
      }),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  destroyDeletedRecord(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'destroyDeletedRecord', true, {
        grants: () => nativeFormGrants(request, this.input.routeForms),
        sign: oid => formRowSigner({ session: request.session }, oid),
      }),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  stepTo(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => r.mutate(this.input, facts, contract, 'transitionWorkflow', true, {
        grants: () => nativeFormGrants(request, this.input.routeForms),
        sign: oid => formRowSigner({ session: request.session }, oid),
      }),
      (facts, error) => r.recordMutationFailure(this.input, facts, error),
      true
    );
  }
  resolveRelatedMetadata(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(request, reply, facts => related(facts, this.input, contract, true), undefined, true);
  }
  bulkDeletedRecords(request: FastifyRequest, reply: FastifyReply) {
    return readAction(request, reply, facts => bulk(facts, this.input, isJson(request)), undefined, true);
  }
}
export const recordMutationController = defineController({
  name: 'RecordController',
  actions: [
    ...reads.recordReadController.actions,
    'resolveRelatedMetadata',
    'bulkDeletedRecords',
    'create',
    'update',
    'delete',
    'restoreRecord',
    'destroyDeletedRecord',
    'stepTo',
  ],
  create: (input: RecordMutationControllerInput) => new RecordMutationController(input),
});

export type ApiAppConfigMutationControllerInput = Pick<c.ConfigurationWriteInput, 'appConfigs'> &
  refs.AppConfigControllerInput;
export class ApiAppConfigMutationController extends refs.AppConfigController {
  constructor(protected readonly input: ApiAppConfigMutationControllerInput) {
    super(input);
  }
  saveAppConfig(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.saveAppConfig(this.input, facts, contract),
      (facts, error) => c.configurationWriteFailure(facts, error, false, false, 'saveAppConfig', false),
      true
    );
  }
  resetAppConfig(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.resetAppConfig(this.input, facts, contract),
      (facts, error) => c.configurationWriteFailure(facts, error, false, false, 'resetAppConfig', false),
      true
    );
  }
}
export const apiAppConfigMutationController = defineController({
  name: 'webservice/AppConfigController',
  actions: [...refs.appConfigController.actions, 'saveAppConfig', 'resetAppConfig'],
  create: (input: ApiAppConfigMutationControllerInput) => new ApiAppConfigMutationController(input),
});

export type AppConfigMutationControllerInput = Pick<c.ConfigurationWriteInput, 'appConfigs'> &
  refs.AppConfigFormControllerInput;
export class AppConfigMutationController extends refs.AppConfigFormController {
  constructor(protected readonly input: AppConfigMutationControllerInput) {
    super(input);
  }
  saveAppConfig(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.saveAppConfig(this.input, facts, contract, true),
      (facts, error) => c.configurationWriteFailure(facts, error, false, true, 'saveAppConfig', false),
      true
    );
  }
}
export const appConfigMutationController = defineController({
  name: 'AppConfigController',
  actions: [...refs.appConfigFormController.actions, 'saveAppConfig'],
  create: (input: AppConfigMutationControllerInput) => new AppConfigMutationController(input),
});

export type ApiTranslationMutationControllerInput = Pick<
  c.ConfigurationWriteInput,
  'translations' | 'reloadTranslations'
> &
  refs.TranslationControllerInput;
export class ApiTranslationMutationController extends refs.TranslationController {
  constructor(protected readonly input: ApiTranslationMutationControllerInput) {
    super(input);
  }
  setEntry(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.setEntry(this.input, facts, contract),
      (facts, error) => c.configurationWriteFailure(facts, error, false, false, 'setEntry', false),
      true
    );
  }
  deleteEntry(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.deleteEntry(this.input, facts, contract),
      (facts, error) => c.configurationWriteFailure(facts, error, false, false, 'deleteEntry', false),
      true
    );
  }
  setBundle(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.setBundle(this.input, facts, contract),
      (facts, error) => c.configurationWriteFailure(facts, error, false, false, 'setBundle', false),
      true
    );
  }
  updateBundleEnabled(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.updateBundleEnabled(this.input, facts, contract),
      (facts, error) => c.configurationWriteFailure(facts, error, false, false, 'updateBundleEnabled', false),
      true
    );
  }
}
export const apiTranslationMutationController = defineController({
  name: 'webservice/TranslationController',
  actions: [...refs.translationController.actions, 'setEntry', 'deleteEntry', 'setBundle', 'updateBundleEnabled'],
  create: (input: ApiTranslationMutationControllerInput) => new ApiTranslationMutationController(input),
});

export type TranslationMutationControllerInput = Pick<
  c.ConfigurationWriteInput,
  'translations' | 'reloadTranslations'
> &
  refs.BrowserTranslationControllerInput;
export class TranslationMutationController extends refs.BrowserTranslationController {
  constructor(protected readonly input: TranslationMutationControllerInput) {
    super(input);
  }
  setEntryApp(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.setEntry(this.input, facts, contract, true),
      (facts, error) => c.configurationWriteFailure(facts, error, false, true, 'setEntryApp', true),
      true
    );
  }
  setBundleApp(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.setBundle(this.input, facts, contract, true),
      (facts, error) => c.configurationWriteFailure(facts, error, false, true, 'setBundleApp', true),
      true
    );
  }
}
export const translationMutationController = defineController({
  name: 'TranslationController',
  actions: [...refs.browserTranslationController.actions, 'setEntryApp', 'setBundleApp'],
  create: (input: TranslationMutationControllerInput) => new TranslationMutationController(input),
});

export type ApiDashboardMutationControllerInput = Pick<c.ConfigurationWriteInput, 'dashboardConfig'> &
  refs.DashboardConfigControllerInput;
export class ApiDashboardMutationController extends refs.DashboardConfigController {
  constructor(protected readonly input: ApiDashboardMutationControllerInput) {
    super(input);
  }
  saveWorkflowTarget(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.saveWorkflowTarget(this.input, facts, contract),
      (facts, error) => c.configurationWriteFailure(facts, error, true, false, 'saveWorkflowTarget', false),
      true
    );
  }
  saveViewTarget(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.saveViewTarget(this.input, facts, contract),
      (facts, error) => c.configurationWriteFailure(facts, error, true, false, 'saveViewTarget', false),
      true
    );
  }
  validateSettings(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.validateSettings(this.input, facts, contract),
      (facts, error) => c.configurationWriteFailure(facts, error, true, false, 'validateSettings', false),
      true
    );
  }
  previewCopy(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.previewCopy(this.input, facts, contract),
      (facts, error) => c.configurationWriteFailure(facts, error, true, false, 'previewCopy', false),
      true
    );
  }
  applyCopy(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.applyCopy(this.input, facts, contract),
      (facts, error) => c.configurationWriteFailure(facts, error, true, false, 'applyCopy', false),
      true
    );
  }
  retiredOperation(request: FastifyRequest, reply: FastifyReply) {
    return readAction(
      request,
      reply,
      () => Promise.resolve(c.retiredOperation()),
      (facts, error) => c.configurationWriteFailure(facts, error, true, false, 'retiredOperation', false),
      true
    );
  }
}
export const apiDashboardMutationController = defineController({
  name: 'webservice/DashboardConfigController',
  actions: [
    ...refs.dashboardConfigController.actions,
    'saveWorkflowTarget',
    'saveViewTarget',
    'validateSettings',
    'previewCopy',
    'applyCopy',
  ],
  create: (input: ApiDashboardMutationControllerInput) => new ApiDashboardMutationController(input),
});

export type DashboardMutationControllerInput = Pick<c.ConfigurationWriteInput, 'dashboardConfig'> &
  refs.DashboardConfigControllerInput;
export class DashboardMutationController extends refs.DashboardConfigController {
  constructor(protected readonly input: DashboardMutationControllerInput) {
    super(input);
  }
  saveWorkflowTarget(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.saveWorkflowTarget(this.input, facts, contract),
      (facts, error) => c.configurationWriteFailure(facts, error, true, true, 'saveWorkflowTarget', false),
      true
    );
  }
  saveViewTarget(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.saveViewTarget(this.input, facts, contract),
      (facts, error) => c.configurationWriteFailure(facts, error, true, true, 'saveViewTarget', false),
      true
    );
  }
  validateSettings(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.validateSettings(this.input, facts, contract),
      (facts, error) => c.configurationWriteFailure(facts, error, true, true, 'validateSettings', false),
      true
    );
  }
  previewCopy(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.previewCopy(this.input, facts, contract),
      (facts, error) => c.configurationWriteFailure(facts, error, true, true, 'previewCopy', false),
      true
    );
  }
  applyCopy(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => c.applyCopy(this.input, facts, contract),
      (facts, error) => c.configurationWriteFailure(facts, error, true, true, 'applyCopy', false),
      true
    );
  }
}
export const dashboardMutationController = defineController({
  name: 'DashboardConfigController',
  actions: [
    ...refs.browserDashboardConfigController.actions,
    'saveWorkflowTarget',
    'saveViewTarget',
    'validateSettings',
    'previewCopy',
    'applyCopy',
  ],
  create: (input: DashboardMutationControllerInput) => new DashboardMutationController(input),
});

export type ApiNamedQueryMutationControllerInput = q.NamedWrite & NamedAssistance & reads.ApiNamedQueryReadControllerInput;
export class ApiNamedQueryMutationController extends reads.ApiNamedQueryReadController {
  constructor(protected readonly input: ApiNamedQueryMutationControllerInput) {
    super(input);
  }
  reviewUpdate(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(request, reply, facts =>
      assist(facts, this.input, { ...contract, method: 'post', action: 'reviewUpdate' }), undefined, true);
  }
  graphqlSchema(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(request, reply, facts =>
      assist(facts, this.input, { ...contract, method: 'get', action: 'graphqlSchema' }), undefined, true);
  }
  schemaTargets(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(request, reply, facts =>
      assist(facts, this.input, { ...contract, method: 'get', action: 'schemaTargets' }), undefined, true);
  }
  describeFields(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(request, reply, facts =>
      assist(facts, this.input, { ...contract, method: 'get', action: 'describeFields' }), undefined, true);
  }
  validateDraft(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(request, reply, facts =>
      assist(facts, this.input, { ...contract, method: 'post', action: 'validateDraft' }), undefined, true);
  }
  describeDraft(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(request, reply, facts =>
      assist(facts, this.input, { ...contract, method: 'post', action: 'describeDraft' }), undefined, true);
  }
  previewDraft(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(request, reply, facts =>
      assist(facts, this.input, { ...contract, method: 'post', action: 'previewDraft' }), undefined, true);
  }
  describeSaved(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(request, reply, facts =>
      assist(facts, this.input, { ...contract, method: 'get', action: 'describeSaved' }), undefined, true);
  }
  createQuery(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => q.write(this.input, facts, contract, 'createQuery'),
      (facts, error) => q.queryWriteFailure(this.input, facts, error, true),
      true
    );
  }
  updateQuery(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => q.write(this.input, facts, contract, 'updateQuery'),
      (facts, error) => q.queryWriteFailure(this.input, facts, error, true),
      true
    );
  }
  deleteQuery(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => q.write(this.input, facts, contract, 'deleteQuery'),
      (facts, error) => q.queryWriteFailure(this.input, facts, error, true),
      true
    );
  }
}
export const apiNamedQueryMutationController = defineController({
  name: 'webservice/NamedQueryController',
  actions: [...reads.apiNamedQueryReadController.actions, 'createQuery', 'updateQuery', 'deleteQuery', 'reviewUpdate', 'graphqlSchema', 'schemaTargets', 'describeFields', 'validateDraft', 'describeDraft', 'previewDraft', 'describeSaved'],
  create: (input: ApiNamedQueryMutationControllerInput) => new ApiNamedQueryMutationController(input),
});

export type ApiReportMutationControllerInput = q.ReportWrite & ReportAssistance & reads.ApiReportReadControllerInput;
export class ApiReportMutationController extends reads.ApiReportReadController {
  constructor(protected readonly input: ApiReportMutationControllerInput) {
    super(input);
  }
  describeQuery(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(request, reply, facts =>
      assist(facts, this.input, { ...contract, method: 'get', action: 'describeQuery' }), undefined, true);
  }
  createConfig(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => q.write(this.input, facts, contract, 'createConfig'),
      (facts, error) => q.queryWriteFailure(this.input, facts, error, false),
      true
    );
  }
  updateConfig(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => q.write(this.input, facts, contract, 'updateConfig'),
      (facts, error) => q.queryWriteFailure(this.input, facts, error, false),
      true
    );
  }
  deleteConfig(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => q.write(this.input, facts, contract, 'deleteConfig'),
      (facts, error) => q.queryWriteFailure(this.input, facts, error, false),
      true
    );
  }
}
export const apiReportMutationController = defineController({
  name: 'webservice/ReportController',
  actions: [...reads.apiReportReadController.actions, 'createConfig', 'updateConfig', 'deleteConfig', 'describeQuery'],
  create: (input: ApiReportMutationControllerInput) => new ApiReportMutationController(input),
});

export type ReportMutationControllerInput = q.ReportWrite & reads.ReportReadControllerInput;
export class ReportMutationController extends reads.ReportReadController {
  constructor(protected readonly input: ReportMutationControllerInput) {
    super(input);
  }
  createConfig(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => q.write(this.input, facts, contract, 'createConfig'),
      (facts, error) => q.queryWriteFailure(this.input, facts, error, false),
      true
    );
  }
  updateConfig(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => q.write(this.input, facts, contract, 'updateConfig'),
      (facts, error) => q.queryWriteFailure(this.input, facts, error, false),
      true
    );
  }
  deleteConfig(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => q.write(this.input, facts, contract, 'deleteConfig'),
      (facts, error) => q.queryWriteFailure(this.input, facts, error, false),
      true
    );
  }
}
export const reportMutationController = defineController({
  name: 'ReportController',
  actions: [...reads.reportReadController.actions, 'createConfig', 'updateConfig', 'deleteConfig'],
  create: (input: ReportMutationControllerInput) => new ReportMutationController(input),
});

export type ActionControllerInput = a.ConfiguredActionInput;
export class ActionController {
  constructor(protected readonly input: ActionControllerInput) {}
  callService(request: FastifyRequest, reply: FastifyReply) {
    return readAction(
      request,
      reply,
      facts => a.callService(this.input, facts),
      facts => a.configuredActionFailure(this.input, facts),
      true
    );
  }
}
export const actionController = defineController({
  name: 'ActionController',
  actions: ['callService'],
  create: (input: ActionControllerInput) => new ActionController(input),
});

declare module 'fastify' {
  interface Session {
    partyImport?: PartyTicket;
  }
}

function isJson(request: FastifyRequest) {
  return request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() === 'application/json';
}

export type PartyImportControllerInput = PartyInput;
export class PartyImportController {
  constructor(protected readonly input: PartyImportControllerInput) {}
  private execute(request: FastifyRequest, reply: FastifyReply, action: 'inspect' | 'preview' | 'apply') {
    const contract = resolvedRequestContract(request);
    return readAction(request, reply, facts => party(facts, this.input, { ...contract, action }, {
      read: () => request.session.get('partyImport'),
      store: ticket => { request.session.set('partyImport', ticket); },
      clear: async () => {
        delete request.session.partyImport;
        await request.session.save();
      },
    }, isJson(request)), partyActionFailure, true);
  }
  inspect(request: FastifyRequest, reply: FastifyReply) {
    return this.execute(request, reply, 'inspect');
  }
  preview(request: FastifyRequest, reply: FastifyReply) {
    return this.execute(request, reply, 'preview');
  }
  apply(request: FastifyRequest, reply: FastifyReply) {
    return this.execute(request, reply, 'apply');
  }
}
export const partyImportController = defineController({
  name: 'PartyImportController',
  actions: ['inspect', 'preview', 'apply'],
  create: (input: PartyImportControllerInput) => new PartyImportController(input),
});

export type ExportMutationControllerInput = reads.ExportReadControllerInput & { readonly exportJobs: ExportJobsInput };
export class ExportMutationController extends reads.ExportReadController {
  constructor(protected readonly input: ExportMutationControllerInput) { super(input); }
  createJob(request: FastifyRequest, reply: FastifyReply) {
    return nativeExportJob(request, reply, this.input.exportJobs, 'createJob');
  }
  listJobs(request: FastifyRequest, reply: FastifyReply) {
    return nativeExportJob(request, reply, this.input.exportJobs, 'listJobs');
  }
  getJob(request: FastifyRequest, reply: FastifyReply) {
    return nativeExportJob(request, reply, this.input.exportJobs, 'getJob');
  }
  deleteJob(request: FastifyRequest, reply: FastifyReply) {
    return nativeExportJob(request, reply, this.input.exportJobs, 'deleteJob');
  }
  cancelJob(request: FastifyRequest, reply: FastifyReply) {
    return nativeExportJob(request, reply, this.input.exportJobs, 'cancelJob');
  }
  downloadJob(request: FastifyRequest, reply: FastifyReply) {
    return nativeExportJob(request, reply, this.input.exportJobs, 'downloadJob');
  }
}
export const exportMutationController = defineController({
  name: 'ExportController',
  actions: [...reads.exportReadController.actions, 'createJob', 'listJobs', 'getJob', 'deleteJob', 'cancelJob', 'downloadJob'],
  create: (input: ExportMutationControllerInput) => new ExportMutationController(input),
});

export type GenerationControllerInput = NativeGenerationInput;
export class GenerationController {
  constructor(protected readonly input: GenerationControllerInput) {}
  launch(request: FastifyRequest, reply: FastifyReply) {
    return nativeGeneration(request, reply, this.input, 'launch');
  }
  getRun(request: FastifyRequest, reply: FastifyReply) {
    return nativeGeneration(request, reply, this.input, 'getRun');
  }
  addDocument(request: FastifyRequest, reply: FastifyReply) {
    return nativeGeneration(request, reply, this.input, 'addDocument');
  }
  removeDocument(request: FastifyRequest, reply: FastifyReply) {
    return nativeGeneration(request, reply, this.input, 'removeDocument');
  }
  execute(request: FastifyRequest, reply: FastifyReply) {
    return nativeGeneration(request, reply, this.input, 'execute');
  }
  cancel(request: FastifyRequest, reply: FastifyReply) {
    return nativeGeneration(request, reply, this.input, 'cancel');
  }
  commit(request: FastifyRequest, reply: FastifyReply) {
    return nativeGeneration(request, reply, this.input, 'commit');
  }
  getProvenance(request: FastifyRequest, reply: FastifyReply) {
    return nativeGeneration(request, reply, this.input, 'getProvenance');
  }
  reviewProvenance(request: FastifyRequest, reply: FastifyReply) {
    return nativeGeneration(request, reply, this.input, 'reviewProvenance');
  }
}
export const generationController = defineController({
  name: 'GenerationController',
  actions: ['launch', 'getRun', 'addDocument', 'removeDocument', 'execute', 'cancel', 'commit', 'getProvenance', 'reviewProvenance'],
  create: (input: GenerationControllerInput) => new GenerationController(input),
});
