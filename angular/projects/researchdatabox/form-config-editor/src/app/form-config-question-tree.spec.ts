import {
  candidatesForRule,
  deleteTreeAnswer,
  deleteTreeQuestion,
  editableTreeRule,
  moveTreeItem,
  QuestionTreeDraft,
  rewriteTreeRule,
  type TreeRule,
} from './form-config-question-tree-edit';
import {
  applyTreeConfiguration,
  defaultTreeReferenceAction,
  treeReferences,
} from './form-config-question-tree-references';
import { TestBed } from '@angular/core/testing';
import { FormConfigQuestionTreeDialog } from './form-config-question-tree-dialog.component';
import {
  calculateQuestionTreeOutcomeInfo,
  isQuestionTreeQuestionActivated,
  nothingLogger,
  QuestionTreeHelper,
  type QuestionTreeQuestion,
} from '@researchdatabox/sails-ng-common';
import {
  inspectQuestionTree,
  questionTreeBindings,
  simulateQuestionTree,
  type QuestionTreeAnswer,
} from './form-config-question-tree';
import { layoutQuestionTree, treeBranches, treeNodeHeight, treeNodeWidth } from './form-config-question-tree-layout';
import {
  compileTreeCondition,
  followUpRule,
  endTreeSentence,
  treeAnyCondition,
  treeConditionSentence,
} from './form-config-question-tree-rule';
import { outline, type Definition } from './form-config-draft';
import jcu from './question-tree-jcu.fixture.json';

const question = (index: number, rules: QuestionTreeQuestion['rules'] = { op: 'true' }): QuestionTreeQuestion => ({
  id: 'question-' + index,
  label: 'Prompt ' + index,
  answersMin: 1,
  answersMax: index === 1 || index === 9 ? 2 : 1,
  answers: [
    { value: 'yes', label: 'Yes' },
    { value: 'no', label: 'No' },
  ],
  rules,
});

function sample() {
  const questions = Array.from({ length: 32 }, (_, index) =>
    question(
      index,
      index === 0
        ? { op: 'true' }
        : {
            op: 'in',
            q: 'question-' + (index < 10 ? index - 1 : 9 + Math.floor((index - 10) / 8)),
            a: [index < 10 || index % 2 ? 'yes' : 'no'],
          }
    )
  );
  questions[0].answers[1].outcome = 'none';
  questions[0].answers[1].meta = { tag: 'unsensitive' };
  questions[12].answers[0].outcome = 'sensitive';
  return {
    questions,
    availableOutcomes: [
      { value: 'none', label: 'No classification' },
      { value: 'sensitive', label: 'Sensitive' },
    ],
    availableMeta: { tag: { unsensitive: 'No sensitivity' } },
  };
}

describe('Question-tree inspection', () => {
  it('resolves translated prompts and inline fallbacks and finds downstream references', () => {
    const config = sample();
    delete config.questions[0].label;
    const tree = inspectQuestionTree(config, 'classification', (key, fallback) =>
      key === '@classification-item-question-0-label' ? 'Translated prompt' : fallback
    );
    expect(tree.questions[0].prompt).toBe('Translated prompt');
    expect(tree.questions[1].prompt).toBe('Prompt 1');
    const definition = (name: string, expressions?: Definition['expressions']): Definition => ({
      name,
      expressions,
      component: { class: 'SimpleInputComponent' },
    });
    const [node] = outline([
      definition('classification'),
      definition('result', [
        {
          name: 'Outcome',
          config: { template: 'formData.classification.`questiontree-outcome-info`.outcome' },
        },
      ]),
    ]);
    const bindings = questionTreeBindings(
      node,
      [
        {
          class: 'jsonata-expression',
          config: {
            expression: '($blank := ""; $.`classification`.`question-1`)',
          },
        },
      ],
      tree
    );
    expect(bindings.map(binding => binding.matches)).toEqual([['questiontree-outcome-info'], ['question-1']]);
  });

  it('uses construction validation for duplicates, cycles, ranges and unknown references', () => {
    const config = sample();
    config.questions[0].rules = { op: 'in', q: 'question-1', a: ['yes'] };
    config.questions[2].rules = { op: 'in', q: 'missing', a: ['no'] };
    config.questions[3].answersMin = 0;
    config.questions[4].answers[0].outcome = 'invalid';
    config.questions[4].answers[1].meta = { tag: 'invalid' };
    config.questions.push(question(31));
    const shared = new QuestionTreeHelper(nothingLogger);
    const aggregate = shared.validateQuestions(config.questions);
    const expected = config.questions.flatMap((item, index) =>
      shared.validateQuestion(
        item,
        index,
        config.availableOutcomes.map(value => value.value),
        config.availableMeta,
        aggregate.questionAnswerValuesMap
      )
    );
    const tree = inspectQuestionTree(config, 'classification', (_, fallback) => fallback);
    expect(tree.errors.length).toBe(aggregate.errors.length + expected.length);
    expect(tree.questions[0].issues[0]).toContain('loop');
    expect(tree.questions[31].issues[0]).toContain('reuse an ID');
    expect(tree.errors.find(issue => issue.text.includes('loop'))?.questions.map(item => item.index)).toEqual([0, 1]);
    expect(tree.questions[0].operators).toBe('');
    expect(simulateQuestionTree(tree, new Map()).active.size).toBe(0);
  });

  it('places 32 nodes deterministically without overlap in either orientation, including cycles', () => {
    const config = sample();
    const check = () => {
      const tree = inspectQuestionTree(config, 'classification', (_, fallback) => fallback);
      for (const direction of ['down', 'right'] as const) {
        const result = layoutQuestionTree(tree.questions, tree.edges, direction);
        expect(result).toEqual(layoutQuestionTree(tree.questions, tree.edges, direction));
        expect(result.nodes.length).toBe(32);
        for (const [index, position] of result.nodes.entries()) {
          expect(
            result.nodes
              .slice(index + 1)
              .some(
                other =>
                  Math.abs(position.x - other.x) < treeNodeWidth && Math.abs(position.y - other.y) < treeNodeHeight
              )
          ).toBeFalse();
        }
      }
    };
    check();
    config.questions[0].rules = { op: 'in', q: 'question-1', a: ['yes'] };
    check();
  });

  it('keeps the decision and its prerequisites in focused branches', () => {
    const tree = inspectQuestionTree(sample(), 'classification', (_, fallback) => fallback);
    const branches = treeBranches(tree);
    expect(branches.map(branch => branch.label)).toEqual(['Yes', 'No']);
    expect(branches.every(branch => branch.nodes.has(0) && branch.nodes.has(9))).toBeTrue();
    expect(branches.every(branch => branch.nodes.size < tree.questions.length)).toBeTrue();
  });

  it('matches runtime activation and payload for a parallel branch and clears answers from deactivated questions', () => {
    const config = sample();
    const tree = inspectQuestionTree(config, 'classification', (_, fallback) => fallback);
    const answers = new Map<number, QuestionTreeAnswer>([
      [0, 'yes'],
      [1, ['yes', 'no']],
    ]);
    for (let index = 2; index < 9; index++) answers.set(index, 'yes');
    answers.set(9, ['yes', 'no']);
    answers.set(12, 'yes');
    const data = Object.fromEntries([...answers].map(([index, value]) => [config.questions[index].id, value]));
    const current = simulateQuestionTree(tree, answers);
    expect(current.active).toEqual(
      new Set(
        config.questions.flatMap(({ id }, index) =>
          isQuestionTreeQuestionActivated(id, config.questions, data) ? [index] : []
        )
      )
    );
    expect(current.outcome).toEqual(calculateQuestionTreeOutcomeInfo(config, data));
    expect(current.outcome?.outcome.value).toBe('sensitive');
    answers.set(0, 'no');
    const hidden = simulateQuestionTree(tree, answers);
    expect(hidden.active).toEqual(new Set([0]));
    expect(hidden.outcome).toEqual(calculateQuestionTreeOutcomeInfo(config, { 'question-0': 'no' }));
  });
});

