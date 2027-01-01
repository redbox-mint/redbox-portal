import { json, parseDraft, validationGroupReference, type Draft } from './form-config-draft';

describe('form config drafts', () => {
  it('round-trips behaviours, server sync and debug settings through structured edits', () => {
    const original: Draft = {
      name: 'dataset',
      componentDefinitions: [{ name: 'title', component: { class: 'SimpleInputComponent' } }],
      behaviours: [
        {
          name: 'fill-title',
          enabled: false,
          runOnFormReady: true,
          debounceMs: 125,
          condition: '/parent::field.value.changed',
          processors: [{ type: 'jsonataTransform', config: { template: 'value' } }],
          actions: [{ type: 'setValue', config: { fieldPath: '/title' } }],
          onError: [{ type: 'setValue', config: { fieldPath: '/title', valueTemplate: '""' } }],
        },
      ],
      serverSyncOnSave: 'preserveLocalEdits',
      debugValue: false,
    };
    const draft = parseDraft(JSON.parse(json(original)))!;
    expect(draft).toEqual(original);
    draft.componentDefinitions[0].name = 'headline';
    expect(JSON.parse(json(draft))).toEqual({
      ...original,
      componentDefinitions: [{ name: 'headline', component: { class: 'SimpleInputComponent' } }],
    });
  });

  it('locates references in operations, nested validators, behaviours and validation expressions', () => {
    const draft = parseDraft({
      name: 'dataset',
      validationOperations: { submit: { enabledValidationGroups: ['submit'] } },
      behaviours: [
        {
          name: 'set-groups',
          condition: '/parent::field.value.changed',
          actions: [
            {
              type: 'setUIProperty',
              config: { target: 'form.enabledValidationGroups', value: { include: ['pending'] } },
            },
          ],
        },
      ],
      componentDefinitions: [
        {
          name: 'title',
          component: { class: 'SimpleInputComponent' },
          model: {
            class: 'SimpleInputModel',
            config: { validators: [{ class: 'required', groups: { exclude: ['optional'] } }] },
          },
          expressions: [{ config: { target: 'form.enabledValidationGroups', template: '{ "include": ["ready"] }' } }],
        },
      ],
    })!;
    expect(validationGroupReference(draft, 'submit')).toBe('/validationOperations/submit/enabledValidationGroups');
    expect(validationGroupReference(draft, 'optional')).toBe(
      '/componentDefinitions/0/model/config/validators/0/groups'
    );
    expect(validationGroupReference(draft, 'ready')).toBe('/componentDefinitions/0/expressions/0/config');
    expect(validationGroupReference(draft, 'pending')).toBe('/behaviours/0/actions/0/config');
    expect(validationGroupReference(draft, 'unused')).toBeUndefined();
  });
});
