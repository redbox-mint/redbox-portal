// Copyright (c) 2023 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
//
// GNU GENERAL PUBLIC LICENSE
//    Version 2, June 1991
//
// This program is free software; you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation; either version 2 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License along
// with this program; if not, write to the Free Software Foundation, Inc.,
// 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.
import { RelatedDataStateService } from './form-state/related-records/related-data-state.service';
import { omitAbsentRelatedDisplayValues } from './form-state/related-records/related-display-control-state';
import {
  relatedDisplayReferencesEqual,
  relatedDisplayActive,
  projectRelatedDisplayMetadata,
} from '@researchdatabox/sails-ng-common';
import {
  afterNextRender,
  Component,
  DestroyRef,
  PendingTasks,
  Type,
  computed,
  effect,
  ElementRef,
  HostBinding,
  HostListener,
  Inject,
  inject,
  Injector,
  model,
  NgZone,
  OnDestroy,
  signal,
  untracked,
  ViewChild,
  ViewContainerRef,
  ViewEncapsulation,
  ChangeDetectionStrategy,
} from '@angular/core';
import {
  catchError,
  filter,
  firstValueFrom,
  interval,
  map,
  merge,
  of,
  startWith,
  Subject,
  Subscription,
  take,
  timeout,
} from 'rxjs';
import { PreviewSample } from './preview-sample';
import { DOCUMENT, Location, LocationStrategy, PathLocationStrategy } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  AbstractControl,
  FormArray,
  FormControlStatus,
  FormGroup,
  PristineChangeEvent,
  StatusChangeEvent,
  ValueChangeEvent,
} from '@angular/forms';
import {
  get as _get,
  isEmpty as _isEmpty,
  isEqual as _isEqual,
  isNull as _isNull,
  isString as _isString,
  set as _set,
  trim as _trim,
} from 'lodash-es';
import {
  BaseComponent,
  ConfigService,
  FormFieldCompMapEntry,
  LoggerService,
  RecordActionResult,
  RecordMutationConcurrencyOptions,
  RecordService,
  TranslationService,
  UtilityService,
} from '@researchdatabox/portal-ng-common';
import {
  DynamicScriptResponse,
  FormConfigFrame,
  FormRuntimeMeta,
  type FormRowProofs,
  FormConstructionError,
  FormRequestParamsMap,
  FormRequestParamValue,
  FormRuntimeRequestContext,
  FormRuntimeAction,
  GenerationLaunchDefinition,
  GenerationRuntimeSession,
  FormStatus,
  FormValidatorComponentErrors,
  FormValidatorSummaryErrors,
  FormValidatorTargetFieldConfig,
  RecordSaveIssue,
  RecordSaveResult,
  isRecordFormFingerprint,
  isMatchingLineagePaths,
  JSONataQuerySource,
  JSONataQueryRuntimeContext,
  LineagePathsOptional,
} from '@researchdatabox/sails-ng-common';
import { FormBaseWrapperComponent } from './component/base-wrapper.component';
import { DataLocationComponent } from './component/data-location.component';
import { PublishDataLocationSelectorComponent } from './component/publish-data-location-selector.component';
import { FileUploadComponent } from './component/file-upload.component';
import { ControlValidationError, FormComponentsMap, FormService } from './form.service';
import { FormSaveRows } from './form-save-rows';
import { FormComponentEventBus } from './form-state/events/form-component-event-bus.service';
import { FormComponentFocusRequestCoordinator } from './form-state/events/form-component-focus-request-coordinator.service';
import {
  createFormDefinitionChangedEvent,
  createFormDefinitionReadyEvent,
  createFormDeleteFailureEvent,
  createFormDeleteSuccessEvent,
  createFormRedirectRequestedEvent,
  createFormSaveFailureEvent,
  createFormSaveSuccessEvent,
  createFieldFocusRequestEvent,
  createLineageFieldFocusRequestEvent,
  createFormValidationBroadcastEvent,
  DeleteEventConfig,
  FormComponentEvent,
  FormComponentEventType,
  FormStatusDirtyRequestEvent,
  FormValidationGroupsChangeInitial,
  FormValidationGroupsChangeRequestEvent,
  SaveOperationEventConfig,
  SaveRedirectEventConfig,
} from './form-state/events/form-component-event.types';
import { FormStateFacade } from './form-state/facade/form-state.facade';
import { Store } from '@ngrx/store';
import * as FormActions from './form-state/state/form.actions';
import { FormComponentValueChangeEventConsumer } from './form-state/events/';
import { DebugInfo, FormDebugStateService } from './form-debug/form-debug-state.service';
import { FormBehaviourManager } from './form-state/behaviours/form-behaviour-manager.service';
import { FormServerSyncService, type ServerSyncResult } from './form-server-sync.service';
import {
  FormConflictState,
  FormConflictStatus,
  FormRecordBaselineState,
  FormRecordIdentity,
  immutableFormMetadata,
  isTrustedFormRecordVersion,
  planFormConflictRebase,
} from './form-concurrency-state';
import {
  FormConflictChoice,
  FormConflictReviewProjection,
  FormConflictReviewService,
} from './form-conflict-review.service';
import { GenerationProvenanceStoreService } from './generation/generation-provenance-store.service';
import * as GenerationActions from './generation/state/generation.actions';

interface ServerControlCandidate {
  field: string;
  control: AbstractControl;
  angularPointer: string;
  dataPath: Array<string | number>;
  lineagePaths?: LineagePathsOptional;
}

interface PreparedConflictResolution {
  readonly value: Record<string, unknown>;
  readonly baseline: FormRecordBaselineState;
  readonly previousBaseline: FormRecordBaselineState;
  readonly conflict: FormConflictState;
  readonly resolution: 'client-auto-merged' | 'client-manually-resolved';
  readonly concurrency: RecordMutationConcurrencyOptions;
}

type SaveResultEvent = ReturnType<typeof createFormSaveSuccessEvent> | ReturnType<typeof createFormSaveFailureEvent>;

interface FormValueGenerationSnapshot {
  readonly generation: number;
  readonly value: Record<string, unknown>;
}

/**
 * The ReDBox Form
 *
 * Goals:
  - unopinionated layout
  - dynamic component loading at runtime
  - defined form event lifecycle and ability to listen
  - validation and error handling

  Pending Goals:
  - support concurrent modifications

 * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
 *
 */
