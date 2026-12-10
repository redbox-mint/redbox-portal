import {
  explicitViewComponentTransform,
  FormConfig,
  isQuestionTreeQuestionActivated,
  type AvailableFormComponentDefinitionOutlines,
  viewMetadataSource,
  type FormConfigFrame,
  type QuestionTreeQuestion,
  type ReusableFormDefinitions,
} from '@researchdatabox/sails-ng-common';
import { ConstructFormConfigVisitor } from '../visitor/construct.visitor';
import { ClientFormConfigVisitor } from '../visitor/client.visitor';
import { JsonTypeDefSchemaFormConfigVisitor } from '../visitor/json-type-def.visitor';
import { formatRecordFormCatalogueFingerprint } from '../RecordFormFingerprint';
import { variantKey, viewPath } from './field-path';
import type { CatalogueVariant } from '../record-catalogue/types';

export type ViewVisibility = 'unconditional' | 'record-conditional';
export type VisibilityByPath = ReadonlyMap<string, ViewVisibility>;

interface ViewNode {
  name?: string | null;
  model?: unknown;
  expressions?: readonly unknown[];
  layout?: { config?: { visible?: boolean } };
  overrides?: { formModeClasses?: { view?: { component?: string; template?: string } } };
  [explicitViewComponentTransform]?: boolean;
  [viewMetadataSource]?: ViewNode;
  component?: { class?: string; config?: object };
}
interface ViewConfig {
  componentDefinitions?: ViewNode[];
  panels?: ViewNode[];
  tabs?: ViewNode[];
  elementTemplate?: ViewNode;
  questions?: QuestionTreeQuestion[];
  visible?: boolean;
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
  reusableFormDefs: ReusableFormDefinitions
): Promise<VisibilityByPath> {
  const constructed = await new ConstructFormConfigVisitor(sails.log).start({
    data: structuredClone(form),
    formMode: 'view',
    reusableFormDefs,
  });
  const formConditional = Boolean(constructed.expressions?.length) || visibilityBehaviour(constructed);
  const client = await new ClientFormConfigVisitor(sails.log).start({
    form: constructed,
    formMode: 'view',
    userRoles: roles,
    reusableFormDefs,
  });
  const paths = new Map<string, ViewVisibility>();
  const modeledObjects: Array<{ source: ViewNode; parents: readonly string[]; conditional: boolean }> = [];
  const register = (tokens: readonly string[], conditional: boolean): void => {
    const path = viewPath(tokens);
    paths.set(path, conditional || paths.get(path) === 'record-conditional' ? 'record-conditional' : 'unconditional');
  };
  const visit = (node: ViewNode, parents: readonly string[], inherited: boolean, conditionalQuestion = false): void => {
    const source = sourceOf(node);
    const config = configOf(source);
    if (source.component?.class === 'ContentComponent') return;
    // A generated question's visibility is evaluated with no answers in this visitor.
    if (!conditionalQuestion && (config.visible === false || source.layout?.config?.visible === false)) return;
    const conditional =
      inherited || conditionalQuestion || Boolean(node.expressions?.length || source.expressions?.length);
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
          elementConfig.visible !== false &&
          element.layout?.config?.visible !== false
        ) {
          register(tokens, conditional || Boolean(element.expressions?.length));
        }
        return;
      }
      if (source.component?.class === 'QuestionTreeComponent') {
        for (const child of children) {
          if (child.name === 'questiontree-outcome-info') continue;
          const question = config.questions?.find(item => item.id === child.name);
          visit(child, tokens, conditional || !question, Boolean(question && question.rules?.op !== 'true'));
        }
      } else {
        for (const child of children) visit(child, tokens, conditional);
      }
      return;
    }
    if (tokens === parents) return;
    register(tokens, conditional);
    if (
      source.component?.class === 'RecordSelectorComponent' ||
      source.component?.class === 'TypeaheadInputComponent'
    ) {
      modeledObjects.push({ source, parents, conditional });
    }
  };
  for (const node of client.componentDefinitions ?? []) visit(node, ['metadata'], formConditional);
  const schemaVisitor = new JsonTypeDefSchemaFormConfigVisitor(sails.log);
  for (const { source, parents, conditional } of modeledObjects) {
    const leafForm = new FormConfig();
    // These sources are constructed outlines whose own component/model visitors describe their declared keys.
    leafForm.componentDefinitions = [source as AvailableFormComponentDefinitionOutlines];
    const schema = await schemaVisitor.start({ form: leafForm });
    for (const tokens of schemaLeaves(schema, parents)) register(tokens, conditional);
  }
  return paths;
}

interface VisibilityCacheEntry {
  pending: boolean;
  visibility: Promise<ReadonlyMap<string, VisibilityByPath>>;
}

/** Role/mode visibility from current forms only. No records or user identities enter the cache. */
export class StaticViewVisibilityCache {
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
      visibility: computeStaticViewVisibility(variants, canonicalRoles, reusableFormDefs)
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
  reusableFormDefs: ReusableFormDefinitions
): Promise<ReadonlyMap<string, VisibilityByPath>> {
  const result = new Map<string, VisibilityByPath>();
  const forms = new Map<string, VisibilityByPath>();
  for (const { variant, configuration } of variants) {
    const paths = forms.get(variant.form) ?? (await visiblePaths(configuration, roles, reusableFormDefs));
    forms.set(variant.form, paths);
    result.set(variantKey(variant), paths);
  }
  return result;
}

/** Remove persisted answers that the caller-effective view regards as inactive. */
export function stripInactiveQuestionAnswers(
  projected: Record<string, unknown>,
  metadata: Record<string, unknown>,
  form: FormConfigFrame
): void {
  const visit = (node: ViewNode, value: Record<string, unknown>, stored: Record<string, unknown>): void => {
    const source = sourceOf(node);
    const config = configOf(source);
    const children = nodes(config);
    const name = source.model ? source.name : undefined;
    const childValue = name ? (Object.hasOwn(value, name) ? value[name] : undefined) : value;
    const childStored = name ? (Object.hasOwn(stored, name) ? stored[name] : undefined) : stored;
    if (isObject(childValue) && isObject(childStored)) {
      if (source.component?.class === 'QuestionTreeComponent') {
        for (const child of children) {
          if (
            child.name &&
            Object.hasOwn(childValue, child.name) &&
            (configOf(sourceOf(child)).visible === false ||
              !isQuestionTreeQuestionActivated(child.name, config.questions ?? [], childStored))
          ) {
            delete childValue[child.name];
          }
        }
      } else {
        for (const child of children) visit(child, childValue, childStored);
      }
    }
  };
  for (const node of form.componentDefinitions ?? []) visit(node, projected, metadata);
}
