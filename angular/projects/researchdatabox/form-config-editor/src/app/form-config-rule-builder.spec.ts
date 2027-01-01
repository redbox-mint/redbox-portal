import { TestBed } from '@angular/core/testing';
import { FormConfigRuleChoices } from './form-config-rule-choices';
import { generatedRulePair, ruleTest } from '@researchdatabox/sails-ng-common';
import { FormConfigApiService } from './form-config-api.service';
import { FormConfigRuleBuilder } from './form-config-rule-builder.component';
import { FormConfigRequiredCondition } from './form-config-required-condition.component';
import { outline, type Definition } from './form-config-draft';
import { authoredRuleSummary } from './form-config-rule-edit';
import { hasCalculationCycle } from './form-config-rule-builder';

describe('calculation dependencies', () => {
  it('checks self-references and indirect cycles in nested sections', () => {
    const calculated = (name: string): Definition => ({
      name,
      component: { class: 'SimpleInputComponent' },
      expressions: [{ name: 'calculate-' + name, config: { target: 'model.value' } }],
    });
    const nodes = outline([
      {
        name: 'section',
        component: {
          class: 'TabContentComponent',
          config: { componentDefinitions: [calculated('one'), calculated('two')] },
        },
      },
    ]);
    const [one, two] = nodes[0].children.map(node => node.pointer);
    const reader = (pointer: string) => `${pointer}/expressions/0`;

    expect(hasCalculationCycle(nodes, { [one]: [reader(one)] }, one)).toBeTrue();
    expect(hasCalculationCycle(nodes, { [two]: [reader(one)], [one]: [reader(two)] }, one)).toBeTrue();
    expect(hasCalculationCycle(nodes, { [two]: [reader(one)] }, one)).toBeFalse();
  });
});

describe('Required condition reuse', () => {
  it('offers the positive Is condition when Hide when uses Is not', () => {
    const nodes = outline([
      { name: 'source', component: { class: 'SimpleInputComponent' }, model: { class: 'SimpleInputModel' } },
      { name: 'target', component: { class: 'SimpleInputComponent' } },
    ]);
    TestBed.configureTestingModule({
      providers: [
        { provide: FormConfigRuleChoices, useValue: { choices: () => [], vocabularyChoices: () => undefined } },
      ],
    });
    const control = TestBed.runInInjectionContext(() => new FormConfigRequiredCondition());
    control.editor = {
      allNodes: nodes,
      mode: 'edit',
      role: 'Admin',
      additionalRoles: [],
      arrangementLabel: (node: (typeof nodes)[number]) => node.definition.name ?? '',
    } as unknown as typeof control.editor;
    control.node = nodes[1];
    control.rule = { class: 'required' };
    control.node.definition.expressions = generatedRulePair('hide-when', 'hide-when-source', [
      { path: ['source'], kind: 'string', comparison: 'is-not', answer: 'other' },
    ]).map(rule => ({ ...rule }));
    expect(control.copy?.condition).toEqual({
      sourcePath: ['source'],
      valueKind: 'string',
      operator: 'is',
      value: 'other',
    });
    control.rule.requiredWhen = control.copy?.condition;
    expect(control.description).toBe('Required only when source is “other”.');
    expect(control.copy).toBeUndefined();
    delete control.rule.requiredWhen;

    control.node.definition.expressions = generatedRulePair('hide-when', 'hide-when-source', [
      { path: ['source'], kind: 'string', comparison: 'is', answer: 'other' },
    ]).map(rule => ({ ...rule }));
    expect(control.copy).toBeUndefined();
  });
});

