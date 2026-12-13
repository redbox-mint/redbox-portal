/// <reference path="../sails.ts" />
import { Attr, BeforeCreate, BeforeUpdate, Entity, toWaterlineModelDef } from '../decorators';
import { normalizeConnection as normalize, type GenerationModelConnectionAttributes } from '../model/generation/GenerationModels';
export type { GenerationModelConnectionAttributes } from '../model/generation/GenerationModels';
@BeforeCreate(normalize)
@BeforeUpdate(normalize)
@Entity('generationmodelconnection', {
  indexes: [
    { attributes: { brandId: 1, key: 1 }, unique: true },
    { attributes: { brandId: 1, adapterId: 1, enabled: 1 } },
  ],
})
export class GenerationModelConnectionClass {
  @Attr({ type: 'string', required: true }) public brandId!: string;
  @Attr({ type: 'string', required: true }) public key!: string;
  @Attr({ type: 'string', required: true }) public name!: string;
  @Attr({ type: 'string', required: true }) public nameLower!: string;
  @Attr({ type: 'string', required: true }) public adapterId!: string;
  @Attr({ type: 'boolean', defaultsTo: true }) public enabled!: boolean;
  @Attr({ type: 'string' }) public endpoint!: string;
  @Attr({ type: 'string', required: true }) public authStrategy!: string;
  @Attr({ type: 'string' }) public secretRef?: string;
  @Attr({ type: 'json' }) public nonSecretHeaders?: Record<string, string>;
  @Attr({ type: 'json' }) public dataPolicy?: Record<string, unknown>;
  @Attr({ type: 'number', defaultsTo: 90000 }) public timeoutMs!: number;
  @Attr({ type: 'string', required: true }) public createdBy!: string;
  @Attr({ type: 'string', required: true }) public updatedBy!: string;
  @Attr({ type: 'string', allowNull: true }) public deletionClaim?: string;
  @Attr({ type: 'string' }) public lastHealthStatus?: string;
  @Attr({ type: 'string' }) public lastHealthCheckedAt?: string;
}
export const GenerationModelConnectionWLDef = toWaterlineModelDef(GenerationModelConnectionClass);
export interface GenerationModelConnectionWaterlineModel extends Sails.Model<GenerationModelConnectionAttributes> { attributes: GenerationModelConnectionAttributes; }
declare global { const GenerationModelConnection: GenerationModelConnectionWaterlineModel; }
