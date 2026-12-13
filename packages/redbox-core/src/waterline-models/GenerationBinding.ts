/// <reference path="../sails.ts" />
import type { GenerationBindingAttributes } from '../model/generation/GenerationProfiles';
import { Attr, BeforeCreate, BeforeUpdate, Entity, toWaterlineModelDef } from '../decorators';
import { normalizeBinding as normalize } from '../model/generation/GenerationProfiles';

@BeforeCreate(normalize)
@BeforeUpdate(normalize)
@Entity('generationbinding', {
  indexes: [
    { attributes: { brandId: 1, key: 1 }, unique: true },
    { attributes: { brandId: 1, sourceRecordType: 1, enabled: 1 } },
    { attributes: { brandId: 1, targetRecordType: 1, enabled: 1 } },
  ],
})
export class GenerationBindingClass {
  @Attr({ type: 'string', required: true }) public brandId!: string;
  @Attr({ type: 'string', required: true }) public key!: string;
  @Attr({ type: 'string', required: true }) public name!: string;
  @Attr({ type: 'string', required: true }) public nameLower!: string;
  @Attr({ type: 'string' }) public description?: string;
  @Attr({ type: 'boolean', defaultsTo: true }) public enabled!: boolean;
  @Attr({ type: 'string', required: true }) public profileId!: string;
  @Attr({ type: 'string' }) public sourceRecordType?: string;
  @Attr({ type: 'json' }) public sourceWorkflowStages?: string[];
  @Attr({ type: 'json' }) public sourceModes?: string[];
  @Attr({ type: 'string', required: true }) public targetRecordType!: string;
  @Attr({ type: 'string' }) public targetFormName?: string;
  @Attr({ type: 'string', required: true }) public targetStartingWorkflowStage!: string;
  @Attr({ type: 'string', defaultsTo: 'create' }) public targetMode!: string;
  @Attr({ type: 'json', required: true }) public allowedRoles!: string[];
  @Attr({ type: 'json', required: true }) public action!: Record<string, unknown>;
  @Attr({ type: 'json' }) public sourceRelationship?: Record<string, unknown>;
  @Attr({ type: 'json' }) public sourceValueMappings?: Array<{ sourceMetadataPointer: string; targetMetadataPointer: string }>;
  @Attr({ type: 'boolean', defaultsTo: true }) public allowMultipleTargetsPerSource!: boolean;
  @Attr({ type: 'number', defaultsTo: 1 }) public maxSuccessfulRunsPerIntent!: number;
  @Attr({ type: 'string', required: true }) public createdBy!: string;
  @Attr({ type: 'string', required: true }) public updatedBy!: string;
}
export const GenerationBindingWLDef = toWaterlineModelDef(GenerationBindingClass);
export type { GenerationBindingAttributes } from '../model/generation/GenerationProfiles';
export interface GenerationBindingWaterlineModel extends Sails.Model<GenerationBindingAttributes> { attributes: GenerationBindingAttributes; }
declare global { const GenerationBinding: GenerationBindingWaterlineModel; }
