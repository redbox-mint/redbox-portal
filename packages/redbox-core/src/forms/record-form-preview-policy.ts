import {
  ContentComponentName,
  ContentFieldComponentConfig,
  DefaultFieldLayoutConfig,
  DefaultLayoutName,
  FieldLayoutDefinitionMap,
  FieldModelDefinitionMap,
  FormBehaviourProcessorType,
  PropertiesHelper,
  type AvailableFormComponentDefinitionOutlines,
  type FormConfigOutline,
} from '@researchdatabox/sails-ng-common';
import { CORE_RECORD_CONTRACT_COMPONENT_INVENTORY } from '../record-contract/core-contributors';
import { formConfigComponents } from './FormConfigCatalog';
import { formObject } from './FormConfigLint';

const unavailableComponents = new Set([
  'DataLocationComponent',
  'FileUploadComponent',
  'IntegrationStatusComponent',
  'MapComponent',
  'PDFListComponent',
  'PublishDataLocationRefreshComponent',
  'PublishDataLocationSelectorComponent',
  'RecordMetadataRetrieverComponent',
  'WorkspaceSelectorComponent',
]);

export interface PreviewLimitations {
  components: string[];
  operations: number;
  behaviours: number;
  skippedBehaviours?: Array<{ index: number; name: string; reason: 'record-lookup' | 'unknown-step' }>;
}

/** Make the role- and mode-filtered tree safe before the View transform flattens groups and repeatables. */
export function restrictRecordFormPreview(form: FormConfigOutline, limitations: PreviewLimitations): void {
  const properties = new PropertiesHelper();
  const components = new Set<string>();

  function unavailable(definition: AvailableFormComponentDefinitionOutlines): string | undefined {
    const componentClass = definition.previewDefinition?.componentClass ?? definition.component.class;
    if (
      definition.module === 'custom' ||
      !Object.hasOwn(CORE_RECORD_CONTRACT_COMPONENT_INVENTORY, componentClass) ||
      !Object.hasOwn(CORE_RECORD_CONTRACT_COMPONENT_INVENTORY, definition.component.class) ||
      unavailableComponents.has(componentClass) ||
      unavailableComponents.has(definition.component.class) ||
      (definition.layout && !FieldLayoutDefinitionMap.has(definition.layout.class)) ||
      (definition.model && !FieldModelDefinitionMap.has(definition.model.class))
    ) {
      return formConfigComponents.get(componentClass)?.displayName ?? componentClass.replace(/Component$/, '');
    }
    const config = definition.component.config;
    if (formObject(config) && formObject(config.elementTemplate) && formObject(config.elementTemplate.component)) {
      // A repeatable cannot create rows from a stateless placeholder.
      return unavailable(config.elementTemplate as unknown as AvailableFormComponentDefinitionOutlines);
    }
    return undefined;
  }

  function project(definition: AvailableFormComponentDefinitionOutlines): AvailableFormComponentDefinitionOutlines {
    const omitted = unavailable(definition);
    if (omitted) {
      components.add(omitted);
      const visible = definition.layout?.config?.visible !== false && definition.component.config?.visible !== false;
      const label = definition.layout?.config?.label || definition.component.config?.label;
      const placeholder = properties.sharedConstructFormComponent({
        name: definition.name,
        component: { class: ContentComponentName },
        layout: label ? { class: DefaultLayoutName } : undefined,
      }) as AvailableFormComponentDefinitionOutlines;
      placeholder.component.config = Object.assign(new ContentFieldComponentConfig(), {
        content: omitted,
        template: '<p class="text-muted">{{content}} {{t "form-preview-component-unavailable"}}</p>',
        visible,
      });
      if (placeholder.layout)
        placeholder.layout.config = Object.assign(new DefaultFieldLayoutConfig(), { label, visible });
      if (definition.previewDefinition)
        placeholder.previewDefinition = { ...definition.previewDefinition, unavailable: omitted };
      return placeholder;
    }
    if (definition.expressions) {
      const expressions = definition.expressions.filter((expression) => !expression.config?.operation);
      limitations.operations += definition.expressions.length - expressions.length;
      definition.expressions = expressions;
    }
    const config = definition.component.config;
    if (!formObject(config)) return definition;
    if (definition.component.class === 'RelatedObjectDataComponent') {
      delete config.template;
      delete config.relatedObjects;
      delete config.accessDeniedOids;
      delete config.failedOids;
      config.content = 'form-preview-option-1';
      config.contentIsTranslationCode = true;
      config.translationContentFormat = 'plain';
    }
    for (const key of ['tabs', 'panels', 'componentDefinitions']) {
      const children = config[key];
      if (Array.isArray(children)) config[key] = children.filter((child) => child?.component).map(project);
    }
    if (formObject(config.elementTemplate) && formObject(config.elementTemplate.component)) {
      config.elementTemplate = project(config.elementTemplate as unknown as AvailableFormComponentDefinitionOutlines);
    }
    return definition;
  }

  form.componentDefinitions = form.componentDefinitions.map(project);
  limitations.components = [...components].sort();
}

/** The form runtime supports local transforms and record metadata reads. Preview keeps local pipelines. */
export function previewBehaviours<T extends { name: string; processors?: ReadonlyArray<{ type: string }> }>(
  behaviours: T[] | undefined,
  limitations: PreviewLimitations,
): T[] | undefined {
  return behaviours?.filter((behaviour, index) => {
    const unsupported = behaviour.processors?.filter(
      (processor) => processor.type !== FormBehaviourProcessorType.JSONataTransform,
    );
    if (!unsupported?.length) return true;
    const name = (typeof behaviour.name === 'string' && behaviour.name.trim()) || 'Behaviour ' + (index + 1);
    const reason = unsupported.some((processor) => processor.type === FormBehaviourProcessorType.FetchMetadata)
      ? 'record-lookup'
      : 'unknown-step';
    (limitations.skippedBehaviours ??= []).push({ index, name, reason });
    limitations.behaviours++;
    return false;
  });
}
