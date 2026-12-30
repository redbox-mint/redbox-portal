import {
  explicitViewComponentTransform,
  FormConfig,
  isQuestionTreeQuestionActivated,
  type AvailableFormComponentDefinitionOutlines,
  viewMetadataSource,
  type FormConfigFrame,
  type ILogger,
  type QuestionTreeQuestion,
  type ReusableFormDefinitions,
} from '@researchdatabox/sails-ng-common';
import { ConstructFormConfigVisitor } from '../visitor/construct.visitor.js';
import { ClientFormConfigVisitor } from '../visitor/client.visitor.js';
import { JsonTypeDefSchemaFormConfigVisitor } from '../visitor/json-type-def.visitor.js';
import { formatRecordFormCatalogueFingerprint } from '../RecordFormFingerprint.js';
import { variantKey, viewPath } from './field-path.js';
import type { CatalogueVariant } from '../record-catalogue/types.js';

export type ViewVisibility = 'unconditional' | 'record-conditional' | 'unverified-conditional';
export type VisibilityByPath = ReadonlyMap<string, ViewVisibility>;

export function mergeVisibility(current: ViewVisibility | undefined, next: ViewVisibility): ViewVisibility {
  if (current === 'unverified-conditional' || next === 'unverified-conditional') return 'unverified-conditional';
  if (current === 'record-conditional' || next === 'record-conditional') return 'record-conditional';
  return 'unconditional';
}

const authoredVisibleZeroRowRepeatable = Symbol('authoredVisibleZeroRowRepeatable');

interface ViewNode {
  name?: string | null;
  model?: unknown;
  expressions?: readonly unknown[];
  layout?: { config?: { visible?: boolean } };
  overrides?: { formModeClasses?: { view?: { component?: string; template?: string } } };
  [explicitViewComponentTransform]?: boolean;
  [viewMetadataSource]?: ViewNode;
  [authoredVisibleZeroRowRepeatable]?: boolean;
  component?: { class?: string; config?: object };
}
interface ViewConfig {
  componentDefinitions?: ViewNode[];
  panels?: ViewNode[];
  tabs?: ViewNode[];
  elementTemplate?: ViewNode;
  questions?: QuestionTreeQuestion[];
  visible?: boolean;
  type?: string;
  hideWhenZeroRows?: boolean;
}
interface ViewVariant {
  variant: CatalogueVariant;
  configuration: FormConfigFrame;
}

function nodes(config: ViewConfig): ViewNode[] {
  return [...(config.componentDefinitions ?? []), ...(config.panels ?? []), ...(config.tabs ?? [])];
}
function sourceOf(node: ViewNode): ViewNode {
  return node[viewMetadataSource] ?? node;
}
function configOf(node: ViewNode): ViewConfig {
  return (node.component?.config ?? {}) as ViewConfig;
}
function isNodeHidden(node: ViewNode, source = sourceOf(node)): boolean {
  const nodeConfig = configOf(node);
  const sourceConfig = configOf(source);
  return (
    nodeConfig.visible === false ||
    node.layout?.config?.visible === false ||
    sourceConfig.visible === false ||
    source.layout?.config?.visible === false ||
    nodeConfig.type === 'hidden' ||
    sourceConfig.type === 'hidden'
  );
}
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function hasCustomView(node: ViewNode): boolean {
  const override = node.overrides?.formModeClasses?.view;
  return Boolean(
    node[explicitViewComponentTransform] ||
    override?.template?.trim() ||
    (override?.component && override.component !== node.component?.class)
  );
}
function visibilityBehaviour(form: FormConfigFrame): boolean {
  const affectsVisibility = (entry: unknown) =>
    isObject(entry) && ['field.visible', 'component.visible', 'layout.visible'].some(target => target === entry.target);
  return (form.behaviours ?? []).some(
    behaviour =>
      behaviour.enabled !== false &&
      [...(behaviour.actions ?? []), ...(behaviour.onError ?? [])].some(action => {
        if (action.type === 'setUIProperty') return affectsVisibility(action.config);
        const config: unknown = action.config;
        if (!isObject(config)) return false;
        if (action.type === 'runTemplate') return config.applyResults === true;
        return (
          action.type === 'setUIProperties' &&
          Array.isArray(config.properties) &&
          config.properties.some(affectsVisibility)
        );
      })
  );
}

