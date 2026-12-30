import type { PreviewLimitations } from './form-config-api.service';
import { CommonModule, DOCUMENT } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  afterNextRender,
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  HostListener,
  Inject,
  Injector,
  NgZone,
  OnDestroy,
  OnInit,
  ViewChild,
  ViewChildren,
  ViewContainerRef,
  type QueryList,
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import { TranslationService, type ITranslationOptions } from '@researchdatabox/portal-ng-common';
import {
  formVisibilityBinding,
  isEditViewPair,
  formVisibilityRules,
  splitFormVisibility,
  validatorApplicability,
  validatorEditableDefinition,
  comparableValidatorChildren,
  listLengthLabel,
  validatorBrowserStateWarning,
  checkboxTreeSelectionKeys,
  checkboxTreeStoredCode,
  requiredChoiceWithoutChoices,
} from '@researchdatabox/sails-ng-common';
import type { Subscription } from 'rxjs';
import {
  type ComponentCatalogItem,
  type ComponentSlot,
  type Finding,
  type FormCatalog,
  type FormCheck,
  type FormDetail,
  type RuleIndex,
  type ValidationTest,
  type ValidatorParameter,
  FormConfigApiService,
} from './form-config-api.service';
import {
  type Change,
  type Definition,
  type ChoiceOption,
  type Validator,
  type Draft,
  type Node,
  type Operation,
  changes,
  decodePointerKey,
  flatten,
  isObject,
  json,
  outline,
  parseDraft,
  pointerKey,
  readPointer,
  validationGroupReference,
} from './form-config-draft';
import type { ArrangementAction, StructureEdit } from './form-config-arrangement.types';
import { FormConfigValidationPanel } from './form-config-validation-panel.component';
import { FormConfigCommonSettings } from './form-config-common-settings.component';
import { FormConfigLint, type LintGroup } from './form-config-lint.component';
import { FormConfigRequiredCondition } from './form-config-required-condition.component';
import { FormConfigRulesPanel } from './form-config-rules-panel.component';
import { FormConfigBehaviours } from './form-config-behaviours.component';
import { FormConfigVisibilityDisplays } from './form-config-visibility-displays.component';
import type { SettingsError } from './form-config-settings-base';
import { FormConfigDiffTable } from './form-config-diff-table.component';
import { FormConfigFieldCombobox } from './form-config-field-combobox.component';
import { FormConfigSpecialisedInspection } from './form-config-specialised-inspection.component';
import { FormConfigFormValidators } from './form-config-form-validators.component';
import { FormConfigQuestionTree } from './form-config-question-tree.component';
import { FormConfigPreviewToolbar } from './form-config-preview-toolbar.component';
import { FormConfigChipPickerComponent } from './form-config-chip-picker.component';
import {
  arrangementLabelToken,
  isSectionWrapper,
  previewFieldLabel,
  translateLabel,
  translation,
} from './form-config-labels';

const choiceClasses = new Set([
  'DropdownInputComponent',
  'RadioInputComponent',
  'CheckboxInputComponent',
  'CheckboxTreeComponent',
]);

const panelTabs = [
  { id: 'structure', label: 'Structure & Fields' },
  { id: 'validation', label: 'Validation & Save Actions' },
  { id: 'behaviours', label: 'Behaviours' },
  { id: 'preview', label: 'Live Preview & Test' },
] as const;
type Panel = (typeof panelTabs)[number]['id'];
type Filter = 'All' | 'Containers' | 'Validators' | 'Lint findings';
type InspectorJson = 'questions' | 'expressions';
type VisibilityMode = 'all' | 'edit' | 'view';
export type VisibilityDisplay = { node: Node; mode: string; rules: string };
type BlockingMode = 'all' | 'none' | 'selected';
type BrowserGroupMode = BlockingMode | 'form';
type SimulationFinding = ValidationTest['blockingErrors'][number];
type PreviewField = { name: string; pointer?: string; dataPath?: string };
type PreviewGuidance = { text: string; answers?: Map<string, unknown>; questionLink?: PreviewField };

const inspectorControls = {
  name: { label: 'Field name', paths: ['/name'] },
  component: { label: 'Component class', paths: ['/component', '/component/class'] },
  model: { label: 'Model class', paths: ['/model', '/model/class'] },
  label: {
    label: 'Label or localization key',
    paths: ['/component/config/label', '/layout/config/label', '/layout/config/buttonLabel'],
  },
  'help-text': { label: 'Help text', paths: ['/layout/config/helpText'] },
  placeholder: { label: 'Placeholder', paths: ['/component/config/placeholder'] },
  tooltip: { label: 'Tooltip', paths: ['/component/config/tooltip', '/layout/config/tooltip'] },
  operation: { label: 'Validation operation', paths: ['/component/config/operation'] },
  target: { label: 'Target stage', paths: ['/component/config/targetStep'] },
  'save-groups': { label: 'Browser validation groups', paths: ['/component/config/enabledValidationGroups'] },
  questions: { label: 'Questions (JSON)', paths: ['/component/config/questions'] },
  modes: { label: 'Allowed modes', paths: ['/constraints/allowModes', '/constraints/denyModes', '/constraints'] },
  'allow-roles': { label: 'Allowed roles', paths: ['/constraints/authorization/allowRoles'] },
  'deny-roles': { label: 'Denied roles', paths: ['/constraints/authorization/denyRoles'] },
  advisory: { label: 'Advisory groups', paths: ['/component/config/enabledValidationGroups'] },
  'validation-groups': { label: 'Validators', paths: ['/model/config/validators'] },
  choices: {
    label: 'Choices',
    paths: [
      '/component/config/options',
      '/component/config/treeData',
      '/component/config/vocabRef',
      '/component/config/booleanMode',
    ],
  },
  expressions: { label: 'JSONata expressions (JSON)', paths: ['/expressions'] },
} as const;
type InspectorControl = keyof typeof inspectorControls;

function settingName(key: string): string {
  const labels: Record<string, string> = {
    type: 'Input type',
    tabs: 'Nested tabs',
    panels: 'Accordion panels',
    componentDefinitions: 'Child fields',
    elementTemplate: 'Repeatable item template',
    vocabRef: 'Vocabulary',
    inlineVocab: 'Inline vocabulary',
    treeData: 'Tree options',
  };
  return Object.hasOwn(labels, key)
    ? labels[key]
    : key.charAt(0).toUpperCase() +
        key
          .slice(1)
          .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
          .toLowerCase();
}

function keepSettings(settings: Record<string, unknown>, supported: readonly string[], lost: string[]) {
  return Object.fromEntries(
    Object.entries(settings).filter(([key]) => {
      if (supported.includes(key)) return true;
      lost.push(settingName(key));
      return false;
    })
  );
}

type SourceDiagnostic = { message: string; offset?: number; line?: number };
let jsonScanner: typeof import('jsonc-parser').visit | undefined;

function scanJsonOffset(text: string): number | undefined {
  let offset: number | undefined;
  try {
    jsonScanner?.(
      text,
      {
        onError: (_, at) => {
          offset ??= at;
        },
      },
      { disallowComments: true }
    );
  } catch {
    // Retain the native diagnostic when the document exceeds the parser's stack.
  }
  return offset;
}

function sourceDiagnostic(text: string, error: SyntaxError): SourceDiagnostic {
  const position = / at position (\d+)(?: \(line \d+ column \d+\))?$/.exec(error.message);
  const offset = position
    ? Number(position[1])
    : error.message === 'Unexpected end of JSON input'
      ? text.length
      : scanJsonOffset(text);
  const message = position ? error.message.slice(0, position.index) : error.message;
  if (offset === undefined) return { message: `Invalid JSON: ${message}` };
  const lines = text.slice(0, offset).split(/\r\n|\r|\n/);
  return {
    message: `Invalid JSON at line ${lines.length}, column ${lines[lines.length - 1].length + 1}: ${message}`,
    offset,
    line: lines.length,
  };
}

@Component({
  selector: 'form-config-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [
    CommonModule,
    FormsModule,
    FormConfigDiffTable,
    FormConfigChipPickerComponent,
    FormConfigPreviewToolbar,
    FormConfigQuestionTree,
    FormConfigSpecialisedInspection,
    FormConfigFormValidators,
    FormConfigFieldCombobox,
    FormConfigCommonSettings,
    FormConfigValidationPanel,
    FormConfigLint,
    FormConfigBehaviours,
    FormConfigVisibilityDisplays,
    FormConfigRulesPanel,
    FormConfigRequiredCondition,
  ],
  templateUrl: './form-config-editor.component.html',
})
export class FormConfigEditorComponent implements OnInit, AfterViewInit, OnDestroy {
  @ViewChildren('scrollTable') private scrollTables!: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('recordPreview') private recordPreviews!: QueryList<ElementRef<HTMLIFrameElement>>;
  private get recordPreview() {
    return this.recordPreviews?.find(frame => !frame.nativeElement.hidden);
  }
  @ViewChild('previewToolbar', { read: ElementRef }) protected set previewToolbar(
    ref: ElementRef<HTMLElement> | undefined
  ) {
    const toolbar = ref?.nativeElement;
    // Angular can refresh the view query as guidance changes without replacing the toolbar.
    if (toolbar === this.observedPreviewToolbar) return;
    this.previewToolbarResizeObserver?.disconnect();
    this.observedPreviewToolbar = toolbar;
    const view = this.document.defaultView;
    if (!toolbar || !view) return;

    let height = toolbar.getBoundingClientRect().height;
    this.previewToolbarResizeObserver = new ResizeObserver(([entry]) => {
      const previousHeight = height;
      height = entry.contentRect.height;
      const delta = height - previousHeight;
      const frame = this.recordPreview?.nativeElement;
      const focused = this.document.activeElement;
      if (!delta || !height || !previousHeight || !frame || toolbar.contains(focused)) return;

      // Recover the frame's viewport position before the toolbar resized.
      const previousTop = frame.getBoundingClientRect().top - delta;
      if (focused === frame || previousTop <= view.innerHeight / 2) {
        view.scrollBy({ top: delta, behavior: 'instant' });
      }
    });
    this.previewToolbarResizeObserver.observe(toolbar);
  }
  private observedPreviewToolbar?: HTMLElement;
  recordPreviewUrl?: SafeResourceUrl;
  private lastRecordPreview: Partial<Record<'edit' | 'view', SafeResourceUrl>> = {};
  private previousRecordPreview?: SafeResourceUrl;
  previewFrames: SafeResourceUrl[] = [];
  private recordPreviewToken = '';
  private recordPreviewForm = '';
  private recordPreviewReadyTimer?: ReturnType<typeof setTimeout>;
  private previewPendingField?: PreviewField & { reveal?: boolean };
  private previewDraftVersion?: number;
  private previewFieldRequest = 0;
  private previewValidationTarget?: SimulationFinding;
  private previewTrigger?: ReturnType<typeof import('./form-config-preview-interaction').triggerPrompt>;
  previewSelectedPointer = '';
  previewLimitations?: PreviewLimitations;
  private previewTabId = '';
  previewGuidance?: PreviewGuidance;
  suggestionUndo?: { rule: Validator; restore: () => void };
  private readonly openChoiceBranches = new WeakSet<ChoiceOption>();

  readonly tabs = panelTabs;
  readonly inspectorControls = inspectorControls;
  readonly filters: Filter[] = ['All', 'Containers', 'Validators', 'Lint findings'];
  readonly visibilityModes = [
    { value: 'all', label: 'All modes' },
    { value: 'edit', label: 'Edit only' },
    { value: 'view', label: 'View only' },
  ] as const;
  readonly blockingModes = [
    { value: 'all', label: 'All blocking validators' },
    { value: 'none', label: 'None' },
    { value: 'selected', label: 'Selected groups' },
  ] as const;
  readonly operationPickers = [
    { key: 'roles', label: 'Allowed roles' },
    { key: 'allowedTargetSteps', label: 'Allowed target stages' },
  ] as const;
  readonly emptyList: readonly string[] = [];
  readonly browserGroupModes: ReadonlyArray<{ value: BrowserGroupMode; label: string }> = [
    { value: 'form', label: 'Current form groups' },
    { value: 'all', label: 'All validators' },
    { value: 'none', label: 'No validators' },
    { value: 'selected', label: 'Selected groups' },
  ];
  private readonly pendingBrowserGroups = new WeakSet<Definition>();
  private readonly pendingBlocking = new WeakSet<Operation>();
  newOperation: Operation = {};
  catalog?: FormCatalog;
  detail?: FormDetail;
  draft?: Draft;
  roots: Node[] = [];
  allNodes: Node[] = [];
  rules?: RuleIndex;
  readonly behaviourFieldCaptions = new Map<string, string>();
  rulesOpen = false;
  ruleFocus?: { pointer: string };
  collapsed = new Set<string>();
  selectedPointer = '';
  configuration: unknown;
  formName = '';
  source = '';
  sourceOpen = false;
  sourceProblem?: ReturnType<typeof sourceDiagnostic>;
  get sourceError(): string {
    return this.sourceProblem?.message ?? '';
  }
  operationError = '';
  operationErrorOnMode = false;
  groupError = '';
  groupErrorOnMembership = false;
  groupDeleteError?: { group: string; reference: string; message: string };
  operationDeleteError?: { operation: string; reference: string; message: string };
  announcement = '';
  viewFallbackNotice = '';
  notice = '';
  error = '';
  loading = true;
  saving = false;
  checking = false;
  findings: Finding[] = [];
  answerKinds: FormCheck['answerKinds'];
  translations: Record<string, string> = {};
  filter: Filter = 'All';
  search = '';
  tab: Panel = 'structure';
  diff?: (Change & { owner?: Node; property?: string })[];
  diffBase: 'saved' | 'registered' = 'saved';
  @ViewChild('arrangementHost', { read: ViewContainerRef, static: true }) private arrangementHost!: ViewContainerRef;
  private arrangementModule?: Promise<typeof import('./form-config-arrangement-dialog.component')>;
  private arrangementSequence = 0;
  private arrangementPending?: HTMLElement;
  arrangementRetry?: () => void;
  quietLint = false;
  structureUndo?: {
    kind: StructureEdit['kind'] | 'visibility' | 'JSON change';
    restore: () => void;
    definition?: Definition;
  };
  private structurePreview?: Definition;
  sharedFields?: FormCheck['sharedFields'];
  private outlinePairs = new Map<Node, Node>();
  private visibilityBindings = new Map<Definition, VisibilityDisplay[]>();
  operationName = '';
  operationKey = '';
  groupName = '';
  groupDescriptionDraft = '';
  lintOpen = false;
  groupInitialMembership: 'all' | 'none' | '' = '';
  readonly patternPresets = [
    { label: 'Digits only', pattern: '[0-9]+' },
    { label: 'Letters only', pattern: '[A-Za-z]+' },
    { label: 'Three letters then four digits', pattern: '[A-Za-z]{3}[0-9]{4}' },
  ];
  matrixSearch = '';
  matrixFilter = 'all';
  validatorClass = '';
  vocabularySearch = '';
  private readonly pendingVocabulary = new WeakSet<Definition>();
  private readonly fixedChoices = new WeakMap<Definition, ChoiceOption[]>();
  private readonly choiceCodesByField = new Map<string, Set<string>>();
  private readonly choiceCodesByDefinition = new WeakMap<Definition, Set<string>>();
  private readonly reusedChoiceCodes = new WeakMap<ChoiceOption, string>();
  private readonly customValidatorMessages = new WeakSet<Validator>();
  private readonly patternSamples = new WeakMap<Validator, string>();
  private emailPattern?: RegExp;
  removedValidators?: { definition: Definition; entries: Array<{ validator: Validator; index: number }> };
  recordType = '';
  stage = '';
  targetStep = '';
  role = '';
  additionalRoles: string[] = [];
  mode: 'edit' | 'view' = 'edit';
  operation = '';
  previewLoading = false;
  previewError = '';
  presentations?: FormCheck['presentations'];
  private browserConstructionFailure?: { version: number; finding: Finding };
  get previewBrokenRules(): Finding[] {
    return this.findings.filter(
      ({ brokenVisibility }) => brokenVisibility && (!brokenVisibility.editOnly || this.mode === 'edit')
    );
  }

  get previewRuleError(): Finding | undefined {
    return this.previewBlockingFinding ?? this.findings.find(finding => finding.code === 'rule-cannot-compile');
  }

  private get previewBlockingFinding(): Finding | undefined {
    return this.findings.find(
      finding =>
        finding.severity === 'error' &&
        finding.code !== requiredChoiceWithoutChoices &&
        (!finding.mode || finding.mode === this.mode) &&
        (finding.code !== 'invalid-mode-transform' ||
          !/\/formModeClasses\/(edit|view)(\/|$)/.test(finding.pointer) ||
          finding.pointer.includes('/formModeClasses/' + this.mode))
    );
  }
  sample?: Record<string, unknown>;
  sampleSource = '{}';
  sampleOpen = false;
  sampleError = '';
  testResult?: ValidationTest;
  testError = '';
  testRunning = false;
  private validateTimer?: ReturnType<typeof setTimeout>;
  private checkPromise?: Promise<boolean>;
  checkFailed = false;
  private previewTimer?: ReturnType<typeof setTimeout>;
  private focusTimer?: ReturnType<typeof setTimeout>;
  private announcementTimer?: ReturnType<typeof setTimeout>;
  private sourceOpener?: HTMLButtonElement;
  private tableResizeObserver?: ResizeObserver;
  private previewToolbarResizeObserver?: ResizeObserver;
  private scrollTableChanges?: Subscription;
  private nodesByPointer = new Map<string, Node>();
  private findingsByNode = new Map<Node, Finding[]>();
  private textDrafts = new WeakMap<object, Map<string, string>>();
  private jsonErrors = new Map<Definition, Partial<Record<InspectorJson, string>>>();
  pendingChange?: {
    definition: Definition;
    component?: Definition['component'];
    model?: Definition['model'];
    lost: string[];
  };
  private version = 0;
  get draftGeneration(): number {
    return this.version;
  }
  readonly behaviourHost = this;
  behaviourSettingsRequest = 0;
  behaviourLocation?: { index: number; pointer: string; generation: number; origin?: { pointer: string; id: string } };

  showBehaviourLocation(pointer: string, origin?: { pointer: string; id: string }): void {
    const match = /^\/behaviours\/(\d+)(?:\/|$)/.exec(pointer);
    if (!match || !Array.isArray(this.draft?.behaviours) || Number(match[1]) >= this.draft.behaviours.length) {
      this.openFormProperty('behaviours');
      return;
    }
    this.behaviourLocation = { index: Number(match[1]), pointer, generation: this.version, origin };
    this.showTab('behaviours');
    this.focusElement('fc-tab-behaviours');
  }

  returnToBehaviourOrigin(): void {
    const location = this.behaviourLocation;
    this.behaviourLocation = undefined;
    if (!location?.origin) return;
    if (location.generation !== this.version) {
      this.showTab('structure');
      this.focusElement('fc-tab-structure');
      return;
    }
    this.jump({ code: 'rule-location', severity: 'warning', pointer: location.origin.pointer, message: '' });
    this.focusElement(location.origin.id, { defer: true, location: true, fallback: 'fc-rules-behaviours' });
  }

  private behaviourPreview?: { index: number; note: string; reload: boolean; quietSelection?: string };

  get skippedPreviewBehaviour() {
    return this.previewLimitations?.skippedBehaviours?.find(item => item.index === this.behaviourPreview?.index);
  }

  get skippedBehaviourNote(): string {
    const skipped = this.skippedPreviewBehaviour;
    if (!skipped) return '';
    const reason =
      skipped.reason === 'record-lookup'
        ? 'Fetch record metadata needs a real linked record.'
        : 'A process step is unavailable in Preview.';
    return 'Preview skipped “' + skipped.name + '”. ' + reason + ' Use the sample form to test the other behaviours.';
  }

  get behaviourPreviewNote(): string {
    return this.skippedBehaviourNote || (this.previewLimitations ? this.behaviourPreview?.note : undefined) || '';
  }

  tryBehaviourPreview(node: Node | undefined, reload: boolean, note: string, index: number): void {
    this.behaviourPreview = { index, note, reload };
    if (this.mode !== 'edit') {
      this.mode = 'edit';
      this.previewContextChanged();
    }
    this.showTab('preview');
    this.focusElement('fc-tab-preview');
    if (node?.definition.name) this.focusRecordPreview(node.definition.name, node.pointer, undefined, !reload);
  }
  formSettingsUndo?: { label: string; restore: () => void };
  previewDiagnostics = false;

  showFormSettings(): void {
    this.showTab('behaviours');
    this.behaviourSettingsRequest++;
  }

  openFieldRules(node: Node): void {
    this.jump({ pointer: node.pointer, code: 'rule-location', severity: 'warning', message: '' });
    this.focusElement('fc-rules-trigger', { defer: true, location: true });
  }

  applyFormSettings(updates: Record<string, unknown>, message: string, behaviour?: number | string): void {
    if (!this.draft || this.workbenchDisabled) return;
    const draft = this.draft;
    const previous = Object.keys(updates).map(key => [key, Reflect.get(draft, key)] as const);
    if (!previous.some(([key, value]) => !Object.is(value, updates[key]))) {
      this.announce('Form settings are unchanged.');
      return;
    }
    const write = (key: string, value: unknown) => {
      if (value === undefined) Reflect.deleteProperty(draft, key);
      else Reflect.set(draft, key, value);
    };
    for (const [key, value] of Object.entries(updates)) write(key, value);
    this.edited();
    const version = this.version;
    const behaviourChanged = Object.hasOwn(updates, 'behaviours');
    const label = behaviourChanged ? 'behaviour change' : 'form settings change';
    this.quietLint = true;
    this.formSettingsUndo = {
      label,
      restore: () => {
        if (this.version !== version || this.draft !== draft || this.workbenchDisabled) return;
        for (const [key, value] of previous) write(key, value);
        this.edited();
        this.quietLint = true;
        this.announce(behaviourChanged ? 'Restored the previous behaviours.' : 'Restored the previous form settings.');
        if (typeof behaviour === 'string') this.showBehaviourLocation(behaviour);
        else
          this.focusElement(
            behaviourChanged
              ? behaviour !== undefined && behaviour < (draft.behaviours?.length ?? 0)
                ? 'fc-behaviour-edit-' + behaviour
                : 'fc-behaviour-add'
              : 'fc-form-settings-heading',
            { defer: true, location: true }
          );
      },
    };
    this.announce(message + ' Undo is available.');
  }

  openFormProperty(property: string): void {
    this.openFormValue('/' + pointerKey(property));
  }

  openFormValue(pointer: string, opener?: HTMLButtonElement): void {
    this.sourceOpener = opener;
    this.pendingSourceFocus = undefined;
    this.sourceOpen = true;
    this.diff = undefined;
    void import('./form-config-json-location').then(({ selectJsonValue }) => {
      if (this.sourceOpen)
        this.focusElement('fc-source', { location: true, onFocus: element => selectJsonValue(element, pointer) });
    });
  }

  openPreviewDiagnostics(): void {
    this.previewDiagnostics = true;
    this.showTab('preview');
    this.focusElement('fc-tab-preview');
  }
  private previewVersion = 0;
  private testVersion = 0;

  constructor(
    private readonly api: FormConfigApiService,
    private readonly cdr: ChangeDetectorRef,
    private readonly i18n: TranslationService,
    private readonly injector: Injector,
    @Inject(DOCUMENT) private readonly document: Document,
    private readonly zone: NgZone,
    private readonly sanitizer: DomSanitizer
  ) {}

  async ngOnInit(): Promise<void> {
    await this.refresh();
  }

