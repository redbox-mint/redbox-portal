import { FormValidationGroups, FormValidatorTargetFieldConfig } from '../validation/form.model.js';
import { AvailableFormComponentDefinitionOutlines } from './dictionary.outline.js';
import { FormConfigOutline } from './form-config.outline.js';
import { FormConfigVisitorOutline } from './visitor/base.outline.js';
import { KeyValueStringNested, KeyValueStringProperty } from './shared.outline.js';
import { MetadataReadConfiguration, FormExpressionsConfigOutline } from './form-component.outline.js';
import { FormBehaviourConfigFrame } from './form-behaviour.outline.js';
import { ValidationOperationDefinition } from '../validation/record-validation.model.js';
import type { RelatedFormDescriptors } from '../related-records.model.js';

/**
 * The form definition.
 * */
export class FormConfig implements FormConfigOutline {
  declare public readMetadata?: Record<string, MetadataReadConfiguration>;
  declare public relatedRecords?: RelatedFormDescriptors;
  public name: string = '';
  public type?: string;
  public domElementType?: string;
  public domId?: string;
  public viewCssClasses?: KeyValueStringProperty;
  public editCssClasses?: KeyValueStringProperty;
  public defaultComponentConfig?: KeyValueStringNested;
  public defaultLayoutComponent?: string;
  public enabledValidationGroups?: string[] = ['all'];
  public validators: FormValidatorTargetFieldConfig[] = [];
  public validationGroups?: FormValidationGroups = {
    all: { description: 'Validate all fields with validators.', initialMembership: 'all' },
    none: { description: 'Validate none of the fields.', initialMembership: 'none' },
  };
  declare public validationOperations?: Record<string, ValidationOperationDefinition>;
  public serverSyncOnSave: 'always' | 'preserveLocalEdits' | 'never' = 'preserveLocalEdits';
  public componentDefinitions: AvailableFormComponentDefinitionOutlines[] = [];
  public debugValue: boolean = false;
  public expressions?: FormExpressionsConfigOutline[];
  /**
   * Top-level behaviour config copied during construct and then transformed by
   * the template/client visitors before reaching the Angular runtime.
   */
  public behaviours?: FormBehaviourConfigFrame[];

  public attachmentFields?: string[];

  async accept(visitor: FormConfigVisitorOutline) {
    await visitor.visitFormConfig(this);
  }
}
