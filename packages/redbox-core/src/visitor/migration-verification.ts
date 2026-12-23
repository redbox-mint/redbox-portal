import {
  FormComponentDefinitionOutline,
  RepeatableComponentName,
  FormExpressionsConfigFrame,
  FormBehaviourConfigFrame,
  handlebarsCompile,
  handlebarsInstance,
  handlebarsPrecompile,
  handlebarsHelpersReady,
  jsonataCompile,
  JSONATA_CUSTOM_FUNCTION_NAMES,
  JSONATA_PROHIBITED_BINDING_NAMES,
  TemplateCompileInput,
} from '@researchdatabox/sails-ng-common';

import { TemplateFormConfigVisitor } from './template.visitor';

// JSONata does not expose its static frame. Keep this list aligned with the pinned runtime.
const builtins = new Set(
  `sum count max min average string substring substringBefore substringAfter
lowercase uppercase length trim pad match contains replace split join formatNumber formatBase
formatInteger parseInteger number floor ceil round abs sqrt power random boolean not map zip
filter single reduce sift keys lookup append exists spread merge reverse each error assert type
sort shuffle distinct base64encode base64decode encodeUrlComponent encodeUrl decodeUrlComponent
decodeUrl toMillis fromMillis clone now millis`.split(/\s+/)
);
for (const name of JSONATA_CUSTOM_FUNCTION_NAMES) builtins.add(name);

export function checkAst(value: unknown, scope = new Set<string>()) {
  if (!value || typeof value !== 'object') return;
  const node = value as Record<string, any>;
  if (node.type === 'variable' && JSONATA_PROHIBITED_BINDING_NAMES.includes(node.value)) {
    throw new Error(`Prohibited JSONata variable $${node.value}`);
  }
  if (node.type === 'block' || node.type === 'lambda') scope = new Set(scope);
  if (node.type === 'lambda') for (const arg of node.arguments) scope.add(arg.value);
  if (node.type === 'bind' && node.rhs.type === 'lambda') scope.add(node.lhs.value);
  if (['function', 'partial'].includes(node.type) && node.procedure?.type === 'variable') {
    const name = node.procedure.value;
    if (!builtins.has(name) && !scope.has(name)) throw new Error(`Unknown JSONata function $${name}`);
  }
  for (const child of Object.values(node)) checkAst(child, scope);
}

export async function verifyMigrationTemplates(templates: TemplateCompileInput[]) {
  await handlebarsHelpersReady;
  const instance = handlebarsInstance();
  const knownHelpers = Object.fromEntries(Object.keys(instance.helpers).map(name => [name, true]));
  const metadata = { title: 'Example', downloadPrefix: '/download/', versionLabel: 'v1' };
  const sample = { ...metadata, formData: metadata, runtimeContext: { record: { metadata } } };
  for (const { kind, value, key } of templates) {
    try {
      if (kind === 'jsonata') {
        checkAst(jsonataCompile(value).ast());
      } else if (kind === 'handlebars') {
        handlebarsPrecompile(value, { knownHelpers, knownHelpersOnly: true });
        handlebarsCompile(value)(sample);
      }
    } catch (error) {
      throw new Error(`Invalid ${kind} at ${key.join('.')}: ${(error as Error).message}`, { cause: error });
    }
  }
}

// Collect references during extraction, then resolve forward references once all
// component lineage paths are known. Never inspect arbitrary user data as config.
export class MigrationTemplateVisitor extends TemplateFormConfigVisitor {
  // The Angular view ready handler directly evaluates templated field-change
  // expressions. A group transformed into content no longer has child pointers.
  editPointers?: MigrationTemplateVisitor;
  private readonly staticPointers = new Set<string>();
  private readonly repeatablePointers: (string | null)[][] = [];
  private readonly repeatableModelPointers: (string | null)[][] = [];
  private readonly rowOffsets: number[] = [];
  private readonly logicalReferences = new Set<string>();
  private readonly references = new Set<string>();

