import { ownedService } from './ownedService';
import _ from 'lodash';
import { randomUUID } from 'node:crypto';
import { Services as Shared, type RecordProviders } from '../records/Records';
import { sailsRelatedRecordForms } from '../related-records/providers';
import { getStorageRepositories } from '../persistence/storage/runtime';
import { retainHttpRequestFollowup } from '../middleware/requestLifetime';
import { prepareSourceIntent } from './figshare-v2/source-intent';
import type { BrandingModel } from '../model/storage/BrandingModel';
import type { InternalRecordSnapshotSaveOptions, InternalRecomputableMutationOptions } from '../RecordsService';
import * as recordAccess from '../records/access';
import { updateMetaInternal } from '../records/RecordSnapshotWriter';
import { mutateMetaInternal } from '../records/RecordMutations';
import type { StorageService } from '../StorageService';
import type { DatastreamService } from '../DatastreamService';
import type { SearchService } from '../SearchService';
import type { QueueService } from '../QueueService';
import { RBValidationError } from '../model/RBValidationError';
import { createActionExecutionSupervisor } from '../action-execution/executor';
import type { DetachedAuditFinalization } from '../action-execution/audit';
import type { ActionExecutionDependencies, ActionExecutionOperation } from '../action-execution/types';
import { bindLegacyWorkflowExpression } from './record-hooks/hostBuiltins';
import { RecordHookCoordinator, validateRecordHookConfiguration } from './record-hooks/coordinator';

export type { RecordPostCommitReconciliationData, RecordPostCommitReconciliationJob } from '../records/Records';

declare const RedboxJavaStorageService: unknown;
type AnyRecord = Record<string, unknown>;

// Accessors keep registration lazy even for extensions created from the prototype.
const hostProviders: RecordProviders = {
  get config() { return sails.config; },
  get log() { return sails.log; },
  get repository() { return getStorageRepositories(); },
  get branding() { return BrandingService; },
  get recordTypes() { return RecordTypesService; },
  get workflows() { return WorkflowStepsService; },
  get forms() { return FormsService; },
  get users() { return UsersService; },
  get roles() { return RolesService; },
  get translation() { return TranslationService; },
  get schema() { return sails.services?.recordschemaservice; },
  get validation() {
    const registered = sails.services?.recordvalidationservice as RecordProviders['validation'];
    if (typeof registered?.resolve === 'function') return registered;
    return typeof RecordValidationService === 'undefined' ? undefined : RecordValidationService;
  },
  get attachments() { return sails.services?.attachmentmetadataservice as unknown as RecordProviders['attachments']; },
  stagingDisk() { return StorageManagerService.stagingDisk(); },
  prepareSourceIntent,
  wakeFigshareRecord(oid) { return FigshareService.wakeFigshareRecord(oid); },
  evaluateWorkflowCondition(condition, context) { return _.template(condition)(context); },
  async emitSecurityEvent(record) {
    if (typeof SecurityEventService !== 'undefined') {
      await retainHttpRequestFollowup(sails, SecurityEventService.emitFromRecordAudit(record).catch(() => {
        sails.log.error('Failed to emit record audit security event');
      }));
    }
  },
};

export namespace Services {
  class ComparisonRecords extends Shared.RecordOperations {
    protected get input() { return hostProviders; }
    protected get relatedForms() { return sailsRelatedRecordForms(); }
    protected get creatorNamespace() { return 'sails.services.rdmpservice' as const; }

    constructor() {
      super();
    }

    // Controllers can copy these callbacks directly from the prototype.
    override hasViewAccess(brand: unknown, user: AnyRecord, roles: object[], record: AnyRecord): boolean {
      return recordAccess.hasViewAccess(brand, user, roles, record, (activeBrand, name) => RolesService.getRole(activeBrand, name));
    }

    override hasEditAccess(brand: unknown, user: AnyRecord, roles: AnyRecord[], record: AnyRecord): boolean {
      return recordAccess.hasEditAccess(brand, user, roles, record, (activeBrand, name) => RolesService.getRole(activeBrand, name));
    }

    override hasTransitionRoleAuthorization(step: unknown, user: AnyRecord | null | undefined, brand: BrandingModel): boolean {
      return recordAccess.hasTransitionRoleAuthorization(step, user, brand, (activeBrand, name) => RolesService.getRole(activeBrand, name));
    }

    // Borrowers supply writer methods only. Resolve host collaborators at the
    // point of use and keep each dispatch on the original writer.
    override async updateMetaInternal(options: InternalRecordSnapshotSaveOptions) {
      return updateMetaInternal({
        getMeta: oid => this.getMeta(oid),
        get branding() { return BrandingService; },
        hasEditAccess: (brand, user, roles, record) => this.hasEditAccess(brand, user, roles, record),
        updateMeta: (...args) => this.updateMeta(...args),
      }, options);
    }

