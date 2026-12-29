import {
  FormConstructionError,
  ValidatorConstructionError,
  ValidatorsSupport,
  type FormConfigFrame,
  type FormConfigOutline,
  type FormModesConfig,
  type FormValidatorConfig,
  type FormValidatorDefinition,
} from '@researchdatabox/sails-ng-common';
import { formObject, walkFormConfig, type FormConfigFinding } from './FormConfigLint';

/** The record form groups the children of each section separately by their projected names. */
export function projectedDuplicateNames(
  form: FormConfigOutline,
  mode: FormModesConfig,
  configuration: unknown,
): FormConfigFinding[] {
  const authored = new Map<string, Record<string, unknown>>();
  const reusableParents = new Map<string, Record<string, unknown>>();
  if (formObject(configuration))
    walkFormConfig(configuration, (node, at) => {
      authored.set(at, node);
      const parent = at.replace(
        /\/component\/config\/(?:componentDefinitions\/\d+|tabs\/\d+|panels\/\d+|elementTemplate)$/,
        '',
      );
      const reference =
        formObject(node.component) && node.component.class === 'ReusableComponent' ? node : reusableParents.get(parent);
      if (reference) reusableParents.set(at, reference);
    });
  const siblings = new Map<string, string[]>();
  walkFormConfig(form as unknown as Record<string, unknown>, (node, at, slot) => {
    if ((slot !== 'root' && slot !== 'componentDefinitions') || typeof node.name !== 'string' || !node.name) return;
    const key = JSON.stringify([at.slice(0, at.lastIndexOf('/')), node.name]);
    const pointers = siblings.get(key) ?? [];
    const source = node.previewDefinition;
    if (!formObject(source) || typeof source.pointer !== 'string') return;
    pointers.push(source.pointer);
    siblings.set(key, pointers);
  });
  return [...siblings].flatMap(([key, pointers]) => {
    if (pointers.length < 2) return [];
    const [, name] = JSON.parse(key) as [string, string];
    const display = mode === 'edit' ? 'Edit' : 'View';
    const sources = [...new Set(pointers)];
    const references = sources.flatMap((pointer) => {
      const constraints = reusableParents.get(pointer)?.constraints;
      return formObject(constraints) && Array.isArray(constraints.allowModes) && constraints.allowModes.length === 1
        ? constraints.allowModes
        : [];
    });
    const split = references.includes('edit') && references.includes('view');
    return sources.map((owner) => {
      const overrides = authored.get(owner)?.overrides;
      const replace = formObject(overrides) && overrides.replaceName === name;
      return {
        owner,
        pointer: owner + (replace ? '/overrides/replaceName' : '/name'),
        mode,
        code: 'duplicate-projected-field-name',
        severity: 'error' as const,
        ...(split && { help: 'shared-reference-modes' as const }),
        message: `More than one field in this section uses the stored answer name “${name}”. The ${display} section cannot load. Remove one copy or give each field a different stored answer name.`,
      };
    });
  });
}

export type FormPresentations = Record<
  string,
  Partial<Record<FormModesConfig, { component: string; template?: boolean }>>
>;

/** Read presentation from the exact projection consumed by the record-form component registry. */
export function collectFormPresentations(
  form: FormConfigOutline,
  formMode: FormModesConfig,
  presentations: FormPresentations,
): void {
  walkFormConfig(form as unknown as Record<string, unknown>, (node) => {
    const source = node.previewDefinition;
    const component = node.component;
    if (
      !formObject(source) ||
      typeof source.pointer !== 'string' ||
      !formObject(component) ||
      typeof component.class !== 'string'
    )
      return;
    const template =
      source.authoredTemplate === true &&
      component.class === 'ContentComponent' &&
      formObject(component.config) &&
      typeof component.config.template === 'string' &&
      !!component.config.template.trim();
    const modes = (presentations[source.pointer] ??= {});
    modes[formMode] ??= { component: component.class, ...(template && { template }) };
  });
}

export function projectedConstructionFailures(
  form: FormConfigOutline,
  mode: FormModesConfig,
  definitions: FormValidatorDefinition[],
): FormConstructionError[] {
  // View doesn't attach Angular validators. Check every authored Edit check in
  // the projection, including checks enabled only on a later validation event.
  if (mode !== 'edit') return [];
  const failures: FormConstructionError[] = [];
  const support = new ValidatorsSupport();
  const factories = support.createValidatorDefinitionMapping(definitions);
  const inspect = (validators: FormValidatorConfig[] | undefined, pointer: string) => {
    if (!Array.isArray(validators)) return;
    validators.forEach((rule, index) => {
      const config = { ...rule, config: { ...rule?.config } };
      for (;;) {
        try {
          // The browser supplies the evaluator when it prepares the same factory input.
          support.assignJsonataEvaluators([config], () => async () => null);
          support.createFormValidatorInstancesFromMapping(factories, [config]);
          return;
        } catch (error) {
          const setting = error instanceof ValidatorConstructionError ? error.setting : 'config';
          failures.push(new FormConstructionError(pointer + '/' + index + '/' + setting, error));
          // Discard a rejected optional setting from this copy so it cannot mask another.
          if ((setting !== 'message' && setting !== 'targetField') || !Object.hasOwn(config, setting)) return;
          Reflect.deleteProperty(config, setting);
        }
      }
    });
  };
  inspect(form.validators, '/validators');
  walkFormConfig(form as unknown as Record<string, unknown>, (node) => {
    const source = node.previewDefinition;
    if (
      !formObject(source) ||
      typeof source.pointer !== 'string' ||
      !formObject(node.model) ||
      !formObject(node.model.config)
    )
      return;
    inspect(
      node.model.config.validators as FormValidatorConfig[] | undefined,
      source.pointer + '/model/config/validators',
    );
  });
  return failures;
}