  protected override async acceptFormComponentDefinition(item: FormComponentDefinitionOutline) {
    const pointer = this.formPathHelper.formPath.angularComponentsJsonPointer;
    // Pruning the final child can leave a tab content wrapper without a component.
    if (!item.component) return super.acceptFormComponentDefinition(item);
    const repeatable = item.component.class === RepeatableComponentName;
    const tokens = pointer?.split('/') ?? [];
    if (pointer) {
      if (this.rowOffsets.length) {
        // Unnamed element templates omit the runtime row index from their lineage.
        const path: (string | null)[] = [...tokens];
        for (const offset of [...this.rowOffsets].reverse()) path.splice(offset, 0, null);
        this.repeatablePointers.push(path);
        if (item.model) this.repeatableModelPointers.push(path);
      } else {
        this.staticPointers.add(pointer);
      }
    }
    if (repeatable) this.rowOffsets.push(tokens.length);
    try {
      await super.acceptFormComponentDefinition(item);
    } finally {
      if (repeatable) this.rowOffsets.pop();
    }
  }

  private reference(value?: string, logical = false) {
    if (value === undefined) return;
    if (typeof value !== 'string' || !value.startsWith('/') || value.includes('::')) {
      throw new Error(`Invalid component pointer ${value}`);
    }
    (logical ? this.logicalReferences : this.references).add(value);
  }

  private condition(value?: string) {
    if (value === undefined) return;
    const [pointer, event, ...extra] = value.split('::');
    if (event === '' || extra.length) throw new Error(`Invalid event condition ${value}`);
    if (pointer === '' && event) return;
    this.reference(pointer);
  }

  protected override async extractExpressions(expressions?: FormExpressionsConfigFrame[]) {
    for (const { config } of expressions ?? []) {
      if (
        // View transforms can remove nested source pointers. Change-only
        // visibility retains its initial state in view and never reads them.
        ((config?.runInViewMode && config.runOnFormReady !== false) ||
          (config?.runInViewMode === false &&
            config.runOnFormReady === false &&
            'target' in config &&
            config.target === 'field.visible')) &&
        config.hasTemplate &&
        config.condition?.endsWith('::field.value.changed') &&
        this.editPointers?.references.has(config.condition.split('::')[0])
      )
        continue;
      if ((config?.conditionKind ?? 'jsonpointer') === 'jsonpointer') this.condition(config?.condition);
    }
    await super.extractExpressions(expressions);
  }

  protected override async extractBehaviours(behaviours?: FormBehaviourConfigFrame[]) {
    for (const behaviour of behaviours ?? []) {
      if (!behaviour.conditionKind || behaviour.conditionKind === 'jsonpointer') this.condition(behaviour.condition);
      for (const action of [...(behaviour.actions ?? []), ...(behaviour.onError ?? [])]) {
        const config = action.config as Record<string, any>;
        for (const entry of [config, ...(config.values ?? []), ...(config.properties ?? [])]) {
          if (!entry.fieldPathKind || entry.fieldPathKind === 'componentJsonPointer') this.reference(entry.fieldPath);
          if (entry.fieldPathKind === 'logical') {
            if (entry.fieldPath === undefined || behaviour.onError?.includes(action)) {
              throw new Error('Logical targets require a fieldPath in actions');
            }
            this.reference(entry.fieldPath, true);
          }
          this.reference(entry.fieldId);
        }
      }
    }
    await super.extractBehaviours(behaviours);
  }

  private matchesRow(pointer: string, paths = this.repeatablePointers) {
    const tokens = pointer.split('/');
    return paths.some(
      path =>
        path.length === tokens.length &&
        path.every((token, index) => (token === null ? /^(0|[1-9]\d*)$/.test(tokens[index]) : token === tokens[index]))
    );
  }

  verifyPointers() {
    for (const pointer of this.references) {
      if (!this.staticPointers.has(pointer) && !this.matchesRow(pointer)) {
        throw new Error(`Unresolved component pointer ${pointer}`);
      }
    }
    for (const pointer of this.logicalReferences) {
      if (this.matchesRow(pointer, this.repeatableModelPointers)) continue;
      if (this.staticPointers.has(pointer)) throw new Error(`Logical target must be repeatable: ${pointer}`);
      throw new Error(`Unresolved component pointer ${pointer}`);
    }
  }
}
