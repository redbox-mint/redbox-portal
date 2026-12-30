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
  sourceWorkflowStages?: string[];
  sourceModes?: string[];
  targetRecordType: string;
  targetFormName?: string;
  targetStartingWorkflowStage: string;
  targetMode: string;
  allowedRoles: string[];
  action: Record<string, unknown>;
  sourceRelationship?: Record<string, unknown>;
  sourceValueMappings?: Array<{ sourceMetadataPointer: string; targetMetadataPointer: string }>;
  allowMultipleTargetsPerSource: boolean;
  maxSuccessfulRunsPerIntent: number;
  createdBy: string;
  updatedBy: string;
}