  ngAfterViewInit(): void {
    const observer = new ResizeObserver(entries => {
      for (const { target } of entries) {
        const region = target.closest<HTMLElement>('.fc-table-scroll');
        if (!region) continue;
        const overflow = region.scrollWidth > region.clientWidth;
        region.toggleAttribute('data-overflowing', overflow);
        const hintId = region.previousElementSibling?.id;
        if (overflow && hintId) region.setAttribute('aria-describedby', hintId);
        else region.removeAttribute('aria-describedby');
      }
    });
    this.tableResizeObserver = observer;
    const observeTables = () => {
      observer.disconnect();
      this.setMatrixScrollTable(this.matrixScrollTable);
      for (const { nativeElement } of this.scrollTables) {
        observer.observe(nativeElement);
        const table = nativeElement.querySelector('table');
        if (table) observer.observe(table);
      }
    };
    observeTables();
    this.scrollTableChanges = this.scrollTables.changes.subscribe(observeTables);
  }

  private matrixScrollTable?: HTMLElement;

  setMatrixScrollTable(region: HTMLElement | undefined): void {
    const observer = this.tableResizeObserver;
    if (this.matrixScrollTable) {
      observer?.unobserve(this.matrixScrollTable);
      const table = this.matrixScrollTable.querySelector('table');
      if (table) observer?.unobserve(table);
    }
    this.matrixScrollTable = region;
    if (region) {
      observer?.observe(region);
      const table = region.querySelector('table');
      if (table) observer?.observe(table);
    }
  }

  ngOnDestroy(): void {
    this.answerEditingResize?.disconnect();
    this.arrangementSequence++;
    clearTimeout(this.validateTimer);
    clearTimeout(this.previewTimer);
    clearTimeout(this.recordPreviewReadyTimer);
    clearTimeout(this.focusTimer);
    clearTimeout(this.announcementTimer);
    this.tableResizeObserver?.disconnect();
    this.previewToolbarResizeObserver?.disconnect();
    this.scrollTableChanges?.unsubscribe();
    this.version++;
    this.previewVersion++;
    this.testVersion++;
  }

  @HostListener('window:beforeunload', ['$event'])
  protectDraft(event: BeforeUnloadEvent): void {
    if (this.dirty) event.preventDefault();
  }

  get dirty(): boolean {
    return (
      !!this.detail &&
      (!!this.sourceError ||
        this.jsonErrors.size > 0 ||
        this.hasPendingBlocking ||
        this.hasPendingBrowserGroups ||
        this.hasPendingVocabulary ||
        json(this.configuration) !== json(this.detail.configuration))
    );
  }
  get saveBlockedReason(): string {
    if (!this.dirty) return '';
    if (this.fieldSettingErrors.size) return 'Correct invalid field settings before saving.';
    if (this.sourceError) return 'Correct the invalid form JSON to save.';
    if (this.jsonErrors.size) return 'Correct the invalid questions or expressions JSON to save.';
    if (this.hasPendingBrowserGroups)
      return 'Select a browser validation group or choose a different browser policy to save.';
    if (this.hasPendingBlocking) return 'Select a blocking group or choose a different blocking mode to save.';
    if (this.hasPendingVocabulary) return 'Choose a vocabulary or switch the field back to Fixed options.';
    if (this.errors && !this.checking && !this.checkFailed) return 'Resolve the lint errors to save.';
    return '';
  }
  get saveUnavailable(): boolean {
    return this.loading || !this.dirty || !!this.saveBlockedReason;
  }
  get workbenchDisabled(): boolean {
    return this.loading || this.saving || !!this.sourceError;
  }
  get resetBlockedReason(): string {
    if (!this.detail) return '';
    if (this.detail.defaultConfiguration === undefined) return 'No registered default for this form.';
    if (!this.detail.overridden && !this.dirty) return 'The form already matches the registered default.';
    return '';
  }
  get sampleBlockedReason(): string {
    if (this.sampleError) return 'Correct the invalid sample metadata in Sample JSON to run validation.';
    const policy = this.draft?.validationOperations?.[this.operation];
    if (policy && this.pendingBlocking.has(policy))
      return 'Finish choosing the operation’s blocking groups before testing.';
    return '';
  }
  get testUnavailable(): boolean {
    return (
      !this.recordType ||
      !!this.sourceError ||
      this.previewBlocked ||
      this.checking ||
      !!this.sampleBlockedReason ||
      this.waitingForSample
    );
  }
  get waitingForSample(): boolean {
    return this.previewLoading;
  }
  get errors(): number {
    return this.findings.filter(item => item.severity === 'error').length;
  }
  get previewBlocked(): boolean {
    return !!this.previewBlockingFinding;
  }

  get displayFindings(): Finding[] {
    return this.currentFindings(this.findings);
  }
  get lintGroups(): LintGroup[] {
    return this.groupLint(this.displayFindings);
  }

  private groupLint(findings: Finding[]): LintGroup[] {
    const groups = new Map<string, LintGroup>();
    for (const finding of findings) {
      const node = this.findNode(finding.owner ?? finding.pointer);
      const owner = finding.code.startsWith('rule-')
        ? finding.pointer
        : (node?.pointer ?? (finding.checkLabel || finding.pointer));
      const key = JSON.stringify([
        /^(invalid-validator-setting|invalid-mode-transform)$/.test(finding.code) ? finding.pointer : owner,
        finding.code,
        finding.severity,
      ]);
      const existing = groups.get(key);
      if (existing) existing.findings.push(finding);
      else
        groups.set(key, {
          key,
          owner: node?.pointer,
          location: node
            ? finding.code === 'duplicate-projected-field-name'
              ? this.duplicateLocation(node)
              : this.visibilityLocation(node)
            : finding.checkLabel
              ? 'Form-level validators / ' + finding.checkLabel
              : this.lintLocation(finding.pointer),
          findings: [finding],
        });
    }
    return [...groups.values()];
  }

  groupedFindings(findings: Finding[]): Finding[] {
    return this.groupLint(findings).map(group => group.findings[0]);
  }

  get selected(): Node | undefined {
    return this.nodesByPointer.get(this.selectedPointer);
  }
  get questionsError(): string {
    return this.selected ? (this.jsonErrors.get(this.selected.definition)?.questions ?? '') : '';
  }
  get expressionsError(): string {
    return this.selected ? (this.jsonErrors.get(this.selected.definition)?.expressions ?? '') : '';
  }
  get filtering(): boolean {
    return !!this.search.trim() || this.filter !== 'All';
  }
  get operations(): Array<[string, Operation]> {
    return Object.entries(this.draft?.validationOperations ?? {});
  }
  get groups(): string[] {
    return [...new Set(['all', 'none', ...Object.keys(this.draft?.validationGroups ?? {})])];
  }
  get membershipGroups(): string[] {
    return this.groups.filter(group => group !== 'none');
  }
  get stages() {
    return this.detail?.stages.filter(item => item.recordType === this.recordType) ?? [];
  }
  get targets() {
    return this.detail?.workflowStages.filter(item => item.recordType === this.recordType) ?? [];
  }
  get targetChoices() {
    const types = this.detail?.recordTypes ?? [];
    const stages = this.detail?.workflowStages ?? [];
    // The draft applies to every record type that uses the form. Lint requires
    // configured targets to exist in every applicable workflow.
    return stages
      .filter(
        stage =>
          stage.recordType === types[0] &&
          types.every(type => stages.some(other => other.recordType === type && other.name === stage.name))
      )
      .map(stage => ({ name: stage.name, label: this.translate(stage.label, stage.name) + ' (' + stage.name + ')' }));
  }
  targetAvailable(name: string): boolean {
    return this.targetChoices.some(stage => stage.name === name);
  }
  get additionalRoleChoices() {
    return this.catalog?.roles.filter(item => item.name !== this.role) ?? [];
  }
  get hasPendingBrowserGroups(): boolean {
    return this.allNodes.some(node => this.pendingBrowserGroups.has(node.definition));
  }
  get hasPendingBlocking(): boolean {
    return this.operations.some(([, operation]) => this.pendingBlocking.has(operation));
  }
  private get hasPendingVocabulary(): boolean {
    return this.allNodes.some(
      node => this.supportsChoices(node.definition) && this.pendingVocabulary.has(node.definition)
    );
  }
  get matrix(): Array<{ node: Node; validator?: Validator; index?: number; id: string }> {
    const query = this.matrixSearch.trim().toLowerCase();
    return this.allNodes.flatMap<{ node: Node; validator?: Validator; index?: number; id: string }>(node => {
      const validators = this.validators(node.definition);
      if (!validators.length && (!this.editableValidatorInput(node.definition) || !this.acceptsValidators(node)))
        return [];
      if (
        (this.matrixFilter === 'with' && !validators.length) ||
        (this.matrixFilter === 'without' && validators.length)
      )
        return [];
      const matches =
        !query ||
        [
          this.arrangementLabel(node),
          this.matrixFieldPath(node),
          node.definition.name ?? '',
          node.definition.component.class,
          ...this.matrixFieldTags(node),
        ].some(value => value.toLowerCase().includes(query));
      if (!validators.length) return matches ? [{ node, id: node.pointer }] : [];
      return validators.flatMap((validator, index) =>
        matches ||
        [validator.class, this.validatorRuleName(validator, index, node.definition)].some(value =>
          value.toLowerCase().includes(query)
        )
          ? [{ node, validator, index, id: `${node.pointer}/${index}` }]
          : []
      );
    });
  }

  matrixFieldTags(node: Node): string[] {
    const path = this.lineage(node);
    const tags: string[] = [];
    const className = node.definition.component.class;
    if (className === 'GroupComponent') tags.push('Field group');
    else if (className === 'RepeatableComponent') tags.push('Repeatable fields');
    if (!path.every(item => this.effectiveModes(item.definition.constraints).includes('edit'))) tags.push('View only');
    else if (!this.acceptsValidators(node)) tags.push('Outside editable fields');
    if (path.some(item => this.staticHidden(item))) {
      tags.push(path.some(item => item.definition.expressions?.length) ? 'Shown conditionally' : 'Hidden initially');
    }
    return tags;
  }

  matrixFieldPath(node: Node): string {
    return this.lineage(node)
      .slice(1)
      .reverse()
      .map(parent => this.arrangementLabel(parent))
      .join(' / ');
  }

  matrixCount(rows: readonly { node: Node }[]): string {
    const count = new Set(rows.map(row => row.node)).size;
    const rules = rows.filter(row => 'validator' in row).length;
    return `${count} ${count === 1 ? 'field' : 'fields'}, ${rules} ${rules === 1 ? 'rule' : 'rules'} found.`;
  }

  get visibleNodes(): Node[] {
    const filtering = this.filtering;
    const term = this.search.trim().toLowerCase();
    const visible: Node[] = [];
    const matches = (node: Node) => {
      const matchesFilter =
        this.filter === 'All' ||
        (this.filter === 'Containers' && (node.children.length > 0 || this.isContainer(node.definition))) ||
        (this.filter === 'Validators' && this.validators(node.definition).length > 0) ||
        (this.filter === 'Lint findings' && this.outlineFindings(node).length > 0);
      const label = this.fieldLabel(node.definition);
      const componentClass = node.definition.component.class;
      const displayName = this.catalogItem(componentClass)?.displayName ?? '';
      const matchesTerm =
        !term ||
        [node.label, label, this.translate(label), this.arrangementLabel(node), componentClass, displayName].some(
          item => item.toLowerCase().includes(term)
        );
      return matchesFilter && matchesTerm;
    };
    const visit = (node: Node): void => {
      if (this.outlineRow(node) !== node) return;
      const index = visible.length;
      if (filtering || !this.collapsed.has(node.pointer)) this.outlineChildren(node).forEach(visit);
      const pair = this.outlinePairs.get(node);
      if (matches(node) || (pair && matches(pair)) || visible.length > index) visible.splice(index, 0, node);
    };
    this.roots.forEach(visit);
    return visible;
  }

  outlineRow(node: Node): Node {
    const pair = this.outlinePairs.get(node);
    return pair && pair.index < node.index ? pair : node;
  }

  outlineChildren(node: Node): Node[] {
    const pair = this.outlinePairs.get(node);
    return pair ? [...node.children, ...pair.children] : node.children;
  }

  outlinePosition(node: Node): number[] {
    const siblings = (node.parent ? this.outlineChildren(this.outlineRow(node.parent)) : this.roots).filter(
      item => this.outlineRow(item) === item
    );
    return [siblings.indexOf(node) + 1, siblings.length];
  }

  inspectionTitles(node: Node): string[] {
    const titles: Record<string, string> = {
      TypeaheadInputComponent: 'Suggestions and stored answer',
      ReusableComponent: 'Shared fields',
      FileUploadComponent: 'File settings',
      PDFListComponent: 'PDF history settings',
    };
    const component = node.definition.component.class;
    const title = Object.hasOwn(titles, component) ? titles[component] : undefined;
    const modes = node.definition.overrides?.formModeClasses;
    const versions =
      this.inspectionVersions(node).length ||
      modes?.view ||
      modes?.edit ||
      component === 'RepeatableComponent' ||
      node.pointer.includes('/elementTemplate') ||
      (node.definition.model && ['SimpleInputComponent', 'TextAreaComponent'].includes(component)) ||
      this.nodeFindings(node).some(finding => finding.code === 'broken-edit-view-pair');
    return [...(title ? [title] : []), ...(versions ? ['Edit and View'] : [])];
  }

  inspectionVersions(node: Node): VisibilityDisplay[] {
    const versions = this.visibilityBindings.get(node.definition) ?? [];
    return isEditViewPair(versions) ? versions : [];
  }

  applyInspectionJson(pointer: string, previous: unknown, value: unknown, location?: string): string {
    const split = pointer.lastIndexOf('/');
    const parent = readPointer(this.draft, pointer.slice(0, split));
    const key = decodePointerKey(pointer.slice(split + 1));
    if (
      this.workbenchDisabled ||
      (!isObject(parent) && !Array.isArray(parent)) ||
      !Object.hasOwn(parent, key) ||
      Reflect.get(parent, key) !== previous
    )
      return 'The draft changed. Close Raw JSON and reopen the current settings.';
    if (json(value) === json(previous)) {
      this.announce('JSON is unchanged.');
      return '';
    }
    Reflect.set(parent, key, value);
    if (!parseDraft(this.configuration)) {
      Reflect.set(parent, key, previous);
      return 'This JSON does not match the form structure. Check the field name, component and settings.';
    }
    this.edited();
    this.quietLint = true;
    this.structureUndo = {
      kind: 'JSON change',
      restore: () => {
        Reflect.set(parent, key, previous);
        this.edited();
        this.quietLint = true;
        this.announce('Restored the previous JSON.');
        this.focusInspection(pointer, location);
        void this.checkNow();
      },
    };
    this.announce('Applied JSON to the draft. Undo is available.');
    this.focusInspection(pointer, location);
    void this.checkNow();
    return '';
  }

  formValidatorLocation?: { pointer: string };
  inspectionJump?: Finding;

  private focusInspection(pointer: string, location = 'fc-inspection-summary'): void {
    if (pointer === '/validators' || pointer.startsWith('/validators/')) {
      if (this.tab !== 'validation') this.focusElement('fc-tab-validation');
      this.showTab('validation');
      this.formValidatorLocation = { pointer };
    } else {
      this.focusElement(location, {
        location: true,
        fallback: 'fc-inspector-heading',
        onFocus: element => {
          const details = element.parentElement;
          if (details instanceof HTMLDetailsElement) details.open = true;
        },
      });
    }
  }

  async refresh(): Promise<void> {
    this.loading = true;
    this.error = '';
    try {
      this.catalog = await this.api.list();
      const roles = this.catalog.roles;
      if (!roles.some(role => role.name === this.role))
        this.role = roles.find(role => role.name === 'Researcher')?.name ?? roles[0]?.name ?? '';
      this.additionalRoles = this.additionalRoles.filter(
        name => name !== this.role && roles.some(role => role.name === name)
      );
      if (this.catalog.forms.length) await this.loadForm(this.formName || this.catalog.forms[0].name, true);
    } catch (error) {
      this.error = this.message(error, 'Could not load form configurations.');
    } finally {
      this.loading = false;
      this.cdr.markForCheck();
    }
  }

  async switchForm(select: HTMLSelectElement): Promise<void> {
    if (!(await this.loadForm(select.value))) select.value = this.formName;
  }

  async loadForm(name: string, skipConfirmation = false): Promise<boolean> {
    if (
      !name ||
      this.saving ||
      (!skipConfirmation && this.dirty && !window.confirm('Discard unsaved changes to this form?'))
    )
      return false;
    this.cancelArrangement();
    this.loading = true;
    this.error = '';
    this.notice = '';
    this.version++;
    clearTimeout(this.validateTimer);
    this.validateTimer = undefined;
    this.checkPromise = undefined;
    this.clearTest();
    try {
      this.applyDetail(await this.api.get(name), false);
      return true;
    } catch (error) {
      this.error = this.message(error, 'Could not load this form.');
      if (this.detail) this.queueCheck();
      return false;
    } finally {
      this.loading = false;
      this.cdr.markForCheck();
    }
  }

  async reload(): Promise<void> {
    if (this.loading || this.saving) return;
    const discarded = this.dirty;
    if (discarded && !window.confirm('Discard unsaved changes to this form?')) return;
    if (await this.loadForm(this.formName, true)) {
      this.announce(discarded ? 'Unsaved changes discarded.' : 'Form configuration reloaded.');
    }
    this.focusElement('fc-form');
  }

  private applyDetail(detail: FormDetail, retainSelection: boolean): void {
    if (detail.name !== this.detail?.name) this.behaviourFieldCaptions.clear();
    this.formSettingsUndo = undefined;
    this.previewDiagnostics = false;
    this.structureUndo = undefined;
    this.structurePreview = undefined;
    this.detail = detail;
    this.viewFallbackNotice = '';
    if (detail.defaultConfiguration === undefined) this.diffBase = 'saved';
    this.formName = detail.name;
    this.configuration = structuredClone(detail.configuration);
    this.source = json(this.configuration);
    this.sourceProblem = undefined;
    this.pendingChange = undefined;
    this.clearTextDrafts();
    this.updateDraft();
    if (!retainSelection) {
      this.collapsed.clear();
      this.search = '';
      this.filter = 'All';
      this.selectedPointer = '';
      this.recordType = detail.recordTypes[0] ?? '';
      this.selectRecordType(this.recordType);
      this.operation = this.operations[0]?.[0] ?? '';
      this.sample = undefined;
      this.sampleSource = '{}';
      this.sampleError = '';
      this.previewTabId = '';
      this.previewSelectedPointer = '';
      this.operationName = this.operationKey = this.groupName = this.operationError = this.groupError = '';
      this.newOperation = {};
      this.groupDeleteError = undefined;
      this.operationDeleteError = undefined;
    }
    if (!this.draft) this.sourceOpen = true;
    this.useCheck(detail);
    this.diff = undefined;
    this.checking = false;
    this.checkFailed = false;
    this.queuePreview();
    this.scrollToSelection();
  }

  private updateDraft(): void {
    this.previewGuidance = undefined;
    const previous = this.nodesByPointer;
    this.draft = parseDraft(this.configuration);
    this.roots = this.draft ? outline(this.draft.componentDefinitions) : [];
    this.allNodes = flatten(this.roots);
    this.nodesByPointer = new Map(this.allNodes.map(node => [node.pointer, node]));
    if ([...previous].some(([pointer, node]) => this.nodesByPointer.get(pointer)?.definition !== node.definition)) {
      this.findings = [];
    }
    this.visibilityBindings.clear();
    this.outlinePairs.clear();
    const bindings = new Map<string, Array<{ node: Node; mode: string }>>();
    for (const node of this.allNodes) {
      const binding = this.nodeBinding(node);
      if (!binding) continue;
      const group = bindings.get(binding.key) ?? [];
      group.push({ node, mode: binding.mode });
      bindings.set(binding.key, group);
    }
    for (const group of bindings.values()) {
      if (group.length < 2) continue;
      const split = splitFormVisibility(group.map(item => item.mode));
      const displays = group.map(({ node, mode }) => ({
        node,
        mode,
        rules: JSON.stringify(formVisibilityRules(node.definition, split)),
      }));
      for (const { node } of displays) this.visibilityBindings.set(node.definition, displays);
      if (isEditViewPair(group) && group[0].node.siblings && group[0].node.siblings === group[1].node.siblings) {
        const [first, second] = group.map(item => item.node);
        this.outlinePairs.set(first, second);
        this.outlinePairs.set(second, first);
      }
    }
    for (const node of this.allNodes) {
      if (choiceClasses.has(node.definition.component.class)) this.rememberChoiceCodes(node);
    }
    if (this.jsonErrors.size || this.fieldSettingErrors.size) {
      const definitions = new Set(this.allNodes.map(node => node.definition));
      for (const errors of [this.jsonErrors, this.fieldSettingErrors]) {
        for (const definition of errors.keys()) if (!definitions.has(definition)) errors.delete(definition);
      }
    }
    this.indexFindings();
  }

  translate(text: string, fallback = text): string {
    return (text.startsWith('@') ? translation(text, this.translations, this.i18n) : text) ?? fallback;
  }

  arrangementLabel({ definition, siblings, parent }: Node): string {
    const reference = parent?.definition.overrides?.reusableFormName;
    if (reference && definition.component.class === 'GroupComponent') {
      const original = this.catalog?.reusableFields?.[reference]?.find(field => field.name === definition.name);
      if (original?.label) return 'Fields from ' + this.translate(original.label);
      return 'Fields from ' + reference.replace(/[-_]/g, ' ');
    }
    const label = arrangementLabelToken(definition);
    const componentClass = definition.component.class;
    if (!siblings && parent?.definition.component.class === 'RepeatableComponent') {
      const caption = definition.component.config?.label || label;
      const item = caption.trim()
        ? translateLabel(caption, this.translations, this.i18n)
        : this.arrangementLabel(parent) + ' item';
      const denied = new Set(
        [definition, ...this.lineage(parent).map(part => part.definition)].flatMap(
          part => formVisibilityRules(part, false).denyModes
        )
      );
      if (denied.has('view') && !denied.has('edit')) return item + ' (Edit)';
      if (denied.has('edit') && !denied.has('view')) return item + ' (View)';
      return item;
    }
    if (
      !label.trim() ||
      (componentClass === 'ContentComponent' && label === definition.component.config?.['content'])
    ) {
      const versions = this.visibilityBindings.get(definition) ?? [];
      const edit = isEditViewPair(versions) && versions.find(version => version.mode === 'edit');
      if (edit && versions.find(version => version.mode === 'view')?.node.definition === definition)
        return this.arrangementLabel(edit.node) + ' (View)';
    }
    if (label.trim() && !(componentClass === 'PDFListComponent' && label === 'pdf')) {
      return translateLabel(label, this.translations, this.i18n);
    }
    const entry = this.catalogItem(componentClass);
    const name = entry?.palette?.name || (entry?.displayName !== componentClass && entry?.displayName);
    if (!name) return this.previewAnswerLabel(definition.name ?? '');
    const peers = siblings?.filter(item => item.component.class === componentClass) ?? [definition];
    if (peers.length === 1 && entry?.palette?.child) return name;
    return name + ' ' + (peers.indexOf(definition) + 1);
  }

  previewAnswerLabel(name: string): string {
    return previewFieldLabel({ name, label: '' }, this.translations, this.i18n);
  }

  lintLocation(pointer: string): string {
    const node = this.findNode(pointer);
    if (!node) {
      const [, section, name] = pointer.split('/');
      if (name && section === 'behaviours') return 'Behaviours';
      if (section === 'validators') return 'Form-level validators';
      if (name && section === 'validationOperations')
        return 'Operation ' + this.operationDisplayName(decodePointerKey(name));
      if (name && section === 'validationGroups') return 'Validation group ' + decodePointerKey(name);
      return 'Form configuration';
    }
    const label = this.arrangementLabel(node);
    return node.definition.name && label !== node.label ? `${label} (${node.label})` : label;
  }

