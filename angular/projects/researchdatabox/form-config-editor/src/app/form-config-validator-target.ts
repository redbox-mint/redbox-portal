import {
  formArrangementPath,
  formVisibilityRules,
  validatorFieldPaths,
  validatorSharedFields,
  type SharedField,
} from '@researchdatabox/sails-ng-common';
import { decodePointerKey, type Node } from './form-config-draft';

export function* validatorFields(nodes: readonly Node[], sharedFields?: Record<string, { applied: SharedField[] }>) {
  const fields = new Map<Node, { names: (string | null)[]; answers: (string | null)[]; editable: boolean }>();
  for (const node of nodes) {
    const parent = node.parent && fields.get(node.parent);
    const definition = node.definition;
    const name = definition.overrides?.replaceName ?? definition.name;
    const names = [...(parent?.names ?? []), name];
    const answers = formArrangementPath(
      parent?.answers ?? [],
      { ...definition, name },
      node.pointer.endsWith('/elementTemplate')
    );
    const editable = parent?.editable !== false && !formVisibilityRules(definition, false).denyModes.includes('edit');
    fields.set(node, { names, answers, editable });
    if (!editable) continue;
    const path = node.pointer.slice(1).split('/').map(decodePointerKey);
    yield {
      node,
      paths: validatorFieldPaths(path, answers, names),
      answer: !!definition.model,
      labels: [] as string[],
    };
    const applied = sharedFields?.[node.pointer]?.applied ?? [];
    for (const { dataModel, labels } of validatorSharedFields(answers, applied)) {
      yield { node, paths: { dataModel }, answer: true, labels: applied.length === 1 ? labels.slice(1) : labels };
    }
  }
}
