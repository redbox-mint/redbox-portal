import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  FieldLayoutDefinitionMap,
  type RuleValueKind,
  readGeneratedRulePair,
  type RuleProjectionPreflight,
  isActiveRequiredRule,
  applyDropdownSelections,
  formLengthMessages,
  RecordMetadataFetchExpressionOperation,
  type FormValidatorDefinition,
  FieldModelDefinitionMap,
  RECORD_VALIDATION_REFERENCE_PATTERN,
  type FormConfigFrame,
  type FormModesConfig,
  type ILogger,
  type ReusableFormDefinitions,
  type AvailableFormComponentDefinitionFrames,
  type RecordSaveIssue,
  type TemplateCompileInput,
} from '@researchdatabox/sails-ng-common';
import type { BrandRow } from '../persistence/branding/BrandingRepository';
import type {
  FormDefinition,
  ReferenceRepositories,
  WorkflowDefinition,
} from '../persistence/reference/ReferenceRepositories';
import { analyseFormAnswerEditing, hasCalculatedAnswerCandidate } from './FormConfigAnswerEditing';
import type { FormAnswerKind } from '@researchdatabox/sails-ng-common';
import { ConstructFormConfigVisitor } from '../visitor/construct.visitor';
import type { Forms } from './Forms';
import {
  collectFormPresentations,
  constructionFinding,
  inspectFormProjection,
  projectedConstructionFailures,
  projectedDuplicateNames,
  type FormPresentations,
} from './FormConfigConstruction';
import { assertJsonValue } from '../persistence/cache/validation';
import {
  formObject,
  formTranslationKey,
  lintFormConfig,
  preventsFormConfigPreview,
  walkFormConfig,
  type FormConfigFinding,
} from './FormConfigLint';
import type { RecordValidation } from './RecordValidation';
import { simulationChoiceFields } from './FormConfigSimulationChoices';
import type { PreviewLimitations } from './record-form-preview-policy';
import { unavailableRuleChoice, type RuleChoiceCheck } from './FormConfigRequired';
import { analyseFormBehaviours } from './FormConfigBehaviours';
import type { FormRuleIndex } from './FormConfigRules';
import type { RuleTemplateCompileInput } from '../visitor/template.visitor';
import {
  behaviourCompileFindings,
  draftCompiler,
  draftSchemaFindings,
  projectedCompileFindings,
} from './FormConfigDraftAuthority';
import { DataValueFormConfigVisitor } from '../visitor/data-value.visitor';
import { VocabInlineFormConfigVisitor, type InlineVocabularyInput } from './VocabInlineFormConfigVisitor';
import { isArrangementPreflight, preflightFormArrangement } from './FormConfigArrangement';
import { componentCatalog, modelConfigKeys, validatorCatalog, vocabularyChoiceComponents } from './FormConfigCatalog';

import { layoutSettings } from './FormConfigSettings';
import { sanitizeNewFormContent } from './FormConfigContent';
import { inspectSharedFields, lookupProviderCatalog } from './FormConfigSpecialised';
import { vocabularyLookupSearch } from './FormConfigLookupChoices';
import type { SharedField } from '@researchdatabox/sails-ng-common';
import type { VocabConfig } from '../config/vocab.config';

export class FormConfigEditorError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 422,
    message: string,
    readonly findings: readonly FormConfigFinding[] = [],
  ) {
    super(message);
  }
}

interface FormConfigCheck {
  findings: FormConfigFinding[];
  presentations?: FormPresentations;
  translations: Record<string, string>;
  answerKinds?: Record<string, FormAnswerKind>;
  rules?: FormRuleIndex;
  sharedFields?: Record<string, { inherited: SharedField[]; applied: SharedField[] }>;
}

export interface FormConfigEditorInput {
  repository: Pick<ReferenceRepositories, 'forms' | 'recordTypes' | 'workflows'> &
    Partial<Pick<ReferenceRepositories, 'namedQueries'>>;
  lookupConfig?: Pick<VocabConfig, 'external' | 'queries' | 'services'>;
  forms: Pick<Forms, 'registeredFormDefault' | 'buildClientFormConfig'>;
  validation: Pick<RecordValidation, 'testFormConfiguration'>;
  log: ILogger;
  validators: FormValidatorDefinition[];
  vocabulary: InlineVocabularyInput & {
    list(
      brandId: string,
      includeCounts?: boolean,
    ): Promise<Array<{ id: string; name: string; slug: string; count?: number }>>;
  };
  translationExists(key: string, locale: string, brand: string): boolean;
  reusableFormDefinitions?: ReusableFormDefinitions;
  translate(key: string, locale: string, brand: string, parameters?: Record<string, unknown>): unknown;
}

interface Stage {
  recordType: string;
  name: string;
  label: string;
  hidden: boolean;
  starting: boolean;
}

export interface TestFormOperation {
  configuration: unknown;
  metadata: unknown;
  operation?: string;
  recordType: string;
  stage?: string;
  targetStep?: string;
  role: string;
  additionalRoles?: string[];
}

function stageLabel(step: WorkflowDefinition): string {
  const workflow = step.config.workflow;
  return formObject(workflow) && typeof workflow.stageLabel === 'string' ? workflow.stageLabel : step.name;
}

function revision(form: FormDefinition): string {
  return createHash('sha256')
    .update(JSON.stringify([form.id, form.updatedAt]))
    .digest('hex');
}

function brandRoles(brand: BrandRow) {
  const names = new Set((brand.roles ?? []).map((role) => role.name));
  return [...names].sort((a, b) => a.localeCompare(b)).map((name) => ({ name }));
}

interface DraftPreviewSnapshot {
  readonly session: string;
  readonly brand: string;
  readonly portal: string;
  readonly expires: number;
  readonly configuration: Awaited<ReturnType<Forms['buildClientFormConfig']>>;
  readonly templates: TemplateCompileInput[];
  readonly sample: Record<string, unknown>;
}

