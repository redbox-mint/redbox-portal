import { emitMigration, migrationHelperSource } from './migration-emitter';
import { TemplateFormConfigVisitor } from './template.visitor';
import { verifyMigrationTemplates, MigrationTemplateVisitor } from './migration-verification';
import fs from 'fs';
import {
  FormConfigFrame, FormModesConfig, TypeaheadInputPermissiveFieldComponentConfigOutline,
  formValidatorsSharedDefinitions,
  ILogger, PropertiesHelper, QuestionTreeFieldComponentConfigFrame, ReusableFormDefinitions
} from '@researchdatabox/sails-ng-common';
import {MigrationV4ToV5FormConfigVisitor} from './migrate-config-v4-v5.visitor';
import {ConstructFormConfigVisitor} from './construct.visitor';
import {ValidatorFormConfigVisitor} from './validator.visitor';
import {ClientFormConfigVisitor} from './client.visitor';
import {VocabInlineFormConfigVisitor} from './vocab-inline.visitor';
import {AttachmentFieldsVisitor} from './attachment-fields.visitor';
import {reusableFormDefinitions} from '../config';
import type { VocabConfig } from '../config/vocab.config';
import {cloneDeep as _cloneDeep} from 'lodash';
import {QuestionTreeHelper} from "@researchdatabox/sails-ng-common";


export interface OfflineLookupInventory {
  vocabRefs: ReadonlySet<string>;
  queryIds: ReadonlySet<string>;
  providerIds?: ReadonlySet<string>;
  serviceIds?: ReadonlySet<string>;
}

/** Supply the merged core and hook vocab config, plus local vocabulary slugs. */
export function buildOfflineLookupInventory(
  vocab: Partial<Pick<VocabConfig, 'queries' | 'external' | 'services'>>,
  vocabRefs: Iterable<string>
) {
  const ids = (registry: Record<string, unknown> = {}) => new Set(
    Object.keys(registry).filter(id => registry[id] != null)
  );
  return {
    vocabRefs: new Set(vocabRefs),
    queryIds: ids(vocab.queries),
    providerIds: ids(vocab.external),
    serviceIds: ids(vocab.services),
  };
}

export interface MigrationVerificationOptions {
  branding?: string;
  portal?: string;
  reusableFormDefs?: ReusableFormDefinitions;
  offline?: OfflineLookupInventory;
}

function hasTreeChoiceSource(config: Record<string, unknown>, vocabulary: boolean): boolean {
  // Inline hydration replaces treeData before Angular receives the field.
  if (vocabulary && config.inlineVocab === true) return true;
  const deferred = vocabulary && !config.inlineVocab;
  const seen = new Set<string>();
  function selectable(nodes: unknown, depth: number): boolean {
    if (!Array.isArray(nodes)) return false;
    return nodes.some(node => {
      const id = String(node?.id ?? '').trim();
      if (!id || seen.has(id)) return false;
      seen.add(id);
      const branch = node.hasChildren || node.children?.length;
      const hasValue = String(node.notation ?? '').trim() || String(node.value ?? '').trim();
      if (hasValue && !node.disabled && (!branch || config.leafOnly === false)) return true;
      if (typeof config.maxDepth === 'number' && config.maxDepth > 0 && depth >= config.maxDepth) return false;
      // Expanding a deferred branch requests children, even for static roots.
      return (deferred && Boolean(branch)) || selectable(node.children, depth + 1);
    });
  }
  // Only an empty normalized root list triggers Angular's initial request.
  return selectable(config.treeData, 1) || (deferred && seen.size === 0);
}

function hasChoiceSource(component: unknown, config: Record<string, unknown>): boolean {
  const vocabulary = typeof config.vocabRef === 'string' && config.vocabRef.trim() !== '';
  const options = Array.isArray(config.options) ? config.options : [];
  const enabled = config.enabledOptionValues;
  const selectable = (value: unknown) => typeof value === 'string' && value.trim() !== '' &&
    (!Array.isArray(enabled) || enabled.includes(value));
  switch (component) {
    case 'CheckboxTreeComponent':
      return hasTreeChoiceSource(config, vocabulary);
    case 'CheckboxWithDetailsComponent':
    case 'CheckboxInputComponent':
    case 'RadioInputComponent':
    case 'DropdownInputComponent':
      // Boolean checkboxes synthesize their own option. Only checkboxes with
      // details can fetch flat vocabulary entries without inline hydration.
      if (vocabulary && (config.inlineVocab === true ||
          (component === 'CheckboxWithDetailsComponent' && config.options === undefined))) {
        // Offline inventories identify vocabularies, not their individual entries.
        return !Array.isArray(enabled) || enabled.some(selectable);
      }
      if (component === 'CheckboxInputComponent' && config.booleanMode === true && !options.length) return selectable('true');
      return options.some(option => selectable(option?.value) && !option.disabled &&
        (component !== 'CheckboxWithDetailsComponent' || !option.historical));
    default:
      return true;
  }
}