describe('Question-tree flow builder', () => {
  it('opens the dialog on the selected question with the real draft inspection', () => {
    TestBed.configureTestingModule({ imports: [FormConfigQuestionTreeDialog] });
    const fixture = TestBed.createComponent(FormConfigQuestionTreeDialog);
    const tree = inspectQuestionTree(sample(), 'classification', (_, fallback) => fallback);
    fixture.componentInstance.show(tree, 'Classification', 'flow', 1, () => {});
    const modal = fixture.nativeElement.querySelector('dialog');
    expect(modal.open).toBeTrue();
    expect(modal.querySelector('#qt-node-1').getAttribute('aria-pressed')).toBe('true');
    fixture.componentInstance.close();
  });

  const jcuTree = inspectQuestionTree(jcu, 'jcu-rdmp-data-classification', (key, fallback) =>
    key.endsWith('-published-or-public-data-yes-label')
      ? 'Public'
      : key.endsWith('-published-or-public-data-no-label')
        ? 'Non Public'
        : fallback
  );

  function openDialog(selected?: number, tree = jcuTree, tab: 'flow' | 'simulate' = 'flow') {
    TestBed.configureTestingModule({ imports: [FormConfigQuestionTreeDialog] });
    const fixture = TestBed.createComponent(FormConfigQuestionTreeDialog);
    const dialog = fixture.componentInstance;
    dialog.show(tree, 'JCU classification', tab, selected, () => {});
    const modal = fixture.nativeElement.querySelector('dialog') as HTMLDialogElement;
    const live = modal.querySelector('[role="status"]')!;
    const button = (name: string) =>
      [...modal.querySelectorAll('button')].find(
        element =>
          !element.closest('[hidden]') && (element.getAttribute('aria-label') || element.textContent?.trim()) === name
      )!;
    return { fixture, dialog, modal, live, button };
  }

  const controls: Array<[string, string, string?]> = [
    ['Public', 'Public. 9 questions.', 'Non Public'],
    ['Non Public', 'Non Public. 25 questions.', 'Public'],
    ['All', 'All branches. 32 questions.', 'Public'],
    ['→ Left-Right', 'Left-right diagram.'],
    ['↓ Top-Down', 'Top-down diagram.', '→ Left-Right'],
    ['Zoom in', 'Diagram at % percent.'],
    ['Zoom out', 'Diagram at % percent.', 'Zoom in'],
    ['Fit', 'Diagram fitted at % percent.', 'Zoom in'],
    ['Focus Q2', 'Focused Q2 at % percent.'],
    ['Outline', 'Question and trigger outline.'],
    ['Diagram', 'Flow diagram.', 'Outline'],
  ];

  for (const [name, message, previous] of controls) {
    it(`announces the current result once when activating ${name}`, () => {
      const { fixture, dialog, modal, live, button } = openDialog(1);
      dialog.setOutline(false);
      if (previous) button(previous).click();
      const observer = new MutationObserver(() => {});
      observer.observe(live, { childList: true, subtree: true, characterData: true });
      for (let repeat = 0; repeat < 2; repeat++) {
        button(name).click();
        const scale =
          modal.querySelector('[aria-label="Diagram zoom"] span')?.textContent?.trim().replace('%', '') ?? '';
        expect(live.textContent).toBe(message.replace('%', scale));
        fixture.detectChanges();
        expect(observer.takeRecords().length).toBe(1);
      }
      observer.disconnect();
      dialog.close();
    });
  }

  for (const open of [false, true]) {
    it(`wraps Tab in both directions with follow-up triggers ${open ? 'expanded' : 'collapsed'}`, () => {
      const { dialog, modal, button } = openDialog(9);
      const details = modal.querySelector<HTMLDetailsElement>('.qt-detail details')!;
      expect(details.open).toBeFalse();
      details.open = open;
      const last = open ? [...details.querySelectorAll('button')].at(-1)! : details.querySelector('summary')!;
      const first = button('Close builder');
      first.focus();
      first.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
      );
      expect(document.activeElement).toBe(last);
      last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      expect(document.activeElement).toBe(first);
      dialog.close();
    });
  }

  it('suspends the hidden selection and its highlights until its branch is displayed', () => {
    const { dialog, modal, live, button } = openDialog(9);
    dialog.setOutline(false);
    expect(modal.querySelector('.qt-ancestor')).not.toBeNull();
    button('Public').click();
    expect(live.textContent).toContain('Selected Q10 is in Non Public.');
    expect(modal.querySelector('.qt-branch-note')?.textContent).toContain('Selected Q10 is in Non Public.');
    expect(modal.querySelector('.qt-ancestor, .qt-descendant, .qt-dimmed, #qt-selected')).toBeNull();
    button('All').click();
    expect(modal.querySelector('#qt-node-9')?.getAttribute('aria-pressed')).toBe('true');
    expect(modal.querySelector('.qt-ancestor')).not.toBeNull();
    dialog.close();
  });

  it('announces the singular count and the current outcome once after answering', () => {
    const { fixture, dialog, modal, live } = openDialog(undefined, jcuTree, 'simulate');
    const observer = new MutationObserver(() => {});
    observer.observe(live, { childList: true, subtree: true, characterData: true });
    modal.querySelector<HTMLInputElement>('fieldset label:nth-of-type(2) input')!.click();
    fixture.detectChanges();
    expect(live.textContent).toBe('Q1 No selected. 1 active question. Outcome: No classification required.');
    expect(modal.querySelector('.qt-sim-summary')?.textContent).toContain('1 active question');
    expect(modal.querySelector('#qt-sim-outcome')?.textContent).toBe('Outcome: No classification required');
    expect(observer.takeRecords().length).toBe(1);
    observer.disconnect();
    dialog.close();
  });

  it('opens the issues disclosure and moves focus to it from Simulator', () => {
    const config = sample();
    config.questions[0].rules = { op: 'in', q: 'missing', a: ['no'] };
    const tree = inspectQuestionTree(config, 'classification', (_, fallback) => fallback);
    const { dialog, modal, button } = openDialog(undefined, tree, 'simulate');
    button('Show issues in Flow').click();
    const issues = modal.querySelector<HTMLDetailsElement>('details.qt-issues')!;
    expect(issues.open).toBeTrue();
    expect(document.activeElement).toBe(issues.querySelector('summary'));
    dialog.close();
  });

  const domainValues = jcuTree.questions[9].answers.slice(0, 8).map(answer => answer.value);
  const jcuPaths: Array<{ name: string; answers: Array<[number, QuestionTreeAnswer]>; count?: number }> = [
    { name: 'no classification', answers: [[1, 'no']], count: 1 },
    {
      name: 'Public',
      answers: [
        [1, 'yes'],
        [2, ['yes']],
      ],
    },
    {
      name: 'Public release',
      answers: [
        [1, 'yes'],
        [2, ['yes']],
        [3, 'no'],
        [9, 'yes'],
      ],
    },
    {
      name: 'Public personal information',
      answers: [
        [1, 'yes'],
        [2, ['yes']],
        [3, 'yes'],
        [4, 'yes'],
        [5, 'no'],
      ],
    },
    {
      name: 'Non Public',
      answers: [
        [1, 'yes'],
        [2, ['no']],
      ],
    },
    {
      name: 'both Q2 choices',
      answers: [
        [1, 'yes'],
        [2, ['yes', 'no']],
      ],
      count: 4,
    },
    {
      name: 'ecology, sanctions and SSBA',
      answers: [
        [1, 'yes'],
        [2, ['yes', 'no']],
        [10, [domainValues[2], domainValues[3], domainValues[5]]],
        [20, 'no'],
        [21, 'yes'],
        [22, 'yes'],
        [29, 'no'],
      ],
    },
    {
      name: 'all eight Q10 domains',
      answers: [
        [1, 'yes'],
        [2, ['no']],
        [10, domainValues],
      ],
    },
    {
      name: 'the 14-question review path',
      count: 14,
      answers: [
        [1, 'yes'],
        [2, ['yes']],
        [3, 'no'],
        [9, 'yes'],
        [2, ['no']],
        [10, domainValues],
        [11, 'yes'],
        [12, 'yes'],
      ],
    },
  ];

  for (const { name, answers, count } of jcuPaths) {
    it(`draws the simulator's exact active set for JCU ${name}`, () => {
      TestBed.configureTestingModule({ imports: [FormConfigQuestionTreeDialog] });
      const fixture = TestBed.createComponent(FormConfigQuestionTreeDialog);
      const dialog = fixture.componentInstance;
      dialog.show(jcuTree, 'JCU classification', 'flow', 9, () => {});
      dialog.orient('right');
      dialog.branchFocus(0);
      dialog.chooseTab('simulate');
      const rendered = (selector: string) =>
        [...fixture.nativeElement.querySelectorAll(selector)]
          .map(node => Number((node as Element).id.replace('qt-node-', '')))
          .sort((a, b) => a - b);
      const data: Record<string, QuestionTreeAnswer> = {};
      for (const [number, selections] of answers) {
        const question = jcuTree.questions[number - 1];
        for (const value of [selections].flat()) dialog.answer(question, value, true);
        const previous = data[question.definition.id];
        data[question.definition.id] = Array.isArray(selections) ? [previous ?? [], selections].flat() : selections;
      }
      const active = jcuTree.questions
        .filter(question => isQuestionTreeQuestionActivated(question.definition.id, jcuTree.runtime.questions!, data))
        .map(question => question.index);
      if (count !== undefined) expect(active.length).toBe(count);
      expect([...dialog.simulation.active]).toEqual(active);
      expect(dialog.simulation.outcome).toEqual(calculateQuestionTreeOutcomeInfo(jcuTree.runtime, data));
      dialog.setOutline(false);
      dialog.viewPath();
      fixture.detectChanges();
      expect(rendered('.qt-node.qt-path')).toEqual(active);
      expect(fixture.nativeElement.querySelectorAll('.qt-edge.qt-path').length).toBe(dialog.simulation.edges.size);
      dialog.setOutline(true);
      expect(rendered('.qt-outline-path > button')).toEqual(active);
      dialog.setOutline(false);
      dialog.chooseTab('outcomes');
      dialog.chooseTab('flow');
      dialog.orient('down');
      dialog.branchFocus(0);
      expect(rendered('.qt-node.qt-path')).toEqual(active.filter(index => dialog.branches[0].nodes.has(index)));
      dialog.branchFocus(-1);
      expect(rendered('.qt-node.qt-path')).toEqual(active);
      expect(fixture.nativeElement.querySelector('#qt-node-9').getAttribute('aria-pressed')).toBe('true');
      dialog.close();
    });
  }
});

