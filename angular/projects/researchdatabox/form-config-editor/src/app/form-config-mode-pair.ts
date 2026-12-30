import {
  allowsFormMode,
  formVisibilityAccess,
  formVisibilityBinding,
  widensFormVisibility,
} from '@researchdatabox/sails-ng-common';
import { containing, emptiesGroup, project, writeLists, type ListChange } from './form-config-arrangement';
import {
  draftText,
  flatten,
  isObject,
  json,
  outline,
  type Definition,
  type Draft,
  type Node,
} from './form-config-draft';
import { applyFormValidatorReferences, formValidatorReferences } from './form-config-form-validator-references';
import type { FormCheck } from './form-config-api.service';
import type { ReviewedEdit } from './form-config-reviewed-edit';

export const viewDisplays = {
  text: { label: 'Plain text', template: '<p>{{content}}</p>' },
  multiline: { label: 'Text with line breaks', template: '<p>{{{plaintextToHtml content}}}</p>' },
  emphasis: { label: 'Emphasised text', template: '<p><strong>{{content}}</strong></p>' },
} as const;
export type ViewDisplay = keyof typeof viewDisplays | 'hidden-number';

export function standardDisplayLabel(override: unknown): string | undefined {
  if (!isObject(override) || override['component'] !== 'ContentComponent' || Object.keys(override).length !== 2) return;
  return Object.values(viewDisplays).find(display => display.template === override['template'])?.label;
}

export function canKeepHiddenNumber(definition: Definition): boolean {
  return (
    definition.component.class === 'SimpleInputComponent' &&
    definition.component.config?.['type'] === 'number' &&
    definition.model?.class === 'SimpleInputModel' &&
    !definition.expressions?.length
  );
}

function ancestors(node: Node): Definition[] {
  const ordered: Definition[] = [];
  for (let part = node.parent; part; part = part.parent) ordered.unshift(part.definition);
  return ordered;
}

function path(node: Node, definition = node.definition): string | undefined {
  return formVisibilityBinding(definition, ancestors(node))?.key;
}

function viewAccess(node: Node, definition: Definition): string {
  return formVisibilityAccess(
    [...ancestors(node), definition].map(part => ({
      ...part,
      constraints: {
        ...part.constraints,
        denyModes: allowsFormMode(part.constraints, 'view') ? ['edit'] : ['edit', 'view'],
      },
    }))
  );
}

function belowUnsupportedContainer(node: Node): boolean {
  return ancestors(node).some(part =>
    ['ReusableComponent', 'QuestionTreeComponent', 'RepeatableComponent'].includes(part.component.class)
  );
}

export function repeatableModeIssue(node: Node): string | undefined {
  if (node.definition.component.class === 'RepeatableComponent')
    return 'Split and Unlink are unavailable for repeating fields. Edit and View use the list’s item template to read the same saved rows.';
  if (node.pointer.includes('/elementTemplate'))
    return 'Split and Unlink are unavailable inside a repeating field. Each row uses the same item template and has its own answer path.';
  return undefined;
}

export function splittableField(definition: Definition): boolean {
  if (!definition.name || !definition.model || definition.overrides?.reusableFormName) return false;
  const type = definition.component.config?.['type'];
  return (
    definition.component.class === 'TextAreaComponent' ||
    (definition.component.class === 'SimpleInputComponent' &&
      (type === undefined || ['text', 'number', 'email', 'tel', 'url'].includes(draftText(type))))
  );
}

export function splitModePair(node: Node, display: ViewDisplay): { edit: Definition; view: Definition } | string {
  const repeatableIssue = repeatableModeIssue(node);
  if (repeatableIssue) return repeatableIssue;
  const { definition } = node;
  const lineage = [...ancestors(node), definition];
  if (!node.siblings || !splittableField(definition) || belowUnsupportedContainer(node) || !path(node))
    return 'Choose a saved Text input or Text area field outside shared and repeating fields.';
  if (!lineage.every(part => allowsFormMode(part.constraints, 'edit') && allowsFormMode(part.constraints, 'view')))
    return 'Splitting would add View access to a field that is unavailable in one of the two modes.';
  if (
    definition.overrides?.formModeClasses?.view !== undefined ||
    definition.overrides?.formModeClasses?.edit !== undefined
  )
    return 'This field already has a separate presentation. Review it in Advanced.';
  if (lineage.some(part => part.component.config?.['visible'] === false || part.layout?.config?.visible === false))
    return 'A separate View display could expose this hidden answer. Review visibility before splitting.';
  const edit = structuredClone(definition);
  const view = structuredClone(definition);
  edit.constraints = { ...edit.constraints, allowModes: ['edit'] };
  view.constraints = { ...view.constraints, allowModes: ['view'] };
  if (view.model?.config?.validators) {
    delete view.model.config.validators;
    if (!Object.keys(view.model.config).length) delete view.model.config;
  }
  if (display === 'hidden-number') {
    if (!canKeepHiddenNumber(definition))
      return 'Choose a number field without field Rules to keep a hidden number in View.';
    (view.component.config ??= {})['visible'] = false;
    if (view.layout) (view.layout.config ??= {}).visible = false;
  }
  view.overrides = {
    ...view.overrides,
    formModeClasses: {
      ...view.overrides?.formModeClasses,
      view:
        display === 'hidden-number'
          ? { component: 'SimpleInputComponent' }
          : { component: 'ContentComponent', template: viewDisplays[display].template },
    },
  };
  if (widensFormVisibility(viewAccess(node, definition), viewAccess(node, view)))
    return 'The proposed View display would widen access to this answer.';
  return { edit, view };
}

