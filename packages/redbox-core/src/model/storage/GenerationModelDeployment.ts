export interface GenerationModelDeploymentAttributes {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  brandId: string;
  key: string;
  version: number;
  name: string;
  status: string;
  connectionId: string;
  modelId: string;
  parameters?: Record<string, unknown>;
  routingPolicy?: Record<string, unknown>;
  requiredCapabilities: Record<string, boolean>;
  capabilitySnapshot?: Record<string, unknown>;
  contentHash: string;
  createdBy: string;
  publishedBy?: string;
  publishedAt?: string;
}