function isSupportedQuestionTreeRule(questionId: string, questions: readonly QuestionTreeQuestion[]): boolean {
  const visiting = new Set<string>();
  const validated = new Set<string>();
  const checkQuestion = (id: string): boolean => {
    if (validated.has(id)) return true;
    if (visiting.has(id)) return false;
    const question = questions.find(item => item.id === id);
    if (!question?.rules || !isObject(question.rules)) return false;
    visiting.add(id);
    const rules: unknown[] = [question.rules];
    while (rules.length > 0) {
      const rule = rules.shift();
      if (!isObject(rule) || typeof rule.op !== 'string') {
        visiting.delete(id);
        return false;
      }
      if (rule.op === 'true') continue;
      if (rule.op === 'and' || rule.op === 'or') {
        if (!Array.isArray(rule.args)) {
          visiting.delete(id);
          return false;
        }
        rules.push(...rule.args);
        continue;
      }
      if (rule.op === 'in' || rule.op === 'notin' || rule.op === 'only') {
        if (typeof rule.q !== 'string' || !rule.q || !checkQuestion(rule.q)) {
          visiting.delete(id);
          return false;
        }
        continue;
      }
      visiting.delete(id);
      return false;
    }
    visiting.delete(id);
    validated.add(id);
    return true;
  };
  return checkQuestion(questionId);
}

/** The legacy explicit registry accepts the typed children of a modeled value. */
function schemaLeaves(schema: unknown, tokens: readonly string[]): string[][] {
  if (!isObject(schema)) return [];
  const elements = isObject(schema.elements) ? schema.elements : {};
  if ([schema, elements].some(node => typeof node.type === 'string' || Array.isArray(node.enum))) return [[...tokens]];
  const properties = {
    ...(isObject(schema.properties) ? schema.properties : {}),
    ...(isObject(schema.optionalProperties) ? schema.optionalProperties : {}),
  };
  return Object.entries(properties).flatMap(([name, value]) => schemaLeaves(value, [...tokens, name]));
}