export class FormConfigEditor {
  private readonly draftPreviews = new Map<string, DraftPreviewSnapshot>();

  constructor(private readonly input: FormConfigEditorInput) {}

  async list(brand: BrandRow) {
    const [forms, workflows, vocabularies] = await Promise.all([
      this.input.repository.forms.list(brand.id),
      this.workflows(brand.id),
      this.input.vocabulary.list(brand.id, true),
    ]);
    const reusable = this.input.reusableFormDefinitions ?? {};
    const vocabularyProviders = await Promise.all(
      vocabularies.map(async (vocabulary) => ({
        ...vocabulary,
        vocabularySearch: await vocabularyLookupSearch(
          this.input.vocabulary,
          brand.name ?? 'default',
          vocabulary.slug,
        ).catch(() => undefined),
      })),
    );
    const reusableNames = Object.keys(reusable).sort();
    const reusableFields = Object.fromEntries(
      reusableNames.flatMap((name) => {
        try {
          const fields = inspectSharedFields(reusable, name, this.input.log);
          return fields.length ? [[name, fields] as const] : [];
        } catch {
          return [];
        }
      }),
    );
    return {
      forms: forms
        .map((form) => this.summary(form, this.input.forms.registeredFormDefault(form.name), workflows))
        .sort((a, b) => a.name.localeCompare(b.name)),
      components: componentCatalog,
      roles: brandRoles(brand),
      expressionOperations: [RecordMetadataFetchExpressionOperation],
      validators: validatorCatalog(this.input.validators),
      vocabularies,
      layouts: [...FieldLayoutDefinitionMap.keys()].sort(),
      layoutSettings,
      models: [...FieldModelDefinitionMap.keys()].sort(),
      modelConfigKeys,
      reusableNames,
      reusableFields,
      lookupProviders: await lookupProviderCatalog(
        brand.id,
        this.input.lookupConfig,
        this.input.repository.namedQueries,
        vocabularyProviders,
      ),
    };
  }

  async get(brand: BrandRow, name: string, locale: string) {
    const [form, workflows] = await Promise.all([this.load(brand.id, name), this.workflows(brand.id)]);
    return this.detail(brand, form, this.input.forms.registeredFormDefault(name), workflows, locale);
  }

  async validate(
    brand: BrandRow,
    name: string,
    configuration: unknown,
    locale: string,
    arrangement?: unknown,
  ): Promise<FormConfigCheck> {
    if (arrangement !== undefined) {
      await this.load(brand.id, name);
      if (formObject(arrangement) && arrangement.kind === 'rule-projection')
        return this.checkRuleProjection(brand, configuration, arrangement);
      if (formObject(arrangement) && arrangement.kind === 'behaviour-compile')
        return this.checkBehaviour(brand, configuration, arrangement, locale);
      if (!isArrangementPreflight(arrangement)) throw new FormConfigEditorError(400, 'Invalid arrangement preflight.');
      assertJsonValue(configuration);
      assertJsonValue(arrangement.candidate);
      return {
        findings: await preflightFormArrangement(
          configuration,
          arrangement,
          this.input.log,
          this.input.reusableFormDefinitions,
        ),
        translations: {},
      };
    }
    const [form, workflows] = await Promise.all([this.load(brand.id, name), this.workflows(brand.id)]);
    return this.check(brand, form, configuration, workflows, locale);
  }

  private async checkBehaviour(
    brand: BrandRow,
    configuration: unknown,
    request: Record<string, unknown>,
    locale: string,
  ): Promise<FormConfigCheck> {
    assertJsonValue(configuration);
    const index = request.index;
    if (
      !formObject(configuration) ||
      !Array.isArray(configuration.behaviours) ||
      typeof index !== 'number' ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= configuration.behaviours.length
    ) {
      throw new FormConfigEditorError(400, 'Choose a behaviour in the draft.');
    }
    const findings = await behaviourCompileFindings(configuration, this.input.log, draftCompiler(), index);
    if (findings.length) return { findings, translations: {} };
    const translate = this.translationResolver(locale, brand.name ?? 'default');
    let rules: FormRuleIndex | undefined;
    lintFormConfig(configuration, String(configuration.name), new Map(), {
      translate,
      rules: (result) => {
        rules = result;
      },
    });
    if (!rules) return { findings, translations: {} };
    let projected: Set<string> | undefined;
    if (request.roles !== undefined) {
      const allowed = new Set(brandRoles(brand).map((role) => role.name));
      if (!Array.isArray(request.roles) || request.roles.some((role) => !allowed.has(role)))
        throw new FormConfigEditorError(400, 'Choose roles for this brand.');
      const behaviour = configuration.behaviours[index];
      const modes: FormModesConfig[] =
        formObject(behaviour) &&
        behaviour.condition === '::form.definition.ready' &&
        behaviour.runOnFormReady === true &&
        (behaviour.conditionKind === undefined || behaviour.conditionKind === 'jsonpointer')
          ? ['edit', 'view']
          : ['edit'];
      for (const mode of modes) {
        try {
          const form = await this.input.forms.buildClientFormConfig(
            { ...configuration, behaviours: [] } as unknown as FormConfigFrame,
            mode,
            request.roles,
            {},
            this.input.reusableFormDefinitions,
            brand.name ?? 'default',
            undefined,
            undefined,
            true,
            true,
            { preview: true },
          );
          projected ??= new Set<string>();
          walkFormConfig(form as unknown as Record<string, unknown>, (node, _at, slot) => {
            const origin = node.previewDefinition;
            if (slot && node.model && formObject(origin) && !origin.unavailable && typeof origin.pointer === 'string')
              projected!.add(origin.pointer);
          });
        } catch {
          findings.push({
            owner: '/behaviours/' + index,
            pointer: '/behaviours/' + index + '/condition',
            severity: 'warning',
            code: 'behaviour-projection-unavailable',
            message: `Check the available fields in Preview. ReDBox could not build the selected role’s ${mode === 'edit' ? 'Edit' : 'View'} form.`,
          });
        }
      }
    }
    analyseFormBehaviours(
      configuration,
      rules,
      findings,
      (_owner, node) => this.behaviourFieldLabel(node, translate),
      undefined,
      index,
      projected,
    );
    return { findings, translations: {} };
  }