export function constructionFinding(
  configuration: unknown,
  error: unknown,
  mode: FormModesConfig,
  translate: (key: string) => string | undefined,
  lint: readonly FormConfigFinding[],
): FormConfigFinding {
  let pointer = error instanceof FormConstructionError ? error.pointer : '';
  const findingMode = mode === 'view' ? 'View' : 'Edit';
  const base = { mode, severity: 'error' as const };
  if (pointer.startsWith('/validators/')) {
    const prefix = pointer.split('/').slice(0, 3).join('/');
    const checkLabel =
      lint.find(
        (finding) => finding.checkLabel && (finding.pointer === prefix || finding.pointer.startsWith(prefix + '/')),
      )?.checkLabel ?? 'Form-level validator (check ' + (Number(pointer.split('/')[2]) + 1) + ')';
    const reason = pointer.endsWith('/targetField')
      ? 'has an error location that isn’t a field.'
      : pointer.endsWith('/message')
        ? 'needs a text message.'
        : 'has settings that cannot be used to create this check.';
    return { ...base, pointer, checkLabel, code: 'invalid-validator-setting', message: `“${checkLabel}” ${reason}` };
  }

  let owner: string | undefined;
  let label: string | undefined;
  let sharedReference: { pointer: string; label: string } | undefined;
  const reusableSetting = '/overrides/reusableFormName';
  if (formObject(configuration) && pointer)
    walkFormConfig(configuration, (node, at) => {
      if (!at || (pointer !== at && !pointer.startsWith(at + '/'))) return;
      owner = at;
      const component = formObject(node.component) && formObject(node.component.config) ? node.component.config : {};
      const layout = formObject(node.layout) && formObject(node.layout.config) ? node.layout.config : {};
      const caption = layout.label || component.label;
      const reference =
        formObject(node.component) && node.component.class === 'ReusableComponent' && formObject(node.overrides)
          ? node.overrides.reusableFormName
          : undefined;
      label =
        typeof caption === 'string' && caption.trim()
          ? (translate(caption) ?? caption)
          : typeof node.name === 'string' && node.name.trim()
            ? node.name
            : typeof reference === 'string'
              ? reference
              : 'this field';
      if (pointer.endsWith(reusableSetting) && typeof reference === 'string') sharedReference = { pointer: at, label };
    });
  const reason = error instanceof FormConstructionError ? error.explanation : undefined;
  if (sharedReference && owner && owner !== sharedReference.pointer) {
    return {
      ...base,
      owner: sharedReference.pointer,
      pointer: owner + '/name',
      code: 'invalid-draft-setting',
      message: `In “${sharedReference.label}”, ${reason ?? 'check the changes applied to the shared definition.'}`,
    };
  }
  const transform = !!owner && pointer.startsWith(owner + '/overrides/formModeClasses/');
  const shared =
    owner &&
    lint.find((finding) => finding.code === 'missing-shared-definition' && finding.pointer.startsWith(owner + '/'));
  if (shared) return { ...shared, ...base, owner };
  if (!owner && pointer !== '/componentDefinitions') pointer = '';
  return {
    ...base,
    pointer,
    owner,
    code: transform ? 'invalid-mode-transform' : 'form-construction-failed',
    message: owner
      ? `In “${label}”, ${reason ?? `check the settings that prevent this field from loading in ${findingMode}.`}`
      : (reason ?? `This draft could not build the ${findingMode} form. Check the form settings and field access.`),
  };
}

/**
 * After a located failure, use a disposable draft to inspect the remaining
 * fields. Keeping each array slot preserves the original source pointers.
 */
export async function inspectFormProjection(
  configuration: FormConfigFrame,
  build: (source: FormConfigFrame) => Promise<FormConfigOutline>,
  onError: (error: unknown) => FormConfigFinding,
): Promise<FormConfigOutline | undefined> {
  let source = configuration;
  const excluded = new Set<string>();
  for (;;) {
    try {
      return await build(source);
    } catch (error) {
      const { owner } = onError(error);
      if (!owner || excluded.has(owner)) return;
      source = source === configuration ? structuredClone(configuration) : source;
      const path = owner.slice(1).split('/');
      const key = path.pop()!;
      let parent: unknown = source;
      for (const segment of path)
        parent = parent && typeof parent === 'object' ? Reflect.get(parent, segment) : undefined;
      if ((!formObject(parent) && !Array.isArray(parent)) || !Object.hasOwn(parent, key)) return;
      Reflect.set(parent, key, {
        name: null,
        component: { class: 'ContentComponent' },
        constraints: { denyModes: ['edit', 'view'] },
      });
      excluded.add(owner);
    }
  }
}
