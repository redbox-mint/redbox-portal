import { normalizeStableEntity } from './generation-model-helpers';
import { buildInvalidNewRecordError } from '../../persistence/validationErrors';
import type { GenerationProfileDefinitionV1 } from '.';
export interface GenerationBindingAttributes {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  brandId: string;
  key: string;
  name: string;
  nameLower: string;
  description?: string;
  enabled: boolean;
  profileId: string;
  sourceRecordType?: string;
  sourceWorkflowStages?: string[] | null;
  sourceModes?: string[] | null;
  targetRecordType: string;
  targetFormName?: string;
  targetStartingWorkflowStage: string;
  targetMode: string;
  allowedRoles: string[];
  action: Record<string, unknown>;
  sourceRelationship?: Record<string, unknown> | null;
  sourceValueMappings?: Array<{ sourceMetadataPointer: string; targetMetadataPointer: string }> | null;
  allowMultipleTargetsPerSource: boolean;
  maxSuccessfulRunsPerIntent: number;
  createdBy: string;
  updatedBy: string;
}

export interface GenerationProfileAttributes {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  brandId: string;
  key: string;
  name: string;
  nameLower: string;
  description?: string;
  latestVersionId?: string;
  publishedVersionId?: string;
  enabled: boolean;
  createdBy: string;
  updatedBy: string;
}

export interface GenerationProfileVersionAttributes {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  brandId: string;
  profileId: string;
  version: number;
  status: string;
  schemaVersion: number;
  definition: GenerationProfileDefinitionV1;
  contentHash: string;
  createdBy: string;
  publishedBy?: string;
  publishedAt?: string;
  retiredBy?: string;
  retiredAt?: string;
}

export const normalizeBinding = (record: Record<string, unknown>, callback: (error?: Error) => void) => {
  normalizeStableEntity(record, error => {
    if (error) return callback(error);
    const sourceModes = record.sourceModes;
    if (
      sourceModes !== undefined &&
      sourceModes !== null &&
      (!Array.isArray(sourceModes) || sourceModes.some(mode => !['view', 'edit'].includes(String(mode))))
    ) {
      return callback(buildInvalidNewRecordError('Generation binding sourceModes must contain only view or edit'));
    }
    if (record.targetMode !== undefined && record.targetMode !== 'create') {
      return callback(buildInvalidNewRecordError('Generation binding targetMode must be create'));
    }
    if (record.maxSuccessfulRunsPerIntent !== undefined && record.maxSuccessfulRunsPerIntent !== 1) {
      return callback(buildInvalidNewRecordError('Generation binding allows one successful run per intent'));
    }
    if (record.allowMultipleTargetsPerSource !== undefined && record.allowMultipleTargetsPerSource !== true) {
      return callback(buildInvalidNewRecordError('Generation binding must allow multiple targets per source'));
    }
    const relationship = record.sourceRelationship;
    if (
      relationship !== undefined &&
      relationship !== null &&
      (!relationship ||
        typeof relationship !== 'object' ||
        !String(Reflect.get(relationship, 'sourceSlotId') ?? '').trim() ||
        !String(Reflect.get(relationship, 'metadataPointer') ?? '').startsWith('/'))
    ) {
      return callback(buildInvalidNewRecordError('Generation binding sourceRelationship is invalid'));
    }
    const mappings = record.sourceValueMappings;
    if (
      mappings !== undefined &&
      mappings !== null &&
      (!Array.isArray(mappings) ||
        mappings.length > 50 ||
        mappings.some(
          mapping =>
            !mapping ||
            typeof mapping !== 'object' ||
            !String(Reflect.get(mapping, 'sourceMetadataPointer') ?? '').startsWith('/') ||
            !String(Reflect.get(mapping, 'targetMetadataPointer') ?? '').startsWith('/')
        ))
    ) {
      return callback(buildInvalidNewRecordError('Generation binding sourceValueMappings are invalid'));
    }
    if (Array.isArray(mappings)) {
      const targets = mappings.map(mapping => String(Reflect.get(mapping, 'targetMetadataPointer') ?? ''));
      if (new Set(targets).size !== targets.length) {
        return callback(
          buildInvalidNewRecordError('Generation binding sourceValueMappings target pointers must be unique')
        );
      }
    }
    callback();
  });
};
