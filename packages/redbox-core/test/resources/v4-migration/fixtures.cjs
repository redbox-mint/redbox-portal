const text = (name, definition = {}, flags = {}) => ({
  class: 'TextField',
  definition: { name, ...definition },
  ...flags,
});
const getter = (name, subscribe) => ({
  class: 'RecordMetadataRetriever',
  compClass: 'RecordMetadataRetrieverComponent',
  definition: { name, subscribe },
});
const metadata = {
  name: 'metadata',
  fields: [
    {
      class: 'ParameterRetriever',
      compClass: 'ParameterRetrieverComponent',
      definition: { name: 'url', parameterName: 'oid' },
    },
    text('selector'),
    getter('first', {
      url: { onValueUpdate: [{ action: 'publishMetadata' }] },
      selector: { relatedObjectSelected: [{ action: 'publishMetadata' }] },
    }),
    text('title', {
      subscribe: { first: { onValueUpdate: [{ action: 'utilityService.getPropertyFromObject', field: 'title' }] } },
    }),
  ],
};
const nested = {
  name: 'nested',
  fields: [
    {
      class: 'TabOrAccordionContainer',
      compClass: 'TabOrAccordionContainerComponent',
      definition: {
        id: 'tabs',
        fields: [
          {
            class: 'Container',
            definition: {
              id: 'about',
              fields: [
                {
                  class: 'Container',
                  compClass: 'GenericGroupComponent',
                  definition: { name: 'person', fields: [text('email', { id: 'contact', groupName: 'person' })] },
                },
              ],
            },
          },
        ],
      },
    },
  ],
};
const visibility = {
  visibilityCriteria: undefined,
  validators: ['required', 'pattern'],
  subscribe: { driver: { changed: [{ action: 'setVisibility', returnData: true }] } },
};
const graph = {
  name: 'edges',
  fields: [
    ...metadata.fields,
    getter('second', { first: { onValueUpdate: [{ action: 'publishMetadata' }] } }),
    text('driver', { publish: { changed: { fields: [{ title: 'label' }] } } }, { editOnly: true }),
    text('dependent', { ...visibility, required: true, disabledExpression: '!relatedRecordId' }),
    text('pair', {}, { editOnly: true }),
    text('pair', {}, { viewOnly: true }),
    { class: 'RepeatableContainer', definition: { name: 'rows', fields: [text('row', visibility)] } },
  ],
};
module.exports = {
  graph,
  metadata,
  nested,
  visibility,
  selectors: [{}, { title: 'Example' }, { oid: '  ' }],
  create: { runtimeContext: { oid: '', requestParams: { oid: 'example' } } },
  criteria: { type: 'function', action: 'matches', passCriteria: false },
  pipeline: [
    { action: 'setVisibility', returnData: true },
    { action: 'setProp', valueTest: ['yes'], props: [{ key: 'visible', val: false }] },
  ],
  update: { action: 'updateVisibility', field: 'choice', fieldValue: 'yes', targetProperty: 'visible' },
};
module.exports.disabledRequired = {
  name: 'dependent',
  component: { class: 'SimpleInputComponent', config: { disabled: true } },
  model: { class: 'SimpleInputModel', config: { disabled: true, validators: [{ class: 'required' }] } },
};
