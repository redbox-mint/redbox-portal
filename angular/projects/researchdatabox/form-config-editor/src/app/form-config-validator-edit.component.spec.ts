import { TestBed } from '@angular/core/testing';
import { TranslationService } from '@researchdatabox/portal-ng-common';
import { formValidatorTemplateExpression } from '@researchdatabox/sails-ng-common';
import { FormConfigApiService } from './form-config-api.service';
import { flatten, outline, type Definition, type Draft } from './form-config-draft';
import type { FormConfigEditorComponent } from './form-config-editor.component';
import { FormConfigValidatorEdit } from './form-config-validator-edit.component';

describe('Form validator authoring', () => {
  const text = (name: string): Definition => ({
    name,
    component: { class: 'SimpleInputComponent' },
    model: { class: 'SimpleInputModel' },
  });
  const unknown = { class: 'custom-legacy', message: '@legacy', config: { untouched: [2, 1] } };
  const path = (name: string) => JSON.stringify([name]);
  let draft: Draft;
  let validate: jasmine.Spy;

  beforeEach(() => {
    validate = jasmine.createSpy('validate').and.resolveTo({ findings: [], translations: {} });
    draft = {
      name: 'draft',
      componentDefinitions: [
        text('title'),
        text('description'),
        {
          ...text('private'),
          constraints: { authorization: { allowRoles: ['Admin'] } },
        },
      ],
      validators: [unknown],
      validationGroups: { submit: { initialMembership: 'none' } },
      validationOperations: {
        submit: { enabledValidationGroups: ['submit'] },
        save: { enabledValidationGroups: ['all'] },
      },
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: FormConfigApiService, useValue: { validate } },
        { provide: TranslationService, useValue: { t: (value: string) => value } },
      ],
    });
  });

  function open(index?: number) {
    const allNodes = flatten(outline(draft.componentDefinitions));
    let restore: () => void;
    const editor = {
      allNodes,
      draft,
      configuration: draft,
      formName: 'draft',
      draftGeneration: 1,
      workbenchDisabled: false,
      focusElement: jasmine.createSpy('focus'),
      membershipGroups: ['all', 'submit'],
      operations: Object.entries(draft.validationOperations ?? {}),
      listValues: (value: unknown) => (Array.isArray(value) ? value : []),
      arrangementLabel: (node: (typeof allNodes)[number]) => node.label,
      lineage: (node: (typeof allNodes)[number]) => {
        const result = [node];
        for (let parent = node.parent; parent; parent = parent.parent) result.push(parent);
        return result;
      },
      lintMessage: (finding: { message: string }) => finding.message,
      translate: (value: string) => value,
      operationCaption: (value: string) => value,
      operationUsage: () => 'Used by: “Submit for review” button',
      operationButtons: (value: string) => (value === 'submit' ? ['Submit for review'] : []),
      commitStructure: (change: { apply: () => () => void }) => {
        restore = change.apply();
      },
    } as unknown as FormConfigEditorComponent;
    const fixture = TestBed.createComponent(FormConfigValidatorEdit);
    fixture.componentRef.setInput('editor', editor);
    fixture.componentRef.setInput('controlId', 'check');
    fixture.componentRef.setInput('index', index);
    fixture.detectChanges();
    return { panel: fixture.componentInstance, undo: () => restore() };
  }

  it('reviews and appends a form check with one inverse and a unique available target', async () => {
    const { panel, undo } = open();
    panel.changeKind('presence-any');
    expect(panel.choices.map(option => option.node.definition.name)).toEqual(['title', 'description']);
    panel.choose(0, path('title'));
    panel.choose(1, path('description'));
    panel.target = path('title');
    panel.operation = 'submit';
    panel.message = '@validator-error-title';
    await panel.reviewSettings();
    expect(validate.calls.count()).toBe(1);
    const candidate = validate.calls.mostRecent().args[1];
    expect(candidate.validators[0]).toBe(unknown);
    expect(candidate.validators[1]).toEqual(
      jasmine.objectContaining({
        class: 'jsonata-expression',
        message: '@validator-error-title',
        groups: { include: ['submit'], exclude: ['all'] },
        targetField: { dataModel: ['title'] },
      })
    );
    expect(draft.validators).toEqual([unknown]);
    panel.apply();
    expect(draft.validators).toEqual(candidate.validators);
    undo();
    expect(draft.validators).toEqual([unknown]);
  });

  it('offers a single grouped answer and excludes the row templates of a repeatable', async () => {
    draft.componentDefinitions.push(
      {
        name: 'contact',
        component: { class: 'GroupComponent', config: { componentDefinitions: [text('name')] } },
        model: { class: 'GroupModel' },
      },
      {
        name: 'names',
        component: { class: 'RepeatableComponent', config: { elementTemplate: text('') } },
        model: { class: 'RepeatableModel' },
      }
    );
    const { panel } = open();
    panel.changeKind('presence-all');
    expect(panel.choices.map(option => option.path)).toEqual([['title'], ['description'], ['contact', 'name']]);
    panel.choose(0, path('title'));
    panel.choose(1, '["contact","name"]');
    panel.target = '["contact","name"]';
    panel.message = '@validator-error-title';
    await panel.reviewSettings();
    expect(validate.calls.mostRecent().args[1].validators[1].targetField.dataModel).toEqual(['contact', 'name']);
  });

  it('edits and removes only the selected generated check and restores its exact settings', async () => {
    const original = {
      class: 'jsonata-expression',
      name: 'authored name',
      message: 'Add both answers.',
      groups: { include: ['submit'], exclude: ['all'] },
      config: {
        expression: formValidatorTemplateExpression('presence-all', [['title'], ['description']]),
        description: 'Original description',
        additional: true,
      },
    };
    const before = [unknown, original, unknown];
    draft.validators = before;
    const { panel, undo } = open(1);
    panel.message = 'Add a title and description.';
    await panel.reviewSettings();
    panel.apply();
    expect(draft.validators).toEqual([unknown, { ...original, message: panel.message }, unknown]);
    undo();
    expect(draft.validators).toBe(before);
    await panel.reviewRemoval();
    panel.apply();
    expect(draft.validators).toEqual([unknown, unknown]);
    undo();
    expect(draft.validators).toBe(before);
  });

  it('keeps Apply unavailable when the construction check reports a new fault', async () => {
    const { panel } = open();
    panel.changeKind('presence-all');
    panel.choose(0, path('title'));
    panel.choose(1, path('description'));
    validate.and.returnValues(
      Promise.resolve({
        translations: {},
        findings: [
          {
            severity: 'error',
            code: 'construction',
            pointer: '/validators/1',
            message: 'The template could not compile.',
          },
        ],
      }),
      Promise.resolve({ translations: {}, findings: [] })
    );
    await panel.reviewSettings();
    expect(panel.issue).toBe('The template could not compile.');
    expect(panel.review).toBeUndefined();
    panel.apply();
    expect(draft.validators).toEqual([unknown]);
  });
});
