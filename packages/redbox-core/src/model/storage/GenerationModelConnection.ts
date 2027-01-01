export interface GenerationModelConnectionAttributes {
  id: string;
  createdAt?: string;
  updatedAt?: string;

  brandId: string;
  key: string;
  name: string;
  nameLower: string;
  adapterId: string;
  enabled: boolean;
  endpoint: string;
  authStrategy: string;
  secretRef?: string;
  nonSecretHeaders?: Record<string, string>;
  dataPolicy?: Record<string, unknown>;
  timeoutMs: number;
  createdBy: string;
  updatedBy: string;
  deletionClaim?: string;
  lastHealthStatus?: string;
  lastHealthCheckedAt?: string;
}