    override async mutateMetaInternal(options: InternalRecomputableMutationOptions) {
      return mutateMetaInternal({
        getMeta: oid => this.getMeta(oid),
        updateMetaInternal: input => this.updateMetaInternal(input),
        get log() { return sails.log; },
      }, options);
    }

    storageService!: StorageService;
    datastreamService!: DatastreamService;

    searchService!: SearchService;
    protected queueService!: QueueService;
    protected readonly hookExecutionSupervisor = createActionExecutionSupervisor();
    protected override hookExecutionDependencies(): ActionExecutionDependencies {
      return {
        uuid: randomUUID,
        logger: {
          debug: (message, fields) => sails.log.debug(`${this.logHeader}${message}`, fields),
          info: (message, fields) => sails.log.info(`${this.logHeader}${message}`, fields),
          warn: (message, fields) => sails.log.warn(`${this.logHeader}${message}`, fields),
          error: (message, fields) => sails.log.error(`${this.logHeader}${message}`, fields),
        },
        supervisor: this.hookExecutionSupervisor,
      };
    }

    private readonly configuredHookFunctions = new WeakMap<
      object,
      { expression: string; fn: (...args: unknown[]) => unknown }
    >();
    protected hookCoordinator(
      operation: ActionExecutionOperation,
      enforceAuthoritativeOid = false
    ): RecordHookCoordinator {
      return new RecordHookCoordinator({
        operation,
        dependencies: this.hookExecutionDependencies(),
        resolutionMode: 'legacy-expression',
        resolveHook: (hook, mode, phase) => this.configuredHookFunction(hook, mode, phase),
        ...(enforceAuthoritativeOid && operation.mode !== 'onDelete'
          ? {
              normalizeRecord: (candidate: AnyRecord) =>
                this.normalizeHookCandidateIdentity(candidate, operation.recordOid),
            }
          : {}),
      });
    }

    protected validateHookConfiguration(recordType: unknown, modes: readonly string[]): void {
      try {
        validateRecordHookConfiguration(
          recordType,
          modes,
          (hook, mode, phase) => this.configuredHookFunction(hook, mode, phase),
          'legacy-expression'
        );
      } catch (error) {
        if (RBValidationError.isRBValidationError(error)) {
          throw error;
        }
        throw new RBValidationError({
          message: 'Invalid record hook configuration.',
          options: { cause: error },
          displayErrors: [{ title: '@record-save-invalid-hook-configuration', code: 'invalid-hook-configuration' }],
        });
      }
    }

    private configuredHookFunction(hook: unknown, mode: string, phase: string): (...args: unknown[]) => unknown {
      if (!hook || typeof hook !== 'object') {
        throw new RBValidationError({
          message: `Invalid ${phase} hook configuration for ${mode}.`,
          displayErrors: [{ title: '@record-save-invalid-hook-configuration', code: 'invalid-hook-configuration' }],
        });
      }
      const expression = _.get(hook, 'function', null) as unknown;
      if (typeof expression !== 'string' || !(expression as string).trim()) {
        throw new RBValidationError({
          message: `Invalid ${phase} hook configuration for ${mode}.`,
          displayErrors: [{ title: '@record-save-invalid-hook-configuration', code: 'invalid-hook-configuration' }],
        });
      }
      const cached = this.configuredHookFunctions.get(hook);
      if (cached?.expression === expression) {
        return cached.fn;
      }
      let evaluated: unknown;
      try {
        const binding = bindLegacyWorkflowExpression(expression);
        evaluated = binding ? binding.value : eval(expression);
      } catch (error) {
        throw new RBValidationError({
          message: `Unable to load ${phase} hook for ${mode}.`,
          options: { cause: error },
          displayErrors: [{ title: '@record-save-invalid-hook-configuration', code: 'invalid-hook-configuration' }],
        });
      }
      if (typeof evaluated !== 'function') {
        throw new RBValidationError({
          message: `Configured ${phase} hook for ${mode} is not callable.`,
          displayErrors: [{ title: '@record-save-invalid-hook-configuration', code: 'invalid-hook-configuration' }],
        });
      }
      const fn = evaluated as (...args: unknown[]) => unknown;
      this.configuredHookFunctions.set(hook, { expression, fn });
      return fn;
    }

    protected retainSecurityEvent(): void {
      // The Sails event provider registers delivery with the current HTTP request.
    }

    protected prepareAudit(write: (result: DetachedAuditFinalization) => Promise<void>) {
      return (result: DetachedAuditFinalization) => {
        void Promise.resolve().then(() => write(result)).catch((error: unknown) => {
          sails.log.error(`${this.logHeader} persistence audit submission failed`, error);
        });
      };
    }