  private behaviourFieldLabel(node: Record<string, unknown>, translate: (text: string) => string | undefined): string {
    const layout = formObject(node.layout) && formObject(node.layout.config) ? node.layout.config : {};
    const component = formObject(node.component) && formObject(node.component.config) ? node.component.config : {};
    const label = layout.label ?? component.label;
    return typeof label === 'string'
      ? (translate(label) ?? (label.startsWith('@') ? 'Field' : label))
      : typeof node.name === 'string'
        ? node.name
        : 'Field';
  }

  private async checkRuleProjection(
    brand: BrandRow,
    configuration: unknown,
    request: Record<string, unknown>,
  ): Promise<FormConfigCheck> {
    assertJsonValue(configuration);
    if (
      !formObject(configuration) ||
      typeof configuration.name !== 'string' ||
      !Array.isArray(configuration.componentDefinitions)
    )
      throw new FormConfigEditorError(400, 'Invalid form configuration for rule projection.');
    const availableRoles = new Set(brandRoles(brand).map((role) => role.name));
    const { roles, sources, target } = request;
    if (
      !Array.isArray(roles) ||
      !roles.length ||
      roles.some((role) => !availableRoles.has(role)) ||
      !Array.isArray(sources) ||
      sources.length < 1 ||
      sources.length > 3 ||
      sources.some(
        (source) =>
          !formObject(source) ||
          !Array.isArray(source.path) ||
          !source.path.length ||
          source.path.some((segment) => typeof segment !== 'string') ||
          !['string', 'boolean', 'number', 'date', 'code-list', 'tree'].includes(String(source.kind)),
      ) ||
      !formObject(target) ||
      typeof target.name !== 'string' ||
      (!target.edit && !target.view) ||
      [target.edit, target.view].some((value) => value !== undefined && typeof value !== 'string')
    )
      throw new FormConfigEditorError(400, 'Invalid rule projection request.');
    const proof = request as unknown as RuleProjectionPreflight;
    const findings: FormConfigFinding[] = [];
    for (const mode of ['edit', 'view'] as const) {
      const owner = proof.target[mode];
      if (!owner) continue;
      const reason = (message: string) =>
        findings.push({
          code: 'rule-projection-unavailable-' + mode,
          severity: 'warning',
          pointer: owner,
          message,
        });
      try {
        let bindings: Map<string, RuleValueKind[]> | undefined;
        const form = await this.input.forms.buildClientFormConfig(
          configuration as unknown as FormConfigFrame,
          mode,
          proof.roles,
          {},
          this.input.reusableFormDefinitions,
          brand.name ?? 'default',
          undefined,
          undefined,
          true,
          true,
          {
            preview: true,
            captureRuleBindings: (result) => {
              bindings = result;
            },
          },
        );
        let ruleMounted = false;
        walkFormConfig(form as unknown as Record<string, unknown>, (node, _at, slot) => {
          if (!slot) return;
          if (
            !formObject(node.previewDefinition) ||
            node.previewDefinition.pointer !== owner ||
            !Array.isArray(node.expressions) ||
            !Array.isArray(node.generatedRulePairs)
          )
            return;
          const rules = node.expressions;
          ruleMounted ||= node.generatedRulePairs.some(
            (index) => readGeneratedRulePair(rules, index, undefined, true)?.name === proof.target.name,
          );
        });
        if (!ruleMounted)
          reason(`The target rule is unavailable in ${mode === 'edit' ? 'Edit' : 'View'} for these roles.`);
        else if (
          proof.sources.some((source) => {
            const matches = bindings?.get(JSON.stringify(source.path));
            return matches?.length !== 1 || matches[0] !== source.kind;
          })
        )
          reason(
            `A source does not have the same stored answer shape in ${mode === 'edit' ? 'Edit' : 'View'} for these roles.`,
          );
      } catch {
        reason(`ReDBox could not check the ${mode === 'edit' ? 'Edit' : 'View'} projection for these roles.`);
      }
    }
    return { findings, translations: {} };
  }

  async save(brand: BrandRow, name: string, expectedRevision: string, configuration: unknown, locale: string) {
    const [form, workflows] = await Promise.all([this.load(brand.id, name), this.workflows(brand.id)]);
    this.assertRevision(form, expectedRevision);
    configuration = sanitizeNewFormContent(configuration, form.configuration);
    const check = await this.check(brand, form, configuration, workflows, locale);
    if (check.findings.some((finding) => finding.severity === 'error'))
      throw new FormConfigEditorError(422, 'Resolve the form configuration errors before saving.', check.findings);
    const defaults = this.input.forms.registeredFormDefault(name);
    return this.replace(brand, form, configuration, defaults, workflows, locale, check, true);
  }

  async reset(brand: BrandRow, name: string, expectedRevision: string, locale: string) {
    const [form, workflows] = await Promise.all([this.load(brand.id, name), this.workflows(brand.id)]);
    this.assertRevision(form, expectedRevision);
    const defaults = this.input.forms.registeredFormDefault(name);
    if (defaults === undefined) throw new FormConfigEditorError(409, 'This form has no registered default.');
    const check = await this.check(brand, form, defaults, workflows, locale);
    return this.replace(brand, form, defaults, defaults, workflows, locale, check);
  }