async function visiblePaths(
  form: FormConfigFrame,
  roles: string[],
  reusableFormDefs: ReusableFormDefinitions,
  log: ILogger
): Promise<VisibilityByPath> {
  const constructed = await new ConstructFormConfigVisitor(log).start({
    data: structuredClone(form),
    formMode: 'view',
    reusableFormDefs,
  });
  const formVisibility: ViewVisibility =
    Boolean(constructed.expressions?.length) || visibilityBehaviour(constructed)
      ? 'unverified-conditional'
      : 'unconditional';
  // Mark authored-visible repeatables with a non-serialized Symbol before ClientFormConfigVisitor
  // hides empty zero-row lists so the marker survives internal view-transform clones.
  const markZeroRowRepeatables = (node: ViewNode): void => {
    const config = configOf(node);
    if (
      node.component?.class === 'RepeatableComponent' &&
      config.hideWhenZeroRows === true &&
      !isNodeHidden(node, node)
    ) {
      node[authoredVisibleZeroRowRepeatable] = true;
    }
    for (const child of nodes(config)) markZeroRowRepeatables(child);
    if (config.elementTemplate) markZeroRowRepeatables(config.elementTemplate);
  };
  for (const node of constructed.componentDefinitions ?? []) markZeroRowRepeatables(node);
  const client = await new ClientFormConfigVisitor(log).start({
    form: constructed,
    formMode: 'view',
    userRoles: roles,
    reusableFormDefs,
  });
  const paths = new Map<string, ViewVisibility>();
  const modeledObjects: Array<{ source: ViewNode; parents: readonly string[]; visibility: ViewVisibility }> = [];
  const register = (tokens: readonly string[], visibility: ViewVisibility): void => {
    const path = viewPath(tokens);
    paths.set(path, mergeVisibility(paths.get(path), visibility));
  };
  const visit = (
    node: ViewNode,
    parents: readonly string[],
    inherited: ViewVisibility,
    conditionalQuestion = false
  ): void => {
    const source = sourceOf(node);
    const config = configOf(source);
    if (source.component?.class === 'ContentComponent') return;
    if (config.type === 'hidden' || configOf(node).type === 'hidden') return;
    // A generated question's visibility is evaluated with no answers in this visitor,
    // and an authored-visible hideWhenZeroRows repeatable is only hidden here because no record rows exist.
    const hiddenOnlyByZeroRows = Boolean(source[authoredVisibleZeroRowRepeatable]);
    if (!conditionalQuestion && !hiddenOnlyByZeroRows && isNodeHidden(node, source)) return;
    const visibility = mergeVisibility(
      inherited,
      node.expressions?.length || source.expressions?.length ? 'unverified-conditional' : 'unconditional'
    );
    const tokens = source.name && source.model ? [...parents, source.name] : parents;
    const children = nodes(config);
    if (children.length || config.elementTemplate || config.componentDefinitions || config.panels || config.tabs) {
      // A custom renderer may omit keys from otherwise visible container children.
      if (hasCustomView(node) || hasCustomView(source)) return;
      if (config.elementTemplate) {
        // A homogeneous scalar repeatable owns one stored array, independent of its editor's element name.
        const element = sourceOf(config.elementTemplate);
        const elementConfig = configOf(element);
        if (
          tokens.length > parents.length &&
          element.model &&
          element.component?.class !== 'ContentComponent' &&
          !elementConfig.componentDefinitions &&
          !elementConfig.elementTemplate &&
          !isNodeHidden(config.elementTemplate, element)
        ) {
          register(
            tokens,
            mergeVisibility(
              visibility,
              config.elementTemplate.expressions?.length || element.expressions?.length
                ? 'unverified-conditional'
                : 'unconditional'
            )
          );
        }
        return;
      }
      if (source.component?.class === 'QuestionTreeComponent') {
        const questions = config.questions ?? [];
        for (const child of children) {
          if (child.name === 'questiontree-outcome-info') continue;
          const question = questions.find(item => item.id === child.name);
          if (!question) {
            visit(child, tokens, 'unverified-conditional', false);
            continue;
          }
          const supported = Boolean(child.name) && isSupportedQuestionTreeRule(child.name!, questions);
          const isConditionalQuestion = question.rules?.op !== 'true';
          const childVisibility = mergeVisibility(
            visibility,
            !supported ? 'unverified-conditional' : isConditionalQuestion ? 'record-conditional' : 'unconditional'
          );
          visit(child, tokens, childVisibility, supported && isConditionalQuestion);
        }
      } else {
        for (const child of children) visit(child, tokens, visibility);
      }
      return;
    }
    if (tokens === parents) return;
    register(tokens, visibility);
    if (
      source.component?.class === 'RecordSelectorComponent' ||
      source.component?.class === 'TypeaheadInputComponent'
    ) {
      modeledObjects.push({ source, parents, visibility });
    }
  };
  for (const node of client.componentDefinitions ?? []) visit(node, ['metadata'], formVisibility);
  const schemaVisitor = new JsonTypeDefSchemaFormConfigVisitor(log);
  for (const { source, parents, visibility } of modeledObjects) {
    const leafForm = new FormConfig();
    // These sources are constructed outlines whose own component/model visitors describe their declared keys.
    leafForm.componentDefinitions = [source as AvailableFormComponentDefinitionOutlines];
    const schema = await schemaVisitor.start({ form: leafForm });
    for (const tokens of schemaLeaves(schema, parents)) register(tokens, visibility);
  }
  return paths;
}

interface VisibilityCacheEntry {
  pending: boolean;
  visibility: Promise<ReadonlyMap<string, VisibilityByPath>>;
}

/** Role/mode visibility from current forms only. No records or user identities enter the cache. */
export class StaticViewVisibilityCache {
  constructor(private readonly log: ILogger) {}
  private readonly entries = new Map<string, VisibilityCacheEntry>();

