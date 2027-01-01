import {
  formValidatorHeading,
  formValidatorTemplateExpression,
  inspectFormValidator,
  recogniseFormValidatorTemplate,
  resolveValidatorField,
  validatorAnswerMatches,
  validatorTargetMatches,
  validatorTargetPaths,
} from '@researchdatabox/sails-ng-common';
import { isObject, json, type Draft, type Node } from './form-config-draft';
import { validatorFields } from './form-config-validator-target';

type SharedFields = Parameters<typeof validatorFields>[1];
type Field = ReturnType<typeof validatorFields> extends Generator<infer T> ? T : never;
type FieldPaths = Field['paths'];

export interface FormValidatorReference {
  index: number;
  label: string;
  keep?: { text: string; rule: Record<string, unknown> };
  detach: { text: string; rule?: Record<string, unknown> };
  detachSelected: boolean;
}

export function formValidatorReferences(
  draft: Draft,
  before: Node[],
  after: Node[],
  previousPointer: (pointer: string) => string | undefined,
  label: (node: Node) => string,
  sharedFields?: SharedFields
): FormValidatorReference[] {
  if (!Array.isArray(draft.validators) || !draft.validators.length) return [];
  const oldFields = [...validatorFields(before, sharedFields)];
  const shared = Object.fromEntries(
    after.flatMap(node => {
      const previous = previousPointer(node.pointer);
      return previous && sharedFields?.[previous] ? [[node.pointer, sharedFields[previous]]] : [];
    })
  );
  const newFields = [...validatorFields(after, shared)];
  const previousByNode = new Map(after.map(node => [node, previousPointer(node.pointer)]));
  const originalField = (field: Field): Field | undefined => {
    const candidates = newFields.filter(next => previousByNode.get(next.node) === field.node.pointer);
    if (field.paths.formConfig) return candidates.find(next => next.paths.formConfig);
    const local = oldFields.find(prior => prior.node === field.node && prior.paths.formConfig);
    const suffix = field.paths.dataModel?.slice(local?.paths.dataModel?.length ?? 0);
    const nextLocal = candidates.find(next => next.paths.formConfig)?.paths.dataModel;
    return suffix && nextLocal
      ? candidates.find(
          next => !next.paths.formConfig && json(next.paths.dataModel) === json([...nextLocal, ...suffix])
        )
      : undefined;
  };
  return draft.validators.flatMap((rule, index): FormValidatorReference[] => {
    if (!isObject(rule)) return [];
    const inspected = inspectFormValidator(rule);
    const config = isObject(rule['config']) ? rule['config'] : undefined;
    const target = validatorTargetPaths(rule['targetField']);
    const checked = inspected.fields.map(path => ({
      path,
      before: resolveValidatorField(rule, path, requested =>
        oldFields.find(
          field => field.answer && field.paths.dataModel && validatorAnswerMatches(requested, field.paths.dataModel)
        )
      ),
    }));
    const moved = new Map<string, readonly string[] | undefined>();
    for (const { path, before } of checked) {
      if (!before) continue;
      const next = originalField(before)?.paths.dataModel;
      const prior = before.paths.dataModel!;
      if (
        (next && json(next) === json(prior)) ||
        (!next &&
          newFields.some(
            field => field.answer && field.paths.dataModel && validatorAnswerMatches(path, field.paths.dataModel)
          ))
      )
        continue;
      moved.set(json(path), next?.every((part): part is string => part !== null) ? next : undefined);
    }
    const linked = oldFields.filter(field => validatorTargetMatches(target, field.paths));
    const linkStillWorks = linked.some(field =>
      newFields.some(
        next => previousByNode.get(next.node) === field.node.pointer && validatorTargetMatches(target, next.paths)
      )
    );
    const lostLink = linked.length > 0 && !linkStillWorks;
    const shouldRelocateLink = lostLink && linked.length === 1;
    const linkDestination = shouldRelocateLink ? originalField(linked[0]) : undefined;
    const remappedTarget =
      linkDestination &&
      Object.fromEntries(Object.keys(target).map(key => [key, linkDestination.paths[key as keyof FieldPaths]]));
    if (!moved.size && !lostLink) return [];

    const nextFields = checked.flatMap(({ path }) => {
      const key = json(path);
      const next = moved.has(key) ? moved.get(key) : path;
      return next ? [next] : [];
    });
    const remaining = checked.filter(({ path }) => !moved.has(json(path))).map(({ path }) => path);
    const { targetField: _target, ...withoutLink } = rule;
    const template =
      rule['class'] === 'jsonata-expression' &&
      config &&
      // Legacy checks can be recognised for inspection without being generated templates.
      recogniseFormValidatorTemplate(config['expression']);
    const build = (fields: readonly (readonly string[])[], link: unknown) => ({
      ...withoutLink,
      ...(link !== undefined && { targetField: link }),
      ...(moved.size &&
        template && { config: { ...config, expression: formValidatorTemplateExpression(template.kind, fields) } }),
    });

    const keep =
      (!moved.size ||
        (template &&
          nextFields.length === checked.length &&
          new Set(nextFields.map(json)).size === nextFields.length)) &&
      (!lostLink || (remappedTarget && Object.values(remappedTarget).every(Boolean)))
        ? {
            text: 'Update the field reference in this check.',
            rule: build(nextFields, remappedTarget ?? rule['targetField']),
          }
        : undefined;
    const detachLink =
      (lostLink && (!moved.size || !remappedTarget)) ||
      checked.some(({ path, before }) => moved.has(json(path)) && !!before && linked.includes(before));
    const detach =
      moved.size && (!template || remaining.length < 2)
        ? {
            text:
              remaining.length < 2
                ? 'Remove this check. It needs at least two fields.'
                : 'Remove this check with its saved expression.',
          }
        : {
            text: moved.size
              ? 'Remove the affected answers from this check.' + (detachLink ? ' Show errors in the form summary.' : '')
              : 'Show errors in the form summary.',
            rule: build(remaining, detachLink ? undefined : (remappedTarget ?? rule['targetField'])),
          };
    return [
      {
        index,
        label: formValidatorHeading(
          inspected.name,
          checked.map(({ before }) => (before ? label(before.node) : 'Missing field'))
        ),
        keep,
        detach,
        detachSelected: false,
      },
    ];
  });
}

export function applyFormValidatorReferences(draft: Draft, references: FormValidatorReference[]): () => void {
  if (!references.length || !Array.isArray(draft.validators)) return () => {};
  const before = draft.validators;
  const byIndex = new Map(references.map(reference => [reference.index, reference]));
  draft.validators = before.flatMap((rule, index) => {
    const reference = byIndex.get(index);
    if (!reference) return [rule];
    const next = !reference.detachSelected && reference.keep ? reference.keep : reference.detach;
    return next.rule ? [next.rule] : [];
  });
  return () => {
    draft.validators = before;
  };
}