  private sharedFieldInspection(configuration: unknown): NonNullable<FormConfigCheck['sharedFields']> {
    const reusable = this.input.reusableFormDefinitions ?? {};
    const fields: NonNullable<FormConfigCheck['sharedFields']> = {};
    const inheritedByName = new Map<string, SharedField[]>();
    if (formObject(configuration))
      walkFormConfig(configuration, (node, at) => {
        if (!formObject(node.component) || node.component.class !== 'ReusableComponent' || !formObject(node.overrides))
          return;
        const name = node.overrides.reusableFormName;
        if (typeof name !== 'string' || !Object.hasOwn(reusable, name)) return;
        try {
          const inherited = inheritedByName.get(name) ?? inspectSharedFields(reusable, name, this.input.log);
          inheritedByName.set(name, inherited);
          const applied = inspectSharedFields(
            reusable,
            name,
            this.input.log,
            node as unknown as AvailableFormComponentDefinitionFrames,
          );
          fields[at] = { inherited, applied };
        } catch {
          // Unresolvable overrides stay available through the authored JSON.
        }
      });
    return fields;
  }

  async prepareDraftPreview(
    brand: BrandRow,
    portal: string,
    session: string,
    name: string,
    configuration: unknown,
    mode: FormModesConfig,
    roles: string[],
    sample: unknown,
    locale = 'en',
  ): Promise<{ token: string; limitations?: PreviewLimitations }> {
    const form = await this.load(brand.id, name);
    configuration = sanitizeNewFormContent(configuration, form.configuration);
    const availableRoles = new Set(brandRoles(brand).map((role) => role.name));
    if (roles.some((role) => !availableRoles.has(role)))
      throw new FormConfigEditorError(400, 'Choose roles for this brand.');
    if (sample !== undefined && !formObject(sample))
      throw new FormConfigEditorError(400, 'Sample record data must be a JSON object.');
    const translate = this.translationResolver(locale, brand.name ?? 'default');
    const findings = lintFormConfig(configuration, name, new Map(), {
      sharedFields: this.sharedFieldInspection(configuration),
      validators: this.input.validators,
      translate,
      reusableNames: new Set(Object.keys(this.input.reusableFormDefinitions ?? {})),
    });
    const compile = draftCompiler();
    findings.push(...draftSchemaFindings(configuration, translate, findings));
    if (formObject(configuration))
      findings.push(...(await behaviourCompileFindings(configuration, this.input.log, compile)));
    if (findings.some((finding) => preventsFormConfigPreview(finding, mode)))
      throw new FormConfigEditorError(422, 'Resolve the form configuration errors before previewing.', findings);

    let templates: RuleTemplateCompileInput[] = [];
    let authoredTemplateFailures: FormConfigFinding[] = [];
    let limitations: PreviewLimitations | undefined;
    let client: DraftPreviewSnapshot['configuration'];
    let metadata: Record<string, unknown>;
    try {
      client = await this.input.forms.buildClientFormConfig(
        configuration as FormConfigFrame,
        mode,
        roles,
        sample,
        this.input.reusableFormDefinitions,
        brand.name,
        undefined,
        undefined,
        false,
        true,
        {
          preview: true,
          captureTemplates: (entries) => {
            templates = entries;
          },
          captureAuthoredTemplates: (authored, entries) => {
            authoredTemplateFailures = projectedCompileFindings(
              configuration,
              authored,
              entries.filter((entry) => entry.kind === 'handlebars'),
              mode,
              translate,
              compile,
            );
          },
          capturePreviewLimitations: (result) => {
            limitations = result;
          },
        },
      );
      metadata = sample ?? (await new DataValueFormConfigVisitor(this.input.log).start({ form: client }));
    } catch (error) {
      const finding = constructionFinding(configuration, error, mode, translate, findings);
      throw new FormConfigEditorError(422, finding.message, [finding]);
    }
    const constructionFailures = projectedConstructionFailures(client, mode, this.input.validators).map((error) =>
      constructionFinding(configuration, error, mode, translate, findings),
    );
    constructionFailures.push(...projectedDuplicateNames(client, mode, configuration));
    if (constructionFailures.length)
      throw new FormConfigEditorError(422, constructionFailures[0].message, constructionFailures);
    const templateFailures = projectedCompileFindings(configuration, client, templates, mode, translate, compile);
    for (const finding of authoredTemplateFailures) {
      if (!templateFailures.some((current) => current.pointer === finding.pointer)) templateFailures.push(finding);
    }
    if (templateFailures.length) throw new FormConfigEditorError(422, templateFailures[0].message, templateFailures);
    const now = Date.now();
    for (const [token, snapshot] of this.draftPreviews) if (snapshot.expires <= now) this.draftPreviews.delete(token);
    const recent = [...this.draftPreviews].filter(([, snapshot]) => snapshot.session === session);
    // Bound both a single admin session and the whole process. Keep a few
    // snapshots so overlapping reloads and other editor tabs can finish.
    for (const [token] of recent.slice(0, Math.max(0, recent.length - 3))) this.draftPreviews.delete(token);
    while (this.draftPreviews.size >= 32) this.draftPreviews.delete(this.draftPreviews.keys().next().value!);
    const token = randomUUID();
    this.draftPreviews.set(token, {
      session,
      brand: brand.id,
      portal,
      expires: now + 120_000,
      configuration: client,
      templates,
      sample: metadata,
    });
    return { token, limitations };
  }

  getDraftPreview(brand: string, portal: string, session: string, token: string) {
    const snapshot = this.draftPreviews.get(token);
    const expired = snapshot !== undefined && snapshot.expires <= Date.now();
    if (expired) this.draftPreviews.delete(token);
    if (!snapshot || expired || snapshot.brand !== brand || snapshot.portal !== portal || snapshot.session !== session)
      throw new FormConfigEditorError(404, 'This preview has expired. Refresh the draft preview.');
    return snapshot;
  }