  get(
    brandId: string,
    recordType: string,
    fingerprint: string,
    roles: string[],
    variants: readonly ViewVariant[],
    reusableFormDefs: ReusableFormDefinitions
  ): Promise<ReadonlyMap<string, VisibilityByPath>> {
    const canonicalRoles = [...new Set(roles)].sort();
    const key = JSON.stringify([brandId, recordType, fingerprint, canonicalRoles]);
    const cached = this.entries.get(key);
    if (cached) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return cached.visibility;
    }
    const input = formatRecordFormCatalogueFingerprint(variants, reusableFormDefs);
    if (!input) throw new Error('View configuration exceeds its fingerprint bound.');
    if (this.entries.size >= 64) {
      const evict = [...this.entries].find(([, entry]) => !entry.pending);
      if (!evict) throw new Error('View visibility capacity is exhausted.');
      this.entries.delete(evict[0]);
    }
    const entry: VisibilityCacheEntry = {
      pending: true,
      visibility: computeStaticViewVisibility(variants, canonicalRoles, reusableFormDefs, this.log)
        .then(visibility => {
          if (formatRecordFormCatalogueFingerprint(variants, reusableFormDefs) !== input)
            throw new Error('View configuration changed during visibility resolution.');
          return visibility;
        })
        .catch((error: unknown) => {
          if (this.entries.get(key) === entry) this.entries.delete(key);
          throw error;
        })
        .finally(() => {
          entry.pending = false;
        }),
    };
    this.entries.set(key, entry);
    return entry.visibility;
  }
}

export async function computeStaticViewVisibility(
  variants: readonly ViewVariant[],
  roles: string[],
  reusableFormDefs: ReusableFormDefinitions,
  log: ILogger
): Promise<ReadonlyMap<string, VisibilityByPath>> {
  const result = new Map<string, VisibilityByPath>();
  const forms = new Map<string, VisibilityByPath>();
  for (const { variant, configuration } of variants) {
    const paths = forms.get(variant.form) ?? (await visiblePaths(configuration, roles, reusableFormDefs, log));
    forms.set(variant.form, paths);
    result.set(variantKey(variant), paths);
  }
  return result;
}

/** Remove persisted answers that are inactive or governed by unverified client-side visibility. */
export function stripInactiveQuestionAnswers(
  projected: Record<string, unknown>,
  metadata: Record<string, unknown>,
  form: FormConfigFrame
): void {
  if (Boolean(form.expressions?.length) || visibilityBehaviour(form)) {
    for (const key of Object.keys(projected)) delete projected[key];
    return;
  }
  const visit = (
    node: ViewNode,
    value: Record<string, unknown>,
    stored: Record<string, unknown>,
    inheritedUnverified = false
  ): void => {
    const source = sourceOf(node);
    const config = configOf(source);
    const children = nodes(config);
    const hidden =
      isNodeHidden(node, source) ||
      Boolean(config.elementTemplate && isNodeHidden(config.elementTemplate, sourceOf(config.elementTemplate)));
    const unverified =
      inheritedUnverified ||
      hidden ||
      Boolean(
        node.expressions?.length ||
        source.expressions?.length ||
        (config.elementTemplate &&
          (config.elementTemplate.expressions?.length || sourceOf(config.elementTemplate).expressions?.length))
      );
    const name = source.model ? source.name : undefined;
    if (unverified && name) {
      if (Object.hasOwn(value, name)) delete value[name];
      return;
    }
    const childValue = name ? (Object.hasOwn(value, name) ? value[name] : undefined) : value;
    const childStored = name ? (Object.hasOwn(stored, name) ? stored[name] : undefined) : stored;
    if (isObject(childValue) && isObject(childStored)) {
      if (source.component?.class === 'QuestionTreeComponent') {
        const questions = config.questions ?? [];
        for (const child of children) {
          const childSource = sourceOf(child);
          if (
            child.name &&
            Object.hasOwn(childValue, child.name) &&
            (unverified ||
              Boolean(child.expressions?.length || childSource.expressions?.length) ||
              isNodeHidden(child, childSource) ||
              !isSupportedQuestionTreeRule(child.name, questions) ||
              !isQuestionTreeQuestionActivated(child.name, questions, childStored))
          ) {
            delete childValue[child.name];
          }
        }
      } else {
        for (const child of children) visit(child, childValue, childStored, unverified);
      }
    }
  };
  for (const node of form.componentDefinitions ?? []) visit(node, projected, metadata);
}
