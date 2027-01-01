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