export function viewRemovalSettings(definition: Definition, wholeField: boolean): string[] {
  const override = definition.overrides?.formModeClasses?.view;
  const names: Record<string, string> = {
    component: 'View presentation',
    template: 'View template',
    model: 'View model',
    layout: 'View layout',
  };
  const settings = isObject(override)
    ? Object.keys(override).map(key => names[key] ?? 'Additional View setting “' + key + '”')
    : override !== undefined
      ? ['Unrecognised View override']
      : [];
  if (wholeField) {
    const fieldNames: Record<string, string> = {
      name: 'View field definition',
      component: 'View field settings',
      model: 'View answer and validator settings',
      layout: 'View layout and label',
      constraints: 'View access restrictions',
      expressions: 'View Rules',
      overrides: 'Other View overrides',
    };
    for (const key of Object.keys(definition)) {
      if (key === 'overrides' && Object.keys(definition.overrides ?? {}).every(item => item === 'formModeClasses')) {
        for (const mode of Object.keys(definition.overrides?.formModeClasses ?? {})) {
          if (mode !== 'view') settings.push('Additional mode setting “' + mode + '”');
        }
      } else settings.push(fieldNames[key] ?? 'Additional View field setting “' + key + '”');
    }
    if (definition.component.class === 'ContentComponent' && definition.component.config?.['template'] !== undefined)
      settings.push('Custom View template');
  }
  return [...new Set(settings)];
}

function withoutViewOverride(definition: Definition): Definition {
  const result = structuredClone(definition);
  delete result.overrides?.formModeClasses?.view;
  return result;
}

function withoutMode(definition: Definition): Definition {
  const result = structuredClone(definition);
  delete result.constraints?.allowModes;
  if (result.constraints && !Object.keys(result.constraints).length) delete result.constraints;
  return result;
}

export function standardView(edit: Node, view?: Node): Definition | string {
  const original = view?.definition ?? edit.definition;
  const candidate = view ? withoutMode(edit.definition) : withoutViewOverride(edit.definition);
  if (widensFormVisibility(viewAccess(view ?? edit, original), viewAccess(edit, candidate)))
    return 'The standard View could expose this answer to different roles or modes. Review visibility before switching.';
  if (!view) {
    if (
      !edit.siblings ||
      belowUnsupportedContainer(edit) ||
      !edit.definition.overrides?.formModeClasses ||
      !Object.hasOwn(edit.definition.overrides.formModeClasses, 'view') ||
      !['edit', 'view'].every(mode => allowsFormMode(edit.definition.constraints, mode))
    )
      return 'A standard View can only replace the View override on an all-mode field.';
    const override = original.overrides?.formModeClasses?.view;
    if (
      !isObject(override) ||
      !standardDisplayLabel({ component: override['component'], template: override['template'] }) ||
      !splittableField(candidate) ||
      edit.definition.overrides?.formModeClasses.edit !== undefined
    )
      return 'This field has its own presentation. Review the display in Advanced.';
    return candidate;
  }
  if (!standardDisplayLabel(original.overrides?.formModeClasses?.view))
    return 'This View version uses a custom display. To use the standard View, change its presentation in Advanced first.';
  if (
    !splittableField(candidate) ||
    edit.siblings !== view.siblings ||
    belowUnsupportedContainer(edit) ||
    !path(edit, candidate) ||
    path(edit, candidate) !== path(view) ||
    !ancestors(edit).every(part => allowsFormMode(part.constraints, 'view')) ||
    edit.definition.overrides?.formModeClasses?.view !== undefined
  )
    return 'The standard display may read a different answer here. Both versions must be in the same list, with the same answer path and a location visible in View.';
  // Empty settings left by the generated override are equivalent to omitted containers.
  const comparable = (definition: Definition): Definition => {
    const result = withoutMode(withoutViewOverride(definition));
    if (result.overrides?.formModeClasses && !Object.keys(result.overrides.formModeClasses).length)
      delete result.overrides.formModeClasses;
    if (result.overrides && !Object.keys(result.overrides).length) delete result.overrides;
    return result;
  };
  const editSettings = comparable(edit.definition);
  const viewSettings = comparable(original);
  if (!viewSettings.model?.config?.validators?.length && editSettings.model?.config?.validators) {
    delete editSettings.model.config.validators;
    if (!Object.keys(editSettings.model.config).length) delete editSettings.model.config;
  }
  if (json(editSettings) !== json(viewSettings))
    return 'The two versions have different settings. Review their visibility, Rules and validators before switching.';
  return candidate;
}