  readonly lintMessage = ({ counterpart, message, code, pointer }: Finding): string => {
    if (code === 'behaviour-source-missing') {
      const condition = readPointer(this.configuration, pointer);
      const caption = typeof condition === 'string' && this.behaviourFieldCaptions.get(condition.split('::')[0]);
      if (caption) return message.replace('needs a new source field.', 'needs a replacement for “' + caption + '”.');
    }
    if (code === 'disabled-stored-answer') {
      const body = message.indexOf(': This field is disabled.');
      if (body >= 0) return message.slice(body + 2);
    }
    if (!counterpart) return message;
    const node = this.findNode(counterpart.pointer);
    if (!node) return message;
    if (code === 'shared-visibility-conflict') {
      return `The same answer is shown by “${this.visibilityLocation(node)}” with different access rules.`;
    }
    const mode = counterpart.mode === 'view' ? 'View' : 'Edit';
    const location = counterpart.distinguish ? ' in ' + this.lintLocation(counterpart.pointer) : '';
    return `Visibility rules differ from the ${mode}-mode version “${this.visibilityVersionLabel(node, counterpart.mode)}”${location}. Review all versions or apply the same rules across versions.`;
  };

  validationMessage(issue: { message: string; params?: ITranslationOptions }): string {
    const key = issue.message.startsWith('validator-error-') ? '@' + issue.message : issue.message;
    return key.startsWith('@') ? this.i18n.t(key, issue.message, issue.params) : issue.message;
  }

  jumpToValidationField(issue: ValidationTest['blockingErrors'][number]): void {
    this.locateValidationField(issue, true);
  }

  private locateValidationField(issue: SimulationFinding, usePreview: boolean): void {
    const configPath = issue.lineagePaths?.formConfig;
    const pointer = configPath?.length
      ? '/' + configPath.map(part => pointerKey(String(part))).join('/')
      : issue.pointer;
    const node =
      (pointer ? this.findNode(pointer) : undefined) ??
      this.allNodes.find(item => item.definition.name === issue.field && !!issue.field);
    const field = node?.definition.name || issue.field || (node && issue.lineagePaths?.dataModel?.map(String).at(-1));
    if (usePreview && field && this.focusRecordPreview(field, node?.pointer, issue.lineagePaths?.dataModel)) {
      this.previewValidationTarget = issue;
      return;
    }
    this.showTab('structure');
    this.jump({
      severity: 'error',
      code: issue.code ?? '',
      pointer: node?.pointer ?? pointer ?? '',
      message: issue.message,
    });
    if (node) {
      this.viewFallbackNotice =
        this.mode === 'view'
          ? `${this.arrangementLabel(node)} is not shown in View mode. Opened it in Structure & Fields.`
          : `${this.arrangementLabel(node)} is unavailable in this sample. Opened it in Structure & Fields.`;
      this.announce(this.viewFallbackNotice);
    }
  }

  remainingDiagnostics(result: ValidationTest, severity: ValidationTest['diagnostics'][number]['severity']) {
    const summary = this.previewTools?.summaryDiagnostic(result);
    return result.diagnostics.filter(issue => issue.severity === severity && issue !== summary);
  }

  simulationSummary(result: ValidationTest): string {
    return this.previewTools?.simulationSummary(result, this) ?? '';
  }

  editSource(text: string): void {
    this.formSettingsUndo = undefined;
    this.structureUndo = undefined;
    this.quietLint = false;
    this.structurePreview = undefined;
    this.source = text;
    this.diff = undefined;
    try {
      this.configuration = JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      this.version++;
      clearTimeout(this.validateTimer);
      this.validateTimer = undefined;
      this.checkPromise = undefined;
      this.checking = false;
      const problem = (this.sourceProblem = this.jsonDiagnostic(text, error, result => {
        if (this.sourceProblem !== problem) return;
        this.sourceProblem = result;
        if (this.pendingSourceFocus === problem) this.focusSourceError();
      }));
      this.queuePreview();
      this.clearTest();
      return;
    }
    this.sourceProblem = undefined;
    this.pendingChange = undefined;
    this.clearTextDrafts();
    this.updateDraft();
    this.clearDeleteErrors();
    if (this.selectedPointer && !this.selected) this.selectedPointer = this.visibleNodes[0]?.pointer ?? '';
    this.queueCheck();
    this.clearTest();
  }

  private changedDefaults = new WeakSet<Definition>();

  markDefaultChange(node: Node): void {
    this.changedDefaults.add(node.definition);
  }

  hasRetainedDefault(node: Node): boolean {
    if (!this.changedDefaults.has(node.definition)) return false;
    const sample = readPointer(this.sample, this.previewAnswerPointer(node));
    return sample !== undefined && changes(sample, node.definition.model?.config?.['defaultValue']).length > 0;
  }

  readonly fieldSettingErrors = new Map<Definition, Map<string, string>>();

  settingsEdited(): void {
    this.edited();
  }

  private fieldSettingsOpen = false;

  get repairUndoInInspector(): boolean {
    return (
      this.structureUndo?.kind === 'repair' &&
      this.fieldSettingsOpen &&
      !!this.selected &&
      !!this.catalogItem(this.selected.definition.component.class)
    );
  }

  settingsDisclosureChanged(event: Event): void {
    this.fieldSettingsOpen = (event.target as HTMLDetailsElement).open;
    this.cdr.markForCheck();
  }

  settingValidation(definition: Definition, { key, message }: SettingsError): void {
    const errors = this.fieldSettingErrors.get(definition) ?? new Map();
    if (message) errors.set(key, message);
    else errors.delete(key);
    if (errors.size) this.fieldSettingErrors.set(definition, errors);
    else this.fieldSettingErrors.delete(definition);
  }

  private edited(): void {
    this.formSettingsUndo = undefined;
    this.quietLint = false;
    this.structureUndo = undefined;
    this.suggestionUndo = undefined;
    this.pendingChange = undefined;
    this.source = json(this.configuration);
    this.diff = undefined;
    const collapsed = new Set(
      this.allNodes.filter(node => this.collapsed.has(node.pointer)).map(node => node.definition)
    );
    this.updateDraft();
    this.clearDeleteErrors();
    this.collapsed = new Set(this.allNodes.filter(node => collapsed.has(node.definition)).map(node => node.pointer));
    this.clearTest();
    this.queueCheck();
  }

  private queueCheck(): void {
    this.version++;
    this.checking = true;
    this.checkPromise = undefined;
    clearTimeout(this.validateTimer);
    this.validateTimer = setTimeout(() => void this.checkNow(), 350);
  }

  private checkNow(): Promise<boolean> {
    if (this.checkPromise) return this.checkPromise;
    clearTimeout(this.validateTimer);
    this.validateTimer = undefined;
    const version = this.version;
    this.checking = true;
    this.checkPromise = (async () => {
      try {
        const check = await this.api.validate(this.formName, this.configuration);
        if (version === this.version) {
          this.useCheck(check);
          if (this.checkFailed) this.error = '';
          this.checkFailed = false;
          this.checking = false;
          this.queuePreview();
          if (this.filter === 'Lint findings' && !this.structureUndo && !this.quietLint) this.announceFilterResults();
          return true;
        }
      } catch (error) {
        if (version === this.version) {
          this.checkFailed = true;
          this.error = this.message(error, 'Server lint is unavailable.');
        }
      } finally {
        if (version === this.version) {
          this.checkPromise = undefined;
          this.checking = false;
          this.cdr.markForCheck();
        }
      }
      return false;
    })();
    return this.checkPromise;
  }

  private useCheck(check: FormCheck): void {
    const failure = this.browserConstructionFailure;
    this.findings = failure?.version === this.version ? [...check.findings, failure.finding] : check.findings;
    this.presentations = check.presentations;
    this.answerKinds = check.answerKinds;
    this.sharedFields = check.sharedFields;
    this.rules = check.rules;
    this.translations = { ...this.translations, ...check.translations };
    const captions = new Map<string, string>();
    for (const node of this.allNodes) {
      const path = this.rules?.sources[node.pointer]?.event;
      if (!path) continue;
      const caption = this.arrangementLabel(node);
      const previous = captions.get(path);
      captions.set(path, previous === undefined || previous === caption ? caption : '');
    }
    for (const [path, caption] of captions) this.behaviourFieldCaptions.set(path, caption);
    this.indexFindings();
  }

  async save(): Promise<void> {
    if (!this.detail || this.saveUnavailable || this.saving) return;
    const { revision } = this.detail;
    this.structureUndo = undefined;
    this.saving = true;
    try {
      if ((this.checking || this.checkFailed) && !(await this.checkNow())) return;
      if (this.saveBlockedReason || !this.dirty) return;
      await this.persist(() => this.api.save(this.formName, revision, this.configuration), 'Form configuration saved.');
    } finally {
      this.saving = false;
      if (this.saveUnavailable) {
        this.focusAfterAction('fc-save', this.saveBlockedReason ? 'fc-save-reason' : 'fc-save-notice');
      }
      this.cdr.markForCheck();
    }
  }

  async reset(): Promise<void> {
    if (!this.detail || this.resetBlockedReason || this.saving || this.loading) return;
    if (
      !window.confirm('Reset to the registered default? This replaces the saved override and discards unsaved changes.')
    )
      return;
    const { revision } = this.detail;
    this.structureUndo = undefined;
    this.saving = true;
    try {
      await this.persist(() => this.api.reset(this.formName, revision), 'Registered form restored.');
    } finally {
      this.saving = false;
      if (this.resetBlockedReason) this.focusAfterAction('fc-reset', 'fc-save-notice');
      this.cdr.markForCheck();
    }
  }

  private async persist(write: () => Promise<FormDetail>, message: string): Promise<void> {
    this.error = '';
    this.notice = '';
    this.version++;
    this.checking = false;
    clearTimeout(this.validateTimer);
    this.validateTimer = undefined;
    this.checkPromise = undefined;
    try {
      this.applyDetail(await write(), true);
      this.notice = message;
      this.announce(message);
    } catch (error) {
      this.error = this.message(error, 'Could not save the form.');
      const findings = error instanceof HttpErrorResponse ? error.error?.meta?.findings : undefined;
      if (Array.isArray(findings)) {
        this.findings = findings;
        this.indexFindings();
      } else this.queueCheck();
    }
  }

  private focusAfterAction(trigger: string, status: string): void {
    if (this.document.activeElement?.id === trigger) {
      this.cdr.detectChanges();
      this.document.getElementById(status)?.focus();
    }
  }

  showDiff(): void {
    if (this.diff) this.diff = undefined;
    else {
      this.sourceOpen = false;
      this.sourceOpener = undefined;
      this.computeDiff(this.diffBase);
    }
  }

  showSource(): void {
    if (this.sourceOpen) {
      this.sourceOpener = undefined;
      this.closeDrawer('source');
    } else if (this.sourceProblem) {
      this.openSource();
    } else {
      this.sourceOpen = true;
      this.diff = undefined;
    }
  }

  openSource(opener?: HTMLButtonElement): void {
    this.sourceOpener = opener;
    this.sourceOpen = true;
    this.diff = undefined;
    this.focusSourceError();
  }

  private pendingSourceFocus?: SourceDiagnostic;

  focusSourceError(): void {
    this.pendingSourceFocus = this.sourceProblem?.offset === undefined ? this.sourceProblem : undefined;
    this.focusElement('fc-source', {
      location: true,
      onFocus: element => {
        const { offset, line } = this.sourceProblem ?? {};
        if (offset !== undefined && line !== undefined) {
          const source = this.source;
          void import('./form-config-json-location').then(({ selectJsonError }) => {
            if (this.source === source) selectJsonError(element as HTMLTextAreaElement, source, offset, line);
          });
        }
      },
    });
  }

  closeDrawer(drawer: 'source' | 'diff' | 'sample'): void {
    if (drawer === 'source') {
      this.sourceOpen = false;
      const opener = this.sourceOpener;
      this.sourceOpener = undefined;
      if (opener) {
        clearTimeout(this.focusTimer);
        if (this.sourceError && opener.getClientRects().length) opener.focus();
        else this.focusElement('fc-tab-' + this.tab);
        return;
      }
    }
    if (drawer === 'diff') this.diff = undefined;
    if (drawer === 'sample') this.sampleOpen = false;
    this.focusElement('fc-toggle-' + drawer);
  }

  @HostListener('keydown.escape', ['$event'])
  escapeDrawer(event: Event): void {
    if (event.defaultPrevented) return;
    if (this.arrangementPending) {
      event.preventDefault();
      this.cancelArrangement(this.arrangementPending);
      this.announce('Arrangement cancelled.');
      return;
    }
    if (this.pendingChange && this.document.activeElement?.closest('.fc-inspector')) {
      event.preventDefault();
      this.cancelChange();
      return;
    }
    const sampleVisible = this.tab === 'preview' && this.sampleOpen && !this.sourceError;
    const inSample = this.document.activeElement?.closest('#fc-sample, #fc-toggle-sample');
    const drawer =
      sampleVisible && inSample
        ? 'sample'
        : this.sourceOpen
          ? 'source'
          : this.diff
            ? 'diff'
            : sampleVisible
              ? 'sample'
              : undefined;
    if (drawer) {
      event.preventDefault();
      this.closeDrawer(drawer);
    }
  }

  computeDiff(base: 'saved' | 'registered'): void {
    this.diffBase = base;
    const comparison = base === 'saved' ? this.detail?.configuration : this.detail?.defaultConfiguration;
    const comparisonDraft = parseDraft(comparison);
    const comparisonNodes = new Map(
      comparisonDraft ? flatten(outline(comparisonDraft.componentDefinitions)).map(node => [node.pointer, node]) : []
    );
    this.diff = changes(comparison, this.configuration).map(change => {
      const owner = this.findNode(change.pointer, change.after ? this.nodesByPointer : comparisonNodes);
      const path = owner ? change.pointer.slice(owner.pointer.length).replace(/(?:\/\d+)+$/, '') : '';
      const control = owner && this.inspectorControl(path, owner);
      const key = path.split('/').at(-1);
      const property = control ? inspectorControls[control].label : key && decodePointerKey(key);
      return { ...change, owner, property };
    });
  }

  showTab(tab: Panel): void {
    const selection = this.tab === 'preview' && tab === 'structure' ? this.previewSelected : undefined;
    this.tab = tab;
    if (tab !== 'structure') this.fieldSettingsOpen = false;
    if (tab !== 'validation') this.validationFocus = undefined;
    if (selection) {
      this.search = '';
      this.filter = 'All';
      for (let parent = selection.parent; parent; parent = parent.parent)
        this.collapsed.delete(this.outlineRow(parent).pointer);
      this.selectInspectorNode(selection);
    }
    if (tab !== 'preview') {
      this.behaviourPreview = undefined;
      this.previewDiagnostics = false;
      this.previewPendingField = undefined;
      this.previewSelectedPointer = '';
      this.previewValidationTarget = undefined;
      this.previewTrigger = undefined;
    }
    if (tab === 'preview') {
      void this.loadPreviewInteraction().catch(() => {});
      this.queuePreview();
    }
    if (tab === 'structure') this.scrollToSelection();
  }

  tabKey(event: KeyboardEvent, tab: Panel): void {
    const index = this.tabs.findIndex(item => item.id === tab);
    const shift = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? this.tabs.length - 1
          : shift
            ? (index + shift + this.tabs.length) % this.tabs.length
            : undefined;
    if (next === undefined) return;
    event.preventDefault();
    this.showTab(this.tabs[next].id);
    this.document.getElementById('fc-tab-' + this.tab)?.focus();
  }

  select(node: Node, focus = false): void {
    if (focus || this.selectedPointer !== node.pointer) this.viewFallbackNotice = '';
    this.selectInspectorNode(node);
    if (focus) this.focusNode(node.pointer);
    else this.scrollToSelection();
  }

  filterOutline(filter: Filter, search: string): void {
    this.filter = filter;
    this.search = search;
    const visible = this.visibleNodes;
    if (!visible.some(node => this.selected && node === this.outlineRow(this.selected))) {
      this.selectedPointer = '';
      this.pendingChange = undefined;
      this.viewFallbackNotice = '';
    }
    this.announceFilterResults(visible);
    this.scrollToSelection();
  }

  private announceFilterResults(visible = this.visibleNodes): void {
    const count = visible.length;
    this.announce(`${count} ${count === 1 ? 'field' : 'fields'} shown in the outline.`);
  }

  rovingPointer(nodes: Node[]): string {
    const pointer = this.selected && this.outlineRow(this.selected).pointer;
    return nodes.some(node => node.pointer === pointer) ? pointer! : (nodes[0]?.pointer ?? '');
  }

  toggle(node: Node): void {
    if (this.filtering) return;
    if (this.collapsed.has(node.pointer)) this.collapsed.delete(node.pointer);
    else this.collapsed.add(node.pointer);
    if (!this.selected || !this.visibleNodes.includes(this.outlineRow(this.selected))) this.select(node);
  }

  expandFromPointer(event: MouseEvent, node: Node): void {
    if (!this.outlineChildren(node).length) return;
    event.stopPropagation();
    if (this.filtering) return;
    this.toggle(node);
    this.select(node, true);
  }

  activateRow(node: Node): void {
    const finding = this.filter === 'Lint findings' && this.outlineFindings(node)[0];
    if (finding) this.jump(finding);
    else this.select(node, true);
  }