describe('legacy conditions', () => {
  it('explains the authored Yes and Other restriction with the field captions', () => {
    const nodes = outline([
      { name: 'uon:involvesPhysicalMaterials', component: { class: 'RadioInputComponent' } },
      { name: 'uon:physicalMaterialSources', component: { class: 'CheckboxInputComponent' } },
    ]);
    const captions = ['Involves physical materials', 'Physical material sources'];
    const editor = {
      allNodes: nodes,
      arrangementLabel: (node: (typeof nodes)[number]) => captions[node.index],
      rules: undefined,
    };
    const formula =
      'formData.`uon:involvesPhysicalMaterials` = "yes" and "other" in formData.`uon:physicalMaterialSources`';
    const rule = {
      name: 'visibility',
      config: {
        target: 'field.visible',
        template: formula,
        condition: '/mainTab/storage/uon:involvesPhysicalMaterials::field.value.changed',
      },
    };
    expect(authoredRuleSummary(rule, editor).lead).toBe(
      'Show this field when Involves physical materials is Yes and Physical material sources includes Other. Otherwise, hide it.'
    );
    expect(rule.config.template).toBe(formula);
  });
});

describe('rule builder carry-overs', () => {
  const source = (name: string, mode: 'edit' | 'view' = 'edit'): Definition => ({
    name,
    component: { class: 'SimpleInputComponent', config: { label: 'Funding body' } },
    model: { class: 'SimpleInputModel' },
    constraints: { allowModes: [mode] },
  });

  function builder(definitions: Definition[]) {
    TestBed.configureTestingModule({
      providers: [
        { provide: FormConfigApiService, useValue: {} },
        { provide: FormConfigRuleChoices, useValue: { choices: () => [], vocabularyChoices: () => undefined } },
      ],
    });
    const fixture = TestBed.createComponent(FormConfigRuleBuilder);
    const component = fixture.componentInstance;
    const allNodes = outline(definitions);
    component.editor = {
      allNodes,
      mode: 'edit',
      role: 'Researcher',
      additionalRoles: [],
      arrangementLabel: (node: (typeof allNodes)[number]) =>
        node.definition.component.config?.label ?? node.definition.name ?? '',
      visibilityLocation: () => 'Financial details / Funding body',
      visibilityCounterparts: () => [{ node: allNodes[1], mode: 'view', rules: '' }],
    } as unknown as typeof component.editor;
    component.node = allNodes.at(-1)!;
    component.kind = 'show-when';
    return { component, allNodes };
  }

  it('omits an unavailable View-only row while retaining an already selected source and reason', () => {
    const { component, allNodes } = builder([source('editFunding'), source('viewFunding', 'view'), source('target')]);
    component.conditions = [{ source: allNodes[1], comparison: 'is', answer: 'ARC' }];
    expect(
      component.sourceOptions('funding body').groups.flatMap(group => group.entries.map(entry => entry.name))
    ).not.toContain(allNodes[1].pointer);
    expect(component.conditions[0].source).toBe(allNodes[1]);
    expect(component.unavailable(allNodes[1])).toBe('Unavailable in this mode or role');
  });

  it('passes the selected predicates and their stored values into Advanced', () => {
    const { component, allNodes } = builder([source('first'), source('second'), source('target')]);
    component.conditions = [
      { source: allNodes[0], comparison: 'is', answer: '01' },
      { source: allNodes[1], comparison: 'is-not', answer: '02' },
    ];
    const advance = jasmine.createSpy('advance');
    component.advanced = advance;
    component.useAdvanced();
    const condition = [
      ruleTest({ path: ['first'], kind: 'string', comparison: 'is', answer: '01' }),
      ruleTest({ path: ['second'], kind: 'string', comparison: 'is-not', answer: '02' }),
    ].join(' and ');
    expect(advance).toHaveBeenCalledOnceWith({
      name: '',
      config: { conditionKind: 'jsonata', target: 'field.visible', condition, template: 'true', runOnFormReady: true },
    });
  });

  it('identifies both versions even when their field captions and locations match', () => {
    const { component, allNodes } = builder([source('funding'), source('funding', 'view')]);
    component.node = allNodes[0];
    expect(component.pairedWriteLocations).toEqual([
      'Financial details / Funding body (Edit version)',
      'Financial details / Funding body (View version)',
    ]);
  });
});