export function unlinkModeIssue(edit: Node, view: Node): string | undefined {
  if (path(edit) !== path(view) || !path(edit)) return 'These versions do not share a saved answer.';
  const location = containing(view, true);
  if (!location || !view.siblings) return 'The View version cannot be removed from its current location.';
  if (emptiesGroup([{ location, items: view.siblings.filter(field => field !== view.definition) }]))
    return 'The View version is the only child of its field group. Add another field there before unlinking.';
  return undefined;
}

export function pairEdit(
  configuration: unknown,
  edit: Node,
  nextEdit: Definition,
  options: {
    view?: Node;
    insert?: Definition;
    summary: string[];
    message: string;
    control: string;
    label?: (node: Node) => string;
    sharedFields?: FormCheck['sharedFields'];
  }
): ReviewedEdit | string {
  const { view, insert, summary, message, control, label = node => node.label } = options;
  const issue = repeatableModeIssue(edit) || (view && (repeatableModeIssue(view) || unlinkModeIssue(edit, view)));
  if (issue) return issue;
  const editLocation = containing(edit, true);
  if (
    !editLocation ||
    edit.siblings?.[edit.index] !== edit.definition ||
    (view && view.siblings?.[view.index] !== view.definition)
  )
    return 'These versions are no longer in their original locations. Reopen Edit and View to continue.';
  const draft = configuration as Draft;
  const nodes = flatten(outline(draft.componentDefinitions));
  const editItems = [...edit.siblings];
  editItems.splice(edit.index, 1, nextEdit, ...(insert ? [insert] : []));
  const changes: ListChange[] = [{ location: editLocation, items: editItems }];
  if (view) {
    if (view.siblings === edit.siblings) editItems.splice(editItems.indexOf(view.definition), 1);
    else
      changes.push({
        location: containing(view, true)!,
        items: view.siblings!.filter(field => field !== view.definition),
      });
  }

  const { candidate, nodes: projected, byDefinition } = project(draft, nodes, changes);
  const previous = new Map<string, string>();
  for (const node of nodes) {
    const next = byDefinition.get(node.definition === edit.definition ? nextEdit : node.definition);
    if (next) previous.set(next.pointer, node.pointer);
  }
  const validatorReferences = formValidatorReferences(
    draft,
    nodes,
    projected,
    pointer => previous.get(pointer),
    label,
    options.sharedFields
  );
  applyFormValidatorReferences(candidate, validatorReferences);
  const removedChecks = validatorReferences.filter(reference => !(reference.keep ?? reference.detach).rule);
  const projectedPointers = new Set(projected.map(node => node.pointer));
  return {
    candidate,
    summary: [
      ...summary,
      ...validatorReferences.map(reference => reference.label + '. ' + (reference.keep ?? reference.detach).text),
    ],
    previousPointer(pointer) {
      const validator = /^\/validators\/(\d+)(.*)$/.exec(pointer);
      if (validator && removedChecks.length) {
        let index = Number(validator[1]);
        for (const check of removedChecks) if (check.index <= index) index++;
        return '/validators/' + index + validator[2];
      }
      let node = pointer;
      while (node && !projectedPointers.has(node)) node = node.slice(0, node.lastIndexOf('/'));
      if (!node) return pointer;
      const before = previous.get(node);
      return before && before + pointer.slice(node.length);
    },
    edit: {
      kind: 'Edit and View change',
      focus: nextEdit,
      undoFocus: edit.definition,
      undoControl: control,
      quietSelection: true,
      message,
      undoMessage: 'Restored the previous Edit and View settings.',
      apply() {
        const undoLists = writeLists(draft, changes);
        const undoValidators = applyFormValidatorReferences(draft, validatorReferences);
        return () => {
          undoValidators();
          undoLists();
        };
      },
    },
  };
}