  treeKey(event: KeyboardEvent, node: Node): void {
    if (this.saving || this.loading || this.sourceError) return;
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      this.move(node, event.key === 'ArrowUp' ? -1 : 1, true);
      return;
    }
    const visible = this.visibleNodes;
    const index = visible.indexOf(node);
    let target: Node | undefined;
    const children = this.outlineChildren(node);
    switch (event.key) {
      case 'ArrowDown':
        target = visible[index + 1];
        break;
      case 'ArrowUp':
        target = visible[index - 1];
        break;
      case 'Home':
        target = visible[0];
        break;
      case 'End':
        target = visible.at(-1);
        break;
      case 'ArrowRight':
        if (!this.filtering && children.length && this.collapsed.has(node.pointer)) this.toggle(node);
        else target = children.find(child => visible.includes(child));
        break;
      case 'ArrowLeft':
        if (!this.filtering && children.length && !this.collapsed.has(node.pointer)) this.toggle(node);
        else target = node.parent && this.outlineRow(node.parent);
        break;
      case 'Enter':
      case ' ':
        if (this.filter === 'Lint findings') this.activateRow(node);
        else if (children.length) this.toggle(node);
        break;
      default:
        return;
    }
    event.preventDefault();
    if (target && visible.includes(target)) this.select(target, true);
  }

  nodeFindings(node?: Node): Finding[] {
    return node ? this.currentFindings(this.findingsByNode.get(node) ?? []) : [];
  }

  outlineFindings(node: Node): Finding[] {
    return this.groupedFindings(this.nodeFindings(node).concat(this.nodeFindings(this.outlinePairs.get(node))));
  }

  private currentFindings(findings: Finding[]): Finding[] {
    return this.checking || this.checkFailed ? findings.filter(item => item.code !== 'unknown-translation') : findings;
  }

  hasErrors(findings: Finding[]): boolean {
    return findings.some(finding => finding.severity === 'error');
  }

  focusInspector(): void {
    const target = this.document.getElementById('fc-inspector-heading');
    target?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    target?.focus({ preventScroll: true });
  }

  private indexFindings(): void {
    this.findingsByNode.clear();
    for (const finding of this.findings) {
      const node = this.findNode(finding.owner ?? finding.pointer);
      if (!node) continue;
      const list = this.findingsByNode.get(node);
      if (list) list.push(finding);
      else this.findingsByNode.set(node, [finding]);
    }
  }

  inspectorFindings(node: Node, control: InspectorControl): Finding[] {
    return this.groupedFindings(
      this.nodeFindings(node).filter(finding =>
        this.matchesInspectorControl(finding.pointer.slice(node.pointer.length), control)
      )
    );
  }

  withoutFinding(issues: readonly Finding[], ...codes: string[]): Finding[] {
    return issues.filter(issue => !codes.includes(issue.code));
  }

  private matchesInspectorControl(path: string, control: InspectorControl): boolean {
    return inspectorControls[control].paths.some(
      at =>
        path === at ||
        (['questions', 'expressions', 'allow-roles', 'deny-roles', 'validation-groups', 'choices'].includes(control) &&
          path.startsWith(at + '/'))
    );
  }

  private inspectorControl(path: string, node: Node): InspectorControl | undefined {
    return (Object.keys(inspectorControls) as InspectorControl[]).find(
      key =>
        (key !== 'save-groups' || node.definition.component.class === 'SaveButtonComponent') &&
        this.matchesInspectorControl(path, key)
    );
  }

  policyControlId(pointer: string): string {
    return 'fc-policy-' + encodeURIComponent(pointer);
  }

  private policyPointer(pointer: string): string {
    return pointer.split('/').slice(0, 4).join('/');
  }

  policyFindings(pointer: string): Finding[] {
    return this.findings.filter(finding => this.policyPointer(finding.pointer) === pointer);
  }

  jump(finding: Finding): void {
    this.viewFallbackNotice = '';
    if (/^(invalid-(draft-setting|option-entry)|template-cannot-compile|preview-template-failed)$/.test(finding.code)) {
      this.openFormValue(finding.pointer);
      return;
    }
    if (finding.pointer === '/validators' || finding.pointer.startsWith('/validators/')) {
      this.focusInspection(finding.pointer);
      return;
    }
    if (finding.pointer === '/behaviours' || finding.pointer.startsWith('/behaviours/')) {
      this.showBehaviourLocation(finding.pointer);
      return;
    }
    const target = this.findNode(finding.location ?? finding.owner ?? finding.pointer);
    const shared = finding.code === 'duplicate-projected-field-name' ? this.sharedReference(target) : undefined;
    const node = shared ?? target;
    if (!node) {
      if (this.draft && /^\/validation(?:Operations|Groups)\//.test(finding.pointer)) {
        this.showTab('validation');
        this.focusElement(this.policyControlId(this.policyPointer(finding.pointer)), {
          fallback: 'fc-validation-heading',
          location: true,
        });
      } else {
        this.openSource();
      }
      return;
    }
    this.showTab('structure');
    this.search = '';
    this.filter = 'All';
    for (let parent = node.parent; parent; parent = parent.parent)
      this.collapsed.delete(this.outlineRow(parent).pointer);
    this.select(node);
    const lookup =
      node.definition.component.class === 'TypeaheadInputComponent' &&
      /^(required-choice-without-choices|invalid-lookup-(option|options|mapping)|empty-option-value|lookup-(suggestions-unreachable|search-unverified))$/.test(
        finding.code
      );
    if (
      lookup ||
      shared ||
      /^(missing-lookup-source|missing-shared-definition|broken-edit-view-pair|invalid-mode-transform|lookup-shape-view-template|invalid-file-limit|invalid-pdf-version-source|unlisted-file-upload)$/.test(
        finding.code
      )
    ) {
      const pair = /^(broken-edit-view-pair|invalid-mode-transform|lookup-shape-view-template)$/.test(finding.code);
      this.inspectionJump =
        lookup ||
        /^(unlisted-file-upload|invalid-pdf-version-source)$/.test(finding.code) ||
        (shared && finding.pointer.endsWith('/replaceName')) ||
        (pair && finding.code !== 'broken-edit-view-pair')
          ? { ...finding }
          : undefined;
      this.focusInspection(finding.pointer, pair ? 'fc-inspection-pair' : undefined);
      return;
    }
    if (finding.code === 'disabled-stored-answer') {
      this.showAnswerEditing(node);
      return;
    }
    if (finding.code === 'rule-location' || finding.pointer.startsWith(node.pointer + '/expressions')) {
      this.rulesOpen = true;
      this.ruleFocus = finding;
      return;
    }
    const path = finding.location ? '/constraints' : finding.pointer.slice(node.pointer.length);
    if (finding.code === 'duplicate-projected-field-name' && path === '/overrides/replaceName') {
      this.openFormValue(finding.pointer);
      return;
    }
    const control = this.inspectorControl(path, node);
    const input = this.findingInput(path);
    const section = control && 'fc-field-' + control;
    if (
      control &&
      ['name', 'component', 'model', 'questions', 'operation', 'target', 'save-groups'].includes(control)
    ) {
      const id = ['operation', 'target', 'save-groups'].includes(control)
        ? 'fc-inspector-field-settings'
        : 'fc-inspector-advanced';
      const details = this.document.getElementById(id) as HTMLDetailsElement | null;
      if (details) details.open = true;
    }
    this.focusElement(input ?? section ?? '', {
      fallback: input && section ? section : 'fc-node-' + node.pointer,
      location: true,
    });
  }

  clearExpressionText(definition: Definition): void {
    if (!this.jsonErrors.get(definition)?.expressions) this.textDrafts.get(definition)?.delete('expressions');
  }

  private findingInput(path: string): string | undefined {
    const validators = /^\/model\/config\/validators\/(\d+)(.*)$/.exec(path);
    if (validators) {
      let id = 'fc-validator-' + validators[1];
      let rest = validators[2];
      for (
        let nested = /^\/config\/validators\/(\d+)(.*)$/.exec(rest);
        nested;
        nested = /^\/config\/validators\/(\d+)(.*)$/.exec(rest)
      ) {
        id += '-validators-nested-' + nested[1];
        rest = nested[2];
        if (!rest) return id + '-remove';
      }
      if (rest === '/config/validators') return id + '-validators-select';
      if (rest === '/message') return id + '-message';
      const param = /^\/config\/([^/]+)$/.exec(rest);
      return param ? id + '-' + decodePointerKey(param[1]) : id;
    }
    const choice =
      /^\/component\/config\/(options|treeData)\/(\d+)((?:\/children\/\d+)*)\/(label|value|disabled)$/.exec(path);
    if (choice) return 'fc-option-' + choice[2] + choice[3].replaceAll('/children/', '-child-') + '-' + choice[4];
    return (
      {
        '/component/config/options': 'fc-field-choices',
        '/component/config/treeData': 'fc-field-choices',
        '/component/config/vocabRef': 'fc-vocabulary',
        '/component/config/booleanMode': 'fc-checkbox-mode',
        '/component/config/placeholder': 'fc-field-placeholder',
      } as Record<string, string>
    )[path];
  }

  inputFindings(id: string): Finding[] {
    const node = this.selected;
    return node
      ? this.nodeFindings(node).filter(
          finding =>
            finding.code !== requiredChoiceWithoutChoices &&
            this.findingInput(finding.pointer.slice(node.pointer.length)) === id
        )
      : [];
  }

  choiceBranchOpen(option: ChoiceOption): boolean {
    return this.openChoiceBranches.has(option);
  }

  choiceBranchToggled(option: ChoiceOption, event: Event): void {
    if ((event.currentTarget as HTMLDetailsElement).open) this.openChoiceBranches.add(option);
    else this.openChoiceBranches.delete(option);
  }

  choiceFeedback(node: Node): Finding[] {
    const definition = node.definition;
    const boolean = definition.component.config?.booleanMode === true;
    const legacyBoolean = boolean && !this.canUseBooleanMode(definition);
    const source = this.choiceSource(definition);
    return this.withoutFinding(
      this.inspectorFindings(node, 'choices'),
      'checkbox-boolean-mode-conflict',
      requiredChoiceWithoutChoices
    ).filter(finding => {
      const id = this.findingInput(finding.pointer.slice(node.pointer.length));
      if (id === 'fc-checkbox-mode') return false;
      if (id === 'fc-vocabulary') return source !== 'vocabulary' || (boolean && !legacyBoolean);
      const option = /^fc-option-((?:\d+-child-)*\d+)-(label|value)$/.exec(id ?? '');
      if (!option) return true;
      if (boolean && !legacyBoolean) return id !== 'fc-option-0-label';
      if (source !== 'fixed' && !(legacyBoolean && this.choiceOptions(definition).length)) return true;
      let rows = this.choiceOptions(definition);
      const indexes = option[1].split('-child-').map(Number);
      for (const index of indexes.slice(0, -1)) {
        const branch = rows[index];
        if (!branch || !this.openChoiceBranches.has(branch)) return true;
        rows = branch.children ?? [];
      }
      return !rows[indexes[indexes.length - 1]];
    });
  }

  focusFindingInput(finding: Finding): void {
    const node = this.selected;
    const target =
      finding.code === requiredChoiceWithoutChoices
        ? 'fc-field-choices'
        : node && this.findingInput(finding.pointer.slice(node.pointer.length));
    if (target) this.focusElement(target, { location: true });
  }

  hasFindingInput(finding: Finding): boolean {
    const node = this.selected;
    const id = node && this.findingInput(finding.pointer.slice(node.pointer.length));
    return !!id;
  }

  hasInputError(issues: readonly Finding[]): boolean {
    return issues.some(issue => issue.severity === 'error');
  }

  inputDescription(id: string, issues: readonly Finding[], help?: string): string | null {
    return [issues.length ? id + '-feedback' : '', help].filter(Boolean).join(' ') || null;
  }

  private selectInspectorNode(node: Node): void {
    if (this.selectedPointer !== node.pointer) {
      this.pendingChange = undefined;
      this.validatorClass = '';
      this.rulesOpen = false;
      this.ruleFocus = undefined;
      this.vocabularySearch = '';
    }
    this.selectedPointer = node.pointer;
  }

  findNode(pointer: string, nodes = this.nodesByPointer): Node | undefined {
    while (pointer) {
      const node = nodes.get(pointer);
      if (node) return node;
      pointer = pointer.slice(0, pointer.lastIndexOf('/'));
    }
    return undefined;
  }

  private focusNode(pointer: string): void {
    this.scrollToSelection();
    const node = this.nodesByPointer.get(pointer);
    this.focusElement('fc-node-' + (node ? this.outlineRow(node).pointer : pointer));
  }

  private validationFocus?: () => void;

  validationPanelReady(): void {
    const focus = this.validationFocus;
    this.validationFocus = undefined;
    focus?.();
  }

  private chipPickerFocus?: { id: string; node?: Definition };

  chipPickerReady(id: string): void {
    if (this.chipPickerFocus?.id !== id || this.chipPickerFocus.node !== this.selected?.definition) return;
    this.chipPickerFocus = undefined;
    this.focusElement(id, { location: true });
  }

  focusElement(
    id: string,
    {
      fallback,
      location = false,
      defer = false,
      onFocus,
    }: { fallback?: string; location?: boolean; defer?: boolean; onFocus?: (element: HTMLElement) => void } = {}
  ): void {
    clearTimeout(this.focusTimer);
    this.chipPickerFocus = undefined;
    if (
      !this.document.getElementById(id) &&
      /(?:-allow-roles|-deny-roles|-controlNames|-anyOfFields|-valuePath)$/.test(id)
    ) {
      this.chipPickerFocus = { id, node: this.selected?.definition };
    }
    if (
      this.tab === 'validation' &&
      (id.startsWith('fc-policy-') || id === 'fc-validation-heading') &&
      !this.document.getElementById('fc-validation-heading')
    ) {
      this.validationFocus = () => this.focusElement(id, { fallback, location, defer, onFocus });
      return;
    }
    const focus = (targetId: string) => {
      const element = this.document.getElementById(targetId);
      if (location) {
        for (let parent = element?.parentElement; parent; parent = parent.parentElement) {
          if (parent instanceof HTMLDetailsElement) parent.open = true;
        }
      }
      if (!element?.matches(':enabled, summary, [tabindex]:not(:disabled)') || !element.getClientRects().length)
        return false;
      element.focus({ preventScroll: location });
      if (location) {
        const field = element.closest('label, .fc-field') ?? element;
        const scroll = () => field.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        scroll();
        this.document.defaultView?.requestAnimationFrame(() => {
          if (this.document.activeElement !== element) return;
          const bounds = element.getBoundingClientRect();
          if (bounds.top < 0 || bounds.bottom > this.document.documentElement.clientHeight) scroll();
        });
      }
      onFocus?.(element);
      return true;
    };
    // Location jumps can change tabs, open drawers and re-render the inspector.
    if (!location && !defer && focus(id)) return;
    this.focusTimer = setTimeout(() => {
      if (!focus(id) && fallback) focus(fallback);
    });
  }

  private scrollToSelection(): void {
    setTimeout(() => {
      const row = this.selected && this.document.getElementById('fc-node-' + this.outlineRow(this.selected).pointer);
      const tree = row?.parentElement;
      if (!row || !tree) return;
      const bounds = tree.getBoundingClientRect();
      const item = row.getBoundingClientRect();
      if (item.top < bounds.top + 4) tree.scrollTop += item.top - bounds.top - 4;
      else if (item.bottom > bounds.bottom - 4) tree.scrollTop += item.bottom - bounds.bottom + 4;
    });
  }

  announce(message: string): void {
    clearTimeout(this.announcementTimer);
    this.cdr.markForCheck();
    if (this.announcement !== message) {
      this.announcement = message;
      return;
    }
    this.announcement = '';
    this.announcementTimer = setTimeout(() => {
      this.announcement = message;
      this.cdr.markForCheck();
    });
  }

  private answerEditingFocus?: { definition: Definition; id: string };
  private answerEditingResize?: ResizeObserver;

  private showAnswerEditing(node: Node, repaired = false): void {
    this.answerEditingFocus = {
      definition: node.definition,
      id: repaired ? 'fc-field-readonly' : 'fc-answer-disable-warning',
    };
    afterNextRender(
      () => {
        if (this.selected?.definition !== node.definition) return;
        const details = this.document.getElementById('fc-inspector-field-settings') as HTMLDetailsElement | null;
        if (details) details.open = true;
        this.focusAnswerEditing();
      },
      { injector: this.injector }
    );
  }

  focusAnswerEditing(): void {
    const focus = this.answerEditingFocus;
    if (focus && focus.definition === this.selected?.definition && this.document.getElementById(focus.id)) {
      this.answerEditingFocus = undefined;
      this.focusElement(focus.id, {
        location: true,
        onFocus: focus.id === 'fc-field-readonly' ? element => this.keepAnswerEditingVisible(element) : undefined,
      });
    }
  }

  private keepAnswerEditingVisible(element: HTMLElement): void {
    this.answerEditingResize?.disconnect();
    const actions = element.closest('.fc-readonly-actions');
    const inspector = element.closest('.fc-inspector');
    if (!actions || !inspector) return;
    const observer = (this.answerEditingResize = new ResizeObserver(() => {
      if (this.document.activeElement !== element) return observer.disconnect();
      const bounds = actions.getBoundingClientRect();
      if (bounds.top < 0 || bounds.bottom > this.document.documentElement.clientHeight) {
        actions.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      }
    }));
    observer.observe(inspector);
    element.addEventListener('blur', () => observer.disconnect(), { once: true });
  }

  answerWarning(node: Node): Finding | undefined {
    for (
      let field: Node | undefined = node;
      field;
      field = this.answerKinds?.[node.pointer] === 'stored' ? field.parent : undefined
    ) {
      const finding = this.nodeFindings(field).find(item => item.code === 'disabled-stored-answer');
      if (finding) return finding;
    }
    return undefined;
  }

  requiredReview?: Finding;

  fix(finding: Finding, focusRule = false): void {
    if (this.sourceError || this.loading || this.saving || this.checking) return;
    if (finding.fix === 'label-string-choices' && this.findings.includes(finding)) {
      const node = this.findNode(finding.pointer);
      const config = node?.definition.component.config;
      const choices: unknown = config?.options;
      if (
        !node ||
        !config ||
        !Array.isArray(choices) ||
        !choices.every(choice => typeof choice === 'string' && choice.trim())
      )
        return;
      this.showTab('structure');
      this.commitStructure({
        kind: 'choice conversion',
        focus: node.definition,
        undoFocus: node.definition,
        apply: () => {
          config.options = choices.map(label => ({ label, value: label }));
          return () => {
            config.options = choices;
          };
        },
        message: 'Converted the choices to labels and stored values.',
        undoMessage: 'Restored the original choices.',
      });
      this.focusElement('fc-field-choices', { location: true });
      return;
    }
    if (finding.fix === 'make-required-conditional' && finding.requiredCondition && this.findings.includes(finding)) {
      this.requiredReview = finding;
      this.jump(finding);
      return;
    }
    if (finding.fix === 'make-read-only' && finding.repair) {
      this.repairAnswers([finding], focusRule);
      return;
    }
    const config = readPointer(this.configuration, finding.pointer + '/config');
    if (finding.fix === 'enable-form-ready' && isObject(config) && config['runOnFormReady'] === false) {
      config['runOnFormReady'] = true;
      const node = this.findNode(finding.owner ?? finding.pointer);
      if (node) this.clearExpressionText(node.definition);
      this.edited();
      this.jump(finding);
      this.announce('Expression enabled on form ready.');
    }
  }

  repairAnswers(findings: Finding[], focusRule = false): void {
    if (this.sourceError || this.loading || this.saving || this.checking || this.checkFailed || !findings.length)
      return;
    const nodes = new Set<Node>();
    const writes = new Map<
      string,
      { owner: Record<string, unknown>; key: string; before?: unknown; after?: unknown }
    >();
    for (const finding of findings) {
      const repair = finding.repair;
      const node = repair && this.findNode(repair.owner);
      if (!node || !this.findings.includes(finding)) return this.staleRepair(finding);
      nodes.add(node);
      for (const { pointer, before, after } of repair.changes) {
        const index = pointer.lastIndexOf('/');
        const owner = readPointer(this.configuration, pointer.slice(0, index));
        const key = decodePointerKey(pointer.slice(index + 1));
        const previous = writes.get(pointer);
        if (
          !isObject(owner) ||
          ['__proto__', 'prototype', 'constructor'].includes(key) ||
          changes(before, readPointer(this.configuration, pointer)).length ||
          (previous && changes(previous.after, after).length)
        )
          return this.staleRepair(finding);
        writes.set(pointer, { owner, key, before, after });
      }
    }
    const paths = [...writes.keys()];
    if (paths.some(path => paths.some(other => other.startsWith(path + '/')))) return this.staleRepair(findings[0]);
    if (paths.every(path => path.startsWith('/behaviours/')) && this.draft?.behaviours) {
      const behaviours = structuredClone(this.draft.behaviours);
      for (const [pointer, write] of writes) {
        const cut = pointer.lastIndexOf('/');
        const row = readPointer(behaviours, pointer.slice('/behaviours'.length, cut));
        if (!isObject(row)) return this.staleRepair(findings[0]);
        row[write.key] = structuredClone(write.after);
      }
      this.applyFormSettings({ behaviours }, 'The behaviour now makes the field read-only.', findings[0].pointer);
      this.showBehaviourLocation(findings[0].pointer);
      return;
    }
    const apply = (value: 'before' | 'after') => {
      for (const write of writes.values()) {
        if (write[value] === undefined) delete write.owner[write.key];
        else write.owner[write.key] = structuredClone(write[value]);
      }
      for (const { definition } of nodes) this.clearExpressionText(definition);
    };
    const node = nodes.values().next().value!;
    const readonlyRule = [...writes].some(
      ([pointer, write]) => pointer.endsWith('/target') && write.before !== write.after
    );
    const ruleIndex = /^\/expressions\/(\d+)/.exec(findings[0].pointer.slice(node.pointer.length))?.[1];
    const ruleControl = focusRule && ruleIndex !== undefined ? 'fc-rule-' + ruleIndex : undefined;
    this.showTab('structure');
    this.commitStructure(
      {
        kind: 'repair',
        focus: node.definition,
        undoFocus: node.definition,
        undoControl: ruleControl ?? 'fc-field-readonly',
        apply: () => {
          apply('after');
          return () => apply('before');
        },
        message:
          (nodes.size === 1
            ? this.arrangementLabel(node) +
              (readonlyRule ? ' uses read-only rules.' : ' is read-only.') +
              ' Its answer is included when the form saves.'
            : `${nodes.size} fields now use read-only settings. Their answers are included when the form saves.`) +
          ' Undo repair is available.',
        undoMessage: 'Restored the previous answer editing settings.',
      },
      false
    );
    if (ruleControl) this.focusElement(ruleControl, { defer: true, location: true, fallback: 'fc-add-rule' });
    else this.showAnswerEditing(node, true);
  }

  private staleRepair(finding: Finding): void {
    this.jump(finding);
    this.announce('This finding changed. Check the current field and try again.');
  }

  canMove(node: Node, delta: number): boolean {
    return !this.sourceError && !this.saving && !!node.siblings?.[node.index + delta];
  }

  move(node: Node, delta: number, fromTree = false): void {
    const list = node.siblings;
    if (!list || !this.canMove(node, delta)) return;
    const destination = node.index + delta;
    const swap = () => {
      [list[node.index], list[destination]] = [list[destination], list[node.index]];
    };
    const label = this.arrangementLabel(node);
    this.commitStructure(
      {
        kind: 'move',
        focus: node.definition,
        undoFocus: node.definition,
        apply: () => {
          swap();
          return swap;
        },
        message: `Moved ${label} ${delta < 0 ? 'up' : 'down'} to position ${destination + 1}.`,
        undoMessage: `Moved ${label} back to position ${node.index + 1}.`,
      },
      fromTree
    );
    if (!fromTree && this.selected) {
      const focusDelta = this.canMove(this.selected, delta) ? delta : -delta;
      this.focusElement(focusDelta < 0 ? 'fc-move-up' : 'fc-move-down');
    }
  }

  modeBadge(node: Node): string | undefined {
    if (!this.visibilitySplit(node)) return undefined;
    const mode = this.visibilityDisplay(node)?.mode;
    return mode === 'edit' ? 'Edit' : mode === 'view' ? 'View' : undefined;
  }

  canAddInside(node: Node): boolean {
    return (
      this.isContainer(node.definition) &&
      this.lineage(node).every(
        item => !['ReusableComponent', 'QuestionTreeComponent'].includes(item.definition.component.class)
      )
    );
  }

  canArrangeList(node: Node): boolean {
    return !!node.siblings && (!node.parent || this.canAddInside(node.parent));
  }

  private cancelArrangement(opener?: HTMLElement): void {
    this.arrangementSequence++;
    this.arrangementPending = undefined;
    this.arrangementRetry = undefined;
    this.arrangementHost?.clear();
    opener?.focus({ preventScroll: true });
  }

  arrange(action: ArrangementAction, event: Event, node?: Node): Promise<void> {
    return this.openArrangement(action, event.currentTarget as HTMLElement, node);
  }

  private async openArrangement(
    action: ArrangementAction,
    opener: HTMLElement,
    node?: Node,
    name?: string
  ): Promise<void> {
    const request = ++this.arrangementSequence;
    this.arrangementPending = opener;
    this.arrangementRetry = undefined;
    const reopen = () => void this.openArrangement(action, opener, node, name);
    const current = () =>
      request === this.arrangementSequence && !this.workbenchDisabled && this.draft
        ? { draft: this.draft, nodes: this.allNodes, generation: this.version }
        : undefined;
    if (!this.arrangementModule) this.announce('Loading arrangement tools…');
    try {
      const { FormConfigArrangementDialog } = await (this.arrangementModule ??=
        import('./form-config-arrangement-dialog.component'));
      if (!current()) return;
      this.arrangementPending = undefined;
      if (['remove', 'rename', 'duplicate'].includes(action) && this.checking) await this.checkNow();
      if (!current()) return;
      this.arrangementHost.createComponent(FormConfigArrangementDialog).instance.start({
        action,
        name,
        ruleEditor: this,
        source: node?.definition,
        catalog: this.catalog?.components ?? [],
        sharedFields: this.sharedFields,
        reusableFields: this.catalog?.reusableFields,
        formName: this.formName,
        current,
        label: item => this.arrangementLabel(item),
        translate: text => this.translate(text, ''),
        access: item => this.accessSummary(item),
        linkedVersions: item => this.inspectionVersions(item),
        counterparts: item => this.visibilityVersions(item),
        preflight: async arrangement =>
          (await this.api.validate(this.formName, this.configuration, arrangement)).findings[0],
        commit: edit => {
          if (!current()) return;
          this.cancelArrangement();
          const keepFocus = action === 'duplicate' || action === 'rename';
          this.commitStructure(edit, !keepFocus);
          if (keepFocus) this.focusElement(opener.id);
        },
        close: () => this.cancelArrangement(opener),
      });
    } catch {
      this.arrangementModule = undefined;
      if (!current()) return;
      this.cancelArrangement(opener);
      this.arrangementRetry = reopen;
      this.announce('Arrangement could not load. Retry.');
    }
  }

  commitStructure(edit: StructureEdit, focus = true): void {
    const collapse = this.allNodes.filter(node => this.collapsed.has(node.pointer)).map(node => node.definition);
    const { search, filter } = this;
    const inverse = edit.apply();
    this.edited();
    const quiet = !!edit.undoControl || !!edit.quietSelection;
    this.quietLint = quiet;
    this.structureUndo = {
      kind: edit.kind,
      restore: () => {
        inverse();
        this.edited();
        this.quietLint = quiet;
        this.search = search;
        this.filter = filter;
        this.collapsed = new Set(
          this.allNodes.filter(node => collapse.includes(node.definition)).map(node => node.pointer)
        );
        this.landStructure(edit.undoFocus, !edit.undoControl, edit.undoMessage, true);
        if (edit.undoControl)
          this.focusElement(edit.undoControl, {
            defer: true,
            fallback: this.selected ? 'fc-node-' + this.selected.pointer : undefined,
          });
      },
    };
    this.landStructure(edit.focus, focus, edit.message);
  }

  undoStructure(): void {
    this.structureUndo?.restore();
  }

  private landStructure(definition: Definition | undefined, focus: boolean, message: string, undo = false): void {
    let node = this.allNodes.find(item => item.definition === definition);
    this.structurePreview = definition;
    if (undo) {
      while (node?.parent && !this.visibleNodes.includes(node)) node = node.parent;
    }
    if (node) {
      for (let parent = node.parent; parent; parent = parent.parent)
        this.collapsed.delete(this.outlineRow(parent).pointer);
      if (!this.visibleNodes.includes(this.outlineRow(node))) {
        this.search = '';
        this.filter = 'All';
        message += ' Outline filter cleared to show the field.';
      }
      this.select(node);
    } else this.selectedPointer = '';
    if (focus) this.focusElement(node ? 'fc-node-' + this.outlineRow(node).pointer : 'fc-add-root', { defer: true });
    this.announce(message);
  }

  private isContainer(definition: Definition): boolean {
    return [
      'TabComponent',
      'AccordionComponent',
      'GroupComponent',
      'TabContentComponent',
      'AccordionPanelComponent',
      'QuestionTreeComponent',
      'ReusableComponent',
    ].includes(definition.component.class);
  }

  componentsForSlot(slot: ComponentSlot): ComponentCatalogItem[] {
    return this.catalog?.components.filter(item => item.allowedInSlots.includes(slot)) ?? [];
  }

  componentCategories(slot: ComponentSlot): [string, ComponentCatalogItem[]][] {
    const categories = new Map<string, ComponentCatalogItem[]>();
    for (const item of this.componentsForSlot(slot)) {
      const category = categories.get(item.category);
      if (category) category.push(item);
      else categories.set(item.category, [item]);
    }
    return [...categories].map(([category, items]) => [
      category,
      items.sort((a, b) => a.displayName.localeCompare(b.displayName)),
    ]);
  }

  componentSlot(node: Node): ComponentSlot {
    if (!node.parent) return 'root';
    if (!node.siblings) return 'elementTemplate';
    const slot = node.pointer.split('/').at(-2);
    return slot === 'tabs' || slot === 'panels' ? slot : 'componentDefinitions';
  }

  catalogItem(componentClass: string): ComponentCatalogItem | undefined {
    return this.catalog?.components.find(item => item.componentClass === componentClass);
  }

  hasRuleDependants(node: Node): boolean {
    return [...Object.keys(this.rules?.uses ?? {}), ...Object.keys(this.rules?.behaviours?.uses ?? {})].some(pointer =>
      (pointer + '/').startsWith(node.pointer + '/')
    );
  }

  reviewName(node: Node): boolean {
    return (
      this.inspectionVersions(node).length > 0 ||
      node.definition.component.class === 'GroupComponent' ||
      node.parent?.definition.component.class === 'GroupComponent' ||
      this.hasRuleDependants(node) ||
      (Array.isArray(this.draft?.validators) && this.draft.validators.length > 0)
    );
  }

  editName(definition: Definition, value: string): void {
    if (value === definition.name) return;
    const node = this.selected;
    if (node?.definition === definition && this.reviewName(node)) {
      const input = this.document.getElementById('fc-field-name') as HTMLInputElement;
      input.value = definition.name ?? '';
      void this.openArrangement('rename', input, node, value);
      return;
    }
    definition.name = value;
    this.edited();
  }
  fieldLabel(definition: Definition): string {
    const { component, layout } = definition;
    const caption = this.catalogItem(component.class)?.settings?.caption;
    if (
      caption === 'component' ||
      ['SaveButtonComponent', 'CancelButtonComponent', 'DeleteButtonComponent', 'TabNavButtonComponent'].includes(
        component.class
      )
    )
      return component.config?.label ?? '';
    if (caption === 'section')
      return layout?.config?.buttonLabel ?? layout?.config?.label ?? component.config?.label ?? '';
    return layout?.config?.label ?? component.config?.label ?? layout?.config?.buttonLabel ?? '';
  }

  editLabel(definition: Definition, value: string): void {
    const component = this.catalogItem(definition.component.class);
    const config = (definition.component.config ??= {});
    if (value) config.label = value;
    else delete config.label;
    const ownCaption =
      component?.settings?.caption === 'component' ||
      ['SaveButtonComponent', 'CancelButtonComponent', 'DeleteButtonComponent', 'TabNavButtonComponent'].includes(
        definition.component.class
      );
    if (!ownCaption && (value || definition.layout?.config)) {
      const layoutConfig = ((definition.layout ??= { class: component?.layoutClass ?? 'DefaultLayout' }).config ??= {});
      if (value) layoutConfig.label = value;
      else delete layoutConfig.label;
      if (
        layoutConfig.buttonLabel !== undefined ||
        ['TabContentComponent', 'AccordionPanelComponent'].includes(definition.component.class)
      ) {
        if (value) layoutConfig.buttonLabel = value;
        else delete layoutConfig.buttonLabel;
      }
    }
    this.edited();
  }

  labelsDiffer(definition: Definition): boolean {
    const labels = [
      definition.component.config?.label,
      definition.layout?.config?.label,
      definition.layout?.config?.buttonLabel,
    ];
    return new Set(labels.filter(label => label !== undefined)).size > 1;
  }

  syncLabels(definition: Definition): void {
    this.editLabel(definition, this.fieldLabel(definition));
    this.focusElement('fc-field-label');
  }

  missingLabelKey(definition: Definition): string | undefined {
    const key = arrangementLabelToken(definition);
    return /^@[\w.:-]+$/.test(key) && translation(key, this.translations, this.i18n) === undefined ? key : undefined;
  }

  editComponent(definition: Definition, value: string): void {
    const node = this.allNodes.find(item => item.definition === definition);
    const target = this.catalogItem(value);
    if (!node || !target?.allowedInSlots.includes(this.componentSlot(node))) return;
    if (definition.component.class === value) {
      this.pendingChange = undefined;
      return;
    }

    const lost: string[] = [];
    const config = {
      ...structuredClone(target.defaultConfig),
      ...keepSettings(definition.component.config ?? {}, target.configKeys, lost),
    };
    const model = this.migrateModel(
      definition.model,
      definition.model && target.allowedModels.includes(definition.model.class)
        ? definition.model.class
        : target.modelClass,
      lost
    );
    if (definition.component.class === 'ReusableComponent' && definition.overrides?.reusableFormName)
      lost.push('Reusable definition');
    if (this.jsonErrors.get(definition)?.questions && !target.configKeys.includes('questions')) lost.push('Questions');
    this.pendingChange = { definition, component: { class: value, config }, model, lost: [...new Set(lost)] };
    this.announce(
      `${target.displayName} selected. Use Change component to apply.${lost.length ? ' Review the settings that will be removed.' : ''}`
    );
  }

  private migrateModel(current: Definition['model'], target: string | undefined, lost: string[]): Definition['model'] {
    if (target && current?.class === target) return current;
    const config =
      current?.config &&
      keepSettings(current.config, target ? (this.catalog?.modelConfigKeys[target] ?? []) : [], lost);
    if (!target) return undefined;
    return { class: target, ...(config && Object.keys(config).length ? { config } : {}) };
  }

  cancelChange(): void {
    const pending = this.pendingChange;
    if (!pending) return;
    this.pendingChange = undefined;
    this.focusElement(pending.component ? 'fc-field-component' : 'fc-field-model');
    this.announce(pending.component ? 'Component change cancelled.' : 'Model change cancelled.');
  }

  confirmChange(): void {
    const pending = this.pendingChange;
    if (!pending) return;
    const { definition, component, model } = pending;
    this.fieldSettingErrors.delete(definition);
    if (component) {
      if (definition.component.class === 'ReusableComponent' && definition.overrides)
        delete definition.overrides.reusableFormName;
      definition.component = component;
      if (component.class !== 'QuestionTreeComponent') this.setJsonError(definition, 'questions', '');
    }
    if (model) definition.model = model;
    else delete definition.model;
    this.edited();
    this.focusElement(component ? 'fc-field-component' : 'fc-field-model', {
      fallback: 'fc-field-component',
      location: true,
    });
  }

  editModel(definition: Definition, value: string): void {
    const allowed = this.catalogItem(definition.component.class)?.allowedModels;
    if (!allowed || (value ? !allowed.includes(value) : allowed.length > 0)) return;
    const lost: string[] = [];
    const model = this.migrateModel(definition.model, value || undefined, lost);
    this.pendingChange = { definition, model, lost };
    if (!lost.length) {
      this.confirmChange();
      return;
    }
    this.announce('Model change pending. Review the settings that will be removed.');
    this.focusElement('fc-confirm-model', { location: true });
  }
  visibilityMode(definition: Definition, version?: Node): VisibilityMode | '' {
    const lineage = version ? this.lineage(version) : [];
    const modes = this.effectiveModes(definition.constraints).filter(mode =>
      lineage.every(node => this.effectiveModes(node.definition.constraints).includes(mode))
    );
    return modes.length === 2 ? 'all' : (modes[0] ?? '');
  }

  editModes(definition: Definition, mode: VisibilityMode): void {
    const displays = this.visibilityBindings.get(definition);
    if (splitFormVisibility(displays?.map(display => display.mode) ?? [])) return;
    if (displays) {
      const constraints = (definition.constraints ??= {});
      delete constraints.allowModes;
      if (mode === 'all') {
        delete constraints.denyModes;
      } else {
        constraints.denyModes = [mode === 'edit' ? 'view' : 'edit'];
      }
    } else {
      const constraints = (definition.constraints ??= {});
      if (mode === 'all') {
        if (!constraints.allowModes && !constraints.denyModes) return;
        delete constraints.allowModes;
      } else {
        constraints.allowModes = [mode];
      }
      delete constraints.denyModes;
    }
    this.edited();
  }
  editRoles(definition: Definition, property: 'allowRoles' | 'denyRoles', list: string[]): void {
    const constraints = (definition.constraints ??= {});
    const auth = (constraints.authorization ??= {});
    if (list.length) auth[property] = list;
    else delete auth[property];
    this.edited();
  }

  roleConflicts(definition: Definition): string[] {
    const auth = definition.constraints?.authorization;
    return (auth?.allowRoles ?? []).filter(role => auth?.denyRoles?.includes(role));
  }

  lineage(node: Node): Node[] {
    const path = [node];
    for (let parent = node.parent; parent; parent = parent.parent) path.push(parent);
    return path;
  }

  private nodeBinding(node: Node) {
    return formVisibilityBinding(
      node.definition,
      this.lineage(node)
        .slice(1)
        .reverse()
        .map(item => item.definition)
    );
  }

  visibilityDisplay(node: Node): VisibilityDisplay | undefined {
    return this.visibilityBindings.get(node.definition)?.find(display => display.node.definition === node.definition);
  }

  visibilityCounterparts(node: Node): VisibilityDisplay[] {
    return this.visibilityBindings.get(node.definition)?.filter(item => item.node.definition !== node.definition) ?? [];
  }

  visibilitySplit(node: Node): boolean {
    return splitFormVisibility(this.visibilityBindings.get(node.definition)?.map(item => item.mode) ?? []);
  }

  private visibilityVersions(node: Node): VisibilityDisplay[] {
    return this.modeBadge(node) ? this.visibilityCounterparts(node).filter(item => item.mode !== 'all') : [];
  }

  private sharedReference(node?: Node): Node | undefined {
    return node && this.lineage(node).find(part => part.definition.component.class === 'ReusableComponent');
  }

  private duplicateLocation(node: Node): string {
    const row = this.sharedReference(node) ?? node;
    const position = this.lineage(row)
      .reverse()
      .map(part => part.index + 1)
      .join('.');
    const mode = this.visibilityMode(row.definition);
    return (
      this.visibilityLocation(row) +
      ' (position ' +
      position +
      ', ' +
      (mode === 'edit' ? 'Edit only' : mode === 'view' ? 'View only' : 'Edit and View') +
      ')'
    );
  }

  visibilityLocation(node?: Node): string {
    return node
      ? this.lineage(node)
          .reverse()
          .filter(
            part =>
              part === node ||
              !isSectionWrapper(part.definition.component.class) ||
              !!arrangementLabelToken(part.definition).trim()
          )
          .map(part => this.arrangementLabel(part))
          .join(' / ')
      : 'Form root';
  }

  visibilityVersionLabel(node: Node, mode: string): string {
    const { component, model } = node.definition;
    const label = this.arrangementLabel(node);
    return mode === 'view' && component.class === 'ContentComponent' && !model && !label.endsWith(' (View)')
      ? label + ' (view display)'
      : label;
  }

  selectVisibilityCounterpart(node: Node): void {
    this.viewFallbackNotice = '';
    this.selectInspectorNode(node);
    this.focusElement('fc-field-modes', { location: true });
  }

  projectedAccessSummary(source: Node, target: Node): string {
    return this.accessSummary(target, this.projectedVisibility(source, target));
  }

  projectedVisibility(source: Node, target: Node): NonNullable<Definition['constraints']> {
    const split = !this.visibilityBindings.has(source.definition) || this.visibilitySplit(source);
    const { allowRoles, denyRoles, denyModes } = formVisibilityRules(source.definition, split);
    const constraints = { ...target.definition.constraints };
    if (!split) {
      delete constraints.allowModes;
      if (denyModes.length) constraints.denyModes = denyModes;
      else delete constraints.denyModes;
    }
    const authorization = { ...constraints.authorization };
    for (const [key, roles] of Object.entries({ allowRoles, denyRoles }) as [keyof typeof authorization, string[]][]) {
      if (roles.length) authorization[key] = roles;
      else delete authorization[key];
    }
    if (Object.keys(authorization).length) constraints.authorization = authorization;
    else delete constraints.authorization;
    return constraints;
  }

  syncVisibility(node: Node, counterparts: ReadonlyArray<VisibilityDisplay>, selected = node): void {
    const rules = this.visibilityDisplay(node)?.rules;
    const previous = counterparts
      .filter(other => other.rules !== rules)
      .map(({ node: entry }) => ({
        definition: entry.definition,
        constraints: entry.definition.constraints,
        projected: this.projectedVisibility(node, entry),
      }));
    if (!previous.length) return;
    for (const { definition, projected } of previous) definition.constraints = projected;
    this.edited();
    this.structureUndo = {
      kind: 'visibility',
      definition: selected.definition,
      restore: () => {
        for (const { definition, constraints } of previous) {
          if (constraints) definition.constraints = constraints;
          else delete definition.constraints;
        }
        this.edited();
        this.focusElement('fc-apply-visibility', { fallback: 'fc-field-modes', location: true });
        this.announce('Restored the previous visibility rules.');
      },
    };
    this.focusElement('fc-undo-visibility', { location: true });
    this.announce(`Applied the visibility rules to all ${counterparts.length + 1} displays. Undo is available.`);
  }

  staticHidden(node: Node): boolean {
    const { component, layout } = node.definition;
    return (
      component.config?.['visible'] === false ||
      layout?.config?.visible === false ||
      component.config?.['type'] === 'hidden'
    );
  }

  effectiveModes(constraints: Definition['constraints']): Array<'edit' | 'view'> {
    const { allowModes, denyModes } = constraints ?? {};
    return (['edit', 'view'] as const).filter(
      mode => (!allowModes?.length || allowModes.includes(mode)) && !denyModes?.includes(mode)
    );
  }

  accessSummary(
    node: Node,
    ownConstraints = node.definition.constraints,
    visibility?: { component: boolean; layout: boolean; conditional: boolean }
  ): string {
    const path = this.lineage(node);
    const rules = (current: Node) => (current === node ? ownConstraints : current.definition.constraints);
    const modesFor = (current: Node) => this.effectiveModes(rules(current));
    const startsHidden = (current: Node) => {
      if (current !== node || !visibility) return this.staticHidden(current);
      const { component, layout } = current.definition;
      return (
        component.config?.['type'] === 'hidden' ||
        (!visibility.component && component.config?.['visible'] === false) ||
        (!visibility.layout && layout?.config?.visible === false)
      );
    };
    const hidden = path.find(current => startsHidden(current) || modesFor(current).length === 0);
    if (hidden)
      return hidden === node
        ? startsHidden(hidden)
          ? 'Hidden by this field’s visibility settings.'
          : 'This field will never show in this version’s mode.'
        : `Hidden because the parent section “${this.arrangementLabel(hidden)}” is hidden.`;

    const ownModes = modesFor(node);
    const modeBlock = path.slice(1).find(parent => !modesFor(parent).some(mode => ownModes.includes(mode)));
    if (modeBlock)
      return `Hidden because the parent section “${this.arrangementLabel(modeBlock)}” is only shown in ${modesFor(modeBlock)[0]} mode.`;
    const modes = ownModes.filter(mode => path.every(current => modesFor(current).includes(mode)));
    if (!modes.length) return 'Hidden because the parent sections are shown in different modes.';

    const denied = new Set(path.flatMap(current => rules(current)?.authorization?.denyRoles ?? []));
    const requirements = path.flatMap(current => {
      const allowed = rules(current)?.authorization?.allowRoles;
      return allowed?.length ? [{ current, roles: [...new Set(allowed.filter(role => !denied.has(role)))] }] : [];
    });
    const impossible = requirements.find(item => !item.roles.length);
    if (impossible)
      return impossible.current === node
        ? 'Hidden from everyone because all allowed roles are denied.'
        : `Hidden from everyone because all roles required by “${this.arrangementLabel(impossible.current)}” are denied.`;
    const required = requirements.filter(
      ({ roles }, index) =>
        !requirements.some(
          (other, otherIndex) =>
            (other.roles.length < roles.length || (other.roles.length === roles.length && otherIndex < index)) &&
            other.roles.every(role => roles.includes(role))
        )
    );

    const and = new Intl.ListFormat('en', { type: 'conjunction' });
    const or = new Intl.ListFormat('en', { type: 'disjunction' });
    const when =
      (modes.length === 2 ? 'in edit and view modes' : `in ${modes[0]} mode`) +
      (visibility?.conditional ? ' when shown' : '');
    if (!required.length && denied.size) {
      return `Hidden from anyone with ${or.format(denied)}. Visible to everyone else ${when}.`;
    }
    const parts = required.map(({ roles, current }) =>
      roles.length === 1
        ? roles[0]
        : `at least one of ${or.format(roles)}${required.length > 1 ? ` (required by ${this.arrangementLabel(current)})` : ''}`
    );
    const both = parts.length === 2 && required.every(item => item.roles.length === 1) ? 'both ' : '';
    const visible = parts.length
      ? `Visible only to people who have ${both}${and.format(parts)}, ${when}.`
      : `Visible to everyone ${modes.length === 1 ? 'only ' : ''}${when}.`;
    return visible + (denied.size ? ` Hidden from anyone with ${or.format(denied)}.` : '');
  }

  private jsonDiagnostic(
    text: string,
    error: SyntaxError,
    resolved: (result: SourceDiagnostic) => void
  ): SourceDiagnostic {
    const initial = sourceDiagnostic(text, error);
    if (initial.offset === undefined && !jsonScanner) {
      void import('jsonc-parser')
        .then(({ visit }) => {
          jsonScanner = visit;
          const result = sourceDiagnostic(text, error);
          if (result.offset !== undefined) resolved(result);
          this.cdr.markForCheck();
        })
        .catch(() => {
          /* The browser's diagnostic remains available. */
        });
    }
    return initial;
  }

  inspectorJson(definition: Definition, kind: InspectorJson, value: string): void {
    this.rememberText(definition, kind, value);
    try {
      const parsed: unknown = JSON.parse(value);
      if (!Array.isArray(parsed) || !parsed.every(isObject)) throw new Error();
      if (kind === 'expressions') definition.expressions = parsed;
      else (definition.component.config ??= {}).questions = parsed;
      this.setJsonError(definition, kind, '');
      this.edited();
    } catch (error) {
      const message =
        error instanceof SyntaxError
          ? this.jsonDiagnostic(value, error, result => {
              if (this.textDrafts.get(definition)?.get(kind) === value)
                this.setJsonError(definition, kind, result.message);
            }).message
          : 'Enter a JSON array of objects.';
      this.setJsonError(definition, kind, message);
    }
  }

  private setJsonError(definition: Definition, kind: InspectorJson, message: string): void {
    const errors = this.jsonErrors.get(definition) ?? {};
    if (message) errors[kind] = message;
    else delete errors[kind];
    if (Object.keys(errors).length) this.jsonErrors.set(definition, errors);
    else this.jsonErrors.delete(definition);
  }

  private clearTextDrafts(): void {
    this.textDrafts = new WeakMap();
    this.jsonErrors.clear();
    this.fieldSettingErrors.clear();
  }

  private rememberText(owner: object, key: string, value: string): void {
    const fields = this.textDrafts.get(owner) ?? new Map<string, string>();
    fields.set(key, value);
    this.textDrafts.set(owner, fields);
  }

  textValue(owner: object, key: string, fallback: string): string {
    return this.textDrafts.get(owner)?.get(key) ?? fallback;
  }

  operationText(operation: Operation, property: 'label' | 'description', value: string): void {
    if (value.trim()) operation[property] = value;
    else delete operation[property];
    this.edited();
  }

  setOperationChoices(operation: Operation, property: 'roles' | 'allowedTargetSteps', items?: string[]): void {
    if (items === undefined) delete operation[property];
    else operation[property] = items;
    this.edited();
  }

  clearOperationRestriction(operation: Operation, property: 'roles' | 'allowedTargetSteps', controlId: string): void {
    this.setOperationChoices(operation, property);
    this.focusElement(controlId);
  }

  operationRestrictionSummary(operation: Operation, property: 'roles' | 'allowedTargetSteps'): string {
    const restriction = operation[property];
    if (restriction === undefined)
      return property === 'roles'
        ? 'Any role can use this operation.'
        : 'Any workflow stage is allowed by this operation.';
    if (!Array.isArray(restriction)) return '';
    if (!restriction.length)
      return property === 'roles'
        ? 'No roles allowed. Add a role or clear the role restriction.'
        : 'No stage transitions allowed. This rule applies only to stage changes. Add a target stage or clear the stage restriction.';
    return property === 'roles'
      ? 'A user needs at least one of these roles to use this operation.'
      : 'This operation allows transitions only to these stages. This restriction only applies when a save requests a stage change.';
  }

  listValues(value: unknown): readonly string[] {
    return Array.isArray(value) ? value.filter(item => typeof item === 'string') : this.emptyList;
  }

  blockingMode(operation: Operation): BlockingMode | '' {
    if (this.pendingBlocking.has(operation)) return 'selected';
    if (operation === this.newOperation && operation.enabledValidationGroups === undefined) return '';
    const groups = this.listValues(operation.enabledValidationGroups);
    if (!groups.length) return 'all';
    return groups.every(group => group === 'none') ? 'none' : 'selected';
  }

  blockingSelection(operation: Operation): readonly string[] {
    return this.pendingBlocking.has(operation) ? this.emptyList : this.listValues(operation.enabledValidationGroups);
  }

  blockingSelectionPending(operation: Operation): boolean {
    return this.pendingBlocking.has(operation);
  }

  setBlockingMode(operation: Operation, mode: BlockingMode): void {
    if (mode === 'selected') {
      this.pendingBlocking.add(operation);
      if (operation === this.newOperation) delete operation.enabledValidationGroups;
      else this.clearTest();
    } else {
      this.pendingBlocking.delete(operation);
      operation.enabledValidationGroups = mode === 'all' ? [] : ['none'];
      if (operation !== this.newOperation) this.edited();
    }
    if (operation === this.newOperation) this.operationError = '';
  }

  setBlockingGroup(operation: Operation, group: string, checked: boolean): void {
    const groups = this.toggleGroup(this.blockingSelection(operation), group, checked);
    if (!groups.some(item => item !== 'none')) {
      this.setBlockingMode(operation, 'selected');
      this.announce('Choose at least one blocking group, or select All blocking validators or None.');
      return;
    }
    this.pendingBlocking.delete(operation);
    operation.enabledValidationGroups = groups;
    if (operation === this.newOperation) this.operationError = '';
    else this.edited();
  }

  groupDescription(value: unknown): string {
    return typeof value === 'string' ? value : '';
  }

  initialMembership(value: unknown): string {
    return value === undefined ? 'none' : value === 'all' || value === 'none' ? value : '';
  }

  get suggestedOperationKey(): string {
    const words =
      this.operationName
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .match(/[A-Za-z0-9]+/g) ?? [];
    const [first = 'operation', ...rest] = words;
    const generated =
      first[0].toLowerCase() + first.slice(1) + rest.map(word => word[0].toUpperCase() + word.slice(1)).join('');
    const base =
      /^[a-z]/.test(generated) && !['constructor', 'prototype'].includes(generated)
        ? generated.slice(0, 64)
        : ('operation' + generated).slice(0, 64);
    let key = base;
    let suffix = 2;
    while (Object.hasOwn(this.draft?.validationOperations ?? {}, key)) {
      const number = String(suffix++);
      key = base.slice(0, 64 - number.length - 1) + '-' + number;
    }
    return key;
  }

  operationDisplayName(key: string, policy = this.draft?.validationOperations?.[key]): string {
    const label = policy?.label ? this.translate(policy.label, key) : key;
    return label === key ? key : `${label} (${key})`;
  }

  operationButtons(name: string): string[] {
    return [
      ...new Set(
        this.allNodes
          .filter(
            ({ definition }) =>
              definition.component.class === 'SaveButtonComponent' && definition.component.config?.operation === name
          )
          .map(node => this.translate(this.fieldLabel(node.definition)) || this.arrangementLabel(node))
      ),
    ];
  }

  operationUsage(name: string): string {
    const buttons = this.operationButtons(name);
    return buttons.length
      ? 'Used by: ' +
          new Intl.ListFormat('en').format(buttons.map(button => '“' + button + '”')) +
          (buttons.length === 1 ? ' button' : ' buttons')
      : '';
  }

  operationCaption(name: string, policy = this.draft?.validationOperations?.[name]): string {
    const usage = this.operationUsage(name);
    const label = policy?.label && this.translate(policy.label, '');
    return [label || (!usage ? name : ''), usage].filter(Boolean).join(' · ');
  }

  validatorGroupCaption(group: string): string {
    const description = this.draft?.validationGroups?.[group]?.description;
    if (typeof description === 'string' && description.trim()) return this.translate(description);
    const operations = this.operations.filter(([, operation]) =>
      this.listValues(operation.enabledValidationGroups).includes(group)
    );
    const buttons = [...new Set(operations.flatMap(([name]) => this.operationButtons(name)))];
    return buttons.length === 1 ? buttons[0] : settingName(group);
  }

  addOperation(): void {
    const label = this.operationName.trim();
    const name = this.operationKey.trim() || this.suggestedOperationKey;
    if (!this.draft) return;
    this.operationErrorOnMode = false;
    this.operationError = !label
      ? 'Enter an operation name.'
      : this.newNameError(name, Object.hasOwn(this.draft.validationOperations ?? {}, name));
    if (this.operationError) {
      if (label) this.focusElement('fc-operation-key', { location: true });
      else this.focusElement('fc-operation-name');
      return;
    }
    if (this.newOperation.enabledValidationGroups === undefined || this.pendingBlocking.has(this.newOperation)) {
      this.operationErrorOnMode = true;
      this.operationError =
        this.blockingMode(this.newOperation) === 'selected'
          ? 'Choose at least one blocking group.'
          : 'Choose a blocking mode.';
      this.focusElement('fc-new-blocking');
      return;
    }
    (this.draft.validationOperations ??= {})[name] = { ...this.newOperation, label };
    this.newOperation = {};
    this.operationName = this.operationKey = '';
    this.edited();
    this.announce(`Added operation ${label}.`);
    this.focusElement(this.policyControlId('/validationOperations/' + pointerKey(name)), { location: true });
  }

  removeOperation(name: string): void {
    const operations = this.draft?.validationOperations;
    if (!operations || !Object.hasOwn(operations, name)) return;
    const usage = this.allNodes.find(
      node =>
        node.definition.component.class === 'SaveButtonComponent' &&
        node.definition.component.config?.operation === name
    );
    if (usage) {
      const reference = usage.pointer + '/component/config/operation';
      this.operationDeleteError = {
        operation: name,
        reference,
        message: `Remove references to “${this.operationDisplayName(name)}” before deleting it. It is used by ${this.arrangementLabel(usage)}.`,
      };
      this.focusElement(this.policyControlId('/validationOperations/' + pointerKey(name)) + '-delete-error', {
        location: true,
      });
      return;
    }
    if (!window.confirm(`Delete validation operation “${this.operationDisplayName(name)}” from this draft?`)) return;
    const label = this.operationDisplayName(name);
    delete operations[name];
    if (this.operation === name) this.operation = '';
    this.edited();
    this.focusElement('fc-operation-name');
    this.announce(`Removed operation ${label}.`);
  }

  showReference(pointer: string): void {
    this.jump({ severity: 'warning', code: '', pointer, message: '' });
  }

  private clearDeleteErrors(): void {
    this.groupDeleteError = undefined;
    this.operationDeleteError = undefined;
  }

  private groupReferenceLocation(reference: string): string {
    const node = this.findNode(reference);
    const location = this.lintLocation(reference);
    const validatorIndex = /\/model\/config\/validators\/(\d+)\/groups$/.exec(reference)?.[1];
    const validator =
      node && validatorIndex !== undefined ? this.validators(node.definition)[Number(validatorIndex)] : undefined;
    if (!validator) return location;
    const name = this.catalog?.validators.find(item => item.class === validator.class)?.label ?? validator.class;
    return `${location} (${name} validator)`;
  }

  openGroupDialog(dialog: HTMLDialogElement): void {
    this.groupName = '';
    this.groupDescriptionDraft = '';
    this.groupInitialMembership = '';
    this.groupError = '';
    dialog.showModal();
  }

  keepGroupDialogFocus(event: KeyboardEvent, dialog: HTMLDialogElement): void {
    if (event.key !== 'Tab') return;
    const controls = Array.from(
      dialog.querySelectorAll<HTMLElement>('input:enabled, select:enabled, textarea:enabled, button:enabled')
    );
    const first = controls[0];
    const last = controls.at(-1);
    const current = this.document.activeElement;
    if (event.shiftKey ? current !== first : current !== last) return;
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }

  addGroup(dialog?: HTMLDialogElement): void {
    const name = this.groupName.trim();
    if (!this.draft) return;
    this.groupErrorOnMembership = false;
    this.groupError = this.newNameError(name, this.groups.includes(name));
    if (this.groupError) {
      this.focusElement('fc-group-name');
      return;
    }
    if (dialog && !this.groupInitialMembership) {
      this.groupErrorOnMembership = true;
      this.groupError = 'Choose which validators belong to this group initially.';
      this.focusElement('fc-group-initial');
      return;
    }
    (this.draft.validationGroups ??= {})[name] = {
      description: this.groupDescriptionDraft.trim(),
      initialMembership: this.groupInitialMembership || 'none',
    };
    dialog?.close();
    this.groupName = '';
    this.edited();
    this.announce(`Added validation group ${name}.`);
  }

  private newNameError(name: string, exists: boolean): string {
    if (!name) return 'Enter a name.';
    if (exists) return 'This name is already in use.';
    if (['constructor', 'prototype'].includes(name)) return 'This name is reserved.';
    if (!/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(name)) {
      return 'Start with a letter. Use up to 64 letters, numbers, periods, underscores, or hyphens.';
    }
    return '';
  }

  builtInGroup(name: string): boolean {
    return name === 'all' || name === 'none';
  }

  removeGroup(name: string): void {
    const draft = this.draft;
    if (!draft?.validationGroups || this.builtInGroup(name) || !Object.hasOwn(draft.validationGroups, name)) return;
    const reference = validationGroupReference(draft, name);
    if (reference) {
      this.groupDeleteError = {
        group: name,
        reference,
        message: `Remove references to “${name}” before deleting it. It is used in ${this.groupReferenceLocation(reference)}.`,
      };
      this.focusElement(this.policyControlId('/validationGroups/' + pointerKey(name)) + '-delete-error', {
        location: true,
      });
      return;
    }
    if (!window.confirm(`Delete validation group “${name}” from this draft?`)) return;
    delete draft.validationGroups[name];
    this.edited();
    this.focusElement('fc-new-group');
    this.announce(`Deleted validation group ${name}.`);
  }

  editGroup(name: string, property: 'description' | 'initialMembership', value: string): void {
    if (this.builtInGroup(name)) return;
    const group = this.draft?.validationGroups?.[name];
    if (!group) return;
    if (property === 'description') group.description = value;
    else group.initialMembership = value === 'all' ? 'all' : 'none';
    this.edited();
  }

  get advisorySummaries(): Node[] {
    return this.allNodes.filter(node => node.definition.component.class === 'SuggestedValidationSummaryComponent');
  }

  get advisory(): string[] {
    return [
      ...new Set(
        this.advisorySummaries.flatMap(node => node.definition.component.config?.enabledValidationGroups ?? [])
      ),
    ];
  }

  editSaveButton(definition: Definition, key: 'targetStep' | 'operation', value: string): void {
    const config = (definition.component.config ??= {});
    if (value.trim()) config[key] = value.trim();
    else delete config[key];
    this.edited();
  }

  saveOperation(definition: Definition): Operation | undefined {
    const name = definition.component.config?.operation;
    const operations = this.draft?.validationOperations;
    return name && operations && Object.hasOwn(operations, name) ? operations[name] : undefined;
  }

  openOperation(name: string): void {
    this.showTab('validation');
    this.focusElement(this.policyControlId('/validationOperations/' + pointerKey(name)), { location: true });
  }

  saveTargetAllowed(definition: Definition, target: string): boolean {
    const allowed = this.saveOperation(definition)?.allowedTargetSteps;
    return !Array.isArray(allowed) || allowed.includes(target);
  }

  saveTargetConflict(definition: Definition): boolean {
    const target = definition.component.config?.targetStep;
    return !!target && !this.saveTargetAllowed(definition, target);
  }

  saveTargetConflictMessage(definition: Definition): string {
    if (!this.saveTargetConflict(definition)) return '';
    const { operation, targetStep } = definition.component.config!;
    return this.targetConflictMessage(operation!, targetStep!);
  }

  targetConflictMessage(operation: string, targetStep: string): string {
    const allowed = this.listValues(this.draft?.validationOperations?.[operation]?.allowedTargetSteps);
    const eligible = this.targetChoices.filter(stage => allowed.includes(stage.name));
    const recovery = eligible.length
      ? `Allowed stages: ${eligible.map(stage => stage.label).join(', ')}. Choose No stage change, an allowed stage, or edit the operation’s settings.`
      : 'This operation allows no stage changes. Choose No stage change or edit the operation’s settings.';
    return `“${this.operationDisplayName(operation)}” does not allow a move to “${this.targetStageLabel(targetStep)}”. ${recovery}`;
  }

  readonly stageTargetMatches = (stage: { name: string }): boolean => stage.name === this.targetStep;

  targetStageLabel(key: string): string {
    return (
      this.targetChoices.find(stage => stage.name === key)?.label ??
      this.translate(this.targets.find(stage => stage.name === key)?.label ?? key, key)
    );
  }

  saveRoleConflictMessage(definition: Definition): string {
    const roles = this.saveOperation(definition)?.roles;
    if (!Array.isArray(roles) || roles.length) return '';
    const label = this.operationDisplayName(definition.component.config!.operation!);
    return `Nobody can save with this button because “${label}” allows no roles. Add a role or clear the role restriction in the operation’s settings.`;
  }

  get formStartingGroups(): readonly string[] {
    // FormConfig supplies the built-in "all" group when the property is omitted.
    return this.draft?.enabledValidationGroups ?? ['all'];
  }

  groupLabel(group: string): string {
    return group === 'all' ? 'Everything' : group === 'none' ? 'No validators' : group;
  }

  groupSelectionLabel(groups: readonly string[]): string {
    return groups.length ? groups.map(group => this.groupLabel(group)).join(', ') : 'All validators';
  }

  saveGroupConflict(definition: Definition): boolean {
    if (this.pendingBrowserGroups.has(definition)) return false;
    const operation = this.saveOperation(definition);
    if (operation && this.pendingBlocking.has(operation)) return false;
    if (definition.component.config?.operation && !operation) return false;
    if (operation && !Array.isArray(operation.enabledValidationGroups)) return false;
    const serverGroups = new Set(this.listValues(operation?.enabledValidationGroups));
    const browserGroups = new Set(definition.component.config?.enabledValidationGroups ?? this.formStartingGroups);
    // A mixed list containing the empty group has the same effect without it.
    if (serverGroups.size > 1) serverGroups.delete('none');
    if (browserGroups.size > 1) browserGroups.delete('none');
    return browserGroups.size !== serverGroups.size || [...browserGroups].some(group => !serverGroups.has(group));
  }

  saveGroupConflictMessage(definition: Definition): string {
    if (!this.saveGroupConflict(definition)) return '';
    const browser =
      definition.component.config?.enabledValidationGroups === undefined
        ? 'The starting form groups differ'
        : 'The browser policy differs';
    const operation = this.saveOperation(definition);
    const groups = this.listValues(operation?.enabledValidationGroups);
    const server = operation
      ? `“${this.operationDisplayName(definition.component.config!.operation!)}” (blocking: ${this.groupSelectionLabel(groups)})`
      : 'the server’s default policy of running all blocking validators';
    return `${browser} from ${server}. The browser and server may require different fields.`;
  }

  browserGroupMode(definition: Definition): BrowserGroupMode {
    if (this.pendingBrowserGroups.has(definition)) return 'selected';
    const groups = definition.component.config?.enabledValidationGroups;
    if (!groups) return 'form';
    if (!groups.length) return 'all';
    return groups.every(group => group === 'none') ? 'none' : 'selected';
  }

  browserSelectedGroups(definition: Definition): readonly string[] {
    if (this.pendingBrowserGroups.has(definition)) return this.emptyList;
    return definition.component.config?.enabledValidationGroups ?? this.emptyList;
  }

  setBrowserGroupMode(definition: Definition, mode: BrowserGroupMode): void {
    if (mode === 'selected') {
      this.pendingBrowserGroups.add(definition);
      return;
    }
    this.pendingBrowserGroups.delete(definition);
    const config = (definition.component.config ??= {});
    if (mode === 'form') delete config.enabledValidationGroups;
    else config.enabledValidationGroups = mode === 'all' ? [] : ['none'];
    this.edited();
  }

  setBrowserGroup(definition: Definition, group: string, checked: boolean): void {
    const groups = this.toggleGroup(this.browserSelectedGroups(definition), group, checked);
    if (!groups.some(item => item !== 'none')) {
      this.setBrowserGroupMode(definition, 'selected');
      this.announce('Choose a browser validation group or a different browser policy.');
      return;
    }
    this.pendingBrowserGroups.delete(definition);
    (definition.component.config ??= {}).enabledValidationGroups = groups;
    this.edited();
  }

  browserGroupSelectionPending(definition: Definition): boolean {
    return this.pendingBrowserGroups.has(definition);
  }

  testSaveButton(node: Node): void {
    const config = node.definition.component.config;
    this.operation = config?.operation ?? '';
    this.targetStep = config?.targetStep ?? '';
    this.clearTest();
    this.showTab('preview');
    this.focusElement('fc-button-test-context', { location: true });
  }

  includeExisting(available: readonly string[], selected: readonly string[]): string[] {
    return [...new Set([...available, ...selected])];
  }

  readonly isSuggestionGroup = (group: string): boolean => this.advisory.includes(group);

  get advisoryGroups(): string[] {
    return this.membershipGroups.filter(group => !this.startsAll(group));
  }

  setComponentGroup(definition: Definition, group: string, checked: boolean): void {
    const config = (definition.component.config ??= {});
    config.enabledValidationGroups = this.toggleGroup(config.enabledValidationGroups ?? [], group, checked);
    this.edited();
  }

  private toggleGroup(groups: readonly string[], group: string, checked: boolean): string[] {
    const next = groups.filter(item => item !== group);
    if (checked) next.push(group);
    return next;
  }

  validators(definition: Definition) {
    return definition.model?.config?.validators ?? [];
  }

  private editableValidatorInput(definition: { component?: unknown }): boolean {
    const className = isObject(definition.component) ? definition.component['class'] : undefined;
    const component = typeof className === 'string' ? this.catalogItem(className) : undefined;
    return (
      component?.editableInput ??
      (!!component?.allowedModels.length &&
        !['Layout', 'Display', 'Actions'].includes(component.category) &&
        className !== 'PDFListComponent')
    );
  }

  acceptsValidators(node: Node): boolean {
    const { definition } = node;
    const component = this.catalogItem(definition.component.class);
    const container = ['GroupComponent', 'RepeatableComponent'].includes(definition.component.class);
    return (
      !!component?.modelClass &&
      (container || this.editableValidatorInput(definition)) &&
      this.lineage(node).every(item => validatorEditableDefinition(item.definition))
    );
  }

  private mayAddValidator(definition: Definition): boolean {
    const node = this.allNodes.find(item => item.definition === definition);
    return !!node && this.acceptsValidators(node);
  }

  validatorLabel(validator: Validator | string, definition = this.selected?.definition): string {
    const kind = typeof validator === 'string' ? validator : validator.class;
    return (
      listLengthLabel(kind, definition) ??
      this.catalog?.validators.find(item => item.class === kind)?.label ??
      settingName(kind)
    );
  }

  validatorRuleName(validator: Validator, index?: number, definition = this.selected?.definition): string {
    const threshold = ['min', 'max', 'minLength', 'maxLength', 'aggregateMaxLength'].includes(validator.class)
      ? this.validatorSetting(validator, validator.class === 'aggregateMaxLength' ? 'maxLength' : validator.class)
      : undefined;
    const caption = this.validatorLabel(validator, definition);
    return (
      (typeof threshold === 'number' ? caption + ': ' + threshold : caption) +
      (index === undefined ? '' : ' (rule ' + (index + 1) + ')')
    );
  }

  browserStateWarning(node: Node): string | undefined {
    return validatorBrowserStateWarning(this.lineage(node).map(item => item.definition));
  }

  validatorStateWarning(node: Node, validator: Validator): string | undefined {
    if (
      ((validator.class === 'required' || validator.class === 'requiredTrue') &&
        this.validatorSetting(validator, validator.class, true) === false) ||
      this.isSuggestionOnly(validator)
    )
      return;
    if (validator.requiredWhen && !this.checking && !this.checkFailed) {
      const index = this.validators(node.definition).indexOf(validator);
      const pointer = node.pointer + '/model/config/validators/' + index;
      if (
        !this.findings.some(
          finding =>
            finding.pointer === pointer &&
            ['browser-state-validator', 'required-field-can-be-hidden', 'invalid-required-condition'].includes(
              finding.code
            )
        )
      )
        return;
    }
    return this.browserStateWarning(node);
  }

  requiredWarningIds(node: Node): string {
    return this.validators(node.definition)
      .flatMap((rule, index) =>
        this.activeRequired(rule) && this.validatorStateWarning(node, rule) ? ['fc-validator-' + index + '-state'] : []
      )
      .join(' ');
  }

  isSuggestionOnly(rule: Validator): boolean {
    const groups = this.membershipGroups.filter(group => this.validatorMembership(rule, group));
    return groups.length > 0 && groups.every(group => this.isSuggestionGroup(group) && !this.startsAll(group));
  }

  validatorScope(rule: Validator): string {
    if (
      (rule.class === 'required' && !this.activeRequired(rule)) ||
      (rule.class === 'requiredTrue' && this.validatorSetting(rule, 'requiredTrue', true) === false)
    ) {
      return 'This rule is turned off.';
    }
    if (this.isSuggestionOnly(rule)) return 'Reported as a suggestion.';
    return this.validatorMembership(rule, 'all')
      ? 'Checked on default saves.'
      : 'Checked on default saves even with Everything unchecked.';
  }

  validatorSaveActions(rule: Validator): string {
    if (this.isSuggestionOnly(rule) || !this.operations.length) return '';
    const names = this.operations
      .filter(([, policy]) => {
        const groups = this.listValues(policy.enabledValidationGroups);
        return !groups.length || groups.some(group => group !== 'none' && this.validatorMembership(rule, group));
      })
      .map(([name]) => this.operationDisplayName(name));
    return names.length
      ? 'Named save actions that check this rule: ' + new Intl.ListFormat('en').format(names) + '.'
      : 'No named save action checks this rule.';
  }

  makeSuggestionOnly(rule: Validator, id: string): void {
    const draft = this.draft;
    if (!draft) return;
    const previousGroups = rule.groups;
    const validationGroups = draft.validationGroups;
    let removeNewGroup: (() => void) | undefined;
    const blockingGroups = new Set([
      ...this.formStartingGroups,
      ...this.operations.flatMap(([, policy]) => this.listValues(policy.enabledValidationGroups)),
      ...this.allNodes
        .filter(node => node.definition.component.class === 'SaveButtonComponent')
        .flatMap(node => node.definition.component.config?.enabledValidationGroups ?? []),
    ]);
    let group = this.advisoryGroups.find(name => this.isSuggestionGroup(name) && !blockingGroups.has(name));
    if (!group) {
      group = 'suggestions';
      for (let index = 2; this.groups.includes(group); index++) group = 'suggestions-' + index;
      (draft.validationGroups ??= {})[group] = {
        description: 'Suggestions for improving records',
        initialMembership: 'none',
      };
      const addedGroup = group;
      let restoreSummary: () => void;
      const summary = this.advisorySummaries[0];
      if (summary) {
        const config = (summary.definition.component.config ??= {});
        const prior = config.enabledValidationGroups;
        config.enabledValidationGroups = [...(prior ?? []), group];
        restoreSummary = () => {
          if (prior === undefined) delete config.enabledValidationGroups;
          else config.enabledValidationGroups = prior;
        };
      } else {
        let name = 'validationSuggestions';
        for (let index = 2; this.allNodes.some(node => node.definition.name === name); index++)
          name = 'validationSuggestions' + index;
        const added: Definition = {
          name,
          component: { class: 'SuggestedValidationSummaryComponent', config: { enabledValidationGroups: [group] } },
          layout: { class: 'DefaultLayout' },
        };
        draft.componentDefinitions.push(added);
        restoreSummary = () => {
          const index = draft.componentDefinitions.indexOf(added);
          if (index >= 0) draft.componentDefinitions.splice(index, 1);
        };
      }
      removeNewGroup = () => {
        if (!validationGroups) delete draft.validationGroups;
        else delete validationGroups[addedGroup];
        restoreSummary();
      };
    }
    rule.groups = { include: [group], exclude: this.membershipGroups.filter(name => this.startsAll(name)) };
    this.edited();
    this.focusElement(id, { defer: true });
    this.suggestionUndo = {
      rule,
      restore: () => {
        if (previousGroups === undefined) delete rule.groups;
        else rule.groups = previousGroups;
        removeNewGroup?.();
      },
    };
    this.announce('This rule now runs as a suggestion only. Undo is available.');
  }

  undoSuggestionOnly(rule: Validator, id: string): void {
    if (this.suggestionUndo?.rule !== rule) return;
    this.suggestionUndo.restore();
    this.edited();
    this.focusElement(id, { defer: true });
    this.announce('Restored the rule’s previous validation groups.');
  }

  previewAnswerPointer(node: Node): string {
    return (
      '/' +
      this.lineage(node)
        .reverse()
        .map(part => part.definition)
        .filter(part => part.model || part.component.class === 'GroupComponent')
        .map(part => part.overrides?.replaceName ?? part.name)
        .flatMap(name => (name ? [pointerKey(name)] : []))
        .join('/')
    );
  }

  hasPreviewTrigger(node: Node): boolean {
    return this.lineage(node).some(part =>
      part.definition.expressions?.some(
        ({ config }) =>
          isObject(config) &&
          typeof config['condition'] === 'string' &&
          (!config['conditionKind'] || config['conditionKind'] === 'jsonpointer')
      )
    );
  }

  @ViewChild('previewResultsHost', { read: ViewContainerRef }) private previewResultsHost?: ViewContainerRef;
  private previewTools?: typeof import('./form-config-preview-interaction');
  private previewInteraction?: Promise<typeof import('./form-config-preview-interaction')>;

  private loadPreviewInteraction() {
    return (this.previewInteraction ??= import('./form-config-preview-interaction')
      .then(tools => (this.previewTools = tools))
      .catch(error => {
        this.previewInteraction = undefined;
        throw error;
      }));
  }

  async tryPreviewTrigger(question: Node): Promise<void> {
    const generation = this.version;
    const tab = this.tab;
    try {
      const interaction = await this.loadPreviewInteraction();
      if (generation !== this.version || tab !== this.tab || !this.allNodes.includes(question)) return;
      this.selectPreviewMode('edit');
      this.previewTrigger = interaction.triggerPrompt(question, this.allNodes, node => this.arrangementLabel(node));
      this.showTab('preview');
      this.focusElement('fc-tab-preview', { location: true });
    } catch {
      this.announce('Could not load the Preview controls. Try again.');
    }
  }

  requiredChoiceFinding(node: Node): Finding | undefined {
    return this.inspectorFindings(node, 'choices').find(finding => finding.code === requiredChoiceWithoutChoices);
  }

  validatorAvailability(definition: Definition | undefined, validatorClass: string): string | undefined {
    if (!definition) return;
    return validatorApplicability(validatorClass, definition, node => this.editableValidatorInput(node));
  }

  isAdvancedValidator(item: { class: string }): boolean {
    return item.class === 'jsonata-expression';
  }

  availableValidators(definition: Definition | undefined, nested = false) {
    if (!definition) return [];
    return (
      this.catalog?.validators.filter(
        item => (!nested || item.synchronous === true) && !this.validatorAvailability(definition, item.class)
      ) ?? []
    );
  }

  validatorDescription(validator: Validator | string): string | undefined {
    const name = typeof validator === 'string' ? validator : validator.class;
    if (listLengthLabel(name, this.selected?.definition))
      return name === 'minLength'
        ? 'An empty list is allowed unless Required is on.'
        : 'People can still add items past the maximum. The form reports the error and blocks saves that enforce this check until the extra items are removed.';
    return this.catalog?.validators.find(item => item.class === name)?.description;
  }

  validatorParameters(validator: Validator, advanced: boolean) {
    return Object.entries(this.catalog?.validators.find(item => item.class === validator.class)?.params ?? {}).filter(
      ([key, schema]) =>
        !!schema.advanced === advanced &&
        (!['required', 'requiredTrue'].includes(key) || this.validatorSetting(validator, key, true) !== true) &&
        (!['anyOfFields', 'valuePath'].includes(key) ||
          this.validatorChildChoices(key).length ||
          this.validatorSetting(validator, key) !== undefined)
    );
  }

  validatorSetting(validator: Validator, key: string, fallback?: unknown): unknown {
    return isObject(validator.config) && Object.hasOwn(validator.config, key) ? validator.config[key] : fallback;
  }

  updateValidatorSetting(validator: Validator, key: string, value: unknown): void {
    const config = isObject(validator.config) ? validator.config : (validator.config = {});
    if (value == null) delete config[key];
    else config[key] = value;
    if (!Object.keys(config).length) delete validator.config;
    this.edited();
  }

  validatorListSetting(validator: Validator, key: string, fallback?: unknown): readonly string[] {
    return this.listValues(this.validatorSetting(validator, key, fallback));
  }

  validatorChildChoices(key: string): Array<{ name: string; label: string }> {
    const node = this.selected;
    if (!node) return [];
    const className = node.definition.component.class;
    if (key !== 'valuePath' && className !== 'GroupComponent') return [];
    if (key === 'controlNames') {
      const choices: Array<{ name: string; label: string }> = [];
      comparableValidatorChildren(
        node.definition,
        child => this.editableValidatorInput(child),
        (_, name, lineage) => {
          const label = lineage
            .map(definition => this.arrangementLabel(this.allNodes.find(item => item.definition === definition)!))
            .join(' / ');
          choices.push({ name, label: label + ' (' + name + ')' });
        }
      );
      return choices;
    }
    const scope = key === 'valuePath' && className === 'RepeatableComponent' ? node.children[0] : node;
    const choices = new Map<string, { name: string; label: string }>();
    const visit = (parent: Node, path: string[] = [], labels: string[] = []) => {
      for (const child of parent.children) {
        const name = child.definition.name;
        if (!validatorEditableDefinition(child.definition)) continue;
        const childClass = child.definition.component.class;
        const childPath = childClass === 'GroupComponent' && name ? [...path, name] : path;
        const valuePath = name ? [...path, name] : path;
        const childLabels = [...labels, this.arrangementLabel(child)];
        if (name && this.editableValidatorInput(child.definition)) {
          const value = valuePath.join('.');
          choices.set(value, { name: value, label: `${childLabels.join(' / ')} (${value})` });
        }
        if (key !== 'anyOfFields' && childClass !== 'RepeatableComponent') visit(child, childPath, childLabels);
      }
    };
    if (scope) visit(scope);
    return [...choices.values()];
  }

  validatorPathChoices(validator: Validator, key: string) {
    const choices = this.validatorChildChoices(key);
    const current = this.validatorSetting(validator, key);
    return typeof current === 'string' && current && !choices.some(item => item.name === current)
      ? [...choices, { name: current, label: current + ' (existing value)' }]
      : choices;
  }

  validatorParameterLabel(validator: Validator, key: string, schema: ValidatorParameter): string {
    return (
      (validator.class === key ? listLengthLabel(key, this.selected?.definition) : undefined) ??
      schema.label ??
      settingName(key)
    );
  }

  usesCustomValidatorMessage(validator: Validator): boolean {
    return !!this.validatorMessage(validator) || this.customValidatorMessages.has(validator);
  }

  isPatternPreset(pattern: unknown): boolean {
    return this.patternPresets.some(preset => preset.pattern === pattern);
  }

  setCustomValidatorMessage(validator: Validator, custom: boolean): void {
    if (custom) {
      this.customValidatorMessages.add(validator);
      this.cdr.markForCheck();
    } else {
      this.customValidatorMessages.delete(validator);
      this.updateValidatorMessage(validator, '');
    }
  }

  updateWebScheme(validator: Validator, scheme: string, checked: boolean): void {
    const schemes = this.validatorListSetting(validator, 'schemes', ['http', 'https']);
    this.updateValidatorSetting(validator, 'schemes', this.toggleGroup(schemes, scheme, checked));
  }

  customWebSchemes(validator: Validator, schemes: readonly string[]): string {
    return this.textValue(
      validator,
      'schemes',
      schemes.filter(scheme => scheme !== 'http' && scheme !== 'https').join(', ')
    );
  }

  setCustomWebSchemes(validator: Validator, text: string): void {
    this.rememberText(validator, 'schemes', text);
    const standard = this.validatorListSetting(validator, 'schemes', ['http', 'https']).filter(
      item => item === 'http' || item === 'https'
    );
    const custom = text
      .split(/[,\s]+/)
      .map(item => item.toLowerCase().replace(/:(?:\/\/)?$/, ''))
      .filter(Boolean);
    this.updateValidatorSetting(validator, 'schemes', [...new Set([...standard, ...custom])]);
  }

  validatorMessage(validator: Validator): string {
    return typeof validator.message === 'string' ? validator.message : '';
  }

  updateValidatorMessage(validator: Validator, message: string): void {
    if (message.trim()) validator.message = message.trim();
    else delete validator.message;
    this.edited();
  }

  validatorDefaultMessage(validator: Validator): string {
    const entry = this.catalog?.validators.find(item => item.class === validator.class);
    return (
      (listLengthLabel(validator.class, this.selected?.definition) ? entry?.itemsDefaultMessageKey : undefined) ??
      entry?.defaultMessageKey ??
      ''
    );
  }

  validatorMessageMismatch(validator: Validator): string {
    const message = this.validatorMessage(validator).trim();
    if (!message || message === this.validatorDefaultMessage(validator)) return '';
    const owner = this.catalog?.validators.find(item => item.defaultMessageKey === message);
    return owner ? `This is the default message for ${owner.label}.` : '';
  }

  incompleteComparison(validator: Validator): boolean {
    const selected = this.validatorListSetting(validator, 'controlNames');
    const available = this.validatorChildChoices('controlNames');
    return (
      selected.length < 2 ||
      new Set(selected).size !== selected.length ||
      selected.some(name => !available.some(choice => choice.name === name))
    );
  }

  validatorMessagePreview(validator: Validator): string {
    if (validator.class === 'different-values' && this.incompleteComparison(validator)) return '';
    const message = this.validatorMessage(validator).trim() || this.validatorDefaultMessage(validator);
    if (!message) return '';
    const length = this.validatorSetting(validator, validator.class === 'minLength' ? 'minLength' : 'maxLength');
    const validLength = typeof length === 'number' && Number.isInteger(length) && length >= 0 ? length : undefined;
    const threshold = this.validatorSetting(validator, validator.class === 'min' ? 'min' : 'max');
    const example: Record<string, string | number> = {
      requiredLength: validLength ?? 'the configured limit',
      actualLength:
        validLength === undefined
          ? 'sample length'
          : Math.max(0, validLength + (validator.class === 'minLength' ? -1 : 1)),
      controlCount: this.validatorListSetting(validator, 'controlNames').length,
      requiredThreshold: typeof threshold === 'number' ? threshold : 'the configured limit',
      actual: 'sample value',
      required: 'yes',
    };
    return this.translate(message, 'Translation unavailable.').replace(/{{\s*([^{}]+?)\s*}}/g, (_, key: string) =>
      String(Object.hasOwn(example, key) ? example[key] : settingName(key).toLowerCase())
    );
  }

  patternSample(validator: Validator): string {
    return this.patternSamples.get(validator) ?? '';
  }

  testPattern(validator: Validator, value: string): void {
    this.patternSamples.set(validator, value);
    if (value && validator.class === 'email' && !this.emailPattern) {
      void import('./form-config-email-pattern')
        .then(({ emailPattern }) => {
          this.emailPattern = emailPattern;
          this.cdr.markForCheck();
        })
        .catch(() => this.announce('The email test could not load. Try entering the test value again.'));
    }
  }

  patternResult(validator: Validator): string {
    const value = this.validatorSetting(validator, 'pattern');
    const sample = this.patternSample(validator);
    if (!sample) return '';
    if (validator.class === 'email' && !value)
      return this.emailPattern
        ? this.emailPattern.test(sample)
          ? 'Valid email address.'
          : 'Enter a valid email address.'
        : '';
    if (typeof value !== 'string' || !value) return '';
    try {
      const regex =
        validator.class === 'pattern'
          ? (value.startsWith('^') ? '' : '^') + value + (value.endsWith('$') ? '' : '$')
          : value;
      return new RegExp(regex).test(sample) ? 'Matches the pattern.' : 'Does not match the pattern.';
    } catch {
      return 'Enter a valid regular expression to test it.';
    }
  }

  showsYesNoAnswers(definition: Definition): boolean {
    return (
      this.isRequired(definition) &&
      !this.validators(definition).some(
        rule =>
          rule.class === 'requiredTrue' &&
          this.validatorSetting(rule, 'requiredTrue', true) !== false &&
          !this.isSuggestionOnly(rule)
      )
    );
  }

  hasMustBeChecked(definition: Definition): boolean {
    return this.validators(definition).some(
      rule => rule.class === 'requiredTrue' && this.validatorSetting(rule, 'requiredTrue', true) !== false
    );
  }

  requiredSuggestionOnly(definition: Definition): boolean {
    const rules = this.validators(definition).filter(rule => this.activeRequired(rule));
    return rules.length > 0 && rules.every(rule => this.isSuggestionOnly(rule));
  }

  focusRequired(definition: Definition): void {
    const rule = this.validators(definition).findIndex(
      rule =>
        rule.class === 'requiredTrue' &&
        this.validatorSetting(rule, 'requiredTrue', true) !== false &&
        !this.isSuggestionOnly(rule)
    );
    this.focusElement(
      rule >= 0 && (!this.isRequired(definition) || this.requiredSuggestionOnly(definition))
        ? 'fc-validator-' + rule
        : 'fc-required',
      { location: true }
    );
  }

  isRequired(definition: Definition): boolean {
    return this.validators(definition).some(validator => this.activeRequired(validator));
  }

  private activeRequired(validator: Validator): boolean {
    return validator.class === 'required' && this.validatorSetting(validator, 'required', true) !== false;
  }

  setRequired(definition: Definition, checked: boolean): void {
    if (!this.mayAddValidator(definition)) return;
    if (checked) {
      const removal = this.removedValidators;
      if (
        removal?.definition === definition &&
        removal.entries.every(({ validator }) => this.activeRequired(validator))
      ) {
        this.undoValidatorRemoval('fc-required');
        return;
      }
      const existing = this.validators(definition).find(validator => validator.class === 'required');
      if (existing) {
        this.updateValidatorSetting(existing, 'required', true);
        this.announce(['Required value enabled.', this.newRuleWarning(definition, existing)].filter(Boolean).join(' '));
      } else this.addValidator(definition, 'required', false);
    } else {
      this.removeValidators(definition, validator => this.activeRequired(validator), 'Required value', 'fc-required');
    }
  }

  addValidator(definition: Definition, validatorClass: string, focus = true): void {
    const component = this.catalogItem(definition.component.class);
    if (
      !this.mayAddValidator(definition) ||
      !component?.modelClass ||
      !this.availableValidators(definition).some(item => item.class === validatorClass)
    )
      return;
    const model = (definition.model ??= { class: component.modelClass });
    const validators = ((model.config ??= {}).validators ??= []);
    validators.push({ class: validatorClass });
    this.validatorClass = '';
    this.edited();
    if (focus) this.focusElement(`fc-validator-${validators.length - 1}`);
    const rule = validators[validators.length - 1];
    this.announce(
      [
        `Added ${this.validatorRuleName(rule, validators.length - 1)}.`,
        focus ? undefined : this.newRuleWarning(definition, rule),
      ]
        .filter(Boolean)
        .join(' ')
    );
  }

  private newRuleWarning(definition: Definition, rule: Validator): string | undefined {
    const node = this.allNodes.find(item => item.definition === definition);
    return node && this.validatorStateWarning(node, rule);
  }

  enableRequired(definition: Definition): void {
    this.setRequired(definition, true);
    this.focusElement('fc-required', { defer: true });
  }

  removeValidator(definition: Definition, validator: Validator): void {
    const index = this.validators(definition).indexOf(validator);
    this.removeValidators(
      definition,
      item => item === validator,
      this.validatorRuleName(validator, index),
      `fc-validator-${index}`
    );
  }

  private removeValidators(
    definition: Definition,
    matches: (validator: Validator) => boolean,
    label: string,
    focus: string
  ): void {
    const config = definition.model?.config;
    if (!config?.validators) return;
    const entries = config.validators.flatMap((validator, index) => (matches(validator) ? [{ validator, index }] : []));
    if (!entries.length) return;
    const remaining = config.validators.filter(validator => !matches(validator));
    if (remaining.length) config.validators = remaining;
    else delete config.validators;
    this.removedValidators = { definition, entries };
    this.edited();
    this.focusElement(focus, {
      defer: true,
      fallback: remaining.length
        ? `fc-validator-${remaining.length - 1}`
        : this.mayAddValidator(definition)
          ? 'fc-validator-type'
          : 'fc-field-validation-groups',
    });
    this.announce(`Removed ${label}. Undo removal is available.`);
  }

  undoValidatorRemoval(focus?: string): void {
    const removal = this.removedValidators;
    if (!removal || this.selected?.definition !== removal.definition || !removal.definition.model) return;
    const validators = ((removal.definition.model.config ??= {}).validators ??= []);
    for (const { index, validator } of removal.entries) validators.splice(index, 0, validator);
    this.removedValidators = undefined;
    this.edited();
    this.focusElement(focus ?? `fc-validator-${removal.entries[0].index}`, { defer: true });
    this.announce(
      removal.entries.length === 1
        ? `Restored ${this.validatorRuleName(removal.entries[0].validator, removal.entries[0].index)}.`
        : 'Validator removal undone.'
    );
  }

  nestedValidators(validator: Validator): Validator[] {
    const nested = this.validatorSetting(validator, 'validators');
    return Array.isArray(nested) ? (nested as Validator[]) : [];
  }

  validNestedValidator(validator: unknown): validator is Validator {
    return isObject(validator) && typeof validator['class'] === 'string' && !!validator['class'].trim();
  }

  addNestedValidator(parent: Validator, validatorClass: string, select: HTMLSelectElement, id: string): void {
    if (
      !this.selected ||
      !this.availableValidators(this.selected.definition, true).some(item => item.class === validatorClass)
    )
      return;
    const nested = this.nestedValidators(parent);
    this.updateValidatorSetting(parent, 'validators', [...nested, { class: validatorClass }]);
    select.value = '';
    this.focusElement(`${id}-nested-${nested.length}`);
    this.announce('Added nested validator.');
  }

  removeNestedValidator(parent: Validator, index: number, id: string): void {
    const remaining = [...this.nestedValidators(parent)];
    const [nested] = remaining.splice(index, 1);
    this.updateValidatorSetting(parent, 'validators', remaining);
    this.focusElement(id + '-select');
    this.announce(
      this.validNestedValidator(nested)
        ? `Removed nested ${this.validatorLabel(nested)} validator.`
        : 'Removed incomplete nested validator.'
    );
  }

  validatorGroups(validator: Validator): string[] {
    return validator.groups?.include?.includes('none') ? [...this.membershipGroups, 'none'] : this.membershipGroups;
  }

  openMatrixField(node: Node, validator?: Validator): void {
    this.jump({ severity: 'warning', code: '', pointer: node.pointer + '/model/config/validators', message: '' });
    if (validator)
      this.focusElement(`fc-validator-${this.validators(node.definition).indexOf(validator)}`, {
        fallback: 'fc-field-validation-groups',
        location: true,
      });
  }

  supportsChoices(definition: Definition): boolean {
    return choiceClasses.has(definition.component.class);
  }

  choiceSource(definition: Definition): 'vocabulary' | 'fixed' {
    return definition.component.config?.vocabRef || this.pendingVocabulary.has(definition) ? 'vocabulary' : 'fixed';
  }

  setChoiceSource(definition: Definition, source: 'vocabulary' | 'fixed'): void {
    this.vocabularySearch = '';
    if (source === 'vocabulary') {
      if (definition.component.config?.booleanMode) return;
      if (!definition.component.config?.vocabRef) this.pendingVocabulary.add(definition);
      return;
    }
    this.pendingVocabulary.delete(definition);
    const config = definition.component.config;
    if (!config?.vocabRef) return;
    delete config.vocabRef;
    delete config.inlineVocab;
    const cached = this.fixedChoices.get(definition);
    if (cached) config[this.choiceKey(definition)] = cached;
    this.edited();
  }

  get vocabularyMatches() {
    const term = this.vocabularySearch.trim().toLowerCase();
    return (this.catalog?.vocabularies ?? []).filter(
      item => !term || [item.slug, item.name].some(text => text.toLowerCase().includes(term))
    );
  }

  get vocabularyChoices() {
    const current = this.selected?.definition.component.config?.vocabRef;
    const matches = this.vocabularyMatches;
    const selected = this.catalog?.vocabularies.find(item => item.slug === current || item.id === current);
    return selected && !matches.includes(selected) ? [selected, ...matches] : matches;
  }

  vocabularyExists(reference: string): boolean {
    return this.catalog?.vocabularies.some(item => item.slug === reference || item.id === reference) ?? false;
  }

  pickVocabulary(definition: Definition, slug: string): void {
    const vocabulary = this.catalog?.vocabularies.find(item => item.slug === slug || item.id === slug);
    if (!vocabulary || definition.component.config?.booleanMode) return;
    const config = (definition.component.config ??= {});
    if (!config.vocabRef) this.fixedChoices.set(definition, this.choiceOptions(definition));
    const same = config.vocabRef === slug;
    config.vocabRef = slug;
    const tree = this.choiceKey(definition) === 'treeData';
    if (!same) delete config[this.choiceKey(definition)];
    if (!tree) config.inlineVocab = true;
    this.pendingVocabulary.delete(definition);
    this.edited();
    this.announce(`Selected vocabulary ${vocabulary.name}.`);
  }

  choiceKey(definition: Definition): 'options' | 'treeData' {
    return definition.component.class === 'CheckboxTreeComponent' ? 'treeData' : 'options';
  }

  choiceOptions(definition: Definition): ChoiceOption[] {
    const options = definition.component.config?.[this.choiceKey(definition)];
    return Array.isArray(options) ? options : [];
  }

  choiceLabel(option: ChoiceOption, fallback: string): string {
    return typeof option.label === 'string' ? this.translate(option.label, fallback) : fallback;
  }

  isChoiceTranslation(option: ChoiceOption): boolean {
    return typeof option.label === 'string' && option.label.startsWith('@');
  }

  private rememberChoiceCodes(node: Node): void {
    const { definition } = node;
    const path = [definition.name];
    for (let parent = node.parent; parent; parent = parent.parent) path.unshift(parent.definition.name);
    const key = JSON.stringify([this.formName, path]);
    const previous = this.choiceCodesByDefinition.get(definition);
    const used = this.choiceCodesByField.get(key) ?? previous ?? new Set<string>();
    if (previous && previous !== used) for (const code of previous) used.add(code);
    this.choiceCodesByField.set(key, used);
    this.choiceCodesByDefinition.set(definition, used);
    const tree = this.choiceKey(definition) === 'treeData';
    const remember = (options: ChoiceOption[]) => {
      for (const option of options) {
        if (!isObject(option)) continue;
        if (tree) {
          for (const code of checkboxTreeSelectionKeys(option.value, option.notation)) used.add(code);
          if (typeof option.id === 'string') used.add(option.id);
          if (Array.isArray(option.children)) remember(option.children);
        } else if (typeof option.value === 'string') {
          used.add(option.value.trim());
        }
      }
    };
    remember(this.choiceOptions(definition));
  }

  addChoice(definition: Definition, rows: ChoiceOption[], id: string, parent?: ChoiceOption): void {
    const booleanMode = definition.component.config?.booleanMode === true;
    if (booleanMode && rows.length) return;
    const used = this.choiceCodesByDefinition.get(definition);
    let index = 1;
    while (used?.has(`option-${index}`)) index++;
    const option: ChoiceOption = { label: '', value: booleanMode ? 'true' : `option-${index}` };
    if (this.choiceKey(definition) === 'treeData') option.id = option.value;
    const next = [...rows, option];
    if (parent) parent.children = next;
    else (definition.component.config ??= {})[this.choiceKey(definition)] = next;
    this.edited();
    this.focusElement(`${id}-${rows.length}-label`, { defer: true });
    this.announce(`Added option ${next.length}.`);
  }

  choiceStoredCode(option: ChoiceOption, definition: Definition): string {
    return this.choiceKey(definition) === 'treeData' ? checkboxTreeStoredCode(option) : option.value;
  }

  editChoiceCode(definition: Definition, option: ChoiceOption, input: HTMLInputElement): void {
    const tree = this.choiceKey(definition) === 'treeData';
    const previous = this.choiceStoredCode(option, definition);
    const value = tree ? input.value.trim() : input.value;
    if (tree) input.value = value;
    if (previous === value) return;
    if (
      tree &&
      previous &&
      !window.confirm(`Change the stored value “${previous}”? Existing records may still use this code.`)
    ) {
      input.value = previous;
      return;
    }
    const used = this.choiceCodesByDefinition.get(definition);
    const codes = tree ? checkboxTreeSelectionKeys(value) : [value.trim()];
    const previousCode = typeof previous === 'string' ? previous.trim() : undefined;
    const reused = codes.some(
      code => code && used?.has(code) && (code !== previousCode || this.reusedChoiceCodes.has(option))
    );
    if (reused) this.reusedChoiceCodes.set(option, value);
    else this.reusedChoiceCodes.delete(option);
    if (tree) delete option.notation;
    option.value = value;
    this.edited();
    if (reused) this.announce(this.choiceCodeWarning(option));
  }

  choiceCodeWarning(option: ChoiceOption): string {
    return option.value && this.reusedChoiceCodes.get(option) === option.value
      ? 'This code was already used for this field. Reusing it would change the meaning of existing answers.'
      : '';
  }

  repairBooleanMode(definition: Definition): void {
    this.setCheckboxMode(definition, 'booleanMode', false);
    this.focusElement(this.choiceSource(definition) === 'vocabulary' ? 'fc-vocabulary' : 'fc-option-0-label', {
      defer: true,
    });
    this.announce('Yes/no mode turned off. The configured choice source was kept.');
  }

  editChoice(option: ChoiceOption, key: 'label' | 'disabled', value: string | boolean): void {
    Object.assign(option, { [key]: value });
    if (key === 'label' && typeof value === 'string' && value.trim()) {
      this.findings = this.findings.filter(
        finding =>
          finding.code !== 'empty-option-label' ||
          readPointer(this.configuration, finding.pointer.slice(0, -'/label'.length)) !== option
      );
    }
    this.edited();
  }

  removeChoice(rows: ChoiceOption[], index: number, id: string, definition?: Definition): void {
    if (definition?.component.config?.booleanMode && rows.length === 1) return;
    rows.splice(index, 1);
    this.edited();
    this.focusElement(rows.length ? `${id}-${Math.min(index, rows.length - 1)}-label` : id + '-add', { defer: true });
    this.announce(`Removed option ${index + 1}.`);
  }

  moveChoice(rows: ChoiceOption[], index: number, delta: -1 | 1, id: string): void {
    const next = index + delta;
    if (next < 0 || next >= rows.length) return;
    const [option] = rows.splice(index, 1);
    rows.splice(next, 0, option);
    this.edited();
    const focusDirection = next + delta < 0 || next + delta >= rows.length ? -delta : delta;
    this.focusElement(`${id}-${next}-${focusDirection === -1 ? 'up' : 'down'}`, { defer: true });
    this.announce(`Moved ${this.choiceLabel(option, 'option')} to position ${next + 1} of ${rows.length}.`);
  }

  canUseBooleanMode(definition: Definition): boolean {
    return this.choiceSource(definition) === 'fixed' && this.choiceOptions(definition).length <= 1;
  }

  setCheckboxMode(definition: Definition, key: 'booleanMode' | 'multipleValues', checked: boolean): void {
    if (key === 'booleanMode' && checked && !this.canUseBooleanMode(definition)) return;
    const config = (definition.component.config ??= {});
    config[key] = checked;
    if (key === 'booleanMode' && checked && !this.choiceOptions(definition).length) {
      config.options = [{ label: '', value: 'true' }];
      this.focusElement('fc-option-0-label', { defer: true });
    }
    this.edited();
  }

  scrollMatrixCell(cell: HTMLTableCellElement): void {
    const viewport = this.document.defaultView;
    viewport?.requestAnimationFrame(() => {
      if (!cell.contains(this.document.activeElement)) return;
      cell.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'instant' });
      // Tabbing in from below can leave the sticky heading above the viewport.
      const heading = cell.closest('table')?.tHead?.rows[0]?.cells[cell.cellIndex];
      if (!heading || viewport.getComputedStyle(heading).position !== 'sticky') return;
      const top = heading.getBoundingClientRect().top;
      if (top < 0) viewport.scrollBy({ top: top - 4, behavior: 'instant' });
    });
  }

  validatorMembership(validator: Validator, group: string): boolean {
    if (group === 'none') return validator.groups?.include?.includes(group) === true;
    return (
      !validator.groups?.exclude?.includes(group) &&
      (this.startsAll(group) || validator.groups?.include?.includes(group) === true)
    );
  }

  setValidatorMembership(validator: Validator, group: string, checked: boolean): void {
    if (group === 'none' && checked) return;
    const startsAll = group !== 'none' && this.startsAll(group);
    const groups = (validator.groups ??= {});
    const include = this.toggleGroup(groups.include ?? [], group, checked && !startsAll);
    const exclude =
      group === 'none' ? (groups.exclude ?? []) : this.toggleGroup(groups.exclude ?? [], group, !checked && startsAll);
    if (include.length) groups.include = include;
    else delete groups.include;
    if (exclude.length) groups.exclude = exclude;
    else delete groups.exclude;
    if (!include.length && !exclude.length) delete validator.groups;
    this.edited();
  }

  private startsAll(name: string): boolean {
    return (this.draft?.validationGroups?.[name]?.initialMembership ?? (name === 'all' ? 'all' : 'none')) === 'all';
  }
  selectRecordType(type: string): void {
    this.recordType = type;
    this.stage = this.stages.find(item => item.starting)?.name ?? this.stages[0]?.name ?? '';
    this.targetStep = '';
    this.clearTest();
  }

  selectPreviewRole(role: string): void {
    this.role = role;
    this.additionalRoles = this.additionalRoles.filter(item => item !== role);
    this.previewContextChanged();
  }

  selectAdditionalRoles(roles: string[]): void {
    this.additionalRoles = roles;
    this.previewContextChanged();
  }

  previewContextChanged(): void {
    this.clearTest();
    this.previewPendingField = undefined;
    this.previewSelectedPointer = '';
    this.previewValidationTarget = undefined;
    this.previewTrigger = undefined;
    this.previewGuidance = undefined;
    this.queuePreview();
  }

  selectPreviewMode(mode: 'edit' | 'view'): void {
    this.mode = mode;
    this.previewContextChanged();
  }

  toggleSample(): void {
    this.sampleOpen = !this.sampleOpen;
    if (this.sampleOpen && !this.sampleError) this.sampleSource = json(this.sample ?? {});
  }

  editSample(value: string): void {
    this.sampleSource = value;
    this.clearTest();
    try {
      const sample: unknown = JSON.parse(value);
      if (!isObject(sample)) throw new Error();
      this.updatePreviewSample(sample);
      this.sampleError = '';
      this.queuePreview(true, false);
    } catch (error) {
      const hadError = !!this.sampleError;
      this.sampleError =
        error instanceof SyntaxError
          ? this.jsonDiagnostic(value, error, result => {
              if (this.sampleSource === value) this.sampleError = result.message;
            }).message
          : 'Enter sample record metadata as a JSON object.';
      this.queuePreview(true, false);
      if (!hadError) this.announce(this.previewText('invalid-sample') + ' ' + this.sampleError);
    }
  }

  fixSample(): void {
    this.sampleOpen = true;
    this.focusElement('fc-sample-input', { location: true, defer: true });
  }

  resetSample(): void {
    const active = this.document.activeElement?.id;
    const restoreFocus = !!this.sampleError && active === 'fc-reset-invalid-sample';
    this.changedDefaults = new WeakSet();
    if (active === 'fc-reset-default-sample') this.focusElement('fc-inspector-field-settings-toggle');
    this.sample = undefined;
    this.sampleSource = '{}';
    this.sampleError = '';
    this.clearTest();
    this.queuePreview(true, false);
    this.announce(this.previewText('sample-reset'));
    if (restoreFocus) this.focusElement('fc-refresh-preview', { defer: true });
  }

  get previewSelected(): Node | undefined {
    return this.nodesByPointer.get(this.previewSelectedPointer);
  }

  showInPreview(node: Node): void {
    if (!node.definition.name) return;
    const permits = (mode: 'edit' | 'view') =>
      this.lineage(node).every(item => {
        const allowed = item.definition.constraints?.allowModes;
        return (
          (!allowed?.length || allowed.includes(mode)) && !formVisibilityRules(item.definition).denyModes.includes(mode)
        );
      });
    const alternate = this.mode === 'edit' ? 'view' : 'edit';
    if (!permits(this.mode) && permits(alternate)) this.selectPreviewMode(alternate);
    this.showTab('preview');
    this.focusElement('fc-tab-preview');
    this.focusRecordPreview(node.definition.name, node.pointer);
  }

  editPreviewSelection(node: Node): void {
    this.showTab('structure');
    this.select(node);
    this.focusElement('fc-inspector-heading', { location: true });
  }

  focusValidationTest(): void {
    this.focusElement('fc-server-validation-heading', { location: true, defer: true });
  }

  get validationTestHeading(): string {
    const base = this.previewText('validation-test');
    const type = this.i18n.t(this.recordType + '-title-label', '');
    const stage = this.detail?.stages.find(item => item.recordType === this.recordType && item.name === this.stage);
    return [base, [type, stage && this.translate(stage.label)].filter(Boolean).join(' · ')].filter(Boolean).join(' — ');
  }

  previewText(key: string, params?: ITranslationOptions): string {
    return this.i18n.t('form-preview-' + key, '', params);
  }

  private queuePreview(retrySnapshot = true, keepCurrentSample = true): void {
    const version = ++this.previewVersion;
    clearTimeout(this.previewTimer);
    clearTimeout(this.recordPreviewReadyTimer);
    if (!keepCurrentSample || this.previewLoading) this.recordPreviewToken = '';
    if (this.recordPreviewForm !== this.formName) this.lastRecordPreview = {};
    if (this.previewLoading || this.recordPreviewUrl !== this.lastRecordPreview[this.mode]) {
      this.restoreRecordPreview();
    }
    this.previewLoading = false;
    this.previewError = '';
    if (
      this.tab === 'preview' &&
      this.recordPreviewUrl &&
      this.previewRuleError &&
      this.recordPreviewForm === this.formName &&
      !this.sourceError &&
      !this.sampleError
    )
      return;
    this.previewLimitations = undefined;
    if (this.tab !== 'preview' || !this.detail || this.sourceError || this.sampleError || this.previewBlocked) {
      this.recordPreviewToken = '';
      return;
    }
    this.retryPreviewSnapshot = retrySnapshot;
    this.previewLoading = true;
    this.announce(this.previewText('updating'));
    this.previewTimer = setTimeout(async () => {
      try {
        this.recordPreviewToken = '';
        this.previewDraftVersion = this.version;
        const { token, url, limitations } = await this.api.prepareDraftPreview(
          this.formName,
          this.configuration,
          this.role,
          this.mode,
          this.sample,
          this.additionalRoles,
          version
        );
        if (version !== this.previewVersion) return;
        const location = new URL(url);
        if (
          !/^[a-f0-9-]{36}$/.test(token) ||
          location.origin !== this.document.location.origin ||
          !location.pathname.endsWith('/admin/form-config/preview') ||
          new URLSearchParams(location.hash.slice(1)).get('draft') !== token
        )
          throw new Error('Unexpected preview URL.');
        this.recordPreviewToken = token;
        this.recordPreviewForm = this.formName;
        this.previewLimitations = limitations;
        if (this.previewDiagnostics) location.searchParams.set('formDebug', '1');
        if (this.previewTabId) location.searchParams.set('focusTabId', this.previewTabId);
        this.recordPreviewUrl = this.sanitizer.bypassSecurityTrustResourceUrl(location.href);
        this.previewFrames = [...this.previewFrames, this.recordPreviewUrl];
        this.recordPreviewReadyTimer = this.zone.runOutsideAngular(() =>
          setTimeout(() => this.zone.run(() => this.recordPreviewFailed()), 25_000)
        );
      } catch (error) {
        if (version === this.previewVersion) {
          const findings: Finding[] | undefined =
            error instanceof HttpErrorResponse ? error.error?.meta?.findings : undefined;
          const rules = findings?.filter(finding => finding.severity === 'error');
          if (rules?.length) {
            this.findings = [
              ...this.findings.filter(
                current => !rules.some(rule => rule.code === current.code && rule.pointer === current.pointer)
              ),
              ...rules,
            ];
            this.indexFindings();
            this.previewLoading = false;
            this.announce(rules[0].message);
          } else this.recordPreviewFailed(this.message(error, this.previewText('load-error')));
        }
      } finally {
        if (version === this.previewVersion) this.cdr.markForCheck();
      }
    }, 250);
  }

  private retryPreviewSnapshot = true;

  private restoreRecordPreview(): void {
    this.recordPreviewUrl = this.lastRecordPreview[this.mode];
    const ready = Object.values(this.lastRecordPreview);
    this.previewFrames = this.previewFrames.filter(url => ready.includes(url));
  }

  private recordPreviewFailed(reason = this.previewText('load-error')): void {
    this.restoreRecordPreview();
    this.recordPreviewToken = '';
    this.previewTrigger = undefined;
    this.previewPendingField = undefined;
    this.previewLoading = false;
    this.previewError = reason;
    this.announce(this.previewError);
    this.cdr.markForCheck();
  }

  reloadRecordPreview(): void {
    if (this.previewLoading || this.previewBlocked || this.sampleError) return;
    this.queuePreview();
  }

  focusRecordPreview(name?: string, pointer?: string, dataLineage?: Array<string | number>, reveal = false): boolean {
    const field = name
      ? { name, pointer, dataPath: dataLineage && JSON.stringify(dataLineage.map(String)) }
      : undefined;
    if (this.tab !== 'preview' || this.sampleError || this.previewBlocked || this.sourceError) return false;
    if (this.previewLoading && field) {
      this.previewPendingField = { ...field, reveal };
      return true;
    }
    const frame = this.recordPreview?.nativeElement;
    if (!frame?.contentWindow || !this.recordPreviewToken || this.previewLoading) return false;
    frame.removeAttribute('inert');
    frame.contentWindow.postMessage(
      {
        channel: 'redbox-form-preview',
        token: this.recordPreviewToken,
        type: reveal ? 'revealField' : field ? 'focusField' : 'focusForm',
        ...field,
        shared: !!pointer && this.nodesByPointer.get(pointer)?.definition.component.class === 'ReusableComponent',
        request: ++this.previewFieldRequest,
      },
      this.document.location.origin
    );
    return true;
  }

  goToPreviewQuestion(field: PreviewField): void {
    this.focusRecordPreview(field.name, field.pointer);
  }

  dismissPreviewGuidance(): void {
    this.previewGuidance = undefined;
    this.focusElement('fc-focus-record-preview');
  }

  private updatePreviewSample(sample: Record<string, unknown>): void {
    const answers = this.previewGuidance?.answers;
    if (answers && [...answers].some(([path, value]) => changes(value, readPointer(sample, path)).length > 0)) {
      this.previewGuidance = undefined;
    }
    this.sample = sample;
  }

  private afterPreviewLayout(callback: () => void): void {
    const view = this.document.defaultView;
    if (!view) return;
    // Let the toolbar render and its ResizeObserver finish adjusting the frame position.
    afterNextRender(() => view.requestAnimationFrame(() => view.requestAnimationFrame(callback)), {
      injector: this.injector,
    });
  }

  private async finishPreviewFieldFocus(
    request: number,
    target: HTMLElement,
    field: PreviewField,
    guidance?: PreviewGuidance
  ): Promise<void> {
    const version = this.previewVersion;
    const current = () =>
      version === this.previewVersion &&
      request === this.previewFieldRequest &&
      this.tab === 'preview' &&
      (!guidance || guidance === this.previewGuidance);
    try {
      const interaction = await this.loadPreviewInteraction();
      if (!current()) return;
      this.afterPreviewLayout(() => {
        const frame = this.recordPreview?.nativeElement;
        if (
          !current() ||
          !frame?.contentWindow ||
          target.ownerDocument !== frame.contentDocument ||
          !target.getClientRects().length
        )
          return;
        if (
          guidance &&
          interaction.revealGuidedTarget(frame, target, guidance, field, current, () => this.cdr.markForCheck())
        )
          return;
        if (!guidance) interaction.revealClippedPreviewFocus(frame, target);
        target.focus({ preventScroll: true });
        if (this.document.activeElement === frame && frame.contentDocument?.activeElement === target) {
          frame.contentWindow.postMessage(
            {
              channel: 'redbox-form-preview',
              token: this.recordPreviewToken,
              type: 'confirmFieldFocus',
              request,
            },
            this.document.location.origin
          );
        }
      });
    } catch {
      if (current()) this.announce('Could not focus the Preview field. Try again.');
    }
  }

  @HostListener('window:message', ['$event'])
  receiveRecordPreviewMessage(event: MessageEvent): void {
    const message: unknown = event.data;
    if (
      !this.recordPreview?.nativeElement.contentWindow ||
      event.source !== this.recordPreview.nativeElement.contentWindow ||
      event.origin !== this.document.location.origin ||
      !isObject(message) ||
      message['channel'] !== 'redbox-form-preview' ||
      message['token'] !== this.recordPreviewToken ||
      !this.recordPreviewToken ||
      this.tab !== 'preview' ||
      this.sampleError ||
      this.previewBlocked ||
      this.sourceError
    )
      return;
    const { type, data, name } = message;
    if (type === 'ready' && this.previewLoading && isObject(data)) {
      clearTimeout(this.recordPreviewReadyTimer);
      this.previewLoading = false;
      this.previousRecordPreview = this.lastRecordPreview[this.mode];
      this.lastRecordPreview[this.mode] = this.recordPreviewUrl;
      this.restoreRecordPreview();
      this.updatePreviewSample(data);
      if (!this.sampleError) this.sampleSource = json(data);
      this.announce(
        this.skippedBehaviourNote ||
          (this.behaviourPreview?.reload && this.behaviourPreviewNote) ||
          this.previewText('ready')
      );
      const field = this.previewPendingField;
      const trigger = this.previewTrigger?.controls[0];
      const definition = this.previewDraftVersion === this.version ? this.structurePreview : undefined;
      this.previewPendingField = undefined;
      if (definition) this.structurePreview = undefined;
      if (this.skippedPreviewBehaviour) {
        if (this.document.activeElement?.id === 'fc-tab-preview')
          this.focusElement('fc-preview-behaviour-note', { defer: true, location: true, fallback: 'fc-tab-preview' });
      } else if (field) {
        if (this.behaviourPreview?.reload) this.behaviourPreview.quietSelection = field.pointer;
        this.focusRecordPreview(
          field.name,
          field.pointer,
          field.dataPath ? JSON.parse(field.dataPath) : undefined,
          field.reveal
        );
      } else if (trigger?.definition.name) this.focusRecordPreview(trigger.definition.name, trigger.pointer);
      else if (definition?.name) {
        const node = this.allNodes.find(item => item.definition === definition);
        if (node) this.focusRecordPreview(definition.name, node.pointer, undefined, true);
      }
    } else if (type === 'error' && typeof message['snapshotMissing'] === 'boolean') {
      clearTimeout(this.recordPreviewReadyTimer);
      if (message['snapshotMissing'] && this.retryPreviewSnapshot) {
        this.queuePreview(false);
      } else if (typeof message['pointer'] === 'string' && this.findNode(message['pointer'])) {
        const pointer = message['pointer'];
        const node = this.findNode(pointer)!;
        const template = message['template'] === true;
        const field = this.arrangementLabel(node);
        const finding: Finding = {
          severity: 'error',
          code: template ? 'preview-template-failed' : 'form-construction-failed',
          pointer,
          mode: this.mode,
          message: template
            ? `The template in “${field}” could not display its content with the current sample answers.`
            : `“${field}” could not load. Check its settings.`,
        };
        this.browserConstructionFailure = { version: this.version, finding };
        this.findings = [...this.findings, finding];
        this.indexFindings();
        if (!this.previewLoading) {
          this.lastRecordPreview[this.mode] = this.previousRecordPreview;
          if (this.previousRecordPreview) this.previewFrames.push(this.previousRecordPreview);
        }
        this.restoreRecordPreview();
        this.previewLoading = false;
        this.recordPreviewToken = '';
        this.announce(finding.message);
        this.cdr.markForCheck();
      } else this.recordPreviewFailed();
    } else if (type === 'sampleChanged' && this.mode === 'edit' && isObject(data)) {
      this.updatePreviewSample(data);
      if (!this.sampleError) this.sampleSource = json(data);
      this.clearTest();
    } else if (type === 'tabSelected' && !this.previewLoading && typeof name === 'string' && name.length <= 256) {
      this.previewTabId = name;
    } else if (type === 'exit' && !this.previewLoading) {
      this.focusElement('fc-focus-record-preview', { fallback: 'fc-tab-preview' });
    } else if ((type === 'fieldSelected' || type === 'focusSettled') && !this.previewLoading) {
      let node = typeof message['pointer'] === 'string' ? this.findNode(message['pointer']) : undefined;
      if (node && this.mode === 'view') {
        node = this.visibilityVersions(node).find(counterpart => counterpart.mode === 'edit')?.node ?? node;
      }
      if (node) {
        const quiet = this.behaviourPreview?.quietSelection === node.pointer;
        if (this.behaviourPreview) this.behaviourPreview.quietSelection = undefined;
        if (this.previewSelectedPointer !== node.pointer) {
          this.previewSelectedPointer = node.pointer;
          if (!quiet) this.announce(this.previewText('selected', { field: this.arrangementLabel(node) }));
        }
      }
      if (type === 'focusSettled') {
        const frame = this.recordPreview.nativeElement;
        const target = frame.contentDocument?.activeElement;
        const version = this.previewVersion;
        if (target && this.document.activeElement === frame) {
          this.afterPreviewLayout(() => {
            if (
              version === this.previewVersion &&
              this.document.activeElement === frame &&
              frame.contentDocument?.activeElement === target
            )
              this.previewTools?.revealClippedPreviewFocus(frame, target);
          });
        }
      }
    } else if (
      type === 'fieldFocus' &&
      message['request'] === this.previewFieldRequest &&
      !this.previewLoading &&
      typeof name === 'string' &&
      typeof message['found'] === 'boolean'
    ) {
      const trigger = this.previewTrigger;
      const validationTarget = this.previewValidationTarget;
      this.previewTrigger = undefined;
      this.previewValidationTarget = undefined;
      if (!message['found'] && validationTarget) {
        this.locateValidationField(validationTarget, false);
        return;
      }
      if (trigger && message['found']) {
        const node = typeof message['pointer'] === 'string' ? this.nodesByPointer.get(message['pointer']) : undefined;
        this.previewGuidance = trigger.guidance(
          node ? this.arrangementLabel(node) : name,
          this.sample,
          control => this.previewAnswerPointer(control),
          params => this.previewText('visibility-trigger', params)
        );
        this.announce(this.previewGuidance.text);
      } else if (!message['found']) {
        this.previewGuidance = { text: this.previewText('field-unavailable') };
        if (!message['reveal']) this.focusElement('fc-preview-visibility-help', { location: true, defer: true });
        this.announce(this.previewGuidance.text);
      }
      if (message['found']) {
        const target = this.recordPreview.nativeElement.contentDocument?.querySelector<HTMLElement>(
          `[data-preview-focus-target="${this.previewFieldRequest}"]`
        );
        if (target) {
          target.removeAttribute('data-preview-focus-target');
          const pointer = typeof message['pointer'] === 'string' ? message['pointer'] : undefined;
          void this.finishPreviewFieldFocus(
            this.previewFieldRequest,
            target,
            { name, pointer },
            trigger && this.previewGuidance
          );
        }
      }
    }
    this.cdr.markForCheck();
  }

  clearTest(): void {
    this.testVersion++;
    this.testRunning = false;
    this.testResult = undefined;
    this.testError = '';
  }

  async runTest(): Promise<void> {
    if (this.waitingForSample) {
      this.announce('Wait for the preview sample to finish loading.');
      return;
    }
    if (this.testUnavailable || this.testRunning || this.saving || this.loading) return;
    const version = ++this.testVersion;
    this.testRunning = true;
    this.testError = '';
    this.testResult = undefined;
    try {
      const [result, , { FormConfigPreviewResults }] = await Promise.all([
        this.api.test(this.formName, {
          configuration: this.configuration,
          metadata: this.sample ?? {},
          recordType: this.recordType,
          stage: this.stage || undefined,
          targetStep: this.targetStep || undefined,
          operation: this.operation || undefined,
          role: this.role,
          additionalRoles: this.additionalRoles,
        }),
        this.loadPreviewInteraction(),
        import('./form-config-preview-results.component'),
      ]);
      if (version === this.testVersion) {
        const host = this.previewResultsHost;
        if (host && !host.length) host.createComponent(FormConfigPreviewResults).setInput('editor', this);
        this.testResult = result;
        this.announce(this.simulationSummary(result));
      }
    } catch (error) {
      if (version === this.testVersion) this.testError = this.message(error, 'Could not run validation.');
    } finally {
      if (version === this.testVersion) {
        this.testRunning = false;
        if (this.testUnavailable) {
          this.focusAfterAction('fc-run-test', this.sampleBlockedReason ? 'fc-test-reason' : 'fc-tab-preview');
        }
        this.cdr.markForCheck();
      }
    }
  }

  json = json;
  pointerKey = pointerKey;
  private message(error: unknown, fallback: string): string {
    if (error instanceof HttpErrorResponse) return error.error?.errors?.[0]?.detail ?? fallback;
    return fallback;
  }
}