function checkOfflineReferences(form: FormConfigFrame, inventory: OfflineLookupInventory) {
  const seen = new WeakSet<object>();
  const configurationErrors: string[] = [];
  const inventoryErrors: string[] = [];
  function visit(definition: unknown) {
    if (!definition || typeof definition !== 'object' || seen.has(definition)) return;
    seen.add(definition);
    if (Array.isArray(definition)) return definition.forEach(visit);
    if (!('component' in definition)) return;
    const component = definition.component;
    if (!component || typeof component !== 'object' || !('config' in component)) return;
    const value = component.config;
    const componentClass = 'class' in component ? component.class : undefined;
    const typeahead = componentClass === 'TypeaheadInputComponent';
    const name = 'name' in definition ? String(definition.name) : String(componentClass);
    if (!hasChoiceSource(componentClass, (value ?? {}) as Record<string, unknown>)) {
      configurationErrors.push(`${name}: ${componentClass} has no selectable options or loadable vocabulary`);
    }
    if (typeahead) {
      const errors = ValidatorFormConfigVisitor.typeaheadConfigurationErrors(
        value as TypeaheadInputPermissiveFieldComponentConfigOutline | undefined
      );
      for (const error of errors) configurationErrors.push(`${name}: ${error.class}`);
    }
    if (!value || typeof value !== 'object') return;
    const sourceType = 'sourceType' in value ? value.sourceType : undefined;
    const vocabRef = 'vocabRef' in value ? value.vocabRef : undefined;
    // Resolve only the alias for the selected source. A named query may
    // carry a domain label in vocabRef without using a local vocabulary.
    function requireId(raw: unknown, ids: ReadonlySet<string> | undefined, kind: string) {
      const id = typeof raw === 'string' ? raw.trim() : '';
      if (!id || !ids?.has(id)) inventoryErrors.push(`Unknown ${kind}: ${id}`);
    }
    if (sourceType === 'namedQuery') {
      requireId(Reflect.get(value, 'queryId'), inventory.queryIds, 'named query');
    } else if (typeahead && sourceType === 'external') {
      requireId(Reflect.get(value, 'provider'), inventory.providerIds, 'external provider');
    } else if (typeahead && sourceType === 'service') {
      requireId(Reflect.get(value, 'serviceId'), inventory.serviceIds, 'service lookup');
    } else if (sourceType === 'vocabulary' || (!typeahead && vocabRef)) {
      requireId(vocabRef, inventory.vocabRefs, 'vocabulary');
    }
    // Model defaults and static option values can also carry sourceType.
    // Follow only slots that contain form component definitions.
    for (const slot of ['componentDefinitions', 'elementTemplate', 'tabs', 'panels', 'headerActions', 'detailFields']) {
      visit(Reflect.get(value, slot));
    }
    if ('detailFieldsByValue' in value && value.detailFieldsByValue && typeof value.detailFieldsByValue === 'object') {
      Object.values(value.detailFieldsByValue).forEach(visit);
    }
  }
  visit(form.componentDefinitions);
  if (configurationErrors.length) throw new Error(`Invalid component configuration: ${configurationErrors.join('; ')}`);
  if (inventoryErrors.length) throw new Error(inventoryErrors.join('; '));
}

