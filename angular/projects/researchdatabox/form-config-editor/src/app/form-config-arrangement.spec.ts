import { componentCreation, createFormDefinition, validFormFieldName } from '@researchdatabox/sails-ng-common';
import type { ComponentCatalogItem } from './form-config-api.service';
import {
  behaviourComponentPath,
  behaviourRelocations,
  bindingCollision,
  changedAnswerPath,
  checkMove,
  emptiesGroup,
  inside,
  moveChanges,
  nameBase,
  paths,
  project,
  writeLists,
} from './form-config-arrangement';
import { flatten, outline, type Definition, type Draft } from './form-config-draft';

function catalogItem(componentClass: string, modelClass?: string, layoutClass?: string): ComponentCatalogItem {
  return {
    componentClass,
    modelClass,
    layoutClass,
    palette: componentCreation[componentClass],
    category: '',
    configKeys: [],
    description: '',
    displayName: '',
    defaultConfig: {},
    allowedInSlots: [],
    allowedModels: [],
  };
}

const text = catalogItem('SimpleInputComponent', 'SimpleInputModel');
const tabs = catalogItem('TabComponent', undefined, 'TabLayout');
const tab = catalogItem('TabContentComponent', undefined, 'TabContentLayout');
const accordion = catalogItem('AccordionComponent', undefined, 'AccordionLayout');
const panel = catalogItem('AccordionPanelComponent', undefined, 'AccordionPanelLayout');
const content = catalogItem('ContentComponent');
const catalog = [text, tabs, tab, accordion, panel, content];
const field = (name: string, more: Partial<Definition> = {}): Definition => ({
  name,
  component: { class: text.componentClass },
  ...more,
});
const container = (name: string, componentClass: string, children: Definition[]): Definition => ({
  name,
  component: { class: componentClass, config: { componentDefinitions: children } },
});