  private async simulationSample(
    brand: BrandRow,
    configuration: FormConfigFrame,
    metadata: Record<string, unknown>,
    roles: string[],
  ) {
    try {
      const effective = await new ConstructFormConfigVisitor(this.input.log).start({
        data: configuration,
        reusableFormDefs: this.input.reusableFormDefinitions,
        formMode: 'edit',
        record: metadata,
      });
      await new VocabInlineFormConfigVisitor(this.input.log, this.input.vocabulary).resolveVocabs(
        effective,
        brand.name ?? 'default',
        { includeHistoricalValues: true, resolveReferences: 'all' },
      );
      return applyDropdownSelections(simulationChoiceFields(effective.componentDefinitions, new Set(roles)), metadata);
    } catch {
      throw new FormConfigEditorError(422, 'ReDBox could not construct the draft form for this sample.');
    }
  }

  async test(brand: BrandRow, name: string, test: TestFormOperation, locale: string) {
    const [form, workflows] = await Promise.all([this.load(brand.id, name), this.workflows(brand.id)]);
    const { findings } = await this.check(brand, form, test.configuration, workflows, locale, false);
    if (findings.some((finding) => preventsFormConfigPreview(finding)))
      throw new FormConfigEditorError(422, 'Resolve the form configuration errors before testing.', findings);
    if (!formObject(test.metadata)) throw new FormConfigEditorError(400, 'Sample record data must be a JSON object.');
    const summary = this.summary(form, undefined, workflows);
    if (!summary.recordTypes.includes(test.recordType))
      throw new FormConfigEditorError(400, 'Choose a record type that uses this form.');
    const steps = workflows.get(test.recordType) ?? [];
    const current = test.stage
      ? steps.find((step) => step.name === test.stage && step.config.form === name)
      : (steps.find((step) => step.config.form === name && step.starting) ??
        steps.find((step) => step.config.form === name));
    if (test.stage && !current) throw new FormConfigEditorError(400, 'Choose a workflow stage that uses this form.');
    if (test.targetStep && !steps.some((step) => step.name === test.targetStep))
      throw new FormConfigEditorError(400, 'Choose a configured target stage.');
    const sample = await this.simulationSample(brand, test.configuration as FormConfigFrame, test.metadata, [
      test.role,
      ...(test.additionalRoles ?? []),
    ]);
    const patternDescriptions = new WeakMap<RecordSaveIssue, string>();
    const formValidatorMessages = new WeakMap<RecordSaveIssue, string>();
    // Simulate an update to the draft form. A production transition can select a different form.
    const result = await this.input.validation.testFormConfiguration(
      {
        candidate: {
          metadata: sample,
          metaMetadata: { form: name, brandId: brand.id, type: test.recordType },
          ...(current ? { workflow: { stage: current.name } } : {}),
        },
        writeKind: 'update',
        actor: { authenticated: true, roles: [test.role, ...(test.additionalRoles ?? [])] },
        validationOperation: test.operation,
        targetStep: test.targetStep,
        currentStep: current?.name,
        requestParameters: { recordType: test.recordType, ...(test.targetStep ? { targetStep: test.targetStep } : {}) },
      },
      { id: form.id, name, branding: brand.id, configuration: test.configuration as FormConfigFrame },
      (issue, text, kind) => {
        if (kind === 'form-validator-message') formValidatorMessages.set(issue, text);
        else patternDescriptions.set(issue, text);
      },
    );
    const localize = (issue: RecordSaveIssue) => {
      const brandName = brand.name ?? 'default';
      const key = issue.message.startsWith('@') ? this.translationKey(issue.message, locale, brandName) : undefined;
      const description = patternDescriptions.get(issue);
      const parameters = description === undefined ? issue.params : { ...issue.params, description };
      const message =
        formValidatorMessages.get(issue) ??
        (key ? this.input.translate(key, locale, brandName, parameters) : undefined);
      return {
        ...issue,
        message: typeof message === 'string' ? message : issue.message,
        ...(issue.message === '@validator-error-required-retired-choice' ? { reason: 'retired-choice' as const } : {}),
      };
    };
    return {
      status: result.status,
      mode: result.mode,
      shouldBlock: result.shouldBlock,
      diagnostics: result.diagnostics,
      blockingErrors: result.status === 'resolved' ? result.blockingErrors.map(localize) : [],
      advisoryErrors: result.status === 'resolved' ? result.advisoryErrors.map(localize) : [],
      effectiveGroups: result.status === 'resolved' ? result.effectiveGroups : [],
      advisoryGroups: result.status === 'resolved' ? result.advisoryGroups : [],
      ...(result.status === 'resolved' && result.requiredConditions?.length
        ? {
            requiredConditions: result.requiredConditions.map((condition) => ({
              ...condition,
              message:
                (condition.pass === 'advisory' ? 'Advisory · ' : '') +
                {
                  applies: 'Required applies',
                  skipped: 'Condition not met · Required skipped',
                  invalid: 'Condition unavailable · Required applies',
                  'group-excluded': 'Validation group inactive · Required skipped',
                }[condition.status],
            })),
          }
        : {}),
    };
  }

  private async load(brand: string, name: string): Promise<FormDefinition> {
    if (!RECORD_VALIDATION_REFERENCE_PATTERN.test(name)) throw new FormConfigEditorError(400, 'Invalid form name.');
    const form = await this.input.repository.forms.findByName(name, brand);
    if (!form) throw new FormConfigEditorError(404, 'This form is unavailable for the selected brand.');
    return form;
  }

  private async workflows(brand: string): Promise<Map<string, WorkflowDefinition[]>> {
    const types = await this.input.repository.recordTypes.listForBrand(brand, ['id', 'name']);
    return new Map(
      await Promise.all(
        types.map(
          async (type) => [type.name, await this.input.repository.workflows.listForRecordType(type.id)] as const,
        ),
      ),
    );
  }