export async function migrateFormConfigVerify(
  formConfig: FormConfigFrame, logger: ILogger,
  lookupScope?: MigrationVerificationOptions
) {
  console.log(`ℹ️ Run form visitors to confirm migrated config is valid.`);

  let editPointers: MigrationTemplateVisitor | undefined;
  const edit = await verifyMode('edit');
  await verifyMode('view');
  return edit;

  async function verifyMode(formMode: 'edit' | 'view') {
    const record = formMode === 'view' ? { title: 'Example' } : undefined;
    const constructVisitor = new ConstructFormConfigVisitor(logger);
    const constructResult = await constructVisitor.start({
      data: _cloneDeep(formConfig), formMode, record, reusableFormDefs: lookupScope?.reusableFormDefs ?? reusableFormDefinitions
    });

    // Dev-tools also verifies forms without Sails. Only inspect saved queries when
    // runtime services exist or the caller explicitly requests a tooling scope.
    const runtimeLookupsAvailable = typeof sails !== 'undefined' &&
      Boolean(sails?.config?.auth?.defaultBrand && sails?.config?.auth?.defaultPortal) &&
      typeof BrandingService !== 'undefined' && typeof BrandingService.getBrand === 'function' &&
      typeof FormVocabularyService !== 'undefined' && typeof FormVocabularyService.inspectNamedQueryLookup === 'function' &&
      typeof NamedQueryService !== 'undefined' && typeof NamedQueryService.getNamedQueryConfig === 'function' &&
      typeof RecordGraphqlService !== 'undefined' && typeof RecordGraphqlService.getBootstrapReadSchema === 'function';
    if (lookupScope?.offline) {
      checkOfflineReferences(constructResult, lookupScope.offline);
    } else if (formMode === 'edit' && (lookupScope?.branding || lookupScope?.portal || runtimeLookupsAvailable)) {
      await new VocabInlineFormConfigVisitor(logger).resolveVocabs(constructResult, lookupScope?.branding, {
        portal: lookupScope?.portal,
        validateLookupsOnly: true,
      });
    } else if (formMode === 'edit') {
      logger.warn('Named-query lookup compatibility is unverified in offline config tooling.');
    }

    const templateVisitor = new TemplateFormConfigVisitor(logger);
    await verifyMigrationTemplates(await templateVisitor.start({ form: constructResult }));

    const validatorVisitor = new ValidatorFormConfigVisitor(logger);
    await validatorVisitor.start({
      form: constructResult,
      validatorDefinitions: formValidatorsSharedDefinitions
    });

    const attachmentFieldsVisitor = new AttachmentFieldsVisitor(logger);
    await attachmentFieldsVisitor.start(constructResult);

    // Client visitor mutates/prunes the supplied form config. Run it on a clone so
    // downstream verification steps operate on the full constructed form.
    const clientVisitor = new ClientFormConfigVisitor(logger);
    const clientForm = await clientVisitor.start({
      form: _cloneDeep(constructResult),
      formMode,
      reusableFormDefs: lookupScope?.reusableFormDefs ?? reusableFormDefinitions,
      userRoles: ['Admin', 'Librarians', 'Researcher', 'Guest'],
    });

    const pointers = new MigrationTemplateVisitor(logger);
    if (formMode === 'edit') editPointers = pointers;
    else pointers.editPointers = editPointers;
    await verifyMigrationTemplates(await pointers.start({ form: clientForm }));
    pointers.verifyPointers();
    return constructResult;
  }
}

// Trusted CommonJS only. Evict locally loaded dependencies as well as the entry point.
function loadLegacy(inputPath: string) {
  const entry = require.resolve(inputPath);
  const before = new Set(Object.keys(require.cache));
  delete require.cache[entry];
  try {
    return require(entry);
  } finally {
    delete require.cache[entry];
    for (const file of Object.keys(require.cache)) {
      if (!before.has(file) && !file.includes('/node_modules/')) delete require.cache[file];
    }
  }
}

export async function migrateFormConfigFile(
  migrateVisitor: MigrationV4ToV5FormConfigVisitor,
  inputPath: string,
  outputFormat?: string | null,
  helpers = false
) {
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Input file does not exist: ${inputPath}`);
  }

  const v4FormConfig = loadLegacy(inputPath);
  const migrated = await migrateVisitor.start({data: v4FormConfig});

  let tsContent: string;
  if (outputFormat === 'cjs') {
    tsContent = `const dataClassification = require("./data-classification");
const QuestionTreeOutcomeInfoKey = 'questiontree-outcome-info';
module.exports = ${JSON.stringify(migrated, null, 2)};`;
  } else {
    tsContent = emitMigration(migrated, helpers);
  }
  if (helpers && outputFormat === 'cjs') throw Error('--helpers requires TypeScript output');

  return {
    migrated,
    helperSource: helpers ? migrationHelperSource : undefined,
    tsContent,
  };
}

export function migrateDataClassification(
  migrateVisitor: MigrationV4ToV5FormConfigVisitor,
  inputPath: string,
  outputFormat?: string | null
) {
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Input file does not exist: ${inputPath}`);
  }

  const v4InputRequire = loadLegacy(inputPath);
  const migrated = migrateVisitor.migrateDataClassificationToQuestionTree(v4InputRequire);

  let tsContent: string;
  if (outputFormat === 'cjs') {
    tsContent = `module.exports = ${JSON.stringify(migrated, null, 2)};`;
  } else {
    tsContent = `import {QuestionTreeFieldComponentConfigFrame} from "@researchdatabox/sails-ng-common";
const questionTreeConfig: QuestionTreeFieldComponentConfigFrame = ${JSON.stringify(migrated, null, 2)};
export default questionTreeConfig;`;
  }

  // Confirm the migration is valid.
  const formConfig: FormConfigFrame = {
    name: 'form',
    componentDefinitions: [
      {
        name: 'questiontree_1',
        component: {
          class: 'QuestionTreeComponent',
          config: migrated,
        },
      }
    ]
  };

  return {
    formConfig,
    migratedConfig: migrated,
    tsContent,
  };
}