describe('form arrangement', () => {
  it('reports changed group paths, rejects collisions and detects an emptied group', () => {
    const answer = field('answer');
    const left = container('first', 'GroupComponent', [answer]);
    const right = container('second', 'GroupComponent', [field('other')]);
    const draft = { name: 'draft', componentDefinitions: [left, right] };
    const nodes = flatten(outline(draft.componentDefinitions));
    const source = nodes[1];
    const changes = moveChanges(draft, [source], inside(nodes[2])!)!;
    const projected = project(draft, nodes, changes);
    expect(emptiesGroup(changes)).toBeTrue();
    expect(checkMove(nodes, [source], projected, catalog)).toBe('Changes where answers are stored.');
    expect(checkMove(nodes, [source], projected, catalog, true)).toBeUndefined();
    const after = paths(projected.nodes, catalog).get(projected.byDefinition.get(answer)!)?.path;
    expect(changedAnswerPath(paths(nodes, catalog).get(source)?.path, after)).toBe('first / answer → second / answer');
    expect(changedAnswerPath(after, after)).toBeUndefined();
    right.component.config!.componentDefinitions!.push(field('answer'));
    const conflict = project(draft, nodes, moveChanges(draft, [source], inside(nodes[2])!)!);
    expect(checkMove(nodes, [source], conflict, catalog, true)).toMatch(/already appears/);
  });

  it('normalises a label or the final unresolved key segment and preserves valid non-Latin names', () => {
    expect(nameBase('Piñón  中国 42', '')).toBe('pinon_中国_42');
    expect(nameBase('@domain:untranslated.key-segment', '')).toBe('key_segment');
    expect(nameBase('@domain:key', 'Étude de cas')).toBe('etude_de_cas');
    expect(nameBase('!!!', '')).toBe('field');
    expect(validFormFieldName('研究.$segment-2:a')).toBeTrue();
    for (const name of ['__proto__', 'a.constructor', 'prototype.child', 'a..b', 'a[b]'])
      expect(validFormFieldName(name)).toBeFalse();
  });

  it('updates a proven behaviour reference with the same arrangement Undo and preserves opaque formulas', () => {
    const draft: Draft = {
      name: 'test',
      componentDefinitions: [field('source')],
      behaviours: [{ name: 'Use source', condition: '/source::field.value.changed', actions: [] }],
    };
    const nodes = outline(draft.componentDefinitions);
    const [source] = nodes;
    const index = {
      sources: { [source.pointer]: { event: '/source', layout: '/source-layout' } },
      uses: {},
      unresolved: 0,
      behaviours: {
        unresolved: true,
        uses: {
          [source.pointer]: [
            {
              pointer: '/behaviours/0/condition',
              relation: 'Starts here',
              name: 'Use source',
              paused: false,
              fallback: false,
            },
          ],
        },
      },
    };
    const [reference] = behaviourRelocations(draft, index, nodes, nodes, node =>
      behaviourComponentPath(node, { definition: source.definition, name: 'renamed' })
    );
    const undo = reference.update!();
    expect(draft.behaviours![0].condition).toBe('/renamed::field.value.changed');
    undo();
    expect(draft.behaviours![0].condition).toBe('/source::field.value.changed');
    expect(behaviourRelocations(draft, index, nodes, nodes, () => '', true)[0].update).toBeUndefined();
  });

  it('uses separate starter objects and escapes instruction text before rendering', () => {
    for (const [parent, child, slot] of [
      [tabs, tab, 'tabs'],
      [accordion, panel, 'panels'],
    ] as const) {
      const definition = createFormDefinition(catalog, parent, 'parent', '@section-label');
      const children = definition.component.config[slot] as Definition[];
      expect(children[0]).toEqual({
        name: 'section_1',
        component: { class: child.componentClass, config: { label: 'Section 1', componentDefinitions: [] } },
        layout: { class: child.layoutClass!, config: { label: 'Section 1', buttonLabel: 'Section 1' } },
      });
      expect(createFormDefinition(catalog, parent, 'another', 'Label').component.config[slot]).not.toBe(children);
    }
    expect(
      createFormDefinition(catalog, content, 'help', 'Instructions', '<b>Plain & safe</b>').component.config['content']
    ).toBe('&lt;b&gt;Plain &amp; safe&lt;/b&gt;');
  });

  it('preserves a same-answer pair across layout lists and undoes the whole operation in the original arrays', () => {
    const edit = field('funding', { constraints: { allowModes: ['edit'] } });
    const view = field('funding', { constraints: { allowModes: ['view'] } });
    const dest = field('existing');
    const first = container('first', 'TabContentComponent', [edit, view]);
    const second = container('second', 'AccordionPanelComponent', [dest]);
    const draft: Draft = { name: 'form', componentDefinitions: [first, second] };
    const nodes = flatten(outline(draft.componentDefinitions));
    const location = inside(nodes[3])!;
    const sources = nodes.slice(1, 3);
    const changes = moveChanges(draft, sources, location, dest)!;
    const moved = project(draft, nodes, changes);
    expect(checkMove(nodes, sources, moved, catalog)).toBeUndefined();
    const oldList = first.component.config!.componentDefinitions!;
    const newList = second.component.config!.componentDefinitions!;
    const undo = writeLists(draft, changes);
    expect(oldList).toEqual([]);
    expect(newList).toEqual([edit, view, dest]);
    expect(newList[0]).toBe(edit);
    expect(newList[1]).toBe(view);
    undo();
    expect(oldList).toEqual([edit, view]);
    expect(newList).toEqual([dest]);
    expect(oldList[0]).toBe(edit);
  });

  it('blocks effective binding conflicts and changes in named group and repeatable paths', () => {
    const source = field('answer');
    const target = container('target', 'TabContentComponent', [field('other')]);
    const group = container('group', 'GroupComponent', []);
    const item = container('', 'GroupComponent', []);
    const repeatable: Definition = {
      name: 'list',
      component: { class: 'RepeatableComponent', config: { elementTemplate: item } },
      model: { class: 'RepeatableModel' },
    };
    const draft: Draft = { name: 'form', componentDefinitions: [source, target, group, repeatable] };
    const nodes = flatten(outline(draft.componentDefinitions));
    const existing = createFormDefinition(catalog, text, 'answer', 'Answer');
    expect(bindingCollision(draft, nodes, inside(nodes[1])!, existing, catalog)).toBeTrue();
    expect(bindingCollision(draft, nodes, inside(nodes[3])!, existing, catalog)).toBeFalse();
    for (const node of [nodes[3], nodes[5]]) {
      const changes = moveChanges(draft, [nodes[0]], inside(node)!)!;
      expect(checkMove(nodes, [nodes[0]], project(draft, nodes, changes), catalog)).toContain(
        'Changes where answers are stored'
      );
    }
    expect(moveChanges(draft, [nodes[3]], inside(nodes[3])!)).toBeUndefined();
    expect(draft.componentDefinitions[0]).toBe(source);
  });

  it('reports a mode mismatch before comparing the answer path', () => {
    const source = field('answer', { constraints: { allowModes: ['view'] } });
    const group = container('group', 'GroupComponent', []);
    group.constraints = { allowModes: ['edit'] };
    const draft: Draft = { name: 'form', componentDefinitions: [source, group] };
    const nodes = flatten(outline(draft.componentDefinitions));
    const moved = project(draft, nodes, moveChanges(draft, [nodes[0]], inside(nodes[1])!)!);
    expect(checkMove(nodes, [nodes[0]], moved, catalog)).toBe('This component would be unavailable in View.');
    delete group.constraints;
    expect(
      checkMove(nodes, [nodes[0]], project(draft, nodes, moveChanges(draft, [nodes[0]], inside(nodes[1])!)!), catalog)
    ).toBe('Changes where answers are stored.');
  });

  it('distinguishes sibling-name collisions from overlapping answer paths', () => {
    const source = field('answer');
    const matching = field('answer');
    const target = container('target', 'TabContentComponent', [matching]);
    const elsewhere = container('elsewhere', 'TabContentComponent', [
      field('different', { overrides: { replaceName: 'answer' } }),
    ]);
    const draft: Draft = { name: 'form', componentDefinitions: [source, target, elsewhere] };
    const check = () => {
      const nodes = flatten(outline(draft.componentDefinitions));
      const changes = moveChanges(draft, [nodes[0]], inside(nodes[1])!)!;
      return checkMove(nodes, [nodes[0]], project(draft, nodes, changes), catalog);
    };
    expect(check()).toBe('A field with this name already appears here in the same form mode.');
    target.component.config!.componentDefinitions = [];
    source.constraints = { allowModes: ['edit'] };
    target.constraints = { allowModes: ['view'] };
    expect(check()).toBe('This component would be unavailable in Edit.');

    // The move activates an overlap that did not exist at the original location.
    const old = container('old', 'TabContentComponent', [source]);
    old.constraints = { allowModes: ['view'] };
    draft.componentDefinitions[0] = old;
    delete target.constraints;
    const nodes = flatten(outline(draft.componentDefinitions));
    const changes = moveChanges(draft, [nodes[1]], inside(nodes[2])!)!;
    expect(checkMove(nodes, [nodes[1]], project(draft, nodes, changes), catalog)).toBe(
      'An existing field already uses this answer path in the same form mode.'
    );
  });
});
