import { BrandingModel } from './BrandingModel.js';

export class NamedQueryModel {
  source?: 'database' | 'graphql' | null;
  description?: string | null;
  graphql?: string | null;
  key: string = '';
  name: string = '';
  branding: BrandingModel = new BrandingModel();
  mongoQuery: string = '';
  queryParams: string = '';
  collectionName?: string;
  resultObjectMapping?: string;
  brandIdFieldPath?: string;
  sort?: string;
}