    protected override getServices(ref: ComparisonRecords = this) {
      ref.getDatastreamService(ref);
      ref.searchService = sails.services[sails.config.search.serviceName] as unknown as SearchService;
      if (sails.config.queue?.serviceName) {
        ref.queueService = sails.services[sails.config.queue.serviceName] as unknown as QueueService;
      }
      ref.getStorageService(ref);
    }

    getStorageService(ref: ComparisonRecords = this) {
      if (_.isEmpty(sails.config.storage) || _.isEmpty(sails.config.storage.serviceName)) {
        ref.storageService = RedboxJavaStorageService as StorageService;
      } else {
        ref.storageService = sails.services[sails.config.storage.serviceName] as unknown as StorageService;
      }
    }

    getDatastreamService(ref: ComparisonRecords = this) {
      if (_.isEmpty(sails.config.record) || _.isEmpty(sails.config.record.datastreamService)) {
        ref.datastreamService = RedboxJavaStorageService as DatastreamService;
      } else {
        const datastreamServiceName = sails.config.record.datastreamService as string;
        ref.datastreamService = sails.services[datastreamServiceName] as unknown as DatastreamService;
      }
    }

    getSearchService(ref: ComparisonRecords = this) {
      if (_.isEmpty(sails.config.storage) || _.isEmpty(sails.config.search.serviceName)) {
        ref.searchService = SolrSearchService;
      } else {
        ref.searchService = sails.services[sails.config.search.serviceName] as unknown as SearchService;
      }
    }
  }

  /**
   * Provides the core record lifecycle, persistence, authorization, and relationship operations.
   *
   * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
   *
   * @extensionPoint Register a subclass as `RecordsService` from a hook to replace or extend record behaviour while preserving the exported-method contract.
   * @remarks This service depends on repositories and storage services after Sails bootstrap; replacements must preserve authorization-before-disclosure, exact public preconditions, storage CAS, permanent OID incarnation ownership, and value-free concurrency observability.
   * @see https://github.com/redbox-mint/redbox-portal/wiki/Services-Architecture
   * @see https://github.com/redbox-mint/redbox-portal/wiki/Concurrent-Record-Modifications
   */
  export class Records extends ownedService(ComparisonRecords, () => undefined) {
    protected override _exportedMethods: string[] = [
      'create',
      'updateMeta',
      'getFigshareIntentStorage',
      'setRecordFields',
      'updateMetaInternal',
      'mutateMetaInternal',
      'getMeta',
      'resolveRelatedMetadata',
      'enrichWithRelatedMetadata',
      'getMetaWithRelatedMetadata',
      'getRecordFormFingerprint',
      'getRecordAudit',
      'getResolvedPermissionsSummary',
      'hasCreateAccess',
      'hasEditAccess',
      'hasTransitionRoleAuthorization',
      'hasViewAccess',
      'createBatch',
      'provideUserAccessAndRemovePendingAccess',
      'searchFuzzy',
      'getRelatedRecords',
      'getMetaWithRelationships',
      'getRecordTypeSummary',
      'delete',
      'restoreRecord',
      'destroyDeletedRecord',
      'getDeletedRecords',
      'getDeletedRecord',
      'getDeletedRecordMeta',
      'recoverLifecycleOperation',
      'recoverLifecycleOperations',
      'updateNotificationLog',
      'triggerPreSaveTriggers',
      'triggerPostSaveTriggers',
      'triggerPostSaveSyncTriggers',
      'checkRedboxRunning',
      'bootstrapData',
      'getAttachments',
      'cleanupAbandonedAttachmentStaging',
      'appendToRecord',
      'removeFromRecord',
      'getRecords',
      'getRecordsForDisplay',
      'getConsumerView',
      'exportAllPlans',
      'storeRecordAudit',
      'recoverRecordAudit',
      'reconcilePostCommitSave',
      'dispatchSavedRevisionHooks',
      'exists',
      'transitionWorkflowStep',
      'setWorkflowStepRelatedMetadata',
      'transitionWorkflowStepMetadata',
      'triggerPreSaveTransitionWorkflowTriggers',
      'triggerPostSaveTransitionWorkflowTriggers',
      // 'updateDataStream',
      'handleUpdateDataStream',
      'init',
    ];

    public override init() {
      const that = this;
      this.registerSailsHook(
        'after',
        ['hook:redbox:storage:ready', 'hook:redbox:datastream:ready', 'ready'],
        function () {
          that.getServices(that);
          void that.recoverLifecycleOperations().catch(() => {
            sails.log.warn('record_lifecycle_recovery_startup_failed', {
              event: 'record_lifecycle_recovery_startup_failed',
            });
          });
        }
      );
      this.registerSailsHook('on', 'lower', function () {
        that.hookExecutionSupervisor?.interruptAll?.();
      });
    }
  }
}

declare global {
  let RecordsService: Services.Records;
}