export async function createClientFormConfig(
  data: FormConfigFrame, logger: ILogger,
  formMode?: FormModesConfig, userRoles?: string[], reusableFormDefs?: ReusableFormDefinitions,
  record?: Record<string, unknown> | null
) {

  formMode = formMode ?? "edit";
  userRoles = userRoles ?? ['Admin', 'Librarians', 'Researcher', 'Guest'];
  reusableFormDefs = reusableFormDefs ?? reusableFormDefinitions;

  const constructor = new ConstructFormConfigVisitor(logger);
  const form = await constructor.start({data, reusableFormDefs, formMode, record});

  // const vocabVisitor = new VocabInlineFormConfigVisitor(logger);
  // await vocabVisitor.resolveVocabs(form, 'default');

  const visitor = new ClientFormConfigVisitor(logger);
  const result = await visitor.start({form, reusableFormDefs, formMode, userRoles});

  if (!result) {
    throw new Error(`The form config is invalid because all form fields were removed, ` +
      `the form config must have at least one field: ` +
      `${JSON.stringify({data, formMode, userRoles, record, reusableFormDefs})}`
    );
  }
  return result;
}

export async function createQuestionTreeDiagram(componentConfig: QuestionTreeFieldComponentConfigFrame, logger: ILogger,): Promise<string> {
  const propertiesHelper = new PropertiesHelper();
  const questionTreeHelper = new QuestionTreeHelper(logger);
  const availableOutcomeValues = (componentConfig?.availableOutcomes ?? []).map(i => i.value);
  const availableMeta = componentConfig?.availableMeta ?? {};

  const frontmatter: string[] = [];

  const diagramType = "flowchart";
  const orientation: "LR" | "TB" | "BT" = "LR";
  const diagram: string[] = [`${diagramType} ${orientation}`];

  const {errors, questionAnswerValuesMap} = questionTreeHelper.validateQuestions(componentConfig.questions);
  componentConfig.questions.forEach((question, questionIndex) => {
    errors.push(...questionTreeHelper.validateQuestion(question, questionIndex, availableOutcomeValues, availableMeta, questionAnswerValuesMap));

    // add decision node for each question
    const nodeLabel = `Question: ${question.label ?? question.id}`;
    // diagram.push(`  ${question.id}@{shape:diamond,label:"\`${nodeLabel}\`"}`);
    diagram.push(`  ${question.id}{"\`${nodeLabel}\`"}`);

    // represent rules as links between nodes
    const rulesToProcess = [question.rules];
    while (rulesToProcess.length > 0) {
      const currentRule = rulesToProcess.shift();
      if (!currentRule) {
        continue;
      }
      switch (currentRule.op) {
        case "true":
          continue;
        case "and":
        case "or":
          rulesToProcess.push(...currentRule.args);
          break;
        case "in":
        case "notin":
        case "only":
          const nodeFrom = currentRule.q;
          const nodeTo = question.id;
          const connectorText = currentRule.a.join(', ');
          diagram.push(`  ${nodeFrom}-->|${connectorText}|${nodeTo}`)
          break;
        default:
          // Setting currentRule to a variable typed with never ensures that all possible switch cases
          // are present. TypeScript compile will fail if there are any possible cases missing.
          const _unexpected: never = currentRule;
          errors.push(`Unknown rule ${JSON.stringify(_unexpected)}.`);
          break;
      }
    }

    // represent answers with outcomes as links between nodes
    for (const answer of question.answers) {
      if (!answer.outcome) {
        continue;
      }
      const nodeId = [question.id, propertiesHelper.toFieldReference(answer.outcome)].join('-');
      const metaText = Object.entries(answer.meta ?? {}).map(([k, v]) => `${k}=${v}`).join('\n');
      const outcomeLabel = `"\`Outcome: ${answer.outcome}\n${metaText}\`"`;
      // diagram.push(`  ${nodeId}@{shape:rounded,label:${outcomeLabel}}`);
      diagram.push(`  ${nodeId}(${outcomeLabel})`);
      diagram.push(`  ${question.id}--->|${answer.label ?? answer.value}|${nodeId}`);
    }
  });

  if (errors.length > 0) {
    throw new Error(`Question tree config is not valid: ${errors.join(' ')}`);
  }

  return frontmatter.join('\n') + diagram.join('\n');
}