  private summary(form: FormDefinition, defaults: unknown, workflows: ReadonlyMap<string, WorkflowDefinition[]>) {
    const stages: Stage[] = [];
    const recordTypes = new Set<string>();
    for (const [recordType, steps] of workflows)
      for (const step of steps) {
        if (step.config.form !== form.name && step.form !== form.id) continue;
        recordTypes.add(recordType);
        stages.push({
          recordType,
          name: step.name,
          hidden: step.hidden,
          starting: step.starting,
          label: stageLabel(step),
        });
      }
    if (formObject(form.configuration) && typeof form.configuration.type === 'string' && form.configuration.type)
      recordTypes.add(form.configuration.type);
    return {
      name: form.name,
      recordTypes: [...recordTypes].sort(),
      stages,
      source: defaults === undefined ? 'database' : 'registered',
      overridden: defaults !== undefined && !isDeepStrictEqual(form.configuration, defaults),
    };
  }

  private async detail(
    brand: BrandRow,
    form: FormDefinition,
    defaults: unknown,
    workflows: Map<string, WorkflowDefinition[]>,
    locale: string,
    check?: FormConfigCheck,
  ) {
    const summary = this.summary(form, defaults, workflows);
    return {
      ...summary,
      configuration: form.configuration,
      defaultConfiguration: defaults,
      revision: revision(form),
      workflowStages: [...workflows]
        .filter(([type]) => summary.recordTypes.includes(type))
        .flatMap(([recordType, steps]) =>
          steps.map((step) => ({
            recordType,
            name: step.name,
            label: stageLabel(step),
          })),
        ),
      ...(check ?? (await this.check(brand, form, form.configuration, workflows, locale))),
    };
  }

