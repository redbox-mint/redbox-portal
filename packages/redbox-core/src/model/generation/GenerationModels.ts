import { buildInvalidNewRecordError } from '../../persistence/validationErrors';
import {
  containsEmbeddedSecret,
  normalizeStableEntity,
  generationDeploymentContent,
  normalizedSlug,
  normalizeVersion,
} from './generation-model-helpers';

export const DEFAULT_CONNECTION_TIMEOUT_MS = 90_000;
export const normalizeConnection = (record: Record<string, unknown>, callback: (error?: Error) => void) => {
  if (
    record.timeoutMs !== undefined &&
    (typeof record.timeoutMs !== 'number' ||
      !Number.isInteger(record.timeoutMs) ||
      record.timeoutMs < 1 ||
      record.timeoutMs > 2_147_483_647)
  ) {
    callback(buildInvalidNewRecordError('Generation connection timeoutMs must be an integer between 1 and 2147483647'));
    return;
  }
  if (containsEmbeddedSecret(record.nonSecretHeaders) || containsEmbeddedSecret(record.dataPolicy)) {
    callback(buildInvalidNewRecordError('Embedded secret values are prohibited; use secretRef'));
    return;
  }
  const endpoint = String(record.endpoint ?? '').trim();
  if (endpoint) {
    try {
      const url = new URL(endpoint);
      if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) throw new Error('unsafe');
      record.endpoint = url.toString().replace(/\/$/, '');
    } catch {
      callback(buildInvalidNewRecordError('Generation connection endpoint must be a credential-free HTTPS URL'));
      return;
    }
  }
  normalizeStableEntity(record, callback);
};

export interface GenerationModelConnectionAttributes {
  id: string;
  createdAt?: string;
  updatedAt?: string | number | null;
  brandId: string;
  key: string;
  name: string;
  nameLower: string;
  adapterId: string;
  enabled: boolean;
  endpoint: string;
  authStrategy: string;
  secretRef?: string;
  nonSecretHeaders?: Record<string, string> | null;
  dataPolicy?: Record<string, unknown> | null;
  timeoutMs: number;
  createdBy: string;
  updatedBy: string;
  deletionClaim?: string | null;
  lastHealthStatus?: string;
  lastHealthCheckedAt?: string;
}

export const normalizeDeployment = (record: Record<string, unknown>, callback: (error?: Error) => void) => {
  const key = normalizedSlug(record.key);
  if (!key) return callback(buildInvalidNewRecordError('key must not be empty'));
  record.key = key;
  normalizeVersion(record, callback, generationDeploymentContent);
};

export interface GenerationModelDeploymentAttributes {
  id: string;
  createdAt?: string;
  updatedAt?: string | number | null;
  brandId: string;
  key: string;
  version: number;
  name: string;
  status: string;
  connectionId: string;
  modelId: string;
  parameters?: Record<string, unknown> | null;
  routingPolicy?: Record<string, unknown> | null;
  requiredCapabilities: Record<string, boolean>;
  capabilitySnapshot?: Record<string, unknown> | null;
  contentHash: string;
  createdBy: string;
  publishedBy?: string;
  publishedAt?: string;
}

export type ProviderSettings = Pick<
  GenerationModelConnectionAttributes,
  | 'key'
  | 'name'
  | 'adapterId'
  | 'enabled'
  | 'endpoint'
  | 'authStrategy'
  | 'secretRef'
  | 'nonSecretHeaders'
  | 'dataPolicy'
  | 'timeoutMs'
>;
export type DraftSettings = Pick<
  GenerationModelDeploymentAttributes,
  'name' | 'connectionId' | 'modelId' | 'parameters' | 'routingPolicy'
>;
export type NewConnection = Omit<ProviderSettings, 'enabled' | 'endpoint' | 'timeoutMs'> &
  Partial<Pick<ProviderSettings, 'enabled' | 'endpoint' | 'timeoutMs'>> &
  Pick<GenerationModelConnectionAttributes, 'brandId' | 'createdBy' | 'updatedBy'>;
export type NewDeployment = Omit<
  GenerationModelDeploymentAttributes,
  'id' | 'createdAt' | 'updatedAt' | 'contentHash' | 'status'
> & { status?: string };