describe('Question-tree draft editing', () => {
  const resolve = (key: string, fallback: string) =>
    key.endsWith('question-0-label') ? 'Translated prompt' : fallback;

  it('inherits the deleted parent’s activation rule in every reference while keeping the other conditions', () => {
    const root = { ...question(0), answersMax: 2 };
    const parent = question(1, { op: 'in', q: root.id, a: ['yes'] });
    const child = question(2, {
      op: 'and',
      args: [
        { op: 'in', q: parent.id, a: ['yes'] },
        {
          op: 'or',
          args: [
            { op: 'notin', q: parent.id, a: ['no'] },
            { op: 'only', q: root.id, a: ['no'] },
          ],
        },
      ],
    });
    const grandchild = question(3, { op: 'in', q: child.id, a: ['yes'] });
    const source = { questions: [root, parent, child, grandchild] };
    const copy = new QuestionTreeDraft(source, 'tree', resolve);
    const inherited = deleteTreeQuestion(copy.config, copy.inspect(), 1, 'keep');
    expect(inherited.rewritten).toEqual(new Set([2]));
    expect(inherited.config.questions?.[1].rules).toEqual({
      op: 'and',
      args: [parent.rules, { op: 'or', args: [parent.rules, { op: 'only', q: root.id, a: ['no'] }] }],
    });
    expect(isQuestionTreeQuestionActivated(child.id, inherited.config.questions!, { [root.id]: ['yes'] })).toBeTrue();
    expect(isQuestionTreeQuestionActivated(child.id, inherited.config.questions!, { [root.id]: ['no'] })).toBeFalse();
    expect(copy.config).toEqual(source);
    const removed = deleteTreeQuestion(copy.config, copy.inspect(), 1, 'delete');
    expect(removed.config.questions).toEqual([root]);
  });

  it('substitutes Always show only for an unconditional deleted question', () => {
    const root = question(0);
    const follow = question(1, { op: 'in', q: root.id, a: ['yes'] });
    const copy = new QuestionTreeDraft({ questions: [root, follow] }, 'tree', resolve);
    const { config } = deleteTreeQuestion(copy.config, copy.inspect(), 0, 'keep');
    expect(config.questions?.[0].rules).toEqual({ op: 'true' });
  });

  it('renames a question in rules, validators and sibling expressions and restores the form with one inverse', () => {
    const copy = new QuestionTreeDraft(sample(), 'tree-name', resolve);
    expect(copy.renameQuestion(0, 'first')).toBeTrue();
    expect(copy.questions[1].rules).toEqual({ op: 'in', q: 'first', a: ['yes'] });
    expect(copy.questions[0].labelKey).toBe('@tree-name-item-question-0-label');
    const definitions: Definition[] = [
      { name: 'tree-name', component: { class: 'QuestionTreeComponent', config: copy.source } },
      {
        name: 'result',
        component: { class: 'SimpleInputComponent' },
        expressions: [{ name: 'Read response', config: { template: 'formData.`tree-name`.`question-0`' } }],
      },
    ];
    const safe = '($answer := $trim($string($.`tree-name`.`question-0` ?: "")); $answer = "yes")';
    const uncertain = '$lookup($.`tree-name`, "question-0")';
    const form = {
      name: 'sample',
      componentDefinitions: definitions,
      validators: [
        {
          class: 'jsonata-expression',
          config: { expression: safe },
          targetField: { dataModel: ['tree-name', 'question-0'] },
        },
        { class: 'jsonata-expression', config: { expression: uncertain } },
      ],
    };
    const original = structuredClone(form);
    const [node] = outline(definitions);
    const references = treeReferences(form, node, copy.questionChanges(), location => location.label);
    expect(references.map(reference => [!!reference.updated, reference.warning])).toEqual([
      [true, false],
      [false, true],
      [true, false],
    ]);
    const undo = applyTreeConfiguration(form, definitions[0], copy.config, references, new Map());
    expect(form.validators[0].config.expression).toBe(safe.replace('question-0', 'first'));
    expect(form.validators[0].targetField?.dataModel).toEqual(['tree-name', 'first']);
    expect(form.validators[1].config.expression).toBe(uncertain);
    expect(definitions[1].expressions?.[0]['config']).toEqual({ template: 'formData.`tree-name`.`first`' });
    undo();
    expect(form).toEqual(original);
  });

  it('requires an explicit remove or keep choice for every deleted validator reference', () => {
    const definition: Definition = {
      name: 'tree-name',
      component: { class: 'QuestionTreeComponent', config: { questions: [] } },
    };
    const config = { questions: [question(0)] };
    const form = {
      name: 'sample',
      componentDefinitions: [definition],
      validators: [
        {
          class: 'jsonata-expression',
          message: '@validator-error-jcu-missing-ethics-information',
          config: { expression: '($data := $.`tree-name`.`question-0`; $data = "yes")' },
        },
        { class: 'jsonata-expression', config: { expression: '$.`tree-name`.`question-0` = "no"' } },
        { class: 'jsonata-expression', config: { expression: '$lookup($.`tree-name`, "question-0")' } },
      ],
    };
    const original = structuredClone(form);
    const [node] = outline([definition]);
    const refs = treeReferences(form, node, [{ oldValue: 'question-0' }], location => location.label);
    expect(refs.map(reference => defaultTreeReferenceAction(reference))).toEqual([undefined, undefined, undefined]);
    expect(refs.map(reference => reference.updated)).toEqual([undefined, undefined, undefined]);
    expect(refs[0].label).toBe('Missing ethics information');
    expect(refs[1].label).toBe('Custom validator 2');
    expect(() =>
      applyTreeConfiguration(
        form,
        definition,
        config,
        refs,
        new Map([
          ['/validators/0', 'update'],
          ['/validators/1', 'remove'],
          ['/validators/2', 'keep'],
        ])
      )
    ).toThrowError(/Choose Remove check or Keep check/);
    expect(() =>
      applyTreeConfiguration(
        form,
        definition,
        config,
        refs,
        new Map([
          ['/validators/0', 'keep'],
          ['/validators/1', 'remove'],
        ])
      )
    ).toThrowError(/Choose Remove check or Keep check/);
    expect(form).toEqual(original);
    const undo = applyTreeConfiguration(
      form,
      definition,
      config,
      refs,
      new Map([
        ['/validators/0', 'keep'],
        ['/validators/1', 'remove'],
        ['/validators/2', 'keep'],
      ])
    );
    expect(form.validators).toEqual([original.validators[0], original.validators[2]]);
    undo();
    expect(form).toEqual(original);
  });

  it('omits descendants and the selected question from the cycle-safe picker', () => {
    const copy = new QuestionTreeDraft(sample(), 'classification', resolve);
    const tree = copy.inspect();
    expect(candidatesForRule(tree, 0)).toEqual([]);
    expect(candidatesForRule(tree, 1).map(item => item.index)).toEqual([0]);
    copy.questions[0].rules = { op: 'in', q: copy.questions[1].id, a: ['yes'] };
    expect(copy.inspect().errors.some(error => error.text.includes('loop'))).toBeTrue();
  });

  it('keeps all six rule operations and authored extras, and presents deeper groups in Advanced', () => {
    const leaf = (op: 'in' | 'notin' | 'only') => ({ op, q: 'question-0', a: ['yes'] });
    const nested: TreeRule = {
      op: 'or',
      args: [leaf('in'), { op: 'and', args: [leaf('notin'), { op: 'or', args: [{ op: 'true' }, leaf('only')] }] }],
    };
    expect(editableTreeRule(nested)).toBeTrue();
    expect(editableTreeRule({ op: 'and', args: [nested] })).toBeFalse();
    expect(editableTreeRule({ ...nested, custom: true })).toBeFalse();
    const authored = { ...nested, custom: true };
    expect(rewriteTreeRule(authored, rule => rule)).toBe(authored);
  });

  it('compiles and recognises Includes any of at the root and in nested groups without changing the DSL', () => {
    const any = { op: 'any', q: 'question-0', a: ['no', 'yes'] } as const;
    const display = { ...any, a: [...any.a] };
    const compiled = compileTreeCondition(display);
    expect(compiled).toEqual({
      op: 'or',
      args: [
        { op: 'in', q: 'question-0', a: ['no'] },
        { op: 'in', q: 'question-0', a: ['yes'] },
      ],
    });
    expect(treeAnyCondition(compiled)).toEqual(display);
    expect(compileTreeCondition(treeAnyCondition(compiled)!)).toEqual(compiled);
    const nested: TreeRule = {
      op: 'and',
      args: [{ op: 'or', args: [{ op: 'only', q: 'question-1', a: ['yes'] }, compiled] }],
    };
    expect(editableTreeRule(nested)).toBeTrue();
    const config = { questions: [question(0), question(1), question(2, nested)] };
    const copy = new QuestionTreeDraft(config, 'tree', resolve);
    expect(copy.config.questions![2].rules).toEqual(nested);
    expect(copy.inspect().questions[2].rule).toContain('includes any of “No” or “Yes”');
    expect(treeAnyCondition({ ...compiled, custom: true })).toBeUndefined();
    expect(treeAnyCondition({ op: 'or', args: [{ op: 'in', q: 'question-0', a: ['no', 'yes'] }] })).toBeUndefined();
  });

  it('states the answer-set semantics and ends sentences without duplicated punctuation', () => {
    const sentence = (op: 'in' | 'any' | 'notin' | 'only', labels: string[]) =>
      endTreeSentence('Q10 ' + treeConditionSentence({ op, q: 'question-9', a: labels }, labels));
    expect(sentence('in', ['A.'])).toBe('Q10 includes “A”.');
    expect(sentence('in', ['A.', 'B.'])).toBe('Q10 includes all of “A” and “B”.');
    expect(sentence('notin', ['A.', 'B.'])).toBe('Q10 includes none of “A” or “B”.');
    expect(sentence('only', ['A.'])).toBe('Q10 is exactly “A”.');
    expect(sentence('any', ['A.', 'B.'])).toBe('Q10 includes any of “A” or “B”.');
  });

  it('updates only the Non Public comparison in both JCU checks and restores the entire draft in one Undo', () => {
    const validators = [
      {
        message: '@validator-error-jcu-missing-ethics-information',
        config: {
          expression:
            '($ethicalConsid := $trim($string($.`agls:policy_skos:note` ?: ""));' +
            '$dataIndivPublic := $trim($string($.`jcu-rdmp-data-classification`.`data-from-or-about-individuals` ?: ""));' +
            '$dataIndivNonPublic := $trim($string($.`jcu-rdmp-data-classification`.`data-about-individuals` ?: ""));' +
            '$dataIndiv := $dataIndivPublic = "yes" or $dataIndivNonPublic = "yes";' +
            '$not($length($ethicalConsid) = 0 and $dataIndiv);' +
            ')',
        },
      },
      {
        message: '@validator-error-jcu-missing-privacy-data-information',
        config: {
          expression:
            '($privacyInfo := $trim($string($.`agls:protectiveMarking_skos:note` ?: ""));' +
            '$dataIndivPublic := $trim($string($.`jcu-rdmp-data-classification`.`data-from-or-about-individuals` ?: ""));' +
            '$dataIndivNonPublic := $trim($string($.`jcu-rdmp-data-classification`.`data-about-individuals` ?: ""));' +
            '$dataIndiv := $dataIndivPublic = "yes" or $dataIndivNonPublic = "yes";' +
            '$not($length($privacyInfo) = 0 and $dataIndiv);' +
            ')',
        },
      },
    ];
    const name = 'jcu-rdmp-data-classification';
    const copy = new QuestionTreeDraft(jcu as unknown as { questions: QuestionTreeQuestion[] }, name, resolve);
    const definition: Definition = { name, component: { class: 'QuestionTreeComponent', config: copy.source } };
    const form = { name: 'sample', componentDefinitions: [definition], validators };
    const before = structuredClone(form);
    copy.renameAnswer(10, 0, 'confirmed');
    copy.renameAnswer(10, 0, 'verified');
    const refs = treeReferences(form, outline([definition])[0], copy.answerChanges(), item => item.label);
    expect(refs.map(defaultTreeReferenceAction)).toEqual(['update', 'update']);
    const undo = applyTreeConfiguration(form, definition, copy.config, refs, new Map());
    expect(JSON.stringify(copy.questions[11].rules)).toContain('verified');
    form.validators.forEach((item, index) =>
      expect(item.config.expression).toBe(
        before.validators[index].config.expression.replace(
          '$dataIndivNonPublic = "yes"',
          '$dataIndivNonPublic = "verified"'
        )
      )
    );
    undo();
    expect(form).toEqual(before);
    copy.deleteAnswer(10, 0, 'Yes');
    const deleted = treeReferences(form, outline([definition])[0], copy.answerChanges(), item => item.label);
    expect(deleted.map(defaultTreeReferenceAction)).toEqual([undefined, undefined]);
    expect(deleted.every(item => item.deleted)).toBeTrue();
  });

  it('scopes answer edits to the field and question, and requires a choice for ambiguous bindings', () => {
    const copy = new QuestionTreeDraft(sample(), 'tree', resolve);
    const definition: Definition = { name: 'tree', component: { class: 'QuestionTreeComponent', config: copy.source } };
    const expressions = [
      '$.tree.`question-0` = "yes"',
      '$.other.`question-0` = "yes"',
      '$.tree.`question-1` = "yes"',
      '$lookup($.tree, "question-0") = "yes"',
    ].map(template => ({ config: { template } }));
    const form = {
      name: 'sample',
      componentDefinitions: [
        definition,
        { name: 'sibling', expressions, component: { class: 'SimpleInputComponent' } },
      ],
    };
    const original = structuredClone(form);
    copy.renameAnswer(0, 0, 'confirmed');
    copy.renameQuestion(0, 'renamed');
    const refs = treeReferences(form, outline([definition])[0], copy.answerChanges(), item => item.label);
    expect(refs.map(defaultTreeReferenceAction)).toEqual(['update', undefined]);
    const undo = applyTreeConfiguration(form, definition, copy.config, refs, new Map([[refs[1].pointer, 'remove']]));
    expect(expressions.length).toBe(3);
    expect(expressions[0].config.template).toBe('$.tree.`question-0` = "confirmed"');
    undo();
    expect(form).toEqual(original);
  });

  it('opens a follow-up for either choice, and warns without blocking impossible or empty selections', () => {
    for (const max of [1, 2]) {
      const parent = { ...question(0), answersMax: max };
      const child = question(1, followUpRule(parent.id, ['yes', 'no']));
      expect(child.rules.op).toBe('or');
      for (const answer of ['yes', 'no']) {
        expect(
          isQuestionTreeQuestionActivated(child.id, [parent, child], { [parent.id]: max === 1 ? answer : [answer] })
        ).toBeTrue();
      }
      expect(followUpRule(parent.id, ['yes'])).toEqual({ op: 'in', q: parent.id, a: ['yes'] });
    }
    const questions = [
      question(0),
      question(1, { op: 'in', q: 'question-0', a: ['yes', 'no'] }),
      question(2, { op: 'in', q: 'question-0', a: [] }),
    ];
    const tree = inspectQuestionTree({ questions }, 'tree', resolve);
    expect(tree.issues.length).toBe(2);
    expect(tree.errors.length).toBe(0);
    expect(tree.questions[1].issues.length).toBe(1);
  });

  it('offers both deletion branches for the sole ecological trigger and preserves independent alternatives', () => {
    const copy = new QuestionTreeDraft(jcu as unknown as { questions: QuestionTreeQuestion[] }, 'tree', resolve);
    const keep = deleteTreeAnswer(copy.config, copy.inspect(), 9, 2, 'keep');
    expect([...keep.dependent]).toEqual([19, 20]);
    expect(keep.config.questions[19].rules).toEqual({ op: 'in', q: copy.questions[1].id, a: ['no'] });
    expect(
      isQuestionTreeQuestionActivated(copy.questions[19].id, keep.config.questions, { [copy.questions[0].id]: 'no' })
    ).toBeFalse();
    const drop = deleteTreeAnswer(copy.config, copy.inspect(), 9, 2, 'delete');
    expect(drop.config.questions.length).toBe(30);
    copy.questions[19].rules = followUpRule(
      copy.questions[9].id,
      copy.questions[9].answers.slice(1, 3).map(a => a.value)
    );
    const alternative = deleteTreeAnswer(copy.config, copy.inspect(), 9, 2, 'keep');
    expect(alternative.dependent.size).toBe(0);
    expect(alternative.config.questions[19].rules).toEqual({
      op: 'in',
      q: copy.questions[9].id,
      a: ['data-culturally-sensitive'],
    });
  });

  it('propagates a lost required answer through ALL but preserves independent ANY alternatives', () => {
    const a: TreeRule = { op: 'in', q: 'question-0', a: ['yes'] };
    const b: TreeRule = { op: 'in', q: 'question-1', a: ['no'] };
    const questions = [
      question(0),
      question(1),
      question(2, { op: 'and', args: [a, b] }),
      question(3, { op: 'or', args: [a, b] }),
      question(4, { op: 'or', args: [a, { ...b, q: 'question-2' }] }),
      question(5, { ...b, a: ['yes', 'no'] }),
      question(6, { ...b, op: 'only', a: ['yes', 'no'] }),
    ];
    const copy = new QuestionTreeDraft({ questions }, 'tree', resolve);
    const keep = deleteTreeAnswer(copy.config, copy.inspect(), 1, 1, 'keep');
    expect([...keep.dependent]).toEqual([2, 5, 6]);
    expect(keep.config.questions[2].rules).toEqual(a);
    expect(keep.config.questions[3].rules).toEqual(a);
    const drop = deleteTreeAnswer(copy.config, copy.inspect(), 1, 1, 'delete');
    expect(drop.config.questions.map(q => q.id)).toEqual(['question-0', 'question-1', 'question-3', 'question-4']);
    expect(drop.config.questions[3].rules).toEqual(a);
  });

  for (const nested of [false, true]) {
    it('keeps Q3 when replacing the last ecological trigger in ' + (nested ? 'ANY inside ALL' : 'ALL'), () => {
      const copy = new QuestionTreeDraft(jcu as unknown as { questions: QuestionTreeQuestion[] }, 'tree', resolve);
      const [people, domain, child] = [copy.questions[2], copy.questions[9], copy.questions[19]];
      const yes: TreeRule = { op: 'in', q: people.id, a: ['yes'] };
      const eco: TreeRule = { op: 'in', q: domain.id, a: [domain.answers[2].value] };
      child.rules = { op: 'and', args: [yes, nested ? { op: 'or', args: [eco] } : eco] };
      const kept = deleteTreeAnswer(copy.config, copy.inspect(), 9, 2, 'keep');
      expect(kept.config.questions[19].rules).toEqual({
        op: 'and',
        args: [yes, { op: 'in', q: copy.questions[1].id, a: ['no'] }],
      });
      const tree = copy.inspect(kept.config);
      const answers = new Map<number, QuestionTreeAnswer>([
        [0, 'yes'],
        [1, ['yes', 'no']],
        [2, 'no'],
      ]);
      expect(simulateQuestionTree(tree, answers).active.has(19)).toBeFalse();
      answers.set(2, 'yes');
      expect(simulateQuestionTree(tree, answers).active.has(19)).toBeTrue();
    });
  }

  it('requires a decision on the last Cultural alternative in the nested JCU rule', () => {
    const copy = new QuestionTreeDraft(jcu as unknown as { questions: QuestionTreeQuestion[] }, 'tree', resolve);
    const [gate, domain, child] = [copy.questions[1], copy.questions[9], copy.questions[10]];
    child.rules = {
      op: 'and',
      args: [
        { op: 'in', q: gate.id, a: ['no'] },
        { op: 'or', args: [{ op: 'in', q: domain.id, a: [domain.answers[1].value] }] },
      ],
    };
    const keep = deleteTreeAnswer(copy.config, copy.inspect(), 9, 1, 'keep');
    expect(keep.dependent.has(10)).toBeTrue();
    expect(keep.config.questions[10].rules).toEqual({ op: 'in', q: gate.id, a: ['no'] });
    const drop = deleteTreeAnswer(copy.config, copy.inspect(), 9, 1, 'delete');
    expect(drop.config.questions.some(q => q.id === child.id)).toBeFalse();
    expect(copy.inspect(drop.config).errors).toEqual([]);
  });

  it('requires manual decisions for lossy trim comparisons, including collisions after trimming', () => {
    for (const value of [' confirmed', 'confirmed ', 'two  words', 'confirmed']) {
      const source = sample();
      if (value === 'confirmed') source.questions[0].answers[1].value = ' confirmed';
      const copy = new QuestionTreeDraft(source, 'tree', resolve);
      const definition = { name: 'tree', component: { class: 'QuestionTreeComponent', config: source } };
      const form = {
        name: 'sample',
        componentDefinitions: [definition],
        validators: [
          { config: { expression: '($v := $trim($string($.tree.`question-0` ?: "")); $v = "yes")' } },
          { config: { expression: '$.tree.`question-0` = "yes"' } },
        ],
      };
      copy.renameAnswer(0, 0, value);
      const refs = treeReferences(form, outline([definition])[0], copy.answerChanges(), item => item.label);
      expect(refs.map(defaultTreeReferenceAction)).toEqual([undefined, 'update']);
      expect(refs[0].updated).toBeUndefined();
      const rows = copy.review(copy.inspect());
      expect(rows.length).toBe(1);
      if (value.trim() !== value) expect(rows[0].text).toContain('␠');
    }
  });

  it('tracks parsed quoted and escaped literals across two Apply transactions and one Undo', () => {
    const source = sample();
    const definition = { name: 'tree', component: { class: 'QuestionTreeComponent', config: source } };
    const expression = '($v := $trim($string($.tree.`question-0` ?: "")); $v = "yes" or $.tree.`question-1` = "yes")';
    const form = { name: 'sample', componentDefinitions: [definition], validators: [{ config: { expression } }] };
    const apply = (value: string) => {
      const copy = new QuestionTreeDraft(definition.component.config, 'tree', resolve);
      copy.renameAnswer(0, 0, value);
      const refs = treeReferences(form, outline([definition])[0], copy.answerChanges(), item => item.label);
      expect(refs.map(defaultTreeReferenceAction)).toEqual(['update']);
      expect(refs[0].previews?.length).toBe(1);
      return applyTreeConfiguration(form, definition, copy.config, refs, new Map());
    };
    const quoted = 'answer "yes" \\end\\';
    apply(quoted);
    const first = structuredClone(form);
    expect(form.validators[0].config.expression).toBe(expression.replace('"yes"', JSON.stringify(quoted)));
    const undo = apply('accepted');
    expect(form.validators[0].config.expression).toBe(expression.replace('"yes"', '"accepted"'));
    undo();
    expect(form).toEqual(first);
  });

  it('names incompatible ALL requirements and ignores alternative or negative conditions', () => {
    const yes: TreeRule = { op: 'in', q: 'question-0', a: ['yes'] };
    const no: TreeRule = { ...yes, a: ['no'] };
    const questions = [
      question(0),
      question(1, { op: 'and', args: [yes, no] }),
      question(2, { op: 'or', args: [yes, no] }),
      question(3, { op: 'and', args: [yes, { ...no, op: 'notin' }] }),
    ];
    const tree = inspectQuestionTree({ questions }, 'tree', resolve);
    expect(tree.errors).toEqual([]);
    expect(tree.issues.length).toBe(1);
    expect(tree.questions[1].issues[0]).toMatch(/Q1 includes “Yes”.*Q1 includes “No”/);
  });

  it('requires an explicit decision for a binding that reads a deleted question', () => {
    const definition = { name: 'tree', component: { class: 'QuestionTreeComponent', config: sample() } };
    const expressions = [{ config: { template: '$.tree.`question-0` = "yes"' } }];
    const form = {
      name: 'sample',
      componentDefinitions: [
        definition,
        { name: 'sibling', expressions, component: { class: 'SimpleInputComponent' } },
      ],
    };
    const refs = treeReferences(form, outline([definition])[0], [{ oldValue: 'question-0' }], item => item.label);
    expect(refs.map(defaultTreeReferenceAction)).toEqual([undefined]);
    expect(refs[0].manualKeys).toEqual(['template']);
    const undo = applyTreeConfiguration(form, definition, {}, refs, new Map([[refs[0].pointer, 'remove']]));
    expect(expressions.length).toBe(0);
    undo();
    expect(expressions.length).toBe(1);
  });

  it('retains the last complete rule when adding a group or clearing a chip and restores the original on abandon', () => {
    const copy = new QuestionTreeDraft(sample(), 'tree', resolve);
    const child = copy.questions[1];
    const previous = child.rules;
    const empty: TreeRule = { op: 'in', q: 'question-0', a: [] };
    copy.setRule(child, { op: 'or', args: [child.rules, { op: 'and', args: [{ ...empty, q: '' }] }] });
    expect(copy.incomplete(child)).toBeTrue();
    expect(copy.changed).toBeFalse();
    expect(copy.inspect().issues.length).toBe(1);
    copy.setRule(child, empty);
    expect(child.rules).toEqual(previous);
    expect(copy.ruleFor(child)).toEqual(empty);
    copy.setRule(child, previous);
    expect(copy.review(copy.inspect())).toEqual([]);
    expect(copy.inspect().issues.length).toBe(0);
  });

  it('quotes single answers, separates long alternatives and groups net changes by question', () => {
    const single = { op: 'any' as const, q: 'q', a: ['yes'] };
    expect(treeConditionSentence(single, ['Yes'])).toBe('includes “Yes”');
    const long = 'Information about individuals OR communities with their own conditions';
    expect(treeConditionSentence(single, [long, 'Other'])).toContain('includes any of:\n• “' + long + '”\n• “Other”');
    const copy = new QuestionTreeDraft(sample(), 'tree', resolve);
    copy.setPrompt(1, 'Updated', copy.inspect());
    copy.questions[1].rules = { op: 'true' };
    const row = copy.addQuestion();
    copy.setOutcome(copy.questions[row].answers[0], 'sensitive');
    moveTreeItem(copy.outcomes, 0, 1);
    const review = copy.review(copy.inspect());
    expect(review.length).toBe(3);
    expect(review[0].text).toContain('Q2 now always shows');
    expect(review[1].text).toContain('“Yes” → Sensitive');
    expect(review[2].text).toContain('No classification now ranks above Sensitive');
  });

  it('reorders priorities using the shared outcome calculation', () => {
    const config = sample();
    config.questions[0].answers[0].outcome = 'none';
    config.questions[1].answers[0].outcome = 'sensitive';
    const copy = new QuestionTreeDraft(config, 'tree', resolve);
    const answers = new Map<number, QuestionTreeAnswer>([
      [0, 'yes'],
      [1, ['yes']],
    ]);
    expect(simulateQuestionTree(copy.inspect(), answers).outcome?.outcome.value).toBe('sensitive');
    moveTreeItem(copy.outcomes, 0, 1);
    expect(simulateQuestionTree(copy.inspect(), answers).outcome?.outcome.value).toBe('none');
  });

  it('preserves authored defaults, label keys and unknown settings through a no-op round trip', () => {
    const config = {
      questions: [
        {
          ...question(0),
          label: '@tree-item-question-0-label',
          legacy: { enabled: false },
          answers: [{ value: 'yes', label: '@yes', meta: {}, outcome: '' }, { value: 'no' }],
        },
      ],
      availableMeta: { group: { tag: null } },
    };
    const copy = new QuestionTreeDraft(config, 'tree', resolve);
    copy.setPrompt(0, 'An inline override', copy.inspect());
    expect(copy.inspect().questions[0].prompt).toBe('An inline override');
    expect(copy.questions[0].labelKey).toBe('@tree-item-question-0-label');
    copy.setPrompt(0, undefined, copy.inspect());
    copy.renameQuestion(0, 'temporary-id');
    copy.renameAnswer(0, 0, 'temporary-answer');
    copy.renameAnswer(0, 0, 'yes');
    copy.renameQuestion(0, 'question-0');
    copy.setTag(copy.questions[0].answers[0], 'group', 'tag');
    copy.setTag(copy.questions[0].answers[0], 'group', '');
    expect(copy.changed).toBeFalse();
    expect(copy.config).toEqual(config);
    expect(copy.review(copy.inspect())).toEqual([]);
  });
});