  private async check(
    brand: BrandRow,
    form: FormDefinition,
    configuration: unknown,
    workflows: ReadonlyMap<string, WorkflowDefinition[]>,
    locale: string,
    construct = true,
  ): Promise<FormConfigCheck> {
    const contexts = new Map(
      [...workflows]
        .filter(([, steps]) => steps.some((step) => step.config.form === form.name || step.form === form.id))
        .map(([type, steps]) => [type, new Set(steps.map((step) => step.name))]),
    );
    if (!contexts.size && formObject(form.configuration) && typeof form.configuration.type === 'string') {
      const type = form.configuration.type;
      if (workflows.has(type)) contexts.set(type, new Set(workflows.get(type)?.map((step) => step.name)));
    }
    const brandName = brand.name ?? 'default';
    const resolve = this.translationResolver(locale, brandName);
    const reusable = this.input.reusableFormDefinitions ?? {};
    const sharedFields = this.sharedFieldInspection(configuration);
    let hasLookup = false;
    const references = new Map<string, string>();
    const lookupVocabulary = new Map<string, { reference: string; config: Record<string, unknown> }>();
    const requiredVocabularies = new Map<
      string,
      Array<{ at: string; tree: boolean; leafOnly: boolean; maxDepth: number }>
    >();
    if (formObject(configuration)) {
      walkFormConfig(configuration, (node, at) => {
        const component = node.component;
        if (formObject(component) && component.class === 'TypeaheadInputComponent') {
          hasLookup = true;
          const config = component.config;
          if (formObject(config) && config.sourceType === 'vocabulary' && typeof config.vocabRef === 'string')
            lookupVocabulary.set(at, { reference: config.vocabRef, config });
        }
        if (
          !formObject(component) ||
          typeof component.class !== 'string' ||
          !vocabularyChoiceComponents.has(component.class)
        )
          return;
        const config = component.config;
        if (!formObject(config) || typeof config.vocabRef !== 'string' || !config.vocabRef.trim()) return;
        const reference = config.vocabRef.trim();
        references.set(at + '/component/config/vocabRef', reference);
        const model = formObject(node.model) ? node.model.config : undefined;
        if (
          config.booleanMode === true ||
          !formObject(model) ||
          !Array.isArray(model.validators) ||
          !model.validators.some(
            (rule) =>
              formObject(rule) &&
              rule.class === 'required' &&
              isActiveRequiredRule({ class: rule.class, config: formObject(rule.config) ? rule.config : undefined }),
          )
        )
          return;
        const fields = requiredVocabularies.get(reference) ?? [];
        fields.push({
          at,
          tree: component.class === 'CheckboxTreeComponent',
          leafOnly: config.leafOnly !== false,
          maxDepth: Number(config.maxDepth) || 0,
        });
        requiredVocabularies.set(reference, fields);
      });
    }
    const vocabularyAvailability = new Map<string, boolean | undefined>();
    const vocabularySearch = new Map<string, Awaited<ReturnType<typeof vocabularyLookupSearch>>>();
    const inliner = new VocabInlineFormConfigVisitor(this.input.log, this.input.vocabulary);
    await Promise.all(
      [...requiredVocabularies].map(async ([reference, fields]) => {
        const results = await inliner.choiceAvailability(brandName, reference, fields);
        fields.forEach(({ at }, index) => vocabularyAvailability.set(at, results[index]));
      }),
    );
    const pendingSearches = new Map<string, ReturnType<typeof vocabularyLookupSearch>>();
    await Promise.all(
      [...lookupVocabulary].map(async ([pointer, { reference, config }]) => {
        const key = JSON.stringify([
          reference,
          config.valueMode,
          config.labelField,
          config.valueField,
          config.optionObjectFields,
          !!config.labelTemplate,
        ]);
        const pending =
          pendingSearches.get(key) ??
          vocabularyLookupSearch(this.input.vocabulary, brandName, reference, config).catch(() => undefined);
        pendingSearches.set(key, pending);
        vocabularySearch.set(pointer, await pending);
      }),
    );
    let rules: FormRuleIndex | undefined;
    const ruleChoiceChecks = new Map<string, RuleChoiceCheck[]>();
    const lookupProviders =
      hasLookup && this.input.lookupConfig
        ? await lookupProviderCatalog(
            brand.id,
            this.input.lookupConfig,
            this.input.repository.namedQueries,
            await this.input.vocabulary.list(brand.id, false),
          )
        : undefined;
    const findings = lintFormConfig(configuration, form.name, contexts, {
      previousConfigurations: [...new Set([form.configuration, this.input.forms.registeredFormDefault(form.name)])],
      lookupProviders,
      reusableNames: new Set(Object.keys(reusable)),
      sharedFields,
      rules: (index) => {
        rules = index;
      },
      vocabularyAvailability,
      vocabularySearch,
      checkVocabulary: (check) => {
        const checks = ruleChoiceChecks.get(check.reference) ?? [];
        checks.push(check);
        ruleChoiceChecks.set(check.reference, checks);
      },
      roles: new Set(brandRoles(brand).map((role) => role.name)),
      validators: this.input.validators,
      translationExists: (token) => resolve(token) !== undefined,
      translate: (token) => resolve(token),
      stageLabel: (key) => {
        const step = [...contexts.keys()]
          .flatMap((type) => workflows.get(type) ?? [])
          .find((step) => step.name === key);
        return step ? (resolve(stageLabel(step)) ?? stageLabel(step)) : key;
      },
    });
    for (const [reference, checks] of ruleChoiceChecks) {
      const results = await inliner.ruleChoiceAvailability(brandName, reference, checks).catch(() => []);
      checks.forEach((check, i) => {
        if (results[i]?.available === false) findings.push(unavailableRuleChoice(check, results[i]?.label));
      });
    }
    if (references.size) {
      const vocabularies = await this.input.vocabulary.list(brand.id);
      const available = new Set(vocabularies.flatMap((vocabulary) => [vocabulary.id, vocabulary.slug]));
      for (const [pointer, reference] of references) {
        if (!available.has(reference))
          findings.push({
            pointer,
            code: 'unknown-vocabulary',
            severity: 'warning',
            message: `Vocabulary “${reference}” is unavailable.`,
          });
      }
    }
    const compile = draftCompiler();
    if (construct) {
      const schema = draftSchemaFindings(configuration, resolve, findings);
      for (const finding of schema) {
        const warning = findings.findIndex(
          (previous) => previous.pointer === finding.pointer && previous.severity === 'warning',
        );
        if (warning < 0) findings.push(finding);
        else if (finding.severity === 'error') findings[warning] = finding;
      }
      if (formObject(configuration))
        findings.push(...(await behaviourCompileFindings(configuration, this.input.log, compile)));
    }
    const presentations: FormPresentations = {};
    if (construct && formObject(configuration) && Array.isArray(configuration.componentDefinitions)) {
      const roles = brandRoles(brand).map((role) => [role.name]);
      if (!roles.length) roles.push([]);
      if (
        roles.length > 1 &&
        findings.some((finding) => finding.code === 'duplicate-field-name' && finding.severity === 'warning')
      )
        roles.push(roles.flat());
      const failures = new Map<string, FormConfigFinding>();
      for (const mode of ['edit', 'view'] as const) {
        for (const role of roles) {
          const locate = (error: unknown) => {
            const finding = constructionFinding(configuration, error, mode, resolve, findings);
            const key = JSON.stringify([finding.pointer, finding.message]);
            const previous = failures.get(key);
            failures.set(key, previous && previous.mode !== mode ? { ...finding, mode: undefined } : finding);
            return finding;
          };
          let templates: RuleTemplateCompileInput[] = [];
          let authoredTemplateFailures: FormConfigFinding[] = [];
          const effective = await inspectFormProjection(
            configuration as unknown as FormConfigFrame,
            (source) =>
              this.input.forms.buildClientFormConfig(
                { ...source, behaviours: undefined },
                mode,
                role,
                undefined,
                this.input.reusableFormDefinitions,
                brandName,
                undefined,
                undefined,
                false,
                true,
                {
                  locateConstruction: true,
                  captureTemplates: (entries) => {
                    templates = entries;
                  },
                  captureAuthoredTemplates: (authored, entries) => {
                    authoredTemplateFailures = projectedCompileFindings(
                      configuration,
                      authored,
                      entries.filter((entry) => entry.kind === 'handlebars'),
                      mode,
                      resolve,
                      compile,
                    );
                  },
                },
              ),
            locate,
          );
          if (!effective) continue;
          collectFormPresentations(effective, mode, presentations);
          projectedConstructionFailures(effective, mode, this.input.validators).forEach(locate);
          for (const finding of [
            ...projectedDuplicateNames(effective, mode, configuration),
            ...projectedCompileFindings(configuration, effective, templates, mode, resolve, compile),
            ...authoredTemplateFailures,
          ]) {
            const key = JSON.stringify([finding.pointer, finding.message]);
            const earlier = failures.get(key);
            failures.set(key, earlier && earlier.mode !== finding.mode ? { ...finding, mode: undefined } : finding);
          }
        }
      }
      for (const failure of failures.values()) {
        const current = findings.findIndex(
          (finding) => finding.pointer === failure.pointer && (!finding.mode || finding.mode === failure.mode),
        );
        if (current >= 0) {
          if (findings[current].severity === 'warning') findings[current] = failure;
        } else if (failure.pointer || !findings.some((finding) => preventsFormConfigPreview(finding, failure.mode))) {
          findings.push(failure);
        }
      }
    }
    let answerKinds: FormConfigCheck['answerKinds'];
    if (construct && !findings.some((finding) => finding.severity === 'error')) {
      try {
        const build = (source: unknown) =>
          new ConstructFormConfigVisitor(this.input.log).start({
            data: source as FormConfigFrame,
            reusableFormDefs: this.input.reusableFormDefinitions,
            formMode: 'edit',
            record: {},
            preview: true,
            preserveDefaultValues: true,
          });
        const effective = await build(configuration);
        let previous: unknown = null;
        if (hasCalculatedAnswerCandidate(effective)) {
          if (configuration === form.configuration) previous = effective;
          else {
            // If the previous form cannot be interpreted, answer history is unknown.
            try {
              previous = await build(form.configuration);
            } catch {
              previous = undefined;
            }
          }
        }
        const editing = analyseFormAnswerEditing(configuration, effective, previous, resolve);
        answerKinds = editing.answerKinds;
        findings.push(...editing.findings);
        // Reusable definitions can introduce rules and validation policy after the source walk.
        const effectiveOwners = new Map<string, string>();
        if (formObject(effective))
          walkFormConfig(effective, (node, pointer) => {
            const provenance = node.previewDefinition;
            if (formObject(provenance) && typeof provenance.pointer === 'string')
              effectiveOwners.set(pointer, provenance.pointer);
          });
        const expanded: Array<[string, FormRuleIndex['sources'][string]]> = [];
        const effectiveFindings = lintFormConfig(effective, form.name, contexts, {
          translate: resolve,
          rules: (index) => {
            for (const [pointer, source] of Object.entries(index.sources)) {
              const owner = effectiveOwners.get(pointer);
              if (owner && JSON.stringify(rules?.sources[owner]) !== JSON.stringify(source))
                expanded.push([owner, source]);
            }
          },
        });
        if (expanded.length && rules) {
          const authored = lintFormConfig(configuration, form.name, contexts, {
            translate: resolve,
            rules: (index) => {
              rules = index;
            },
            expandedRuleSources: expanded,
          });
          for (let index = findings.length - 1; index >= 0; index--) {
            if (findings[index].code === 'rule-reference-missing') findings.splice(index, 1);
          }
          findings.push(...authored.filter((finding) => finding.code === 'rule-reference-missing'));
        }
        for (const finding of effectiveFindings) {
          if (findings.some((existing) => existing.code === finding.code && existing.message === finding.message))
            continue;
          if (finding.code === 'rule-cannot-compile') {
            const owner = effectiveOwners.get(finding.owner ?? '') ?? '';
            findings.push({ ...finding, owner, pointer: owner });
          } else if (
            ['advisory-membership', 'advisory-groups', 'browser-only-expression', 'group-overlap'].includes(
              finding.code,
            )
          ) {
            findings.push({ code: finding.code, severity: finding.severity, pointer: '', message: finding.message });
          }
        }
      } catch (error) {
        findings.push(constructionFinding(configuration, error, 'edit', resolve, findings));
      }
    }
    if (rules && formObject(configuration) && configuration.behaviours !== undefined) {
      rules.behaviours = analyseFormBehaviours(
        configuration,
        rules,
        findings,
        (_owner, node) => this.behaviourFieldLabel(node, resolve),
        answerKinds,
      );
      const behaviourWarnings = new Set(
        findings
          .filter((finding) => finding.code === 'behaviour-disabled-stored-answer')
          .map((finding) => JSON.stringify([finding.pointer, finding.repair?.owner])),
      );
      for (let index = findings.length - 1; index >= 0; index--) {
        const finding = findings[index];
        if (
          finding.code === 'disabled-stored-answer' &&
          behaviourWarnings.has(JSON.stringify([finding.pointer, finding.owner]))
        )
          findings.splice(index, 1);
      }
    }
    const workflowLabels = [...contexts.keys()].flatMap((type) => (workflows.get(type) ?? []).map(stageLabel));
    return {
      findings,
      presentations,
      ...(answerKinds ? { answerKinds } : {}),
      ...(rules ? { rules } : {}),
      ...(Object.keys(sharedFields).length ? { sharedFields } : {}),
      translations: this.translations(
        [
          configuration,
          sharedFields,
          workflowLabels,
          this.input.validators.map((rule) => rule.message),
          formLengthMessages.minLength.items,
          formLengthMessages.maxLength.items,
        ],
        resolve,
      ),
    };
  }

