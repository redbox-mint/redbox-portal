export interface GenerationRunArtifactAttributes {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  brandId: string;
  runId: string;
  expiresAt: string;
  expiresAtDate?: Date;
  encryptionKeyId: string;
  iv: string;
  authTag: string;
  ciphertext: string;
  payloadVersion: number;
  contentKinds: string[];
}