@Component({
  selector: 'redbox-form',
  templateUrl: './form.component.html',
  styleUrls: ['./form.component.scss'],
  providers: [
    Location,
    { provide: LocationStrategy, useClass: PathLocationStrategy },
    FormComponentFocusRequestCoordinator,
    FormDebugStateService,
    RelatedDataStateService,
  ],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class FormComponent extends BaseComponent implements OnDestroy {
  private static readonly adoptableConflictStatuses: ReadonlySet<FormConflictStatus> = new Set(['stale', 'reviewing']);
  readonly relatedDataState = inject(RelatedDataStateService);

  @HostBinding('attr.data-rb-related-state')
  get relatedState(): string {
    if (!this.componentsLoaded()) return 'pending';
    const sources = this.formDefMap?.formConfig?.relatedRecords?.sources;
    if (!sources?.length) return 'ready';
    return sources.some(source => !this.relatedDataState.hasSource(source.componentPointer))
      ? 'pending'
      : this.relatedDataState.state;
  }

  private logName = 'FormComponent';
  readonly previewMode: boolean;
  private readonly previewToken: string;
  private previewSample: Record<string, unknown> = {};
  private previewAnswers?: PreviewSample;
  @ViewChild('previewActionStatus') private previewActionStatus?: ElementRef<HTMLElement>;
  readonly previewActionNotice = signal<string | null>(null);
  private previewActionAnnouncementTimer?: ReturnType<typeof setTimeout>;
  private readonly previewActionInjector = inject(Injector);
  private readonly previewActionZone = inject(NgZone);
  private previewActionDismissTimer?: ReturnType<typeof setTimeout>;
  private previewFieldSelectionTimer?: ReturnType<typeof setTimeout>;
  private previewPointerInput = false;
  private previewFocusRequest = 0;
  private previewFocusTarget?: HTMLElement;
  private previewPointerScrollCleanup?: () => void;
  /**
   * App name for logging and diagnostics
   */
  appName: string;
  /**
   * The OID of this form if it is associated with a record
   */
  oid = model<string>('');
  /**
   * Branding passed by embedding view
   */
  branding = model<string>('');
  /**
   * Portal passed by embedding view
   */
  portal = model<string>('');
  /**
   * The record type of this form
   */
  recordType = model<string>('');
  /**
   * Indicates the current mode of the form
   */
  editMode = model<boolean>(true);
  /**
   * The name of the form configuration to load
   */
  formName = model<string>('');
  /**
   * Indicates whether to download and create the form components on init
   */
  downloadAndCreateOnInit = model<boolean>(true);
  /**
   * Convenience map for trimmed signal params
   */
  trimmedParams = {
    oid: this.utilityService.trimStringSignal(this.oid),
    branding: this.utilityService.trimStringSignal(this.branding),
    portal: this.utilityService.trimStringSignal(this.portal),
    recordType: this.utilityService.trimStringSignal(this.recordType),
    formName: this.utilityService.trimStringSignal(this.formName),
  };
  /**
   * The FormGroup instance
   */
  form?: FormGroup;
  // Keep save feedback separate from user touch so switching groups cannot
  // expose other rules on the same, still-unvisited control.
  private readonly saveValidationErrors = signal<
    | {
        controls: WeakMap<AbstractControl, SaveValidationControlSnapshot>;
        generation: number;
      }
    | undefined
  >(undefined);
  /**
   * The form group status signal
   */
  formGroupStatus = signal<FormGroupStatus>(this.dataStatus);
  /**
   * The previous formGroup status
   */
  previousFormGroupStatus = signal<FormGroupStatus>(this.dataStatus);
  /**
   * The form components
   */
  componentDefArr: FormFieldCompMapEntry[] = [];
  /**
   * The form definition map
   */
  formDefMap?: FormComponentsMap;
  /**
   * The module paths for dynamic imports
   */
  modulePaths: string[] = [];

  /**
   * The form status signal - sourced from the facade (R16.4)
   * This is the canonical signal-based interface for child components to observe form status (R16.15)
   */
  public facade = inject(FormStateFacade);
  /**
   * The NgRx store
   */
  private store = inject(Store);
  /**
   * Subscribe to EventBus execute command (Task 15)
   */
  private eventBus = inject(FormComponentEventBus);
  private focusRequestCoordinator = inject(FormComponentFocusRequestCoordinator);
  private saveValidationScope?: { interactiveGroups: string[] };
  private pendingValidationTimeoutMs = 30000;
  public readonly eventScopeId = `form-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  /**
   * Status of the form, derived from the facade as signal
   */
  status = this.facade.status;
  /**
   * Indicates whether the form components have been loaded
   */
  componentsLoaded = signal<boolean>(false);
  protected readonly creatingRecord = signal(false);
  readonly error = this.facade.error;
  public readonly debugState = inject(FormDebugStateService);
  public readonly debugPanelComponent = signal<Type<unknown> | null>(null);
  private debugPanelLoading = false;
  private debugPanelTaskCleanup?: () => void;
  private readonly debugPanelPendingTasks = inject(PendingTasks);
  private readonly debugPanelDestroyRef = inject(DestroyRef);
  private readonly serverSyncService = inject(FormServerSyncService);
  private readonly recordBaselineState = signal<FormRecordBaselineState | null>(null);
  public readonly recordBaseline = this.recordBaselineState.asReadonly();
  private readonly firstSaveRevision = signal<number | undefined>(undefined);
  public readonly reopenedCreateRevision = this.firstSaveRevision.asReadonly();
  private readonly formConflictState = signal<FormConflictState | null>(null);
  public readonly conflictState = this.formConflictState.asReadonly();
  public readonly saveNavigationPending = signal(false);
  private canCompleteSaveRedirect?: () => boolean;
  public readonly formReloadRequired = computed(
    () => this.formConflictState()?.status === 'form-changed' && this.saveResponse()?.wasPersisted() === true
  );
  public readonly saveBlockedByConflict = computed(() => {
    const status = this.formConflictState()?.status;
    return status === 'permission-lost' || status === 'deleted' || status === 'form-changed';
  });
  private readonly conflictReviewService = inject(FormConflictReviewService);
  private readonly formConflictReviewState = signal<FormConflictReviewProjection | null>(null);
  public readonly conflictReview = this.formConflictReviewState.asReadonly();
  public readonly manualConflictResolutionPending = signal(false);
  private readonly generationProvenance = inject(GenerationProvenanceStoreService);

  readonly viewAuditRoles = signal<string[]>(['Admin', 'Librarians']);
  // Backward-compatible aliases for existing tests and callers.
  debugFormComponents = this.debugState.debugFormComponents;
  debugFormValues = this.debugState.debugFormValues;
  debugRawFormValues = this.debugState.debugRawFormValues;
  debugUseRawValues = this.debugState.debugUseRawValues;
  debugShowTranslatedConfig = this.debugState.debugShowTranslatedConfig;
  debugShowModelChanges = this.debugState.debugShowModelChanges;
  debugTranslatedFormConfigInitial = this.debugState.debugTranslatedFormConfigInitial;
  debugTranslatedFormConfigCurrent = this.debugState.debugTranslatedFormConfigCurrent;
  debugModelCurrent = this.debugState.debugModelCurrent;
  debugModelPrevious = this.debugState.debugModelPrevious;
  debugModelChangedPaths = this.debugState.debugModelChangedPaths;
  debugExpandedRows = this.debugState.debugExpandedRows;
  debugEventStreamEnabled = this.debugState.debugEventStreamEnabled;
  debugEventPaused = this.debugState.debugEventPaused;
  debugEventFilterType = this.debugState.debugEventFilterType;
  debugEventFilterFieldId = this.debugState.debugEventFilterFieldId;
  debugEventFilterSourceId = this.debugState.debugEventFilterSourceId;
  debugEventAutoScroll = this.debugState.debugEventAutoScroll;
  debugEventMaxItems = this.debugState.debugEventMaxItems;
  debugEvents = this.debugState.debugEvents;
  debugExpandedEventRows = this.debugState.debugExpandedEventRows;
  readonly debugEventTypes = this.debugState.debugEventTypes;
  /**
   * Reference container for dynamic components injection
   */
  @ViewChild('componentsContainer', { read: ViewContainerRef, static: false }) componentsContainer!:
    ViewContainerRef | undefined;
  /**
   * Record service
   */
  recordService = inject(RecordService);
  /**
   * Browser location service used for URL state updates
   */
  private locationService = inject(Location);
  /**
   * Save response after save operations, also used to track in-flight saves (null)
   */
  saveResponse = signal<RecordActionResult | null | undefined>(undefined);

  /**
   * Map of subscriptions for various component events
   */
  subMaps: Record<string, Subscription> = {};

  private isDestroyed = false;
  private formLoadRevision = 0;
  private readonly destroy$ = new Subject<void>();

  /**
   * Debug info structure
   */
  formDebugInfo: DebugInfo = {
    id: 'form|root',
    kind: 'form',
    name: '',
    class: 'FormComponent',
    status: FormStatus.INIT,
    componentsLoaded: false,
    isReady: false,
    children: [],
  };
  /**
   * The JSONata query source for component definitions
   */
  componentDefQuerySource?: JSONataQuerySource;
  private readonly requestParamsState = signal<FormRequestParamsMap>({});
  public readonly requestParams = this.requestParamsState.asReadonly();
  /**
   * The value change event consumer
   */
  private valueChangeEventConsumer = new FormComponentValueChangeEventConsumer(this.eventBus);
  /**
   * Form-level behaviour runtime.
   *
   * Design constraint from the implementation plan: binding must happen before
   * `FORM_DEFINITION_READY` is published so `runOnFormReady` behaviours cannot be
   * missed. The manager itself binds synchronously and lazily loads compiled
   * templates on first execution.
   */
  private behaviourManager = inject(FormBehaviourManager);

  private readonly document = inject(DOCUMENT);
  private window: (Window & typeof globalThis) | null;
  private allowConflictNavigationOnce = false;
  private deleteNavigationStarted = false;
  private hasUnconfirmedSaveEdits = false;
  private conflictExportCompleted = false;
  private formValueGeneration = 0;

  protected configObj: Record<string, unknown> = {};

  public get config() {
    return this.configObj;
  }

  constructor(
    @Inject(LoggerService) private loggerService: LoggerService,
    @Inject(ConfigService) protected configService: ConfigService,
    @Inject(TranslationService) private translationService: TranslationService,
    @Inject(ElementRef) elementRef: ElementRef,
    @Inject(FormService) private formService: FormService,
    @Inject(UtilityService) protected utilityService: UtilityService
  ) {
    super();
    this.initDependencies = [this.translationService, this.configService, this.formService, this.recordService];
    this.window = this.document.defaultView;
    this.previewMode = elementRef.nativeElement.hasAttribute('preview-mode');
    this.previewToken = this.previewMode
      ? (new URLSearchParams(this.window?.location.hash.slice(1)).get('draft') ?? '')
      : '';
    this.debugState.refreshFromUrl();
    // Params can be injected via HTML if the app is used outside of Angular
    if (_isEmpty(this.trimmedParams.oid())) {
      this.oid.set(elementRef.nativeElement.getAttribute('oid'));
    }
    if (_isEmpty(this.trimmedParams.branding())) {
      this.branding.set(elementRef.nativeElement.getAttribute('branding'));
    }
    if (_isEmpty(this.trimmedParams.portal())) {
      this.portal.set(elementRef.nativeElement.getAttribute('portal'));
    }
    if (_isEmpty(this.trimmedParams.recordType())) {
      this.recordType.set(elementRef.nativeElement.getAttribute('recordType'));
    }
    if (_isEmpty(this.trimmedParams.formName())) {
      this.formName.set(elementRef.nativeElement.getAttribute('formName'));
    }
    // HTML attribute overrides the defaults on init, but not when injected via Angular
    if (!_isEmpty(_trim(elementRef.nativeElement.getAttribute('editMode')))) {
      this.editMode.set(elementRef.nativeElement.getAttribute('editMode') === 'true');
    }
    if (!_isEmpty(_trim(elementRef.nativeElement.getAttribute('downloadAndCreateOnInit')))) {
      this.downloadAndCreateOnInit.set(elementRef.nativeElement.getAttribute('downloadAndCreateOnInit') === 'true');
    }

    this.appName =
      `Form::${this.trimmedParams.recordType()}::${this.trimmedParams.formName()} ${this.trimmedParams.oid() ? ' - ' + this.trimmedParams.oid() : ''}`.trim();
    this.loggerService.debug(`'${this.logName}' waiting for '${this.trimmedParams.formName()}' deps to init...`);

    this.refreshRequestParamsFromUrl();
    this.initEffects();
    this.debugPanelDestroyRef.onDestroy(() => {
      this.debugPanelTaskCleanup?.();
      this.debugPanelTaskCleanup = undefined;
    });
    effect(() => {
      if (
        this.debugState.isDebugEnabled() &&
        this.componentsLoaded() &&
        this.componentDefArr.length > 0 &&
        !this.debugPanelComponent() &&
        !this.debugPanelLoading
      ) {
        this.debugPanelLoading = true;
        this.debugPanelTaskCleanup = this.debugPanelPendingTasks.add();
        void (async () => {
          try {
            const component = await this.loadDebugPanel();
            if (!this.debugPanelDestroyRef.destroyed) {
              this.debugPanelComponent.set(component);
            }
          } catch (error) {
            this.loggerService.warn('Unable to load form debug panel.', error);
          } finally {
            this.debugPanelLoading = false;
            this.debugPanelTaskCleanup?.();
            this.debugPanelTaskCleanup = undefined;
          }
        })();
      }
    });
  }

  protected async loadDebugPanel(): Promise<Type<unknown>> {
    return (await import('./form-debug/form-debug-panel.component')).FormDebugPanelComponent;
  }

  protected async initComponent(): Promise<void> {
    this.loggerService.info(
      `${this.logName}: Loading form with OID: ${this.trimmedParams.oid()}, on edit mode:${this.editMode()}, Record Type: ${this.trimmedParams.recordType()}, formName: ${this.trimmedParams.formName()}`
    );
    let previewModuleMissing = false;
    try {
      if (this.previewMode) {
        if (!/^[a-f0-9-]{36}$/.test(this.previewToken)) throw new Error('The draft preview link is invalid.');
        this.formService.setDraftPreviewToken(this.previewToken);
        this.previewSample = await this.formService.getModelData();
        try {
          await this.getRecordCompiledItems();
        } catch (error) {
          // Dynamic module failures do not expose an HTTP status. A replica can
          // serve the sample above while a different replica misses the module.
          previewModuleMissing = true;
          throw error;
        }
      }
      this.refreshRequestParamsFromUrl();
      this.configObj = await this.configService.getConfig();
      const viewAuditRolesVal = this.configObj?.['viewAuditRoles'];
      if (Array.isArray(viewAuditRolesVal) && viewAuditRolesVal.every(v => typeof v === 'string')) {
        this.viewAuditRoles.set(viewAuditRolesVal);
      }
      if (this.downloadAndCreateOnInit()) {
        await this.downloadAndCreateFormComponents();
        if (this.previewMode && !this.previewFailed) {
          if (this.editMode()) this.previewAnswers = new PreviewSample(this.previewSample);
          this.postPreviewMessage('ready', { data: this.readPreviewSample() });
        }
      } else {
        this.loggerService.warn(
          `${this.logName}: downloadAndCreateOnInit is set to false. Form will not be loaded automatically. Call downloadAndCreateFormComponents() manually to load the form.`
        );
      }
    } catch (error) {
      this.postPreviewMessage('error', {
        snapshotMissing:
          previewModuleMissing ||
          (error instanceof HttpErrorResponse &&
            error.status === 404 &&
            /\/admin\/form-config\/draft-preview\//.test(error.url ?? '')),
        ...(error instanceof FormConstructionError && { pointer: error.pointer }),
      });
      this.loggerService.error(`${this.logName}: Error loading form`, error);
      // Dispatch load failure action instead of direct mutation
      const missingRecord =
        error instanceof HttpErrorResponse &&
        error.status === 404 &&
        /\/record\/(form|metadata)\//.test(error.url ?? '');
      const errorMsg = missingRecord ? 'missing-record' : 'form-load-error';
      this.store.dispatch(FormActions.loadInitialDataFailure({ error: errorMsg }));
    }
  }

  public async downloadAndCreateFormComponents(formConfig?: FormConfigFrame, createRevision?: number): Promise<void> {
    if (this.isDestroyed) return;
    const revision = ++this.formLoadRevision;
    const isCurrentLoad = () => !this.isDestroyed && revision === this.formLoadRevision;
    this.clearLoadedForm();
    this.firstSaveRevision.set(createRevision);
    this.store.dispatch(GenerationActions.reset());
    this.generationProvenance.clear();
    try {
      let formDefMap: FormComponentsMap;
      if (!formConfig) {
        this.loggerService.info(`${this.logName}: creating form definition by downloading config`);
        formDefMap = await this.formService.downloadFormComponents(
          this.trimmedParams.oid(),
          this.trimmedParams.recordType(),
          this.editMode(),
          this.trimmedParams.formName(),
          this.modulePaths,
          this.getGenerationRuntimeContext()
        );
      } else {
        this.loggerService.info(`${this.logName}: creating form definition from provided config`);
        const parentLineagePaths = this.formService.buildLineagePaths({
          angularComponents: [],
          dataModel: [],
          formConfig: ['componentDefinitions'],
          layout: [],
        });
        formDefMap = await this.formService.createFormComponentsMap(
          formConfig,
          parentLineagePaths,
          undefined,
          this.editMode() ? 'edit' : 'view'
        );
      }
      if (!isCurrentLoad()) return;
      this.formDefMap = formDefMap;
      // Store the form recordType if the recordType was not provided by the page.
      if (!this.trimmedParams.recordType() && formDefMap.formConfig?.type) {
        this.recordType.set(formDefMap.formConfig.type);
      }
      // The server can resolve a generation-pinned form even when the embedding
      // view does not provide formName. Keep the resolved name so execution
      // submits the same target descriptor that was authorised at launch.
      if (!formConfig && !this.trimmedParams.formName() && formDefMap.formConfig?.name) {
        this.formName.set(formDefMap.formConfig.name);
      }
      this.componentDefArr = formDefMap.components;
      this.requestRender();
      if (this.shouldRefreshDebugSnapshots()) {
        this.refreshTranslatedConfigDebugInfo(true);
        if (this.shouldRefreshComponentDebugInfo()) {
          this.refreshComponentDebugInfo();
        }
      }
      const compContainerRef: ViewContainerRef | undefined = this.componentsContainer;
      if (!compContainerRef) {
        throw new Error(`${this.logName}: No component container found. Cannot load components.`);
      }
      for (const componentDefEntry of this.componentDefArr) {
        const componentRef = compContainerRef.createComponent(FormBaseWrapperComponent);
        componentRef.instance.defaultComponentConfig = this.formDefMap?.formConfig?.defaultComponentConfig;
        componentRef.changeDetectorRef.detectChanges();

        await componentRef.instance.initWrapperComponent(componentDefEntry);
        if (!isCurrentLoad()) return;
      }
      // Moved the creation of the FormGroup to after all components are created, allows for components that have custom management of their children components.
      await this.createFormGroup();
      if (!isCurrentLoad()) return;
      if (this.form) {
        const binding = await this.formService.bindRequiredConditions(
          this.form,
          this.componentDefArr,
          () => this.enabledValidationGroups,
          this.validationGroups,
          () => this.broadcastFormStatus()
        );
        if (!isCurrentLoad()) {
          binding?.unsubscribe();
          return;
        }
        if (binding) this.subMaps['requiredConditions'] = binding;
      }
      this.captureLoadedRecordBaseline();
      // Dispatch load success action (R16.2, AC53)
      this.store.dispatch(FormActions.loadInitialDataSuccess({ data: this.form?.value || {} }));

      // Build the initial query source for component definitions
      this.setupQuerySource();
      // Initialize subscriptions to event bus
      this.initSubscriptions();
      // Behaviours subscribe before the ready event is published. This ordering is
      // deliberate and is the key runtime contract for form-level automation in v1.
      this.behaviourManager.bind(this, {
        preserveAnswers: !this.editMode(),
        actionsFinished: this.previewMode ? () => this.publishPreviewSample() : undefined,
      });
      // Publish the form definition ready event
      this.eventBus.publish(createFormDefinitionReadyEvent({}));
      // Finally set the flag indicating components are loaded
      this.componentsLoaded.set(true);
      const meta = this.formDefMap?.formConfigMeta as FormRuntimeMeta | undefined;
      this.store.dispatch(
        GenerationActions.configure({
          actions: meta?.runtimeActions ?? [],
          session: meta?.generationSession ?? null,
        })
      );
      if (meta?.generationEnabled === true && this.trimmedParams.oid()) {
        try {
          await this.generationProvenance.load(this.trimmedParams.oid());
        } catch (error) {
          this.loggerService.warn(`${this.logName}: Unable to load generation provenance`, error);
        }
      }
    } catch (error) {
      // A superseded request must not report failure against the replacement form.
      if (isCurrentLoad()) throw error;
    }
  }

  private clearLoadedForm(): void {
    // A reused form host must release the previous record before loading another.
    this.componentsLoaded.set(false);
    this.formService.clearRootAsyncValidation(this.form);
    this.saveValidationErrors.set(undefined);
    this.saveValidationScope = undefined;
    Object.values(this.subMaps).forEach(sub => sub.unsubscribe());
    this.subMaps = {};
    this.behaviourManager.destroy();
    this.componentsContainer?.clear();
    this.form = undefined;
    this.formDefMap = undefined;
    this.componentDefArr = [];
    this.componentDefQuerySource = undefined;
    this.recordBaselineState.set(null);
    this.formConflictState.set(null);
    this.formConflictReviewState.set(null);
    this.manualConflictResolutionPending.set(false);
    this.saveResponse.set(undefined);
    this.saveNavigationPending.set(false);
    this.canCompleteSaveRedirect = undefined;
    this.allowConflictNavigationOnce = false;
    this.deleteNavigationStarted = false;
    this.hasUnconfirmedSaveEdits = false;
    this.conflictExportCompleted = false;
  }

  /**
   * Set up the JSONata query source from component definitions
   */
  protected setupQuerySource() {
    this.componentDefQuerySource = this.formService.getJSONataQuerySource(
      this.componentDefArr,
      this.getExpressionRuntimeContext()
    );
  }

  public getExpressionRuntimeContext(): JSONataQueryRuntimeContext {
    const serverContext = this.formDefMap?.formConfigMeta?.['runtimeContext'] as JSONataQueryRuntimeContext | undefined;
    return structuredClone({ ...serverContext, requestParams: this.requestParams(), oid: this.trimmedParams.oid() });
  }
  /**
   *
   * Getter for component definition query source
   *
   */
  public getQuerySource(): JSONataQuerySource | undefined {
    return this.componentDefQuerySource;
  }

  public refreshRequestParamsFromUrl(rawHref?: string): void {
    this.requestParamsState.set(this.parseRequestParamsFromUrl(rawHref));
    if (this.componentDefArr.length > 0) {
      this.setupQuerySource();
    }
  }

  public getRequestParam(name: string): FormRequestParamValue | undefined {
    return this.requestParams()[name];
  }

  private getGenerationRuntimeContext(): FormRuntimeRequestContext | undefined {
    const value = this.requestParams()['generationRunId'];
    return typeof value === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(value) ? { generationRunId: value } : undefined;
  }
  /**
   * Initialize reactive effects
   */
  protected initEffects() {
    // Keep the expensive component tree snapshot lazy while still maintaining
    // form/model snapshots whenever debug mode is enabled.
    effect(() => {
      const shouldRefreshSnapshots = this.shouldRefreshDebugSnapshots();
      this.shouldRefreshComponentDebugInfo();
      if (shouldRefreshSnapshots) {
        untracked(() => this.refreshAllDebugInfo());
      }
    });

    // Monitor async validation state and dispatch actions (R16.3, AC56)
    effect(() => {
      const formGroupStatus = this.formGroupStatus();
      const formGroupIsPending = formGroupStatus?.pending || false;
      const formGroupWasPending = this.previousFormGroupStatus()?.pending || false;
      const formGroupIsValid = formGroupStatus?.valid || false;
      const formGroupWasValid = this.previousFormGroupStatus()?.valid || false;
      const formIsBusy = this.status() === FormStatus.SAVING || this.status() === FormStatus.DELETING;

      // Dispatch validation lifecycle actions instead of direct status mutation
      // Ignore if saving is in progress
      if (!formIsBusy) {
        // If validation is pending
        if (formGroupIsPending && !formGroupWasPending) {
          this.store.dispatch(FormActions.formValidationPending());
        }
        // If validation completed
        if (!formGroupIsPending) {
          if (!formGroupIsValid && (formGroupWasValid || formGroupWasPending)) {
            this.store.dispatch(FormActions.formValidationFailure({ error: 'Form validation failed' }));
          }
          if (formGroupIsValid && !formGroupWasValid) {
            this.store.dispatch(FormActions.formValidationSuccess());
          }
        }
      }
      this.previousFormGroupStatus.set(formGroupStatus);
    });
  }
  /**
   * Initialize subscriptions to event bus
   */
  protected initSubscriptions() {
    this.focusRequestCoordinator.bind(this);

    // Listen for execute save command and invoke saveForm (Task 15)
    this.subMaps['saveExecuteSub'] = this.eventBus
      .select$(FormComponentEventType.FORM_SAVE_EXECUTE)
      .pipe(filter(evt => !evt.formScopeId || evt.formScopeId === this.eventScopeId))
      .subscribe(async evt => {
        const force = evt.force;
        const operation = evt.operation;
        const targetStep = evt.targetStep;
        const enabledValidationGroups = evt.enabledValidationGroups;
        const closeOnSave = evt?.closeOnSave;
        const redirectLocation = evt?.redirectLocation;
        const redirectDelaySeconds = evt?.redirectDelaySeconds;
        await this.saveForm({
          force,
          operation,
          targetStep,
          enabledValidationGroups,
          closeOnSave,
          redirectLocation,
          redirectDelaySeconds,
          ...(evt.focusTabOnCreate ? { focusTabOnCreate: evt.focusTabOnCreate } : {}),
        });
      });
    this.subMaps['saveSuccessRedirectSub'] = this.eventBus
      .select$(FormComponentEventType.FORM_SAVE_SUCCESS)
      .pipe(filter(evt => !evt.formScopeId || evt.formScopeId === this.eventScopeId))
      .subscribe(evt => {
        if (evt.closeOnSave) {
          const navigation = (this.window as (Window & { navigation?: { canGoBack: boolean } }) | null)?.navigation;
          const goBack =
            !evt.redirectLocation && (this.window?.history.length ?? 0) > 1 && navigation?.canGoBack !== false;
          this.eventBus.publish(
            createFormRedirectRequestedEvent({
              historyDelta: goBack ? -1 : undefined,
              redirectLocation: goBack
                ? undefined
                : evt.redirectLocation || this.buildRecordPath('view', evt.oid || this.trimmedParams.oid()),
              redirectDelaySeconds: evt?.redirectDelaySeconds,
              formScopeId: this.eventScopeId,
            })
          );
        }
      });
    this.subMaps['deleteExecuteSub'] = this.eventBus
      .select$(FormComponentEventType.FORM_DELETE_EXECUTE)
      .pipe(filter(evt => !evt.formScopeId || evt.formScopeId === this.eventScopeId))
      .subscribe(async evt => {
        await this.deleteRecord({
          closeOnDelete: evt.closeOnDelete,
          redirectLocation: evt.redirectLocation,
          redirectDelaySeconds: evt.redirectDelaySeconds,
        });
      });
    this.subMaps['deleteSuccessRedirectSub'] = this.eventBus
      .select$(FormComponentEventType.FORM_DELETE_SUCCESS)
      .pipe(filter(evt => !evt.formScopeId || evt.formScopeId === this.eventScopeId))
      .subscribe(evt => {
        if (evt.closeOnDelete) {
          this.eventBus.publish(
            createFormRedirectRequestedEvent({
              afterDelete: true,
              redirectLocation: evt?.redirectLocation,
              redirectDelaySeconds: evt?.redirectDelaySeconds,
              formScopeId: this.eventScopeId,
            })
          );
        }
      });
    // Listen for any changes components have made to their own definitions and update the query source
    this.subMaps['componentDefChangesRequestSub'] = this.eventBus
      .select$(FormComponentEventType.FORM_DEFINITION_CHANGE_REQUEST)
      .subscribe((evt: FormComponentEvent) => {
        // This will only fire if the Form has been initialized and components loaded successfully
        if (this.componentsLoaded()) {
          this.setupQuerySource();
          this.eventBus.publish(
            createFormDefinitionChangedEvent({
              sourceId: evt.sourceId,
            })
          );
        }
      });
    this.subMaps['formDefinitionChangedDebugSub'] = this.eventBus
      .select$(FormComponentEventType.FORM_DEFINITION_CHANGED)
      .subscribe(() => {
        if (!this.shouldRefreshDebugSnapshots()) {
          return;
        }
        this.refreshTranslatedConfigDebugInfo(false);
        if (this.shouldRefreshComponentDebugInfo()) {
          this.refreshComponentDebugInfo();
        }
      });
    this.subMaps['formStatusDirtyRequestSub'] = this.eventBus
      .select$(FormComponentEventType.FORM_STATUS_DIRTY_REQUEST)
      .subscribe((evt: FormStatusDirtyRequestEvent) => {
        if (!this.form || (evt.control && evt.control.root !== this.form)) {
          return;
        }
        const targetControl = evt.control ?? (evt.fieldId ? this.form.get(evt.fieldId) : null);
        if (targetControl && this.isActiveRelatedDisplayControl(targetControl)) return;
        const trackLocalChanges = !!this.formDefMap?.formConfig?.relatedRecords?.displayTargets?.length;
        const wasDirty = this.form.dirty;
        if (trackLocalChanges) {
          this.localDirtyRequestControls.add(targetControl ?? this.form);
        }
        targetControl?.markAsDirty();
        this.form.markAsDirty();
        // A local dirty request can change what is saveable while the root is already dirty.
        if (trackLocalChanges && wasDirty) this.broadcastFormStatus(false);
      });
    this.subMaps['debugEventStreamSub']?.unsubscribe();
    this.subMaps['debugEventStreamSub'] = this.eventBus.selectAll$().subscribe((event: FormComponentEvent) => {
      this.debugState.captureDebugEvent(event);
    });

    this.subMaps['setValidationGroupsSub']?.unsubscribe();
    this.subMaps['setValidationGroupsSub'] = this.eventBus
      .select$(FormComponentEventType.FORM_VALIDATION_CHANGE_REQUEST)
      .subscribe((event: FormValidationGroupsChangeRequestEvent) => {
        const saveValidation = this.saveValidationScope;
        const originalEnabledValidationGroups = saveValidation?.interactiveGroups ?? this.enabledValidationGroups;
        const initial: FormValidationGroupsChangeInitial = event.initial ?? 'current';
        const groups = event.groups ?? {};

        const enabledNames = this.formService.calculateValidationGroups(
          originalEnabledValidationGroups,
          this.validationGroups,
          initial,
          groups
        );

        if (saveValidation) {
          saveValidation.interactiveGroups = enabledNames;
        } else {
          this.applyValidationGroups(enabledNames);
        }

        this.loggerService.debug(
          `${this.logName}: Interactive validation groups changed from ${JSON.stringify(originalEnabledValidationGroups)} to ${JSON.stringify(enabledNames)} from event field ${event.fieldId}`
        );
      });

    this.subMaps['redirectRequestedSub'] = this.eventBus
      .select$(FormComponentEventType.FORM_REDIRECT_REQUESTED)
      .pipe(filter(evt => !evt.formScopeId || evt.formScopeId === this.eventScopeId))
      .subscribe(evt => {
        const redirectOptions = {
          historyDelta: evt?.historyDelta,
          redirectLocation: evt?.redirectLocation,
          redirectDelaySeconds: evt?.redirectDelaySeconds,
          afterDelete: evt.afterDelete,
        };
        try {
          this.doRedirect(redirectOptions);
        } catch (err) {
          this.loggerService.error(`${this.logName}: Redirect failed with options ${redirectOptions}`, err);
        }
      });

    if (this.form) {
      // Wire the form events to update the formGroupStatus signal and publish validation events
      // At the moment, the code will only emit StatusChange and PristineChange events to the EventBus.
      this.subMaps['formGroupChangesSub']?.unsubscribe();
      this.subMaps['formGroupChangesSub'] = this.form.events.subscribe(
        (formGroupEvent: StatusChangeEvent | PristineChangeEvent | ValueChangeEvent<unknown> | unknown) => {
          if (formGroupEvent instanceof ValueChangeEvent) {
            this.clearServerErrorsFromControl(formGroupEvent.source);
          }
          if (formGroupEvent instanceof StatusChangeEvent || formGroupEvent instanceof PristineChangeEvent) {
            // Angular has already recalculated the form for these events. Re-running
            // validation here restarts form-level async validators and can leave
            // consumers permanently observing PENDING instead of the settled status.
            this.broadcastFormStatus(false);
          }
        }
      );

      this.subMaps['formValueChangesSub']?.unsubscribe();
      let previousLocalValue = this.formDefMap?.formConfig?.relatedRecords?.displayTargets?.length
        ? this.getPersistedFormValue()
        : null;
      this.subMaps['formValueChangesSub'] = this.form.valueChanges.subscribe(() => {
        const optedIn = !!this.formDefMap?.formConfig?.relatedRecords?.displayTargets?.length;
        const nextLocalValue = optedIn ? this.getPersistedFormValue() : null;
        const localChanged = !optedIn || !_isEqual(previousLocalValue, nextLocalValue);
        previousLocalValue = nextLocalValue;
        if (localChanged) this.formValueGeneration += 1;
        this.publishPreviewSample();
        const conflict = this.formConflictState();
        if (conflict?.status === 'reviewing' && this.formConflictReviewState()) {
          const local = immutableFormMetadata(this.getPersistedFormValue());
          const reviewing = { ...conflict, local } satisfies FormConflictState;
          this.formConflictState.set(reviewing);
          this.formConflictReviewState.set(this.conflictReviewService.project(reviewing, local, this.componentDefArr));
        }
        if (!this.shouldRefreshDebugSnapshots()) {
          return;
        }
        this.refreshAllDebugInfo({ captureModelPrevious: true });
      });
    }
    // set the initial signal values...
    this.formGroupStatus.set(this.dataStatus);
    this.refreshAllDebugInfo();
    // TODO: Placeholder for form-level expressions handling
    // Init the change event consumer
    // if (this.formDefMap?.formConfig.expressions){
    //   this.valueChangeEventConsumer.bind({
    //     formComponent: this,
    //     customHandlerFn: async (event: FormComponentEventBase) => {
    //       this.loggerService.debug(`${this.logName}: Value change event received: `, event);
    //     }
    //   });
    // }
  }
  /**
   * Refresh the form group status signal and publish a FORM_VALIDATION_BROADCAST
   * with the current data status.
   *
   * Use this whenever a control value/state has been mutated with `emitEvent: false`
   * — e.g. expression-driven model updates — so consumers like the Save button
   * effect can re-evaluate. Without this, silent updates can leave the UI's idea
   * of validity out of sync with the FormGroup's actual state.
   *
   * Pass `false` when Angular has already recalculated validation for the event
   * being broadcast, particularly for settled async-validation status changes.
   */
  public broadcastFormStatus(revalidate = true): void {
    if (!this.form) {
      return;
    }
    if (revalidate) {
      this.form.updateValueAndValidity({ emitEvent: false });
    }
    const status = this.dataStatus;
    this.formGroupStatus.set(status);
    this.eventBus.publish(
      createFormValidationBroadcastEvent({
        isValid: status.valid,
        errors: status.errors,
        status,
      })
    );
  }
  private applyValidationGroups(groups: string[], broadcastSettlement = true): void {
    this.enabledValidationGroups = groups;
    const validationGroups = this.validationGroups;
    this.componentDefArr.forEach(entry => this.formService.updateValidators(entry, groups, validationGroups));
    const form = this.form;
    if (!form) return;

    this.formService.setValidators(form, this.formValidators, groups, validationGroups, {
      emitEvent: false,
      rootForm: this.formDefMap,
    });
    this.broadcastFormStatus(false);
    if (broadcastSettlement && this.formService.hasPendingValidation(form)) {
      // Silent group changes can also settle silently, so refresh consumers
      // that use the broadcast to leave the pending state.
      const loadRevision = this.formLoadRevision;
      void this.waitForPendingValidation().then(settled => {
        if (settled && !this.isDestroyed && this.form === form && this.formLoadRevision === loadRevision) {
          this.broadcastFormStatus(false);
        }
      });
    }
  }

  /**
   * Create the form group based on the form definition map.
   */
  private async createFormGroup(): Promise<void> {
    if (this.formDefMap && this.formDefMap.formConfig) {
      const components = this.formDefMap.components;
      // set up the form group
      const formGroupMap = this.formService.groupComponentsByName(this.formDefMap);
      this.loggerService.debug(`${this.logName}: formGroup:`, formGroupMap);
      // create the form group
      if (!_isEmpty(formGroupMap.withFormControl)) {
        this.form = new FormGroup(formGroupMap.withFormControl);
        if (!this.form) {
          const msg = `${this.logName}: Failed to create Angular FormGroup, check the form definition.`;
          this.loggerService.error(msg);
          throw new Error(msg);
        }

        // set up validators
        const validatorConfig = this.formValidators;
        const enabledValidationGroups = this.enabledValidationGroups;
        const validationGroups = this.validationGroups;
        this.formService.setValidators(this.form, validatorConfig, enabledValidationGroups, validationGroups, {
          rootForm: this.formDefMap,
        });
      } else if (Object.keys(formGroupMap.completeGroupMap ?? {}).length < 1) {
        // Note that a form can be composed of only components that don't have models, and so don't have FormControls.
        // That is ok. But a form must have at least one component.
        const msg = `No form controls found in the form definition. Form cannot be rendered.`;
        this.loggerService.error(`${this.logName}: ${msg}`);
        throw new Error(msg);
      }
    }
  }

  @HostBinding('class.edit-mode') get isEditMode() {
    return this.editMode();
  }

  @HostBinding('class') get hostClasses(): string {
    const modeClass = this.editMode() ? 'rb-form-edit' : 'rb-form-view';
    const debugOpenClass =
      this.debugState.isDebugEnabled() && !this.debugState.panelCollapsed() ? 'rb-form-debug-open' : '';
    const debugPopoutClass = this.debugState.isDebugPopoutWindow() ? 'rb-form-debug-popout' : '';
    const baselineClasses = `rb-form-host ${modeClass} ${debugOpenClass} ${debugPopoutClass}`.trim();
    if (!this.formDefMap?.formConfig) {
      return baselineClasses;
    }

    const cssClasses = this.editMode()
      ? this.formDefMap.formConfig.editCssClasses
      : this.formDefMap.formConfig.viewCssClasses;

    if (!cssClasses) {
      return baselineClasses;
    }

    if (_isString(cssClasses)) {
      return `${baselineClasses} ${cssClasses}`.trim();
    }

    // If cssClasses is an object with key-value pairs, transform it to space-delimited string
    // where keys with truthy values become class names
    const resolvedClasses = Object.entries(cssClasses)
      .filter(([_, value]) => value)
      .map(([className, _]) => className)
      .join(' ');
    return `${baselineClasses} ${resolvedClasses}`.trim();
  }

  /**
   * Get the validation errors from all the controls in this form, and recurse into the control's child controls.
   */
  public getValidationErrors(visibleOnly = false): FormValidatorSummaryErrors[] {
    const summaryErrors: FormValidatorSummaryErrors[] = [];

    // component validators
    const mapEntries = this.formDefMap?.components ?? [];
    for (const mapEntry of mapEntries) {
      const errors = this.formService.getFormValidatorSummaryErrors(
        mapEntry,
        visibleOnly ? control => this.getVisibleControlValidationErrors(control) : undefined
      );
      summaryErrors.push(...errors);
    }

    /* Form validator notes:
     * 1. `getValidationErrors` can be called while this component is being created,
     *  and before the FormComponent.form is available.
     *  A later 'queue' call should update it after the form is ready,
     *  so don't try to process the FormComponent.form if it is not available.
     * 2. Collect the form-level validation errors after component validation errors,
     *  so that any component details are already present, and it is clear whether assigning
     *  errors to a component can re-use existing details or requires creating a new entry.
     */
    const form = this.form;
    if (form) {
      const formErrors = visibleOnly
        ? this.getVisibleControlValidationErrors(form)
        : this.formService.getFormValidatorComponentErrors(form);
      this.assignFormValidatorErrorsToComponent(summaryErrors, formErrors);
    }

    return summaryErrors;
  }

  public getVisibleFieldValidationErrors(entry: FormFieldCompMapEntry | undefined): FormValidatorComponentErrors[] {
    // Track broadcasts so OnPush fields refresh after silent validation changes.
    this.formGroupStatus();
    const control = entry?.model?.formControl;
    if (!control) return [];

    const errors = this.getVisibleControlValidationErrors(control);
    const form = this.form;
    const lineagePaths = entry.lineagePaths;
    if (form && lineagePaths && (form.errors || this.saveValidationErrors()?.controls.has(form))) {
      errors.push(
        ...this.getVisibleControlValidationErrors(form).filter(
          error => error.targetField && isMatchingLineagePaths(lineagePaths, error.targetField)
        )
      );
    }
    return errors;
  }

  private getVisibleControlValidationErrors(control: AbstractControl): FormValidatorComponentErrors[] {
    const attempt = this.saveValidationErrors();
    const saved = control.enabled ? attempt?.controls.get(control) : undefined;
    const sameFormGeneration = attempt?.generation === this.formValueGeneration;
    const matchesSnapshot = saved && _isEqual(control.value, saved.value);
    const visible: FormValidatorComponentErrors[] = [];

    for (const { error, validator } of this.formService.getControlValidationErrors(control)) {
      const target =
        control === this.form && error.targetField
          ? this.getComponentDefByName(error.targetField)?.model?.formControl
          : control;
      if (
        target?.touched === true ||
        error.class === 'server' ||
        saved?.errors.some(
          previous =>
            previous.validator === validator &&
            ((matchesSnapshot && sameFormGeneration && validator !== undefined) || _isEqual(previous.error, error))
        )
      ) {
        visible.push(error);
      }
    }

    // Only rules excluded from interactive validation can supply a saved message.
    // An enabled rule supplies its live result, which may have passed on recheck.
    if (matchesSnapshot) {
      for (const { error, validator, saveOnly } of saved.errors) {
        if (
          saveOnly &&
          validator &&
          !this.formService.isValidatorEnabled(validator, this.enabledValidationGroups, this.validationGroups) &&
          !visible.some(current => _isEqual(current, error))
        ) {
          visible.push(error);
        }
      }
    }
    return visible;
  }

  private revealSaveValidationErrors(form: FormGroup, interactiveGroups: string[]): void {
    const controls = new WeakMap<AbstractControl, SaveValidationControlSnapshot>();
    const validationGroups = this.validationGroups;
    const capture = (control: AbstractControl): void => {
      if (!control.invalid) return;
      const errors = this.formService.getControlValidationErrors(control).map(entry => ({
        ...entry,
        saveOnly:
          entry.validator !== undefined &&
          !this.formService.isValidatorEnabled(entry.validator, interactiveGroups, validationGroups),
      }));
      if (errors.length > 0) controls.set(control, { value: control.value, errors });
      if (control instanceof FormGroup || control instanceof FormArray) {
        Object.values(control.controls).forEach(capture);
      }
    };
    capture(form);
    this.saveValidationErrors.set({ controls, generation: this.formValueGeneration });
    this.broadcastFormStatus(false);
  }

  /**
   * Assign form-level validation errors to components using the form validators config.
   * @param summaryErrors The current summary errors.
   * @param formErrors The form-level validation errors.
   */
  public assignFormValidatorErrorsToComponent(
    summaryErrors: FormValidatorSummaryErrors[],
    formErrors: FormValidatorComponentErrors[]
  ): void {
    if (formErrors.length < 1) {
      return;
    }

    const unownedFormError: FormValidatorComponentErrors[] = [];
    for (const componentError of formErrors) {
      // If there is no target field, this validation error is 'unowned' and is an overall form error.
      const targetFieldLineagePaths = componentError.targetField;
      if (targetFieldLineagePaths === undefined) {
        unownedFormError.push(componentError);
        continue;
      }

      // Find any existing errors for the matching lineage paths.
      const summaryError = summaryErrors.find(s => isMatchingLineagePaths(s.lineagePaths, targetFieldLineagePaths));

      if (summaryError !== undefined) {
        // Add the error to any existing summary error for the component.
        if (!summaryError.errors.includes(componentError)) {
          summaryError.errors.push(componentError);
        }
      } else {
        // Find the component using the lineage path and add the summary error.
        const componentMapEntry = this.getComponentDefByName(targetFieldLineagePaths);
        if (!!componentMapEntry?.lineagePaths) {
          const { id, labelMessage } = this.formService.componentIdLabel(componentMapEntry.compConfigJson);
          summaryErrors.push({
            id: id,
            message: labelMessage,
            lineagePaths: componentMapEntry.lineagePaths,
            errors: [componentError],
          });
        } else {
          this.loggerService.warn(
            `${this.logName}: Could not assign validation error to component ${JSON.stringify({ componentError, targetFieldLineagePaths })}`
          );
        }
      }
    }

    // Add any form-level errors at the start of the array of summary errors.
    if (unownedFormError.length > 0) {
      summaryErrors.unshift({
        id: null,
        message: '@validator-error-form-level',
        errors: unownedFormError,
        lineagePaths: this.formService.buildLineagePaths(),
      });
    }
  }

  public getDebugInfo() {
    this.formDebugInfo.name = this.appName;
    this.formDebugInfo.status = this.status();
    this.formDebugInfo.componentsLoaded = this.componentsLoaded();
    this.formDebugInfo.isReady = this.isReady;
    this.formDebugInfo.children = this.componentDefArr?.map((i, siblingIndex) =>
      this.getComponentDebugInfo(i, [], siblingIndex)
    );
    return this.formDebugInfo;
  }

  public getDebugFormValue(): Record<string, unknown> {
    return this.getPersistedFormValue();
  }

  public getDebugRawFormValue(): Record<string, unknown> {
    return this.safePlainObjectSnapshot((this.form?.getRawValue?.() ?? {}) as Record<string, unknown>);
  }

  private getPersistedFormValue(): Record<string, unknown> {
    const optedIn = !!this.formDefMap?.formConfig?.relatedRecords?.displayTargets?.length;
    const formValue = this.formService.recordFormPayload(this.form, this.formDefMap?.completeGroupMap);
    if (optedIn && this.form) {
      omitAbsentRelatedDisplayValues(formValue, this.form, this.formDefMap!.formConfig.relatedRecords!);
    }
    // Raw references determine activation even if their selectors are disabled;
    // every submitted value still comes from Angular's legacy value view.
    return optedIn
      ? projectRelatedDisplayMetadata(
          formValue,
          this.formDefMap?.formConfig?.relatedRecords,
          this.form?.getRawValue() ?? {}
        )
      : formValue;
  }

  /** Persistence activation changes cannot safely share a three-way merge contract. */
  private planLocalConflictRebase(
    ...args: Parameters<typeof planFormConflictRebase>
  ): ReturnType<typeof planFormConflictRebase> {
    const [baseline, conflict, local] = args;
    const contract = this.formDefMap?.formConfig?.relatedRecords;
    if (
      contract?.displayTargets.length &&
      baseline &&
      conflict?.latest &&
      (!relatedDisplayReferencesEqual(baseline.metadata, local, contract) ||
        !relatedDisplayReferencesEqual(baseline.metadata, conflict.latest, contract))
    ) {
      return { eligible: false, reason: 'form-fingerprint-mismatch' };
    }
    return planFormConflictRebase(...args);
  }

  /** Only descriptor-declared active targets are expression-owned controls. */
  public isActiveRelatedDisplayControl(control: AbstractControl): boolean {
    return this.relatedDisplayControlKind(control) === 'display';
  }

  private relatedDisplayControlKind(control: AbstractControl): 'display' | 'ancestor' | 'local' {
    const contract = this.formDefMap?.formConfig?.relatedRecords;
    if (!contract?.displayTargets.length || !this.form) return 'local';
    const metadata = this.form.getRawValue();
    let ancestor = false;
    for (const target of contract.displayTargets) {
      if (!relatedDisplayActive(metadata, contract, target.relationId)) continue;
      const path = target.metadataPointer
        .slice(1)
        .split('/')
        .map(token => token.replace(/~1/g, '/').replace(/~0/g, '~'));
      const targetControl = this.form.get(path);
      for (let current: AbstractControl | null = control; current; current = current.parent) {
        if (current === targetControl) return 'display';
      }
      for (let current = targetControl?.parent; current; current = current.parent) {
        if (current === control) ancestor = true;
      }
    }
    return ancestor ? 'ancestor' : 'local';
  }

  private localDirtyRequestControls = new WeakSet<AbstractControl>();

  /** Keep legacy dirty intent for local controls and explicit ancestor requests;
   * ignore only dirty state propagated entirely from active display children. */
  private hasLocalDirtyControl(control: AbstractControl): boolean {
    const kind = this.relatedDisplayControlKind(control);
    if (kind === 'display') return false;
    if (kind === 'local' || this.localDirtyRequestControls?.has(control)) return control.dirty;
    const children = (control as FormGroup).controls;
    if (!children) return control.dirty;
    const values = Object.values(children) as AbstractControl[];
    return (
      values.some(child => this.hasLocalDirtyControl(child)) || (control.dirty && values.every(child => child.pristine))
    );
  }

  public hasChangesToSave(form = this.form): boolean {
    if (!form) return false;
    return this.formDefMap?.formConfig?.relatedRecords?.displayTargets?.length
      ? this.hasLocalDirtyControl(form)
      : form.dirty;
  }

  private projectLocalMetadata(value: Record<string, unknown>): Record<string, unknown> {
    const contract = this.formDefMap?.formConfig?.relatedRecords;
    return contract?.displayTargets.length ? projectRelatedDisplayMetadata(value, contract) : value;
  }

  private readonly formSaveRows = new FormSaveRows();
  private readonly repeatableEntryPaths = new WeakMap<FormArray, FormFieldCompMapEntry[]>();

  public rememberLoadedRow(array: FormArray, row: AbstractControl, index: number): void {
    this.formSaveRows.remember(array, row, index);
  }

  public forgetLoadedRows(array: FormArray): void {
    this.formSaveRows.forget(array);
  }

  public importRows(array: FormArray, isComplete: () => boolean): () => void {
    return this.formSaveRows.importRows(array, isComplete);
  }

  public isLoadedRow(array: FormArray, row: AbstractControl): boolean {
    const oid = this.trimmedParams.oid();
    return !!oid && this.formConfigMeta['oid'] === oid && this.formSaveRows.isLoadedRow(array, row);
  }

  public markRowsReadOnly(array: FormArray, renderedCount: () => number): void {
    this.formSaveRows.markRowsReadOnly(array, renderedCount);
  }

  public canEditRepeatable(array: FormArray, requiresProofs: boolean): boolean {
    const editableRowPaths = this.formConfigMeta['editableRowPaths'] as string[] | undefined;
    if (!editableRowPaths) return !requiresProofs;
    // OnPush repeatables first render before the root group attaches their controls.
    if (!this.componentsLoaded()) return false;
    const path: (string | null)[] = [];
    let control: AbstractControl = array;
    while (control.parent) {
      const parent = control.parent;
      if (parent instanceof FormArray) {
        path.unshift(null);
      } else {
        const key = Object.keys(parent.controls).find(key => parent.controls[key] === control);
        if (key === undefined) return false;
        path.unshift(key);
      }
      control = parent;
    }

    if (control !== this.form || !editableRowPaths.includes(JSON.stringify(path))) return false;
    if (!requiresProofs) return true;
    const oid = this.trimmedParams.oid();
    const proofs = this.formConfigMeta['rowProofs'] as FormRowProofs | undefined;
    return !!(
      this.form.enabled &&
      oid &&
      this.formConfigMeta['oid'] === oid &&
      proofs &&
      this.repeatableEntryPath(array)?.every(entry => this.includesSaveEntry(entry, true)) &&
      this.formSaveRows.canTrack(array, this.form, proofs)
    );
  }

  private repeatableEntryPath(array: FormArray): FormFieldCompMapEntry[] | undefined {
    const cached = this.repeatableEntryPaths.get(array);
    if (cached) return cached;

    const find = (entries: FormFieldCompMapEntry[]): FormFieldCompMapEntry[] | undefined => {
      for (const entry of entries) {
        if (entry.model?.formControl === array) return [entry];
        const childPath = find(entry.component?.formFieldCompMapEntries ?? []);
        if (childPath) return [entry, ...childPath];
      }
      return undefined;
    };
    const path = find(this.componentDefArr);
    if (path) this.repeatableEntryPaths.set(array, path);
    return path;
  }

  private includesSaveEntry(entry: FormFieldCompMapEntry, trackRows: boolean): boolean {
    const control = entry.model?.formControl;
    const allowAggregateDisabled = trackRows && (control instanceof FormGroup || control instanceof FormArray);
    return this.formService.shouldIncludeInFormControlMap(entry, allowAggregateDisabled);
  }

  private snapshotForSave(proofs?: FormRowProofs, updating = !!proofs) {
    const excluded = new Set<AbstractControl>();
    const collectExcluded = (entries: FormFieldCompMapEntry[], parentExcluded = false) => {
      for (const entry of entries) {
        const control = entry.model?.formControl;
        const omit = parentExcluded || !this.includesSaveEntry(entry, !!proofs);
        if (omit && control) excluded.add(control);
        collectExcluded(entry.component?.formFieldCompMapEntries ?? [], omit);
      }
    };
    collectExcluded(this.componentDefArr);

    const editableRowPaths = this.formConfigMeta['editableRowPaths'] as string[] | undefined;
    return this.formSaveRows.snapshot(
      this.form,
      control => !excluded.has(control) && !this.isActiveRelatedDisplayControl(control),
      proofs,
      updating,
      editableRowPaths
    );
  }

  private getComponentDebugInfo(
    formFieldCompMapEntry: FormFieldCompMapEntry,
    parentNamePath: string[] = [],
    siblingIndex: number = 0
  ): DebugInfo {
    const componentEntry = formFieldCompMapEntry;
    const componentConfigClassName = formFieldCompMapEntry?.compConfigJson?.component?.class ?? '';
    const name = this.utilityService.formFieldConfigName(formFieldCompMapEntry);
    const hierarchicalNamePath = [...parentNamePath, name];
    const lineagePaths = formFieldCompMapEntry?.lineagePaths;

    const componentResult: DebugInfo = {
      id: this.buildDebugRowId(
        'component',
        formFieldCompMapEntry,
        hierarchicalNamePath,
        componentConfigClassName,
        siblingIndex
      ),
      kind: 'component',
      name: name,
      class: componentConfigClassName,
      status: componentEntry?.component?.status()?.toString() ?? '',
      viewInitialised: componentEntry?.component?.viewInitialised(),
      lineagePaths,
      componentAttributes: this.extractFieldRuntimeAttributes(componentEntry?.component),
      modelAttributes: this.extractModelRuntimeAttributes(componentEntry?.model, componentEntry?.component),
    };

    // If the component has children components, recursively get their debug info. This used to be hardcoded for specific component types, but now it is generic.
    const component = formFieldCompMapEntry?.component;
    if (Array.isArray(component?.formFieldCompMapEntries)) {
      componentResult.children = component?.formFieldCompMapEntries?.map(
        (i: FormFieldCompMapEntry, childIndex: number) =>
          this.getComponentDebugInfo(i, hierarchicalNamePath, childIndex)
      );
    }

    if (componentEntry?.layout) {
      const layoutName = formFieldCompMapEntry?.compConfigJson?.layout?.name ?? `${name}-layout`;
      const layoutNamePath = [...parentNamePath, layoutName];
      return {
        id: this.buildDebugRowId(
          'layout',
          formFieldCompMapEntry,
          layoutNamePath,
          formFieldCompMapEntry?.compConfigJson?.layout?.class ?? '',
          siblingIndex
        ),
        kind: 'layout',
        lineagePaths,
        name: layoutName,
        class: formFieldCompMapEntry?.compConfigJson?.layout?.class ?? '',
        status: componentEntry?.layout?.status()?.toString() ?? '',
        viewInitialised: componentEntry?.layout?.viewInitialised(),
        layoutAttributes: this.extractFieldRuntimeAttributes(componentEntry?.layout),
        children: [componentResult],
      };
    } else {
      return componentResult;
    }
  }

  private refreshAllDebugInfo(opts?: { captureModelPrevious?: boolean; resetConfigInitial?: boolean }) {
    if (!this.shouldRefreshDebugSnapshots()) {
      return;
    }
    this.refreshTranslatedConfigDebugInfo(!!opts?.resetConfigInitial);
    this.refreshModelDebugInfo(!!opts?.captureModelPrevious);
    if (this.shouldRefreshComponentDebugInfo()) {
      this.refreshComponentDebugInfo();
    }
    this.debugState.setFormValueSnapshots(this.getDebugFormValue(), this.getDebugRawFormValue());
  }

  private shouldRefreshDebugSnapshots(): boolean {
    return this.debugState.isDebugEnabled();
  }

  private shouldRefreshComponentDebugInfo(): boolean {
    return (
      this.debugState.isDebugEnabled() && (!this.debugState.panelCollapsed() || this.debugState.isDebugPopoutWindow())
    );
  }

  private refreshTranslatedConfigDebugInfo(resetInitial: boolean) {
    this.debugState.setTranslatedConfigSnapshot(this.formDefMap?.formConfig ?? {}, resetInitial);
  }

  private refreshModelDebugInfo(captureModelPrevious: boolean) {
    this.debugState.setModelSnapshot(this.getDebugFormValue(), captureModelPrevious);
  }

  private refreshComponentDebugInfo() {
    this.debugState.setComponentDebugInfo(this.getDebugInfo());
  }

  public computeChangedPaths(
    previous: unknown,
    current: unknown,
    opts?: { maxDepth?: number; maxPaths?: number }
  ): string[] {
    return this.debugState.computeChangedPaths(previous, current, opts);
  }

  public clearDebugEvents(): void {
    this.debugState.clearDebugEvents();
  }

  public getFilteredDebugEvents() {
    return this.debugState.getFilteredDebugEvents();
  }

  public setDebugEventMaxItems(value: number | string): void {
    this.debugState.setDebugEventMaxItems(value);
  }

  private buildDebugRowId(
    kind: DebugInfo['kind'],
    entry: FormFieldCompMapEntry,
    hierarchicalNamePath: string[],
    className: string,
    siblingIndex: number
  ): string {
    const lineagePointer =
      kind === 'layout' ? entry?.lineagePaths?.layoutJsonPointer : entry?.lineagePaths?.angularComponentsJsonPointer;
    if (lineagePointer) {
      return `${kind}|${lineagePointer}`;
    }
    const recordType = this.trimmedParams.recordType() || '';
    const formName = this.trimmedParams.formName() || '';
    return `${kind}|${recordType}|${formName}|${hierarchicalNamePath.join('/') || '(no-name)'}|${className || '(no-class)'}|${siblingIndex}`;
  }

  private extractFieldRuntimeAttributes(target?: unknown): Record<string, unknown> {
    const typedTarget = target as Record<string, unknown> | undefined;
    if (!typedTarget) {
      return {};
    }
    return this.safePlainObjectSnapshot({
      status: this.safeInvoke(() => (typedTarget['status'] as () => unknown)?.()),
      viewInitialised: this.safeInvoke(() => (typedTarget['viewInitialised'] as () => unknown)?.()),
      isVisible: this.safeInvoke(() => typedTarget['isVisible']),
      isReadonly: this.safeInvoke(() => typedTarget['isReadonly']),
      isDisabled: this.safeInvoke(() => typedTarget['isDisabled']),
      isRequired: this.safeInvoke(() => typedTarget['isRequired']),
      isValid: this.safeInvoke(() => typedTarget['isValid']),
      showValidState: this.safeInvoke(() => typedTarget['showValidState']),
      hostBindingCssClasses: this.safeInvoke(() => typedTarget['hostBindingCssClasses']),
      name: this.safeInvoke(() => typedTarget['name']),
      className: this.safeInvoke(() => typedTarget['className']),
    });
  }

  private extractModelRuntimeAttributes(model?: unknown, component?: unknown): Record<string, unknown> {
    if (!model) {
      return {};
    }
    const typedModel = model as Record<string, unknown>;
    const typedComponent = component as Record<string, unknown> | undefined;
    const modelFormControl = this.safeInvoke(() => typedComponent?.['formControl']) ?? typedModel['formControl'];
    const typedFormControl = (modelFormControl ?? {}) as Record<string, unknown>;
    return this.safePlainObjectSnapshot({
      name: typedModel['name'],
      validators: typedModel['validators'],
      value: this.safeInvoke(() => (typedModel['getValue'] as () => unknown)?.()),
      formControl: {
        value: typedFormControl['value'],
        status: typedFormControl['status'],
        errors: typedFormControl['errors'],
        pristine: typedFormControl['pristine'],
        dirty: typedFormControl['dirty'],
        touched: typedFormControl['touched'],
        untouched: typedFormControl['untouched'],
        disabled: typedFormControl['disabled'],
        enabled: typedFormControl['enabled'],
        pending: typedFormControl['pending'],
        valid: typedFormControl['valid'],
        invalid: typedFormControl['invalid'],
      },
    });
  }

  private safeInvoke<T>(callable: () => T): T | undefined {
    try {
      return callable();
    } catch (error) {
      this.loggerService.debug(`${this.logName}: debug safeInvoke failed`, error);
      return undefined;
    }
  }

  private safePlainObjectSnapshot(value: unknown): Record<string, unknown> {
    return this.debugState.safePlainObjectSnapshot(value);
  }

  /**
   * Find the first matching form field component map entry by name or lineage path.
   * @param name The form config name or lineage path to look for.
   * @param componentDefArr The entries to search in, recursing into any children.
   * @return The first matching entry, or undefined if none match.
   */
  public getComponentDefByName(
    name: string | LineagePathsOptional,
    componentDefArr?: FormFieldCompMapEntry[]
  ): FormFieldCompMapEntry | undefined {
    return this.formService.getFormFieldCompMapEntry(name, componentDefArr ?? this.componentDefArr);
  }

  private prepareFieldsForCreate(entries: FormFieldCompMapEntry[]): string | undefined {
    for (const { component } of entries) {
      if (!component?.isVisible) continue;
      if (
        component instanceof DataLocationComponent ||
        component instanceof FileUploadComponent ||
        component instanceof PublishDataLocationSelectorComponent
      ) {
        const problem = component.prepareForCreate();
        if (problem) return problem;
      }
      const problem = this.prepareFieldsForCreate(component?.formFieldCompMapEntries ?? []);
      if (problem) return problem;
    }
    return undefined;
  }

  protected get hasFailedInitialImport(): boolean {
    return this.behaviourManager.hasFailedInitialImport;
  }

  protected get isLoadingRecordMetadata(): boolean {
    return this.behaviourManager.isLoadingMetadata;
  }

  protected retryInitialImports(): Promise<void> {
    return this.behaviourManager.retryInitialImports();
  }

  public async saveForm(options?: SaveOperationEventConfig & SaveRedirectEventConfig): Promise<void> {
    if (
      this.saveValidationScope ||
      _isNull(this.saveResponse()) ||
      this.manualConflictResolutionPending() ||
      this.creatingRecord()
    )
      return;
    await this.runSaveAttempt(options);
  }

  private async runSaveAttempt(
    options?: SaveOperationEventConfig & SaveRedirectEventConfig,
    manualResolution?: { conflict: FormConflictState; candidate: Record<string, unknown> }
  ): Promise<boolean> {
    if (this.previewMode) return false;
    const form = this.form;
    const loadRevision = this.formLoadRevision;
    const identity = this.currentFormRecordIdentity();
    const ownsForm = () => !this.isDestroyed && this.form === form && this.formLoadRevision === loadRevision;
    const ownsOriginalRecord = () => ownsForm() && _isEqual(this.currentFormRecordIdentity(), identity);
    let completed = false;
    let persisted = false;
    const complete = (event: SaveResultEvent) => {
      if (completed || !ownsForm()) return;
      completed = true;
      if (manualResolution) {
        persisted = this.saveResponse()?.wasPersisted() === true;
        // Subscribers can submit synchronously after NgRx handles the result.
        this.manualConflictResolutionPending.set(false);
        try {
          this.refreshManualConflictReview();
        } catch (error) {
          this.loggerService.warn(`${this.logName}: Unable to refresh the manual conflict review.`, error);
        }
      }
      this.eventBus.publish(event);
    };

    let failureMessage = '@record-save-not-dispatched';
    try {
      let prepared: PreparedConflictResolution | undefined;
      if (manualResolution) {
        this.manualConflictResolutionPending.set(true);
        this.store.dispatch(FormActions.beginFormSubmit());
        if (!ownsOriginalRecord()) return false;
        this.saveResponse.set(undefined);
        this.clearServerSaveProblems();
        const retry = await this.prepareConflictRetry(
          manualResolution.conflict,
          manualResolution.candidate,
          'client-manually-resolved',
          false
        );
        if (!ownsOriginalRecord()) return false;
        if (!retry) {
          failureMessage = '@form-conflict-reviewing-message';
          return false;
        }
        this.form?.markAllAsDirty();
        prepared = retry;
      }
      await this.executeSave(options, prepared, complete);
      return persisted && ownsOriginalRecord();
    } catch (error) {
      if (ownsForm()) this.loggerService.error(`${this.logName}: Error completing form submission:`, error);
      return false;
    } finally {
      if (!completed && ownsOriginalRecord()) {
        if (_isNull(this.saveResponse())) this.saveResponse.set(undefined);
        complete(
          createFormSaveFailureEvent({
            error: failureMessage,
            operation: identity.oid ? 'update' : 'create',
            formScopeId: this.eventScopeId,
            requestId: manualResolution?.conflict.requestId,
          })
        );
      }
    }
  }

  private async executeSave(
    options: (SaveOperationEventConfig & SaveRedirectEventConfig) | undefined,
    preparedResolution: PreparedConflictResolution | undefined,
    complete: (event: SaveResultEvent) => void
  ): Promise<void> {
    const form = this.form;
    const loadRevision = this.formLoadRevision;
    let saveOid = this.trimmedParams.oid();
    const recordType = this.trimmedParams.recordType();
    const formName = this.trimmedParams.formName();
    // Awaited validation, transport and metadata work belongs to this exact form.
    // Neither a new OID nor a reload of the same OID may inherit its result or intent.
    const ownsSave = () =>
      !this.isDestroyed &&
      this.form === form &&
      this.formLoadRevision === loadRevision &&
      this.trimmedParams.oid() === saveOid &&
      this.trimmedParams.recordType() === recordType &&
      this.trimmedParams.formName() === formName;
    if (!ownsSave() || this.creatingRecord()) return;
    const conflict = this.formConflictState();
    if (this.saveNavigationPending() || this.saveBlockedByConflict()) {
      complete(
        createFormSaveFailureEvent({
          error:
            this.saveNavigationPending() || this.formReloadRequired()
              ? '@record-form-reload-required'
              : conflict?.status === 'form-changed'
                ? '@record-save-form-definition-changed'
                : conflict?.status === 'deleted'
                  ? '@form-conflict-deleted-message'
                  : '@form-conflict-permission-lost-message',
          formScopeId: this.eventScopeId,
          requestId: conflict?.requestId,
        })
      );
      return;
    }
    const forceSave = options?.force ?? false;
    const operation = options?.operation;
    const targetStep = options?.targetStep ?? '';
    const enabledValidationGroups = options?.enabledValidationGroups ?? this.enabledValidationGroups;
    const formIsModified = this.hasChangesToSave(form) || forceSave;
    const saveOperation: 'create' | 'update' = _isEmpty(saveOid) ? 'create' : 'update';

    // Keep the action's validators in place through its check only. Restore
    // the interactive groups before transport and before applying server errors.
    const validation = form ? { interactiveGroups: [...this.enabledValidationGroups] } : undefined;
    this.saveValidationScope = validation;
    let validationSettled = true;
    let formIsValid: boolean | undefined;
    try {
      if (!preparedResolution) this.clearServerSaveProblems();
      if (form && options?.enabledValidationGroups) {
        this.applyValidationGroups(enabledValidationGroups, false);
      }
      if (this.formService.hasPendingValidation(form)) {
        validationSettled = await this.waitForPendingValidation();
        if (!ownsSave() || this.saveBlockedByConflict()) return;
        if (validationSettled) this.broadcastFormStatus(false);
      }
      formIsValid = form?.valid;
      if (validationSettled && form?.invalid && formIsModified) {
        this.revealSaveValidationErrors(form, validation?.interactiveGroups ?? this.enabledValidationGroups);
      }
    } finally {
      if (validation && this.saveValidationScope === validation) {
        this.saveValidationScope = undefined;
        if (
          !this.isDestroyed &&
          this.form === form &&
          this.formLoadRevision === loadRevision &&
          !this.validationGroupNamesEqual(this.enabledValidationGroups, validation.interactiveGroups)
        ) {
          this.applyValidationGroups(validation.interactiveGroups);
        }
      }
    }
    if (!validationSettled) {
      const message = '@dmpt-form-validation-timeout';
      this.loggerService.warn(`${this.logName}: ${message}`);
      complete(
        createFormSaveFailureEvent({
          kind: 'client-validation',
          error: message,
          formScopeId: this.eventScopeId,
        })
      );
      return;
    }

    if (this.form && formIsModified) {
      if (formIsValid) {
        const creating = !this.trimmedParams.oid();
        if (this.behaviourManager.isLoadingMetadata || this.formSaveRows.hasPendingImport(this.form)) {
          complete(
            createFormSaveFailureEvent({
              error: 'Wait for the linked record to finish loading before saving.',
              formScopeId: this.eventScopeId,
            })
          );
          return;
        }
        if (this.behaviourManager.hasPendingRecordImport) {
          complete(
            createFormSaveFailureEvent({
              error: this.hasFailedInitialImport
                ? 'Retry the initial linked record import before saving.'
                : 'Retry or change the linked record before saving.',
              formScopeId: this.eventScopeId,
            })
          );
          return;
        }
        const pendingInput = creating ? this.prepareFieldsForCreate(this.componentDefArr) : undefined;
        if (pendingInput) {
          complete(createFormSaveFailureEvent({ error: pendingInput, formScopeId: this.eventScopeId }));
          return;
        }

        let leavingCreatedRecord = false;
        if (creating) this.creatingRecord.set(true);
        this.saveValidationErrors.set(undefined);
        this.saveResponse.set(null); // Indicate save in progress
        this.store.dispatch(FormActions.submitFormStarted());
        this.loggerService.info(
          `${this.logName}: Save validation passed, targetStep: ${targetStep}, enabledValidationGroups: ${enabledValidationGroups}. Saving...`
        );
        this.loggerService.debug(`${this.logName}: Form value:`, this.form.value);

        try {
          let response: RecordActionResult;
          let currentFormSnapshot = this.captureFormValueGeneration();
          let currentFormValue = currentFormSnapshot.value;
          if (preparedResolution) {
            this.adoptPreparedConflictResolution(preparedResolution, currentFormValue);
          }
          let requestBaseline = preparedResolution?.baseline ?? this.recordBaselineState();
          let concurrency = preparedResolution?.concurrency ?? this.formMutationConcurrency();
          let resolutionRetryAttempted = Boolean(preparedResolution);
          const namedIntent = Boolean((typeof operation === 'string' && operation.length > 0) || targetStep);
          const existingConflict = this.formConflictState();

          // Named validation operations and workflow transitions are never
          // inferred complete from visible values. A subsequent user-initiated
          // save may explicitly retry them against the latest exact version.
          if (saveOperation === 'update' && namedIntent && existingConflict?.status === 'stale') {
            const explicitPlan = this.planLocalConflictRebase(
              requestBaseline,
              existingConflict,
              currentFormValue,
              this.formDefMap?.formFingerprint,
              this.currentFormRecordIdentity()
            );
            if (!explicitPlan.eligible) {
              if (explicitPlan.reason === 'overlapping-changes') {
                this.formConflictState.set({ ...existingConflict, status: 'reviewing' });
              }
              this.loggerService.warn(
                `${this.logName}: named conflict retry requires review (${explicitPlan.reason}).`
              );
              this.saveResponse.set(undefined);
              // FORM_SUBMIT has already moved the scoped NgRx state to SAVING.
              // Completing this non-dispatched attempt keeps the form usable
              // while retaining its conflict/review state.
              complete(
                createFormSaveFailureEvent({
                  error: '@form-conflict-reviewing-message',
                  operation: saveOperation,
                  formScopeId: this.eventScopeId,
                  requestId: existingConflict.requestId,
                })
              );
              return;
            }
            const prepared = await this.prepareConflictRetry(
              existingConflict,
              explicitPlan.rebase.candidate,
              'client-auto-merged',
              true,
              currentFormSnapshot
            );
            if (!ownsSave()) return;
            if (!prepared) {
              this.saveResponse.set(undefined);
              complete(
                createFormSaveFailureEvent({
                  error: '@form-conflict-reviewing-message',
                  operation: saveOperation,
                  formScopeId: this.eventScopeId,
                  requestId: existingConflict.requestId,
                })
              );
              return;
            }
            currentFormValue = prepared.value;
            requestBaseline = prepared.baseline;
            concurrency = prepared.concurrency;
            resolutionRetryAttempted = true;
          }
          // Snapshot and mark pristine together: preserveLocalEdits uses dirty to identify
          // edits made after this save payload was sent.
          this.hasUnconfirmedSaveEdits ||= this.hasChangesToSave();
          this.localDirtyRequestControls = new WeakSet<AbstractControl>();
          const proofs =
            !creating && this.formConfigMeta['oid'] === saveOid
              ? (this.formConfigMeta['rowProofs'] as FormRowProofs | undefined)
              : undefined;
          const submitted = proofs && !resolutionRetryAttempted ? this.snapshotForSave(proofs, true) : undefined;
          const formSaveOptions = proofs
            ? {
                ...(formName ? { formName } : {}),
                ...(submitted?.hasLists ? { rowEdits: submitted.rowEdits } : {}),
              }
            : undefined;
          this.form.markAsPristine();
          if (creating) {
            // Actual record creation via RecordService call
            response = await this.recordService.create(
              currentFormValue,
              this.trimmedParams.recordType(),
              targetStep,
              operation,
              concurrency
            );
          } else {
            // The record version and the row proofs describe the same loaded representation.
            response = await this.recordService.update(
              this.trimmedParams.oid(),
              submitted?.metadata ?? currentFormValue,
              targetStep,
              operation,
              concurrency,
              ...(formSaveOptions ? [formSaveOptions] : [])
            );
          }
          if (!ownsSave()) return;
          if (this.recordBaselineState() !== requestBaseline) {
            this.loggerService.warn(`${this.logName}: ignored a save response after the form scope changed.`);
            this.saveResponse.set(undefined);
            return;
          }

          const ordinaryMetadataUpdate = saveOperation === 'update' && !namedIntent;
          if (
            !response.wasPersisted() &&
            !resolutionRetryAttempted &&
            ordinaryMetadataUpdate &&
            this.isRecordRevisionStaleConflict(response)
          ) {
            this.captureConflictResponse(response, requestBaseline);
            const conflict = this.formConflictState();
            const automaticSnapshot = this.captureFormValueGeneration();
            const automaticPlan = this.planLocalConflictRebase(
              requestBaseline,
              conflict,
              automaticSnapshot.value,
              this.formDefMap?.formFingerprint,
              this.currentFormRecordIdentity()
            );
            if (automaticPlan.eligible && automaticPlan.rebase.localChangesAlreadyPresent) {
              const adopted = await this.adoptLatestConflict('already-current', automaticSnapshot);
              if (!ownsSave()) return;
              if (!adopted) {
                this.saveResponse.set(response);
                complete(
                  createFormSaveFailureEvent({
                    error: '@form-conflict-reviewing-message',
                    response,
                    operation: saveOperation,
                    formScopeId: this.eventScopeId,
                    requestId: response.requestId,
                  })
                );
                return;
              }
              if (response.concurrency) {
                response.concurrency = { ...response.concurrency, resolution: 'already-current' };
              }
              this.hasUnconfirmedSaveEdits = false;
              this.saveResponse.set(response);
              const adoptedValue = this.getPersistedFormValue();
              complete(
                createFormSaveSuccessEvent({
                  savedData: adoptedValue,
                  oid: this.trimmedParams.oid(),
                  response,
                  operation: saveOperation,
                  formScopeId: this.eventScopeId,
                  requestId: response.requestId,
                  modelSnapshot: adoptedValue,
                })
              );
              return;
            }
            if (automaticPlan.eligible && conflict) {
              const prepared = await this.prepareConflictRetry(
                conflict,
                automaticPlan.rebase.candidate,
                'client-auto-merged',
                true,
                automaticSnapshot
              );
              if (!ownsSave()) return;
              if (!prepared) {
                this.saveResponse.set(response);
                complete(
                  createFormSaveFailureEvent({
                    error: '@form-conflict-reviewing-message',
                    response,
                    operation: saveOperation,
                    formScopeId: this.eventScopeId,
                    requestId: response.requestId,
                  })
                );
                return;
              }
              currentFormValue = prepared.value;
              requestBaseline = prepared.baseline;
              concurrency = prepared.concurrency;
              resolutionRetryAttempted = true;
              response = await this.recordService.update(
                this.trimmedParams.oid(),
                currentFormValue,
                '',
                undefined,
                concurrency,
                ...(formSaveOptions ? [{ formName }] : [])
              );
              if (!ownsSave()) return;
              if (this.recordBaselineState() !== requestBaseline) {
                this.loggerService.warn(
                  `${this.logName}: ignored a conflict retry response after the form scope changed.`
                );
                this.saveResponse.set(undefined);
                return;
              }
            }
          }
          // Schema diagnostics can accompany a complete save. Keep the form
          // open only when required save work remains incomplete.
          const isComplete = response.isComplete();
          if (response.wasPersisted()) {
            this.firstSaveRevision.set(undefined);
            this.hasUnconfirmedSaveEdits = false;
            this.loggerService.info(`${this.logName}: Form submitted successfully:`, response);
            if (!resolutionRetryAttempted) submitted?.markSaved(response.savedRowProofs, response.confirmedListPaths);
            if (creating && response.oid) {
              const createdOid = String(response.oid);
              this.oid.set(createdOid);
              saveOid = createdOid;
              this.locationService.replaceState(this.buildRecordPath('edit', createdOid));
              this.setupQuerySource();
            }
            const oid = !_isEmpty(response?.oid) ? String(response?.oid) : this.trimmedParams.oid();
            const redirectLocation = isComplete
              ? this.resolveRedirectLocation(options?.redirectLocation ?? '', oid)
              : '';
            const savedFingerprint = response.concurrency?.formFingerprint;
            const renderedFingerprint = requestBaseline?.formFingerprint;
            const renderedFormName = this.formConfigMeta['formName'] ?? requestBaseline?.formName;
            const renderedStage = _get(this.formConfigMeta, 'workflow.stage');
            const savedFormName = _get(response.data, 'metaMetadata.form');
            const savedStage = _get(response.data, 'workflow.stage');
            const fingerprintsKnown = Boolean(savedFingerprint && renderedFingerprint);
            // A route-authorised form renders under its own name while the
            // record keeps its stored form, so names are only compared when
            // there is no fingerprint pair to decide the form contract.
            const formChanged =
              response.reloadEditForm === true ||
              response.concurrency?.formReloadRequired === true ||
              !!(proofs && resolutionRetryAttempted) ||
              Boolean(
                (fingerprintsKnown && savedFingerprint !== renderedFingerprint) ||
                (!fingerprintsKnown && savedFormName && renderedFormName && savedFormName !== renderedFormName) ||
                (savedStage && renderedStage && savedStage !== renderedStage)
              );
            const hasNewEdits = () => {
              if (this.hasChangesToSave()) return true;
              const latestValue = this.getPersistedFormValue();
              // A control can add an undefined property that the JSON save omits.
              return (
                !_isEqual(currentFormValue, latestValue) &&
                !_isEqual(JSON.parse(JSON.stringify(currentFormValue)), JSON.parse(JSON.stringify(latestValue)))
              );
            };
            const canClose =
              isComplete &&
              Boolean(options?.closeOnSave) &&
              (!creating || !!redirectLocation || this.canNavigateBack());
            const needsCreatedEditForm =
              creating &&
              isComplete &&
              !canClose &&
              !redirectLocation &&
              Array.isArray(this.formConfigMeta['editableRowPaths']);
            const keepChangedFormOpen = (formChanged || needsCreatedEditForm) && (!isComplete || hasNewEdits());
            const closing = canClose && !keepChangedFormOpen;
            const reopenCreated = needsCreatedEditForm && !keepChangedFormOpen;
            const reloadChangedForm = (formChanged && !keepChangedFormOpen && !closing) || reopenCreated;
            const requireReload = () =>
              this.requireSavedFormReload(oid, response, currentFormValue, renderedFingerprint);
            const metadata = response.metadata;
            const formDefMap = this.formDefMap;
            const syncMode = formDefMap?.formConfig?.serverSyncOnSave ?? 'preserveLocalEdits';
            const canSyncMetadata =
              metadata !== null && typeof metadata === 'object' && !Array.isArray(metadata) && formDefMap && form;
            const finishOpenSave = async (syncMetadata: boolean, metadataSyncMode = syncMode): Promise<boolean> => {
              if (!ownsSave()) return false;
              // The persisted version is confirmed even if applying server values requires review.
              this.adoptConfirmedSaveBaseline(response, currentFormValue, requestBaseline);
              if (syncMetadata && canSyncMetadata) {
                if (metadataSyncMode !== 'never') {
                  let requiresReview: boolean;
                  try {
                    const syncResult = await this.serverSyncService.applyServerMetadata(
                      currentFormValue,
                      metadata,
                      formDefMap,
                      form,
                      metadataSyncMode
                    );
                    requiresReview = this.serverSyncRequiresReview(syncResult);
                  } catch (error) {
                    this.loggerService.error(`${this.logName}: Error applying saved record metadata:`, error);
                    requiresReview = true;
                  }
                  if (!ownsSave()) return false;
                  if (requiresReview) {
                    form.markAsDirty();
                    this.broadcastFormStatus(false);
                    this.saveResponse.set(response);
                    const event = createFormSaveFailureEvent({
                      kind: 'server-sync-review',
                      error: '@form-server-sync-review-message',
                      response,
                      operation: saveOperation,
                      formScopeId: this.eventScopeId,
                      requestId: response.requestId,
                    });
                    if (closing) {
                      // The save already completed when it started the redirect delay.
                      this.eventBus.publish(event);
                    } else {
                      complete(event);
                    }
                    return false;
                  }
                }
                this.broadcastFormStatus();
              }
              return ownsSave();
            };
            if (closing) {
              this.canCompleteSaveRedirect = () => {
                if (!ownsSave() || !this.saveNavigationPending()) return false;
                if (formChanged) {
                  if (!hasNewEdits()) return true;
                  requireReload();
                  return false;
                }
                if (!this.hasChangesToSave()) {
                  this.adoptConfirmedSaveBaseline(response, currentFormValue, requestBaseline);
                  return true;
                }
                // Success was already announced to start the redirect delay.
                // Preserve the edits that cancelled navigation and refresh the model snapshot.
                void finishOpenSave(true, syncMode === 'never' ? 'never' : 'preserveLocalEdits')
                  .then(finished => {
                    if (finished && ownsSave()) this.facade.syncModelSnapshot(this.getPersistedFormValue());
                  })
                  .catch((error: unknown) => {
                    this.loggerService.error(`${this.logName}: Error completing save with the form open:`, error);
                  })
                  .finally(() => {
                    if (ownsSave()) {
                      this.saveNavigationPending.set(false);
                      this.canCompleteSaveRedirect = undefined;
                    }
                  });
                return false;
              };
            }
            if (closing || reloadChangedForm) {
              this.saveNavigationPending.set(true);
            }
            let modelSnapshot: Record<string, unknown> | undefined;
            if (keepChangedFormOpen) {
              requireReload();
            } else if (formChanged || closing || reopenCreated) {
              this.formConflictState.set(null);
              this.formConflictReviewState.set(null);
            } else {
              const syncMetadata = !options?.closeOnSave && !redirectLocation && !!form;
              if (!(await finishOpenSave(syncMetadata)) || !ownsSave()) return;
              if (syncMetadata) modelSnapshot = this.getPersistedFormValue();
            }
            this.saveResponse.set(response);
            // Emit success event
            complete(
              createFormSaveSuccessEvent({
                savedData: currentFormValue,
                oid: oid,
                response,
                operation: saveOperation,
                formScopeId: this.eventScopeId,
                requestId: response.requestId,
                modelSnapshot,
                closeOnSave: isComplete && !keepChangedFormOpen && options?.closeOnSave ? closing : undefined,
                redirectLocation: keepChangedFormOpen ? undefined : redirectLocation || undefined,
                redirectDelaySeconds: options?.redirectDelaySeconds,
              })
            );
            if (reopenCreated) {
              const editPath = this.buildRecordPath('edit', oid);
              if (options?.focusTabOnCreate && !options.closeOnSave) {
                await this.openCreatedRecordInTab(
                  editPath,
                  options.focusTabOnCreate,
                  response.concurrency?.savedRevision
                );
              } else {
                leavingCreatedRecord = true;
                this.finishCreateNavigation(editPath);
              }
            } else if (reloadChangedForm) {
              this.reloadSavedRecordForm(oid);
            }
            return;
          } else {
            this.loggerService.warn(`${this.logName}: Form submission failed:`, response);
            this.captureConflictResponse(response, requestBaseline);
            this.leaveConflictRetryActionable(response);
            // Preserve the user's edits, but only mark controls that the server
            // explicitly identified.  A transport/unknown response must not
            // make every control appear invalid.
            this.applyServerSaveProblems(response);
            const unknownMessageKey = _isEmpty(this.trimmedParams.oid())
              ? '@dmpt-form-save-unknown-create'
              : '@dmpt-form-save-unknown-update';
            const messageKey =
              typeof response.message === 'string' && response.message.startsWith('@') ? response.message : undefined;
            const validationTimeoutMessageKey = '@record-save-record-validation-timeout';
            const problem =
              Array.isArray(response.problems) && response.problems.length === 1 ? response.problems[0] : undefined;
            // Retained conflict review state must not mask a different retry failure.
            let failureMessage = '@record-save-failed';
            if (response.concurrencyOutcome === 'form-changed') {
              failureMessage = '@record-save-form-definition-changed';
            } else if (this.formConflictState() && this.isRecordRevisionStaleConflict(response)) {
              failureMessage = '@form-conflict-stale-title';
            } else if (response.outcome === 'unknown') {
              failureMessage = unknownMessageKey;
            } else if (
              messageKey &&
              messageKey !== '@record-save-failed' &&
              messageKey !== validationTimeoutMessageKey
            ) {
              failureMessage = messageKey;
            } else if (
              response.outcome === 'not-saved' &&
              problem?.kind === 'system' &&
              (problem.phase === 'pre-save' || problem.phase === 'post-save') &&
              Array.isArray(problem.issues) &&
              problem.issues.length === 1 &&
              problem.issues[0]?.code === 'record-validation-timeout'
            ) {
              failureMessage = validationTimeoutMessageKey;
            }
            this.saveResponse.set(response);
            complete(
              createFormSaveFailureEvent({
                error: failureMessage,
                response,
                operation: saveOperation,
                formScopeId: this.eventScopeId,
                requestId: response.requestId,
              })
            );
          }
        } catch (error: unknown) {
          if (!ownsSave()) return;
          this.loggerService.error(`${this.logName}: Error occurred while submitting form:`, error);
          // Emit an response with the error message object as string
          const errorMsg = '@record-save-not-dispatched';
          // The record transport only throws before a request is dispatched,
          // so nothing reached the server: this is a confirmed non-save.
          const failure = RecordActionResult.notDispatched(errorMsg, this.trimmedParams.oid());
          this.leaveConflictRetryActionable(failure);
          this.saveResponse.set(failure);
          this.applyServerSaveProblems(failure);
          // emit failure event
          complete(
            createFormSaveFailureEvent({
              error: errorMsg,
              response: failure,
              operation: saveOperation,
              formScopeId: this.eventScopeId,
              requestId: failure.requestId,
            })
          );
        } finally {
          if (!leavingCreatedRecord) this.creatingRecord.set(false);
        }
      } else {
        this.saveResponse.set(undefined); // Reset save response
        this.loggerService.warn(`${this.logName}: Form is invalid. Cannot submit.`);
        // Handle form errors, e.g., show a message to the user
        complete(
          createFormSaveFailureEvent({
            kind: 'client-validation',
            error: '@dmpt-form-invalid',
            formScopeId: this.eventScopeId,
          })
        );
      }
    } else {
      this.saveResponse.set(undefined); // Reset save response
      // TODO: Do we need to discriminate between not defined and not modified events?
      const message = !this.form ? '@dmpt-form-not-defined' : '@dmpt-form-not-modified';
      this.loggerService.warn(`${this.logName}: ${message} Cannot submit.`);
      complete(createFormSaveFailureEvent({ error: message, formScopeId: this.eventScopeId }));
    }
  }

  private captureLoadedRecordBaseline(): void {
    const concurrency = this.formDefMap;
    const oid = this.trimmedParams.oid();
    this.recordBaselineState.set({
      oid,
      recordType: this.trimmedParams.recordType(),
      formName: this.trimmedParams.formName(),
      metadata: immutableFormMetadata(this.getPersistedFormValue()),
      trusted: !oid || isTrustedFormRecordVersion(concurrency?.recordEntityTag, concurrency?.recordRevision),
      ...(concurrency?.recordEntityTag ? { entityTag: concurrency.recordEntityTag } : {}),
      ...(concurrency?.recordRevision !== undefined ? { revision: concurrency.recordRevision } : {}),
      ...(concurrency?.formFingerprint ? { formFingerprint: concurrency.formFingerprint } : {}),
    });
    this.formConflictState.set(null);
    this.formConflictReviewState.set(null);
  }

  private formMutationConcurrency(includeFormFingerprint = true): RecordMutationConcurrencyOptions {
    const baseline = this.recordBaselineState();
    if (!baseline) return {};
    return {
      ...(baseline.entityTag ? { entityTag: baseline.entityTag } : {}),
      ...(baseline.revision !== undefined ? { revision: baseline.revision } : {}),
      ...(includeFormFingerprint && baseline.formFingerprint ? { formFingerprint: baseline.formFingerprint } : {}),
    };
  }

  private captureFormValueGeneration(): FormValueGenerationSnapshot {
    return {
      generation: this.formValueGeneration,
      value: structuredClone(this.getPersistedFormValue()),
    };
  }

  private currentFormRecordIdentity(): FormRecordIdentity {
    return {
      oid: this.trimmedParams.oid(),
      recordType: this.trimmedParams.recordType(),
      formName: this.trimmedParams.formName(),
    };
  }

  private baselineMatchesCurrentForm(baseline: FormRecordBaselineState | null): boolean {
    if (!baseline) return false;
    const current = this.currentFormRecordIdentity();
    return (
      baseline.oid === current.oid &&
      baseline.recordType === current.recordType &&
      baseline.formName === current.formName
    );
  }

  private isRecordRevisionStaleConflict(response: RecordActionResult): boolean {
    return (
      response.concurrencyOutcome === 'stale' &&
      response.problems.some(
        problem => problem.kind === 'conflict' && problem.issues.some(issue => issue.code === 'record-revision-stale')
      )
    );
  }

  /** Manual same-form submission is deliberately narrower than review/display. */
  public get manualConflictMergeAllowed(): boolean {
    const conflict = this.formConflictState();
    const baseline = this.recordBaselineState();
    if (!conflict || conflict.cause !== 'record-stale' || conflict.retryRecovery === 'reload-required') {
      return false;
    }
    let local: Record<string, unknown>;
    try {
      local = this.getPersistedFormValue();
    } catch (error) {
      if (error instanceof DOMException && error.name === 'DataCloneError') return false;
      throw error;
    }
    const plan = this.planLocalConflictRebase(
      baseline,
      { ...conflict, status: 'stale' },
      local,
      this.formDefMap?.formFingerprint,
      this.currentFormRecordIdentity()
    );
    return plan.eligible || plan.reason === 'overlapping-changes';
  }

  /** Adopt a trusted latest baseline and place its rebased candidate in the form before retry dispatch. */
  private async prepareConflictRetry(
    conflict: FormConflictState,
    candidate: Record<string, unknown>,
    resolution: 'client-auto-merged' | 'client-manually-resolved' = 'client-auto-merged',
    adoptBeforeReturning = true,
    candidateSnapshot: FormValueGenerationSnapshot = this.captureFormValueGeneration()
  ): Promise<PreparedConflictResolution | null> {
    if (
      !conflict.latest ||
      !conflict.latestEntityTag ||
      conflict.latestRevision === undefined ||
      !conflict.latestFormFingerprint ||
      !this.form ||
      !this.formDefMap
    ) {
      throw new TypeError('A conflict retry requires a trusted latest form representation.');
    }

    const expectedBaseline = this.recordBaselineState();
    if (!expectedBaseline || !this.baselineMatchesCurrentForm(expectedBaseline)) {
      throw new TypeError('A conflict retry cannot cross form or record identity.');
    }

    if (
      !relatedDisplayReferencesEqual(
        expectedBaseline.metadata,
        candidateSnapshot.value,
        this.formDefMap.formConfig?.relatedRecords
      ) ||
      !relatedDisplayReferencesEqual(
        expectedBaseline.metadata,
        conflict.latest,
        this.formDefMap.formConfig?.relatedRecords
      )
    ) {
      this.parkConflictForReview(conflict);
      return null;
    }
    let source = candidateSnapshot;
    let guardedCandidate = structuredClone(candidate);
    let value: Record<string, unknown> | null = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (source.generation !== this.formValueGeneration || !_isEqual(source.value, this.getPersistedFormValue())) {
        source = this.captureFormValueGeneration();
        const refreshed = this.planLocalConflictRebase(
          expectedBaseline,
          { ...conflict, status: 'stale' },
          source.value,
          this.formDefMap.formFingerprint,
          this.currentFormRecordIdentity()
        );
        if (!refreshed.eligible) {
          this.parkConflictForReview(conflict);
          return null;
        }
        guardedCandidate = structuredClone(refreshed.rebase.candidate);
      }

      // The candidate and pristine marker form one generation. Edits after this
      // point become dirty; preserveLocalEdits and the generation check below
      // keep them out of the older candidate.
      this.localDirtyRequestControls = new WeakSet<AbstractControl>();
      this.form.markAsPristine();
      const replacementGeneration = source.generation;
      const syncResult = await this.serverSyncService.applyServerMetadata(
        source.value,
        guardedCandidate,
        this.formDefMap,
        this.form,
        'preserveLocalEdits'
      );
      if (this.recordBaselineState() !== expectedBaseline || !this.baselineMatchesCurrentForm(expectedBaseline)) {
        throw new TypeError('The form or record identity changed while preparing a conflict retry.');
      }
      if (this.serverSyncRequiresReview(syncResult)) {
        this.parkConflictForReview(conflict);
        return null;
      }

      const afterReplacement = this.captureFormValueGeneration();
      if (afterReplacement.generation === replacementGeneration) {
        value = afterReplacement.value;
        break;
      }

      const refreshed = this.planLocalConflictRebase(
        expectedBaseline,
        { ...conflict, status: 'stale' },
        afterReplacement.value,
        this.formDefMap.formFingerprint,
        this.currentFormRecordIdentity()
      );
      if (!refreshed.eligible) {
        this.parkConflictForReview(conflict);
        return null;
      }
      source = afterReplacement;
      guardedCandidate = structuredClone(refreshed.rebase.candidate);
    }
    if (!value) {
      this.parkConflictForReview(conflict);
      return null;
    }
    const baseline = {
      oid: this.trimmedParams.oid(),
      recordType: this.trimmedParams.recordType(),
      formName: this.trimmedParams.formName(),
      metadata: immutableFormMetadata(conflict.latest),
      trusted: true,
      entityTag: conflict.latestEntityTag,
      revision: conflict.latestRevision,
      formFingerprint: conflict.latestFormFingerprint,
    } satisfies FormRecordBaselineState;
    const prepared = {
      value,
      baseline,
      previousBaseline: expectedBaseline,
      conflict,
      resolution,
      concurrency: {
        entityTag: conflict.latestEntityTag,
        revision: conflict.latestRevision,
        formFingerprint: conflict.latestFormFingerprint,
        resolution,
        resolutionOfRequestId: conflict.requestId,
      },
    } satisfies PreparedConflictResolution;
    if (adoptBeforeReturning) {
      this.adoptPreparedConflictResolution(prepared, value);
    }
    return prepared;
  }

  private parkConflictForReview(conflict: FormConflictState, reloadRequired = false): void {
    const local = immutableFormMetadata(this.getPersistedFormValue());
    const reviewing = {
      ...conflict,
      local,
      status: 'reviewing',
      ...(reloadRequired ? { retryRecovery: 'reload-required' as const } : {}),
    } satisfies FormConflictState;
    this.formConflictState.set(reviewing);
    this.formConflictReviewState.set(this.conflictReviewService.project(reviewing, local, this.componentDefArr));
    this.form?.markAsDirty();
    this.broadcastFormStatus(false);
  }

  private serverSyncRequiresReview(result: ServerSyncResult): boolean {
    return result.skipped.some(
      skipped => skipped.reason === 'set-failed' || skipped.reason === 'local-edit-during-sync'
    );
  }

  private leaveConflictRetryActionable(response: Pick<RecordActionResult, 'outcome'>): void {
    const conflict = this.formConflictState();
    if (conflict?.status !== 'retrying') {
      return;
    }
    const reloadRequired = response.outcome === 'unknown';
    if (reloadRequired) {
      const baseline = this.recordBaselineState();
      if (baseline) {
        const invalidated = {
          oid: baseline.oid,
          recordType: baseline.recordType,
          formName: baseline.formName,
          metadata: baseline.metadata,
          trusted: false,
          ...(baseline.formFingerprint ? { formFingerprint: baseline.formFingerprint } : {}),
        } satisfies FormRecordBaselineState;
        this.recordBaselineState.set(invalidated);
        this.formDefMap?.updateConcurrency(
          invalidated.formFingerprint ? { formFingerprint: invalidated.formFingerprint } : {}
        );
      }
    }
    this.parkConflictForReview(conflict, reloadRequired);
  }

  /** Advance to the latest CAS coordinates only after the candidate has passed Angular validation. */
  private adoptPreparedConflictResolution(prepared: PreparedConflictResolution, value: Record<string, unknown>): void {
    if (
      !this.form ||
      !this.formDefMap ||
      this.recordBaselineState() !== prepared.previousBaseline ||
      !this.baselineMatchesCurrentForm(prepared.previousBaseline)
    ) {
      throw new TypeError('A conflict resolution cannot cross form or record identity.');
    }
    this.recordBaselineState.set(prepared.baseline);
    this.formDefMap.updateConcurrency(prepared.baseline);
    this.formConflictState.set({
      ...prepared.conflict,
      local: immutableFormMetadata(value),
      status: 'retrying',
      autoRetryAttempted: prepared.resolution === 'client-auto-merged' || prepared.conflict.autoRetryAttempted,
    });
    this.formConflictReviewState.set(null);
    this.clearServerSaveProblems();
    this.localDirtyRequestControls = new WeakSet<AbstractControl>();
    this.form.markAsPristine();
    this.broadcastFormStatus(false);
  }

  private adoptConfirmedSaveBaseline(
    response: RecordActionResult,
    sentValue: Record<string, unknown>,
    previous: FormRecordBaselineState | null
  ): void {
    const projected = response.metadata ?? sentValue;
    const concurrency = response.concurrency;
    const entityTag = concurrency?.entityTag ?? previous?.entityTag;
    const revision = concurrency?.revision ?? previous?.revision;
    const next = {
      oid: response.oid || this.trimmedParams.oid(),
      recordType: this.trimmedParams.recordType(),
      formName: this.trimmedParams.formName(),
      metadata: immutableFormMetadata(this.projectLocalMetadata(projected)),
      trusted:
        response.metadata !== null &&
        typeof response.metadata === 'object' &&
        !Array.isArray(response.metadata) &&
        isTrustedFormRecordVersion(concurrency?.entityTag, concurrency?.revision),
      ...(entityTag ? { entityTag } : {}),
      ...(revision !== undefined ? { revision } : {}),
      ...(concurrency?.formFingerprint || previous?.formFingerprint
        ? { formFingerprint: concurrency?.formFingerprint ?? previous?.formFingerprint }
        : {}),
    } satisfies FormRecordBaselineState;
    this.recordBaselineState.set(next);
    this.formDefMap?.updateConcurrency(next);
    this.formConflictState.set(null);
    this.formConflictReviewState.set(null);
  }

  private captureConflictResponse(
    response: RecordActionResult,
    baseline: FormRecordBaselineState | null = this.recordBaselineState()
  ): void {
    const isAuthorizationLost =
      response?.outcome === 'not-saved' && response.concurrencyOutcome === 'authorization-lost';
    const isDeleted = response.concurrencyOutcome === 'deleted';
    const discloseLatest = !isAuthorizationLost && !isDeleted;
    if (!discloseLatest) {
      // Keep the result safe when the caller subsequently publishes and stores
      // it. These outcomes need only their typed cause and local-value export;
      // no returned record projection or current coordinates are retained.
      response.metadata = null;
      response.data = null;
      response.concurrency = undefined;
    }
    if (
      typeof response?.isDefinitiveConflict !== 'function' ||
      (!response.isDefinitiveConflict() && !isAuthorizationLost)
    ) {
      return;
    }
    if (this.recordBaselineState() !== baseline) {
      this.loggerService.warn(`${this.logName}: ignored a conflict response after the form scope changed.`);
      return;
    }
    if (baseline && !this.baselineMatchesCurrentForm(baseline)) {
      this.loggerService.warn(`${this.logName}: ignored a conflict response for a different form or record identity.`);
      return;
    }
    const currentOid = baseline?.oid ?? this.trimmedParams.oid();
    if (
      (response.oid && currentOid && response.oid !== currentOid) ||
      (!currentOid && Boolean(response.oid)) ||
      (!response.oid && currentOid && !isAuthorizationLost)
    ) {
      this.loggerService.warn(`${this.logName}: ignored a conflict response without the current record identity.`);
      return;
    }
    const previousConflict = this.formConflictState();
    if (
      previousConflict?.status === 'form-changed' &&
      (response.concurrencyOutcome === 'stale' || response.concurrencyOutcome === 'precondition-required')
    ) {
      return;
    }
    const local = immutableFormMetadata(this.getPersistedFormValue());
    const current = response.concurrency;
    const revisionStale = this.isRecordRevisionStaleConflict(response);
    const responseFingerprint = current?.formFingerprint;
    const renderedFingerprint = this.formDefMap?.formFingerprint;
    const baselineFingerprint = baseline?.formFingerprint;
    const knownFormDrift =
      response.concurrencyOutcome === 'form-changed' ||
      (isRecordFormFingerprint(baselineFingerprint) &&
        isRecordFormFingerprint(responseFingerprint) &&
        baselineFingerprint !== responseFingerprint) ||
      (isRecordFormFingerprint(baselineFingerprint) &&
        isRecordFormFingerprint(renderedFingerprint) &&
        baselineFingerprint !== renderedFingerprint);
    const repeatedRace =
      previousConflict?.status === 'retrying' ||
      previousConflict?.autoRetryAttempted === true ||
      current?.resolution === 'client-auto-merged';
    // Authorization and deletion outcomes take precedence over any duplicated
    // fingerprint metadata. They also retain no server projection or current
    // coordinates in the form-scoped conflict state: the local values are all
    // that the presenter needs for its non-disclosing export action.
    const latest =
      discloseLatest && response.metadata !== null
        ? immutableFormMetadata(this.projectLocalMetadata(response.metadata))
        : null;
    let cause: FormConflictState['cause'] = 'record-stale';
    let status: FormConflictStatus =
      repeatedRace || (response.concurrencyOutcome === 'stale' && !revisionStale) ? 'reviewing' : 'stale';
    if (isAuthorizationLost) {
      cause = 'permission-lost';
      status = 'permission-lost';
    } else if (isDeleted) {
      cause = 'deleted';
      status = 'deleted';
    } else if (knownFormDrift) {
      cause = 'form-changed';
      status = 'form-changed';
    } else if (response.concurrencyOutcome === 'precondition-required') {
      cause = 'precondition-required';
      status = 'reviewing';
    }
    const nextConflict = {
      requestId: response.requestId,
      cause,
      base: baseline?.metadata ?? immutableFormMetadata({}),
      local,
      latest,
      ...(baseline?.revision !== undefined ? { baseRevision: baseline.revision } : {}),
      ...(discloseLatest && (current?.revision !== undefined || current?.currentRevision !== undefined)
        ? { latestRevision: current.revision ?? current.currentRevision }
        : {}),
      ...(baseline?.entityTag ? { baseEntityTag: baseline.entityTag } : {}),
      ...(discloseLatest && current?.entityTag ? { latestEntityTag: current.entityTag } : {}),
      ...(baseline?.formFingerprint ? { baseFormFingerprint: baseline.formFingerprint } : {}),
      ...(discloseLatest && current?.formFingerprint ? { latestFormFingerprint: current.formFingerprint } : {}),
      status,
      autoRetryAttempted: repeatedRace,
    } satisfies FormConflictState;
    this.formConflictState.set(nextConflict);
    this.formConflictReviewState.set(
      status === 'reviewing' ? this.conflictReviewService.project(nextConflict, local, this.componentDefArr) : null
    );
  }

  /** Open or refresh inline review without disabling any form controls. */
  public reviewConflictChanges(): void {
    const conflict = this.formConflictState();
    if (
      !conflict ||
      (conflict.cause !== 'record-stale' && conflict.cause !== 'precondition-required') ||
      (conflict.status !== 'stale' && conflict.status !== 'reviewing')
    ) {
      return;
    }
    const local = immutableFormMetadata(this.getPersistedFormValue());
    const reviewing = { ...conflict, local, status: 'reviewing' } satisfies FormConflictState;
    const projection = this.conflictReviewService.project(reviewing, local, this.componentDefArr);
    if (!projection) {
      return;
    }
    this.formConflictState.set(reviewing);
    this.formConflictReviewState.set(projection);
  }

  /** The presenter obtains confirmation before invoking this explicit discard. */
  public async discardConflictChanges(): Promise<void> {
    await this.adoptLatestConflict('discard');
  }

  /**
   * Resolve the current review against the latest trusted representation, then
   * use the ordinary form validation and conditional update pipeline. No force
   * or bypass option is added to the request.
   */
  public async submitManualConflictResolution(choices: Readonly<Record<string, FormConflictChoice>>): Promise<boolean> {
    if (
      this.manualConflictResolutionPending() ||
      this.facade.isSaving() ||
      this.facade.isDeleting() ||
      this.saveValidationScope ||
      _isNull(this.saveResponse())
    ) {
      return false;
    }
    const conflict = this.formConflictState();
    const baseline = this.recordBaselineState();
    if (
      !conflict?.latest ||
      conflict.cause !== 'record-stale' ||
      (conflict.status !== 'stale' && conflict.status !== 'reviewing')
    ) {
      return false;
    }

    const local = immutableFormMetadata(this.getPersistedFormValue());
    const reviewing = { ...conflict, local, status: 'reviewing' } satisfies FormConflictState;
    const eligibility = this.planLocalConflictRebase(
      baseline,
      { ...reviewing, status: 'stale' },
      local,
      this.formDefMap?.formFingerprint,
      this.currentFormRecordIdentity()
    );
    if (!eligibility.eligible && eligibility.reason !== 'overlapping-changes') {
      return false;
    }
    const projection = this.conflictReviewService.project(reviewing, local, this.componentDefArr);
    if (!projection) {
      return false;
    }
    const candidate = this.conflictReviewService.resolve(projection, choices);
    if (!candidate) {
      this.formConflictState.set(reviewing);
      this.formConflictReviewState.set(projection);
      return false;
    }

    this.formConflictState.set(reviewing);
    this.formConflictReviewState.set(projection);
    return this.runSaveAttempt(undefined, { conflict: reviewing, candidate });
  }

  private refreshManualConflictReview(): void {
    const conflict = this.formConflictState();
    if (conflict?.status !== 'retrying' && conflict?.status !== 'reviewing') return;
    if (conflict.status === 'retrying') this.formConflictState.set({ ...conflict, status: 'reviewing' });
    const local = immutableFormMetadata(this.getPersistedFormValue());
    const reviewing = { ...conflict, local, status: 'reviewing' } satisfies FormConflictState;
    this.formConflictState.set(reviewing);
    this.formConflictReviewState.set(this.conflictReviewService.project(reviewing, local, this.componentDefArr));
  }

  /**
   * Return and download a user-initiated, memory-only copy of the local values.
   * The object URL is revoked immediately and no browser or server draft store
   * is used.
   */
  public exportConflictLocalValues(): string | null {
    this.conflictExportCompleted = false;
    const conflict = this.formConflictState();
    if (!conflict) {
      return null;
    }
    const local = immutableFormMetadata(this.getPersistedFormValue());
    this.formConflictState.set({ ...conflict, local });
    const content = JSON.stringify(
      {
        oid: this.trimmedParams.oid(),
        recordType: this.trimmedParams.recordType(),
        formName: this.trimmedParams.formName(),
        unsavedValues: local,
      },
      null,
      2
    );
    const urlApi = this.window?.URL;
    if (!urlApi?.createObjectURL) {
      return content;
    }
    const url = urlApi.createObjectURL(new Blob([content], { type: 'application/json' }));
    const link = this.document.createElement('a');
    const safeOid =
      this.trimmedParams
        .oid()
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'record';
    link.href = url;
    link.download = `${safeOid}-unsaved-values.json`;
    link.hidden = true;
    try {
      this.document.body.appendChild(link);
      link.click();
      this.conflictExportCompleted = true;
    } finally {
      link.remove();
      urlApi.revokeObjectURL(url);
    }
    return content;
  }

  /** Export first, then permit exactly the explicit reload that obtains the current form. */
  public reloadCurrentFormAfterConflict(): void {
    const conflict = this.formConflictState();
    const sameFormMergeUnavailable = conflict?.cause === 'record-stale' && !this.manualConflictMergeAllowed;
    if (
      !conflict ||
      (conflict.cause !== 'form-changed' && conflict.cause !== 'precondition-required' && !sameFormMergeUnavailable)
    ) {
      return;
    }
    this.exportConflictLocalValues();
    if (!this.conflictExportCompleted) {
      return;
    }
    this.allowConflictNavigationOnce = true;
    this.reloadWindow();
  }

  private requireSavedFormReload(
    oid: string,
    response: RecordActionResult,
    sentValue: Record<string, unknown>,
    renderedFingerprint?: string
  ): void {
    // Keep later edits and incomplete save work visible on the old form.
    this.locationService.replaceState(this.buildRecordPath('edit', oid));
    this.formConflictState.set({
      cause: 'form-changed',
      status: 'form-changed',
      requestId: response.requestId,
      base: immutableFormMetadata(this.projectLocalMetadata(sentValue)),
      local: immutableFormMetadata(this.getPersistedFormValue()),
      latest: null,
      baseFormFingerprint: renderedFingerprint,
      latestFormFingerprint: response.concurrency?.formFingerprint,
      autoRetryAttempted: false,
    });
    this.formConflictReviewState.set(null);
    this.saveNavigationPending.set(false);
    this.canCompleteSaveRedirect = undefined;
  }

  private reloadSavedRecordForm(oid: string): void {
    // The old URL may select a workflow-specific form that has lost its grant.
    this.locationService.replaceState(this.buildRecordPath('edit', oid));
    this.reloadWindow();
  }

  protected reloadWindow(): void {
    this.window?.location.reload();
  }

  private conflictNavigationWarning(): string {
    const translated = this.translationService.t('@form-conflict-navigation-warning');
    return typeof translated === 'string' ? translated : '@form-conflict-navigation-warning';
  }

  @HostListener('window:hashchange')
  @HostListener('window:popstate')
  public clearDeleteNavigationBypass(): void {
    this.deleteNavigationStarted = false;
  }

  /** Native navigation warning for unsaved edits and unresolved conflict work. */
  @HostListener('window:beforeunload', ['$event'])
  public protectUnresolvedConflictNavigation(event: BeforeUnloadEvent): string | undefined {
    if (this.previewMode) return undefined;
    if (this.allowConflictNavigationOnce) {
      this.allowConflictNavigationOnce = false;
      return undefined;
    }
    if (this.deleteNavigationStarted) {
      this.clearDeleteNavigationBypass();
      return undefined;
    }
    if (!this.formConflictState() && !this.hasUnconfirmedSaveEdits && !this.hasChangesToSave()) {
      return undefined;
    }
    const warning = this.conflictNavigationWarning();
    event.preventDefault();
    event.returnValue = warning;
    return warning;
  }

  /**
   * Recovery hook for the W09 presenter. Calling it is the explicit discard or
   * already-current decision; merely receiving a conflict never clears state.
   *
   * Both same-form states are adoptable: a repeated race parks the conflict in
   * `reviewing`, and that is precisely where an explicit discard is needed.
   * `form-changed` and `deleted` are excluded because the current form can no
   * longer render the latest representation.
   */
  public async adoptLatestConflict(
    resolution: 'discard' | 'already-current',
    candidateSnapshot?: FormValueGenerationSnapshot
  ): Promise<boolean> {
    const conflict = this.formConflictState();
    if (
      !conflict?.latest ||
      !this.form ||
      !this.formDefMap ||
      !FormComponent.adoptableConflictStatuses.has(conflict.status)
    ) {
      return false;
    }
    if (resolution !== 'discard' && resolution !== 'already-current') {
      return false;
    }
    const baseline = this.recordBaselineState();
    const form = this.form;
    const formDefMap = this.formDefMap;
    const scope = {
      oid: this.trimmedParams.oid(),
      recordType: this.trimmedParams.recordType(),
      formName: this.trimmedParams.formName(),
      eventScopeId: this.eventScopeId,
    };
    const stillOwnsOperation = (): boolean =>
      this.formConflictState() === conflict &&
      this.recordBaselineState() === baseline &&
      this.form === form &&
      this.formDefMap === formDefMap &&
      this.trimmedParams.oid() === scope.oid &&
      this.trimmedParams.recordType() === scope.recordType &&
      this.trimmedParams.formName() === scope.formName &&
      this.eventScopeId === scope.eventScopeId;
    // Conflict snapshots are deeply frozen, so hand the form a mutable copy:
    // controls (repeatables in particular) update their value in place.
    const latest: Record<string, unknown> = structuredClone(conflict.latest);
    if (resolution === 'already-current' && candidateSnapshot) {
      if (
        candidateSnapshot.generation !== this.formValueGeneration ||
        !_isEqual(candidateSnapshot.value, this.getPersistedFormValue())
      ) {
        this.parkConflictForReview(conflict);
        return false;
      }
      const syncResult = await this.serverSyncService.applyServerMetadata(
        candidateSnapshot.value,
        latest,
        formDefMap,
        form,
        'preserveLocalEdits'
      );
      if (!stillOwnsOperation()) {
        return false;
      }
      if (candidateSnapshot.generation !== this.formValueGeneration || this.serverSyncRequiresReview(syncResult)) {
        this.parkConflictForReview(conflict);
        return false;
      }
    } else {
      const syncResult = await this.serverSyncService.replaceWithServerMetadata(latest, formDefMap, form);
      if (!stillOwnsOperation()) {
        return false;
      }
      if (this.serverSyncRequiresReview(syncResult)) {
        this.parkConflictForReview(conflict);
        return false;
      }
    }
    const next = {
      oid: this.trimmedParams.oid(),
      recordType: this.trimmedParams.recordType(),
      formName: this.trimmedParams.formName(),
      metadata: immutableFormMetadata(latest),
      trusted: isTrustedFormRecordVersion(conflict.latestEntityTag, conflict.latestRevision),
      ...(conflict.latestEntityTag ? { entityTag: conflict.latestEntityTag } : {}),
      ...(conflict.latestRevision !== undefined ? { revision: conflict.latestRevision } : {}),
      ...(conflict.latestFormFingerprint || baseline?.formFingerprint
        ? { formFingerprint: conflict.latestFormFingerprint ?? baseline?.formFingerprint }
        : {}),
    } satisfies FormRecordBaselineState;
    this.recordBaselineState.set(next);
    this.formDefMap.updateConcurrency(next);
    this.clearServerSaveProblems();
    if (resolution === 'discard') {
      this.hasUnconfirmedSaveEdits = false;
      this.localDirtyRequestControls = new WeakSet<AbstractControl>();
      this.form.markAsPristine();
    }
    this.formConflictState.set(null);
    this.formConflictReviewState.set(null);
    this.broadcastFormStatus(false);
    return true;
  }

  private async waitForPendingValidation(): Promise<boolean> {
    const form = this.form;
    const loadRevision = this.formLoadRevision;
    if (!form) {
      return true;
    }
    return firstValueFrom(
      merge(form.statusChanges, form.valueChanges, this.destroy$, interval(0)).pipe(
        startWith(null),
        filter(
          () =>
            !this.formService.hasPendingValidation(form) || this.isDestroyed || this.formLoadRevision !== loadRevision
        ),
        take(1),
        map(() => true),
        timeout({ first: this.pendingValidationTimeoutMs }),
        catchError(() => of(false))
      )
    );
  }

  /**
   * Attach server validation errors without creating dirty state on a clean
   * form. Preserve the dirty state needed to retry edits or review a conflict.
   */
  private applyServerSaveProblems(response: Partial<RecordSaveResult> | null | undefined): void {
    if (!this.form) {
      return;
    }

    const keepDirty = this.hasUnconfirmedSaveEdits || this.hasChangesToSave() || !!this.formConflictState();
    const problems = Array.isArray(response?.problems) ? response.problems : [];
    let firstMappedCandidate: ServerControlCandidate | null = null;
    const formLevelErrors: Record<string, unknown> = {};
    let issueIndex = 0;
    for (const problem of problems) {
      // Keep action-specific denials visible and retryable; conflict recovery
      // owns lost edit access and concurrency failures.
      if (problem.kind !== 'validation' && (problem.kind !== 'authorization' || this.formConflictState())) continue;
      for (const issue of Array.isArray(problem?.issues) ? problem.issues : []) {
        const resolved = this.resolveServerIssue(issue);
        if (!resolved) {
          formLevelErrors[`server#${issueIndex}`] = {
            class: 'server',
            message: issue.message,
            params: {},
          };
          issueIndex++;
          continue;
        }
        firstMappedCandidate ??= resolved;
        const existingErrors = resolved.control.errors ?? {};
        resolved.control.setErrors({
          ...existingErrors,
          [`server#${issueIndex}`]: this.serverIssueError(issue),
        });
        if (keepDirty) resolved.control.markAsDirty();
        resolved.control.markAsTouched();
        issueIndex++;
      }
    }
    // The submitted controls are pristine. Keep a retry available even
    // when the only dirty child is a related display control.
    if (this.hasUnconfirmedSaveEdits) this.localDirtyRequestControls.add(this.form);
    if (keepDirty) this.form.markAsDirty();
    if (Object.keys(formLevelErrors).length > 0) {
      this.form.setErrors({ ...(this.form.errors ?? {}), ...formLevelErrors }, { emitEvent: false });
    }
    this.broadcastFormStatus(false);
    if (firstMappedCandidate) {
      const lineagePath = firstMappedCandidate.lineagePaths?.angularComponents ?? [];
      const focusOptions = {
        fieldId: firstMappedCandidate.field,
        targetElementId: firstMappedCandidate.field,
        requestId: response?.requestId ?? this.eventScopeId,
        source: 'server-save-validation',
        sourceId: this.eventScopeId,
        formScopeId: this.eventScopeId,
      } as const;
      this.eventBus.publish(
        lineagePath.length > 0
          ? createLineageFieldFocusRequestEvent({ ...focusOptions, lineagePath })
          : createFieldFocusRequestEvent(focusOptions)
      );
    }
  }

  private serverIssueError(issue: RecordSaveIssue): Record<string, unknown> {
    return {
      class: issue.class ?? 'server',
      message: issue.message,
      params: issue.params ?? {},
      ...(issue.targetField ? { targetField: issue.targetField } : {}),
    };
  }

  private resolveServerIssue(issue: RecordSaveIssue): ServerControlCandidate | null {
    if (!this.form) {
      return null;
    }
    const pointer = typeof issue.pointer === 'string' ? issue.pointer : '';
    const explicitField = typeof issue.field === 'string' ? issue.field.trim() : '';
    const pointerSegments = this.serverIssueSegments(pointer);
    const candidates = this.serverControlCandidates();
    const unique = (matches: ServerControlCandidate[]) => {
      const byControl = [...new Map(matches.map(match => [match.control, match])).values()];
      return byControl.length === 1 ? byControl[0] : null;
    };

    if (issue.targetField) {
      const targetMatch = unique(
        candidates.filter(
          candidate => candidate.lineagePaths && isMatchingLineagePaths(candidate.lineagePaths, issue.targetField!)
        )
      );
      if (targetMatch) {
        return targetMatch;
      }
    }

    if (pointerSegments.length > 0) {
      const pointerPath = `/${pointerSegments.map(segment => String(segment).replace(/~/g, '~0').replace(/\//g, '~1')).join('/')}`;
      const angularMatch = unique(candidates.filter(candidate => candidate.angularPointer === pointerPath));
      if (angularMatch) {
        return angularMatch;
      }
      const dataMatch = unique(
        candidates.filter(candidate => candidate.dataPath.join('.') === pointerSegments.join('.'))
      );
      if (dataMatch) {
        return dataMatch;
      }
      const direct = this.form.get(pointerSegments);
      if (direct) {
        return {
          field: pointerSegments.join('.'),
          control: direct,
          angularPointer: '',
          dataPath: pointerSegments,
        };
      }
    }

    if (issue.lineagePaths) {
      const lineageMatch = unique(
        candidates.filter(
          candidate => candidate.lineagePaths && isMatchingLineagePaths(candidate.lineagePaths, issue.lineagePaths!)
        )
      );
      if (lineageMatch) {
        return lineageMatch;
      }
    }

    if (explicitField) {
      const exact = unique(candidates.filter(candidate => candidate.field === explicitField));
      if (exact) {
        return exact;
      }
      const direct = this.form.get(this.serverIssueSegments(explicitField));
      if (direct) {
        return {
          field: explicitField,
          control: direct,
          angularPointer: '',
          dataPath: this.serverIssueSegments(explicitField),
        };
      }
    }

    const finalSegment = (pointerSegments.at(-1) ?? this.serverIssueSegments(explicitField).at(-1)) || '';
    return finalSegment
      ? unique(
          candidates.filter(candidate => candidate.dataPath.at(-1) === finalSegment || candidate.field === finalSegment)
        )
      : null;
  }

  private serverControlCandidates(): ServerControlCandidate[] {
    const candidates: ServerControlCandidate[] = [];
    const visit = (entries: readonly FormFieldCompMapEntry[]): void => {
      for (const entry of entries) {
        const field = entry.name ?? entry.compConfigJson?.name ?? '';
        if (field && entry.model?.formControl) {
          candidates.push({
            field,
            control: entry.model.formControl,
            angularPointer: entry.lineagePaths?.angularComponentsJsonPointer ?? '',
            dataPath: entry.lineagePaths?.dataModel ?? [field],
            lineagePaths: entry.lineagePaths,
          });
        }
        for (const [mapField, control] of Object.entries(entry.formControlMap ?? {})) {
          candidates.push({
            field: mapField,
            control,
            angularPointer: `${entry.lineagePaths?.angularComponentsJsonPointer ?? ''}/${mapField}`,
            dataPath: [...(entry.lineagePaths?.dataModel ?? []), mapField],
            lineagePaths: {
              ...(entry.lineagePaths ?? {}),
              angularComponents: [...(entry.lineagePaths?.angularComponents ?? []), mapField],
              dataModel: [...(entry.lineagePaths?.dataModel ?? []), mapField],
            },
          });
        }
        visit(entry.component?.formFieldCompMapEntries ?? []);
      }
    };
    visit(this.componentDefArr);
    return candidates;
  }

  private serverIssueSegments(source: string): Array<string | number> {
    return source
      .replace(/^\/?(?:metadata|metaMetadata|data|record)(?:[/.]|$)/, '')
      .replace(/^\//, '')
      .split(/[/.]/)
      .filter(Boolean)
      .map(segment => segment.replace(/~1/g, '/').replace(/~0/g, '~'))
      .map(segment => (/^\d+$/.test(segment) ? Number(segment) : segment));
  }

  public canRetryFormLevelServerErrors(): boolean {
    if (this.saveBlockedByConflict()) return false;
    const errors = Object.keys(this.form?.errors ?? {});
    return (
      errors.length > 0 &&
      errors.every(key => key.startsWith('server#')) &&
      Object.values(this.form?.controls ?? {}).every(control => control.valid || control.disabled)
    );
  }

  private clearServerSaveProblems(): void {
    if (this.form) {
      this.clearServerErrorsFromControl(this.form, true);
    }
    // Display-only components can sit outside the persisted form tree, but
    // applyServerSaveProblems can still attach issues to their controls.
    for (const { control } of this.serverControlCandidates()) {
      this.clearServerErrorsFromControl(control);
    }
  }

  private clearServerErrorsFromControl(control: AbstractControl, recursive = false): void {
    const errors = control.errors ?? {};
    const retainedErrors = Object.fromEntries(Object.entries(errors).filter(([key]) => !key.startsWith('server#')));
    if (Object.keys(retainedErrors).length !== Object.keys(errors).length) {
      control.setErrors(Object.keys(retainedErrors).length > 0 ? retainedErrors : null, { emitEvent: false });
    }
    if (recursive) {
      const children = (control as AbstractControl & { controls?: Record<string, AbstractControl> | AbstractControl[] })
        .controls;
      for (const child of Array.isArray(children) ? children : Object.values(children ?? {})) {
        this.clearServerErrorsFromControl(child, true);
      }
    }
  }

  private validationGroupNamesEqual(first: string[], second: string[]): boolean {
    if (first.length !== second.length) {
      return false;
    }
    const sortedFirst = [...first].sort();
    const sortedSecond = [...second].sort();
    return sortedFirst.every((value, index) => value === sortedSecond[index]);
  }

  public async deleteRecord(options?: DeleteEventConfig) {
    if (this.previewMode) return;
    if (this.saveNavigationPending() || this.formReloadRequired()) {
      this.eventBus.publish(
        createFormDeleteFailureEvent({
          error: '@record-form-reload-required',
          formScopeId: this.eventScopeId,
        })
      );
      return;
    }
    const oid = this.trimmedParams.oid();
    if (_isEmpty(oid)) {
      this.eventBus.publish(
        createFormDeleteFailureEvent({
          error: '@dmpt-form-delete-missing-oid',
          formScopeId: this.eventScopeId,
        })
      );
      return;
    }

    try {
      const concurrency = this.formMutationConcurrency(false);
      const requestBaseline = this.recordBaselineState();
      const response =
        Object.keys(concurrency).length > 0
          ? await this.recordService.delete(oid, concurrency)
          : await this.recordService.delete(oid);
      if (this.recordBaselineState() !== requestBaseline) {
        this.loggerService.warn(`${this.logName}: ignored a delete response after the form scope changed.`);
        return;
      }
      if (!response.wasPersisted()) {
        this.captureConflictResponse(response, requestBaseline);
        this.applyServerSaveProblems(response);
        const responseMessage = String(_get(response, 'message') ?? '');
        const errorMessage = responseMessage.startsWith('@') ? responseMessage : '@dmpt-form-delete-failed';

        this.eventBus.publish(
          createFormDeleteFailureEvent({
            error: errorMessage,
            requestId: response.requestId,
            formScopeId: this.eventScopeId,
          })
        );
      } else {
        this.formConflictState.set(null);
        this.eventBus.publish(
          createFormDeleteSuccessEvent({
            oid,
            response,
            formScopeId: this.eventScopeId,
            closeOnDelete: options?.closeOnDelete,
            redirectLocation: this.resolveRedirectLocation(options?.redirectLocation ?? '', oid),
            redirectDelaySeconds: options?.redirectDelaySeconds,
          })
        );
      }
    } catch (error: unknown) {
      this.loggerService.error(`${this.logName}: Error occurred while deleting form record:`, error);
      this.eventBus.publish(
        createFormDeleteFailureEvent({
          error: '@dmpt-form-delete-failed',
          formScopeId: this.eventScopeId,
        })
      );
    }
  }

  /**
   * Redirect to another page.
   * @param options The redirect options.
   * @param options.historyDelta Allows using the History.go interface to move forward and backward in the browser's session history.
   * @param options.redirectLocation The relative url to redirect to on a successful save if closeOnSave is true.
   * @param options.redirectDelaySeconds Wait this many seconds before the redirect. Default is 3 seconds delay.
   */
  public doRedirect(options?: {
    historyDelta?: number;
    redirectLocation?: string;
    redirectDelaySeconds?: number;
    afterDelete?: boolean;
  }) {
    if (this.previewMode) return;
    const historyDelta = options?.historyDelta;
    const redirectLocation = options?.redirectLocation;
    const redirectDelayMs = Math.max(0, options?.redirectDelaySeconds ?? 3) * 1000;

    // Check for falsy means that history delta cannot be used to do a page reload `.historyGo(0)`.
    // This is intended - if a page reload is needed, do it some other way.
    if (!!historyDelta && !!redirectLocation) {
      throw new Error(
        `Can't redirect using both history delta '${historyDelta}' and location '${redirectLocation}'. Pick one.`
      );
    }
    const afterDelete = options?.afterDelete;
    if (!historyDelta && !redirectLocation && !afterDelete) {
      throw new Error(
        `Can't redirect without one of history delta '${historyDelta}' or location '${redirectLocation}'. Pick one.`
      );
    }

    const loadRevision = this.formLoadRevision;
    const canCompleteSaveRedirect = this.canCompleteSaveRedirect;
    this.window?.setTimeout(() => {
      if (this.isDestroyed) return;
      if (afterDelete) {
        if (this.formLoadRevision !== loadRevision) return;
        const navigation = (
          this.window as
            | (Window & {
                navigation?: {
                  canGoBack: boolean;
                  currentEntry: Pick<NavigationHistoryEntry, 'index'> | null;
                  entries(): ReadonlyArray<Pick<NavigationHistoryEntry, 'sameDocument'>>;
                };
              })
            | null
        )?.navigation;
        const currentEntry = navigation?.currentEntry;
        const previousEntry = currentEntry && navigation?.entries()[currentEntry.index - 1];
        const goBack = !redirectLocation && navigation?.canGoBack && previousEntry?.sameDocument === false;
        if (goBack) {
          this.deleteNavigationStarted = true;
          this.locationService.historyGo(-1);
        } else {
          const currentUrl = this.window?.location.href;
          const sameDocument =
            redirectLocation?.startsWith('#') ||
            (redirectLocation?.includes('#') &&
              currentUrl &&
              new URL(redirectLocation, this.document.baseURI).href.split('#')[0] === currentUrl.split('#')[0]);
          const recordType = encodeURIComponent(this.trimmedParams.recordType());
          const dashboard = `${this.recordService.brandingAndPortalUrl}/dashboard/${recordType}`;
          this.deleteNavigationStarted = true;
          this.changeLocationHref(redirectLocation && !sameDocument ? redirectLocation : dashboard);
        }
        return;
      }
      if (canCompleteSaveRedirect?.() === false) return;
      if (historyDelta) {
        this.locationService.historyGo(historyDelta);
      } else if (redirectLocation) {
        this.changeLocationHref(redirectLocation);
      }
    }, redirectDelayMs);
  }

  protected canNavigateBack(): boolean {
    const browser = this.window as (Window & { navigation?: { canGoBack: boolean } }) | null;
    return browser?.navigation?.canGoBack ?? false;
  }

  @HostListener('window:pageshow', ['$event'])
  protected restoreCreatedRecord(event: PageTransitionEvent): void {
    const oid = this.trimmedParams.oid();
    if (event.persisted && this.creatingRecord() && oid) {
      this.finishCreateNavigation(this.buildRecordPath('edit', oid));
    }
  }

  private async openCreatedRecordInTab(editPath: string, tab: string, savedRevision?: number): Promise<void> {
    const path = `${editPath}?focusTabId=${encodeURIComponent(tab)}`;
    try {
      // Load the authoritative edit configuration and row proofs without
      // replacing the document or losing the active tab after the first save.
      this.locationService.replaceState(path);
      this.refreshRequestParamsFromUrl(path);
      this.formName.set('');
      await this.downloadAndCreateFormComponents(undefined, savedRevision);
    } catch (error) {
      this.loggerService.error(`${this.logName}: Could not open the saved record in its tab`, error);
      this.finishCreateNavigation(path);
    }
  }

  private finishCreateNavigation(path: string, closeOnSave = false): void {
    try {
      this.locationService.replaceState(path);
      this.refreshRequestParamsFromUrl(path);
      if (!closeOnSave) {
        this.componentsLoaded.set(false);
        this.changeLocationHref(path, true);
      }
    } catch (error) {
      this.loggerService.error(`${this.logName}: Could not open the saved record`, error);
      this.componentsLoaded.set(false);
      this.store.dispatch(FormActions.loadInitialDataFailure({ error: 'form-load-error' }));
    }
  }

  protected changeLocationHref(redirectLocation: string, replace = false): void {
    if (replace) {
      this.window?.location.replace(redirectLocation);
    } else if (this.window?.location) {
      this.window.location.href = redirectLocation;
    }
  }

  private publishPreviewSample(): void {
    if (this.previewAnswers) this.postPreviewMessage('sampleChanged', { data: this.readPreviewSample() });
  }

  private readPreviewSample(): Record<string, unknown> {
    const form = this.form;
    if (!this.previewAnswers || !form) return this.previewSample;
    const editableControls = new Set<AbstractControl>();
    const visit = (entries: readonly FormFieldCompMapEntry[]): void => {
      for (const entry of entries) {
        const control = entry.model?.formControl;
        if (control) {
          // Expressions can enable a configured-disabled field, then hide it
          // again. Preserve any answer entered while the field was enabled.
          if (control.enabled || control.dirty || this.formService.shouldIncludeInFormControlMap(entry)) {
            editableControls.add(control);
          }
        } else {
          // Tabs, accordions and other containers without a model expose their
          // children's controls at the same level in the reactive form.
          visit(entry.component?.formFieldCompMapEntries ?? []);
        }
      }
    };
    visit(this.componentDefArr);
    return this.previewAnswers.read(form, name => editableControls.has(form.controls[name]));
  }

  showPreviewActionNotice(target?: HTMLElement, validationAction = false): void {
    const status = this.previewActionStatus?.nativeElement;
    const actionBar =
      target?.closest<HTMLElement>('.rb-form-action-row, redbox-form-action-row-layout > div') ??
      target?.closest<HTMLElement>('.rb-form-save-button, .rb-form-delete-button, .rb-form-cancel-button');
    const anchor = actionBar ?? target;
    if (status) anchor?.after(status);
    const actionGroup = actionBar?.parentElement;
    const message = validationAction ? 'form-preview-validation-action-blocked' : 'form-preview-action-blocked';
    const announce = () => {
      this.previewActionNotice.set(message);
      if (status && anchor) {
        afterNextRender(
          () => {
            if (status.isConnected && status.previousElementSibling === anchor) {
              (actionGroup ?? status).scrollIntoView({ block: 'nearest', behavior: 'instant' });
            }
          },
          { injector: this.previewActionInjector }
        );
      }
    };
    clearTimeout(this.previewActionAnnouncementTimer);
    clearTimeout(this.previewActionDismissTimer);
    this.previewActionZone.runOutsideAngular(() => {
      if (this.previewActionNotice() === message) {
        this.previewActionNotice.set(null);
        this.previewActionAnnouncementTimer = setTimeout(announce, 75);
      } else {
        announce();
      }
      this.previewActionDismissTimer = setTimeout(() => this.previewActionNotice.set(null), 10000);
    });
  }

  private postPreviewMessage(type: string, details: Record<string, unknown> = {}): void {
    const view = this.window;
    if (!this.previewMode || !view || view.parent === view) return;
    view.parent.postMessage(
      {
        channel: 'redbox-form-preview',
        token: this.previewToken,
        type,
        ...details,
      },
      view.location.origin
    );
  }

  private previewFailed = false;

  reportPreviewFailure(pointer: string, template = false): void {
    if (!this.previewMode || this.previewFailed) return;
    this.previewFailed = true;
    this.postPreviewMessage('error', { snapshotMissing: false, pointer, template });
  }

  @HostListener('window:message', ['$event'])
  async receivePreviewMessage(event: MessageEvent): Promise<void> {
    const view = this.window;
    const message = event.data;
    if (
      !this.previewMode ||
      !view ||
      event.source !== view.parent ||
      event.origin !== view.location.origin ||
      !message ||
      typeof message !== 'object' ||
      Array.isArray(message) ||
      message.channel !== 'redbox-form-preview' ||
      message.token !== this.previewToken
    )
      return;
    if (message.type === 'focusForm') {
      this.previewFocusRequest = message.request;
      this.previewPointerInput = false;
      const entry = this.document.querySelector<HTMLElement>('.rb-preview-return');
      if (entry) {
        entry.focus();
        this.queuePreviewFieldSelection(entry);
      }
      return;
    }
    if (message.type === 'confirmFieldFocus') {
      // Reentering the frame can leave its active element unchanged, with no new focusin event.
      const target = this.previewFocusTarget;
      if (target && message.request === this.previewFocusRequest && this.document.activeElement === target) {
        this.queuePreviewFieldSelection(target, true);
      }
      return;
    }
    const reveal = message.type === 'revealField';
    if (
      (!reveal && message.type !== 'focusField') ||
      typeof message.name !== 'string' ||
      !message.name ||
      !Number.isSafeInteger(message.request)
    )
      return;
    this.previewFocusRequest = message.request;
    const candidates = [
      ...this.document.querySelectorAll<HTMLElement>('[data-form-field], [class*="rb-preview-definition-"]'),
    ];
    const matching = candidates.filter(item => {
      if (typeof message.pointer !== 'string') return item.dataset['formField'] === message.name;
      const pointer = this.previewDefinitionPointer(item);
      return pointer === message.pointer || (message.shared === true && pointer?.startsWith(message.pointer + '/'));
    });
    const dataPath: string | undefined = typeof message.dataPath === 'string' ? message.dataPath : undefined;
    const exact = dataPath ? matching.find(item => item.dataset['formDataPath'] === dataPath) : undefined;
    const visible = (field: HTMLElement) =>
      field.getClientRects().length > 0 && view.getComputedStyle(field).visibility === 'visible';
    const field = exact || matching.find(visible) || matching[0];
    const lineage = field?.closest<HTMLElement>('[data-form-field-path]')?.dataset['formFieldPath'];
    if (field && !visible(field) && lineage) {
      await this.focusRequestCoordinator.revealFieldParents(JSON.parse(lineage));
    }
    if (message.request !== this.previewFocusRequest) return;
    const found = !!field && visible(field);
    this.previewFocusTarget?.removeAttribute('data-preview-focus-target');
    this.previewFocusTarget = undefined;
    if (reveal) {
      if (found) this.postPreviewMessage('fieldSelected', { pointer: this.previewDefinitionPointer(field) });
      else this.postPreviewMessage('fieldFocus', { name: message.name, request: message.request, found, reveal });
      return;
    }
    if (found) {
      const answers =
        'input:not([type=hidden]):enabled, select:enabled, textarea:enabled, [data-preview-read-only-value]';
      const control =
        [...field.querySelectorAll<HTMLElement>(answers)].find(visible) ??
        [...field.querySelectorAll<HTMLElement>('button:enabled, a[href], [tabindex="0"]')].find(visible);
      if (!control && !field.hasAttribute('tabindex')) field.tabIndex = -1;
      this.previewFocusTarget = control ?? field;
      this.previewFocusTarget.dataset['previewFocusTarget'] = String(message.request);
    }
    this.postPreviewMessage('fieldFocus', {
      name: message.name,
      pointer: message.pointer,
      request: message.request,
      found,
    });
  }

  private previewDefinitionPointer(element: HTMLElement): string | undefined {
    const pointer = element.dataset['formDefinitionPointer'];
    if (pointer) return pointer;
    const marker = [...element.classList].find(name => name.startsWith('rb-preview-definition-'));
    if (!marker) return undefined;
    try {
      return decodeURIComponent(marker.slice('rb-preview-definition-'.length));
    } catch {
      return undefined;
    }
  }

  private previewSelectionPointer(target: Element): string | undefined {
    const field = target.closest<HTMLElement>('[data-form-definition-pointer], [class*="rb-preview-definition-"]');
    return field && !target.closest('[data-preview-action], [data-preview-tab]')
      ? this.previewDefinitionPointer(field)
      : undefined;
  }

  @HostListener('focusin', ['$event'])
  previewFieldFocused(event: FocusEvent): void {
    if (this.previewMode && event.target instanceof Element) this.queuePreviewFieldSelection(event.target);
  }

  private queuePreviewFieldSelection(target: Element, revealFocus = !this.previewPointerInput): void {
    clearTimeout(this.previewFieldSelectionTimer);
    const pointer = this.previewSelectionPointer(target);
    if (pointer || revealFocus) {
      this.previewFieldSelectionTimer = this.previewActionZone.runOutsideAngular(() =>
        setTimeout(() => {
          if (target !== this.document.activeElement) return;
          this.postPreviewMessage(revealFocus ? 'focusSettled' : 'fieldSelected', { pointer });
        }, 120)
      );
    }
  }

  @HostListener('keydown')
  trackPreviewKeyboardInput(): void {
    if (this.previewMode) this.previewPointerInput = false;
  }

  @HostListener('pointerdown', ['$event'])
  preserveVisiblePreviewFieldPosition(event: PointerEvent): void {
    if (!this.previewMode) return;
    this.previewPointerInput = true;
    clearTimeout(this.previewFieldSelectionTimer);
    this.previewPointerScrollCleanup?.();
    if (event.button !== 0 || !(event.target instanceof HTMLElement) || !this.previewSelectionPointer(event.target))
      return;
    const view = this.window;
    const frame = view?.frameElement;
    const parent = frame?.ownerDocument.defaultView;
    if (!view || !frame || !parent) return;
    const selector =
      'input:not([type=hidden]):enabled, textarea:enabled, select:enabled, button:enabled, a[href], [tabindex="0"]';
    const target = event.target.closest<HTMLElement>(selector) ?? event.target.closest('label')?.control;
    if (!target?.matches(selector)) return;

    const bounds = target.getBoundingClientRect();
    const frameBounds = frame.getBoundingClientRect();
    const top = frameBounds.top + frame.clientTop;
    const left = frameBounds.left + frame.clientLeft;
    const inner = this.document.documentElement;
    const outer = frame.ownerDocument.documentElement;
    if (
      bounds.width > 0 &&
      bounds.height > 0 &&
      bounds.top >= Math.max(0, -top) &&
      bounds.bottom <= Math.min(inner.clientHeight, outer.clientHeight - top) &&
      bounds.left >= Math.max(0, -left) &&
      bounds.right <= Math.min(inner.clientWidth, outer.clientWidth - left)
    ) {
      const { scrollX, scrollY } = view;
      if (this.document.activeElement !== target) target.focus({ preventScroll: true });
      if (!target.matches('input:not([type=checkbox], [type=radio]), textarea')) return;

      // The browser can still reveal the caret after the native click. Keep its
      // selection behavior and undo only scrolling during that focus handoff.
      const stop = () => {
        view.removeEventListener('scroll', restore);
        parent.removeEventListener('scroll', restore);
        view.removeEventListener('pointerup', finish);
        view.removeEventListener('pointercancel', stop);
        view.removeEventListener('pointermove', stop);
        view.removeEventListener('blur', stop);
        if (this.previewPointerScrollCleanup === stop) this.previewPointerScrollCleanup = undefined;
      };
      const finish = () => view.requestAnimationFrame(() => view.requestAnimationFrame(stop));
      const restore = () => {
        if (this.document.activeElement !== target) return;
        const position = frame.getBoundingClientRect();
        const deltaY = position.top - frameBounds.top;
        const deltaX = position.left - frameBounds.left;
        if (!deltaY && !deltaX && view.scrollY === scrollY && view.scrollX === scrollX) return;
        stop();
        if (view.scrollY !== scrollY || view.scrollX !== scrollX) {
          view.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' });
        }
        if (deltaY || deltaX) parent.scrollBy({ top: deltaY, left: deltaX, behavior: 'instant' });
      };
      this.previewPointerScrollCleanup = stop;
      this.previewActionZone.runOutsideAngular(() => {
        view.addEventListener('scroll', restore);
        parent.addEventListener('scroll', restore);
        // The native click can follow pointerdown by more than two frames.
        view.addEventListener('pointerup', finish, { once: true });
        view.addEventListener('pointercancel', stop, { once: true });
        view.addEventListener('pointermove', stop, { once: true });
        view.addEventListener('blur', stop, { once: true });
      });
    }
  }

  @HostListener('click', ['$event'])
  @HostListener('auxclick', ['$event'])
  previewFieldClicked(event: MouseEvent): void {
    if (!this.previewMode || !(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLElement>('a[href]');
    if (link) {
      event.preventDefault();
      this.showPreviewActionNotice(link);
      return;
    }
    if (event.type !== 'click' || event.target.closest('[data-preview-action]')) return;
    const tab = event.target.closest<HTMLElement>('[data-preview-tab]')?.dataset['previewTab'];
    if (tab) {
      this.postPreviewMessage('tabSelected', { name: tab });
      return;
    }
    const pointer = this.previewSelectionPointer(event.target);
    if (pointer) {
      if (event.detail > 0) clearTimeout(this.previewFieldSelectionTimer);
      this.postPreviewMessage('fieldSelected', { pointer });
    }
  }

  @HostListener('keydown.escape')
  returnFromPreview(): void {
    clearTimeout(this.previewFieldSelectionTimer);
    this.postPreviewMessage('exit');
  }

  /**
   * Get the compiled items for the form with the default values.
   */
  public async getFormCompiledItems(): Promise<DynamicScriptResponse> {
    const recordType = this.trimmedParams.recordType();
    const formMode = this.editMode() ? 'edit' : 'view';
    // Response is cached in utilityService.getDynamicImport.
    return await this.formService.getDynamicImportFormCompiledItems(recordType, undefined, formMode);
  }

  /**
   * Get the compiled items for the form with the record's values.
   */
  public async getRecordCompiledItems(): Promise<DynamicScriptResponse> {
    const recordType = this.trimmedParams.recordType();
    const oid = this.trimmedParams.oid();
    const formMode = this.editMode() ? 'edit' : 'view';
    // Response is cached in utilityService.getDynamicImport.
    return await this.formService.getDynamicImportFormCompiledItems(recordType, oid, formMode);
  }

  // Expose the `form` status
  public get dataStatus(): FormGroupStatus {
    const pending = !!this.form && this.formService.hasPendingValidation(this.form);
    return {
      valid: !pending && this.form?.valid === true,
      dirty: this.form?.dirty || false,
      pristine: this.form?.pristine || false,
      invalid: !pending && this.form?.invalid === true,
      pending,
      disabled: this.form?.disabled || false,
      enabled: this.form?.enabled || false,
      touched: this.form?.touched || false,
      untouched: this.form?.untouched || false,
      value: this.form?.value || null,
      errors: this.form?.errors || null,
      status: pending ? 'PENDING' : (this.form?.status ?? 'DISABLED'),
    } as FormGroupStatus;
  }

  /**
   * Get the available validation group definitions.
   */
  public get validationGroups() {
    return this.formDefMap?.formConfig?.validationGroups ?? {};
  }

  /**
   * Get the form-level validators.
   */
  public get formValidators(): FormValidatorTargetFieldConfig[] {
    return this.formDefMap?.formConfig?.validators ?? [];
  }

  /**
   * Get the currently enabled validation group names.
   */
  public get enabledValidationGroups(): string[] {
    return this.formDefMap?.formConfig.enabledValidationGroups ?? [];
  }

  /**
   * Set the enabled validation groups by name.
   * All other validation groups are disabled.
   * @param value The validation groups to enable.
   */
  public set enabledValidationGroups(value: string[] | null | undefined) {
    if (this.formDefMap) {
      _set(this.formDefMap, 'formConfig.enabledValidationGroups', value ?? []);
    }
  }

  override ngOnDestroy(): void {
    this.previewPointerScrollCleanup?.();
    clearTimeout(this.previewFieldSelectionTimer);
    clearTimeout(this.previewActionAnnouncementTimer);
    clearTimeout(this.previewActionDismissTimer);
    super.ngOnDestroy();
    this.isDestroyed = true;
    this.formService.clearRootAsyncValidation(this.form);
    this.destroy$.next();
    this.destroy$.complete();
    // Clean up subscriptions
    Object.values(this.subMaps).forEach(sub => sub.unsubscribe());
    this.focusRequestCoordinator.destroy();
    this.behaviourManager.destroy();
    this.allowConflictNavigationOnce = false;
    this.conflictExportCompleted = false;
    this.window = null;
  }

  public get componentQuerySource(): JSONataQuerySource | undefined {
    return this.componentDefQuerySource;
  }

  public get formConfigMeta(): Record<string, unknown> {
    return this.formDefMap?.formConfigMeta ?? {};
  }

  public get runtimeActions(): FormRuntimeAction[] {
    return this.formDefMap?.formConfigMeta?.runtimeActions ?? [];
  }

  public get generationSession(): GenerationRuntimeSession | null {
    return this.formDefMap?.formConfigMeta?.generationSession ?? null;
  }

  public get generationLaunches(): GenerationLaunchDefinition[] {
    return this.formDefMap?.formConfigMeta?.generationLaunches ?? [];
  }

  private parseRequestParamsFromUrl(rawHref?: string): FormRequestParamsMap {
    const fallbackOrigin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
    const href = rawHref ?? (typeof window !== 'undefined' ? window.location.href : fallbackOrigin);
    const parsedUrl = new URL(href, fallbackOrigin);
    const search = parsedUrl.search.startsWith('?') ? parsedUrl.search.slice(1) : parsedUrl.search;
    if (_isEmpty(search)) {
      return {};
    }

    const requestParams: Record<string, FormRequestParamValue> = {};
    for (const rawSegment of search.split('&')) {
      if (_isEmpty(rawSegment)) {
        continue;
      }

      const hasEquals = rawSegment.includes('=');
      const [rawName, ...rawValueParts] = rawSegment.split('=');
      const name = this.decodeRequestParamSegment(rawName);
      if (_isEmpty(name)) {
        continue;
      }

      const value = hasEquals ? this.decodeRequestParamSegment(rawValueParts.join('=')) : true;

      requestParams[name] = this.mergeRequestParamValue(requestParams[name], value);
    }

    return requestParams;
  }

  private decodeRequestParamSegment(segment: string): string {
    const normalizedSegment = segment.replace(/\+/g, ' ');
    try {
      return decodeURIComponent(normalizedSegment);
    } catch (error) {
      this.loggerService.warn(
        `${this.logName}: Failed to decode request parameter segment. Falling back to the raw segment.`,
        {
          error,
          segment,
        }
      );
      return normalizedSegment;
    }
  }

  private mergeRequestParamValue(
    existingValue: FormRequestParamValue | undefined,
    nextValue: FormRequestParamValue
  ): FormRequestParamValue {
    if (existingValue === undefined) {
      return nextValue;
    }

    if (existingValue === true && nextValue === true) {
      return true;
    }

    const existingValues = existingValue === true ? [] : Array.isArray(existingValue) ? existingValue : [existingValue];
    const nextValues = nextValue === true ? [] : Array.isArray(nextValue) ? nextValue : [nextValue];
    const mergedValues = [...existingValues, ...nextValues];

    return mergedValues.length > 0 ? mergedValues : true;
  }

  private buildRecordPath(mode: 'edit' | 'view', oid: string): string {
    const createdOid = String(oid ?? '').trim();
    if (_isEmpty(createdOid)) {
      return `record/${mode}`;
    }
    const brandingAndPortalUrl = String(this.recordService.brandingAndPortalUrl ?? '').trim();
    if (!_isEmpty(brandingAndPortalUrl)) {
      try {
        const parsedUrl = new URL(brandingAndPortalUrl);
        const basePath = parsedUrl.pathname.replace(/\/+$/, '');
        return `${basePath}/record/${mode}/${createdOid}`;
      } catch {
        this.loggerService.warn(
          `${this.logName}: Invalid brandingAndPortalUrl '${brandingAndPortalUrl}', falling back to relative path.`
        );
      }
    }
    return `record/${mode}/${createdOid}`;
  }

  public resolveRedirectLocation(template: string, oid: string): string {
    const contextVariables = (this.formConfigMeta['contextVariables'] ?? {}) as Record<string, unknown>;
    return template
      .replaceAll('@oid', oid)
      .replaceAll('@branding', String(contextVariables['@branding'] ?? '@branding'))
      .replaceAll('@portal', String(contextVariables['@portal'] ?? '@portal'));
  }
}

interface SaveValidationControlSnapshot {
  value: unknown;
  errors: (ControlValidationError & { saveOnly: boolean })[];
}

export interface FormGroupStatus {
  valid: boolean;
  invalid: boolean;
  dirty: boolean;
  pristine: boolean;
  pending: boolean;
  disabled: boolean;
  enabled: boolean;
  touched: boolean;
  untouched: boolean;
  value: any;
  errors: any;
  status: FormControlStatus;
}