  private translationResolver(locale: string, brand: string) {
    const translated = new Map<string, string | undefined>();
    return (token: string): string | undefined => {
      if (!translated.has(token)) {
        const key = this.translationKey(token, locale, brand);
        const text = key === undefined ? undefined : this.input.translate(key, locale, brand);
        translated.set(token, typeof text === 'string' ? text : undefined);
      }
      return translated.get(token);
    };
  }

  private translationKey(token: string, locale: string, brand: string): string | undefined {
    // Stored branding bundles can retain the @ prefix. Older bundles omit it.
    return [token, token.slice(1)].find((key) => this.input.translationExists(key, locale, brand));
  }

  private translations(configuration: unknown, resolve: (token: string) => string | undefined): Record<string, string> {
    const resolved = new Map<string, string>();
    const visited = new Set<string>();
    const collect = (node: unknown): void => {
      if (typeof node === 'string' && formTranslationKey.test(node) && !visited.has(node)) {
        visited.add(node);
        const text = resolve(node);
        if (typeof text === 'string') resolved.set(node, text);
      } else if (Array.isArray(node) || formObject(node)) Object.values(node).forEach(collect);
    };
    collect(configuration);
    return Object.fromEntries(resolved);
  }

  private assertRevision(form: FormDefinition, expected: string) {
    if (revision(form) !== expected)
      throw new FormConfigEditorError(409, 'This form changed. Reload it before saving.');
  }

  private async replace(
    brand: BrandRow,
    form: FormDefinition,
    next: unknown,
    defaults: unknown,
    workflows: Map<string, WorkflowDefinition[]>,
    locale: string,
    check: FormConfigCheck,
    save = false,
  ) {
    if (!formObject(next)) throw new FormConfigEditorError(422, 'The form definition must be an object.');
    assertJsonValue(next);
    const configuration = next;
    const updated = await this.input.repository.forms.replaceConfiguration(
      form,
      configuration,
      save && !isDeepStrictEqual(configuration, defaults),
    );
    if (!updated) throw new FormConfigEditorError(409, 'This form changed. Reload it before saving.');
    return this.detail(brand, updated, defaults, workflows, locale, check);
  }
}
