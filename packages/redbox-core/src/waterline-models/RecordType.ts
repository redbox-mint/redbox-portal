/// <reference path="../sails.ts" />
import { Entity, Attr, BelongsTo, HasMany, BeforeCreate, toWaterlineModelDef } from '../decorators';
import { BrandingConfigAttributes } from './BrandingConfig';
import type { RecordTypeValidationConfig, RecordTypeIntegrationStatusConfig, RecordTypeWorkflowGuards } from '../config/recordtype.config';
import type { RecordConcurrentModificationConfig } from '@researchdatabox/sails-ng-common';
import type { RecordTypeRecordSchemaConfig } from '../config/recordSchema.config';

export const recordTypeKey = (branding: unknown, name: unknown): string => `${branding}_${name}`;

const assignKey = (recordType: Record<string, unknown>, cb: (err?: Error) => void) => {
  recordType.key = recordTypeKey(recordType.branding, recordType.name);
  cb();
};

@BeforeCreate(assignKey)
@Entity('recordtype')
export class RecordTypeClass {
  @Attr({ type: 'string', unique: true })
  public key?: string;

  @Attr({ type: 'string', required: true })
  public name!: string;

  @BelongsTo('brandingconfig', { required: true })
  public branding!: string | number;

  @Attr({ type: 'string' })
  public packageType?: string;

  @Attr({ type: 'string', defaultsTo: 'default' })
  public searchCore?: string;

  @Attr({ type: 'string' })
  public packageName?: string;

  @Attr({ type: 'json' })
  public definitionSettings?: Record<string, unknown>;

  @Attr({ type: 'boolean' })
  public refreshManaged?: boolean;

  @HasMany('workflowStep', 'recordType')
  public workflowSteps?: unknown[];

  @Attr({ type: 'json' })
  public searchFilters?: Record<string, unknown>;

  @Attr({ type: 'boolean', defaultsTo: true })
  public searchable?: boolean;

  @Attr({ type: 'json' })
  public transferResponsibility?: Record<string, unknown>;

  @Attr({ type: 'json' })
  public relatedTo?: Record<string, unknown>;

  @Attr({ type: 'json' })
  public hooks?: Record<string, unknown>;

  @Attr({ type: 'json' })
  public dashboard?: Record<string, unknown>;

  @Attr({ type: 'json' })
  public recordValidation?: RecordTypeValidationConfig;

  @Attr({ type: 'json' })
  public concurrentModification?: RecordConcurrentModificationConfig;

  @Attr({ type: 'json' })
  public recordSchema?: RecordTypeRecordSchemaConfig;

  @Attr({ type: 'json' })
  public deleteRoles?: string[];

  @Attr({ type: 'json' })
  public integrationStatus?: RecordTypeIntegrationStatusConfig;

  @Attr({ type: 'json' })
  public workflowGuards?: RecordTypeWorkflowGuards;
}

// Export the Waterline model definition for runtime use
export const RecordTypeWLDef = toWaterlineModelDef(RecordTypeClass);

// Type interface for backwards compatibility
export interface RecordTypeAttributes extends Sails.WaterlineAttributes {
  branding: string | number | BrandingConfigAttributes;
  dashboard?: Record<string, unknown>;
  hooks?: Record<string, unknown>;
  key?: string;
  name: string;
  packageType?: string;
  packageName?: string;
  definitionSettings?: Record<string, unknown>;
  refreshManaged?: boolean;
  relatedTo?: Record<string, unknown>;
  recordValidation?: RecordTypeValidationConfig;
  concurrentModification?: RecordConcurrentModificationConfig;
  recordSchema?: RecordTypeRecordSchemaConfig;
  deleteRoles?: string[];
  integrationStatus?: RecordTypeIntegrationStatusConfig;
  workflowGuards?: RecordTypeWorkflowGuards;
  searchable?: boolean;
  searchCore?: string;
  searchFilters?: Record<string, unknown>;
  transferResponsibility?: Record<string, unknown>;
  workflowSteps?: unknown[];
}

export interface RecordTypeWaterlineModel extends Sails.Model<RecordTypeAttributes> {
  attributes: RecordTypeAttributes;
}

declare global {
  const RecordType: RecordTypeWaterlineModel;
}
