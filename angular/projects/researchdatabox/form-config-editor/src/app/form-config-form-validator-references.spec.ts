import {
  formValidatorTemplateExpression,
  recogniseFormValidatorTemplate,
  type FormValidatorTemplate,
} from '@researchdatabox/sails-ng-common';
import { containing, project } from './form-config-arrangement';
import { flatten, outline, type Definition, type Draft } from './form-config-draft';
import { applyFormValidatorReferences, formValidatorReferences } from './form-config-form-validator-references';

function field(name: string): Definition {
  return { name, component: { class: 'SimpleInputComponent' }, model: { class: 'SimpleInputModel' } };
}

function fixture(kind: FormValidatorTemplate, count: number, link: boolean) {
  const children = [field('first'), field('second'), field('third')];
  const group: Definition = {
    name: 'group',
    component: { class: 'GroupComponent', config: { componentDefinitions: children } },
  };
  const fields = children.slice(0, count).map(child => ['group', child.name!]);
  const rule = {
    class: 'jsonata-expression',
    message: 'Check these answers',
    groups: { include: ['submit'] },
    config: { expression: formValidatorTemplateExpression(kind, fields), extra: 'keep' },
    ...(link && { targetField: { dataModel: fields[1] } }),
  };
  const unrelated = { class: 'jsonata-expression', config: { expression: 'true' } };
  const validators = [unrelated, rule, unrelated];
  const draft: Draft = { name: 'example', componentDefinitions: [group], validators };
  const nodes = flatten(outline(draft.componentDefinitions));
  return { draft, nodes, children, rule, validators, unrelated };
}

describe('Structural edits to form validator references', () => {
  for (const kind of ['date-order', 'presence-any', 'presence-all'] as const) {
    it('removes a two-field ' + kind + ' check with its field and restores its original position', () => {
      for (const link of [true, false]) {
        const { draft, nodes, children, validators, unrelated } = fixture(kind, 2, link);
        const projection = project(draft, nodes, [
          { location: containing(nodes[2])!, items: [children[0], children[2]] },
        ]);
        const before = new Map(
          nodes.map(node => [projection.byDefinition.get(node.definition)?.pointer, node.pointer])
        );
        const references = formValidatorReferences(
          draft,
          nodes,
          projection.nodes,
          pointer => before.get(pointer),
          node => node.label
        );
        expect(references.length).toBe(1);
        expect(references[0].keep).toBeUndefined();
        expect(references[0].detach.rule).toBeUndefined();
        const undo = applyFormValidatorReferences(draft, references);
        expect(draft.validators).toEqual([unrelated, unrelated]);
        undo();
        expect(draft.validators).toBe(validators);
      }
    });
  }

  it('keeps a three-field presence check with two retained answers and clears its removed error link', () => {
    const { draft, nodes, children, rule } = fixture('presence-all', 3, true);
    const projection = project(draft, nodes, [{ location: containing(nodes[2])!, items: [children[0], children[2]] }]);
    const before = new Map(nodes.map(node => [projection.byDefinition.get(node.definition)?.pointer, node.pointer]));
    const references = formValidatorReferences(
      draft,
      nodes,
      projection.nodes,
      pointer => before.get(pointer),
      node => node.label
    );
    const updated = references[0].detach.rule!;
    expect(updated['targetField']).toBeUndefined();
    expect(updated['message']).toBe(rule.message);
    expect(updated['groups']).toBe(rule.groups);
    expect(updated['config']).toEqual({
      extra: 'keep',
      expression: formValidatorTemplateExpression('presence-all', [
        ['group', 'first'],
        ['group', 'third'],
      ]),
    });
  });

  it('offers retaining or detaching answers after a group rename and remaps the error link', () => {
    const { draft, nodes } = fixture('presence-any', 3, true);
    const projection = project(draft, nodes, []);
    projection.nodes[0].definition.name = 'renamed';
    const [reference] = formValidatorReferences(
      draft,
      nodes,
      projection.nodes,
      pointer => pointer,
      node => node.label
    );
    expect(reference.keep?.rule['targetField']).toEqual({ dataModel: ['renamed', 'second'] });
    expect(
      recogniseFormValidatorTemplate((reference.keep?.rule['config'] as { expression: string }).expression)?.paths
    ).toEqual([
      ['renamed', 'first'],
      ['renamed', 'second'],
      ['renamed', 'third'],
    ]);
    expect(reference.detach.rule).toBeUndefined();
  });
});
