import { BrandingModel } from './BrandingModel.js';
import type { UserModel } from './UserModel.js';

export class RoleModel {
  id: string = '';
  name: string = '';
  description?: string;
  branding: BrandingModel = new BrandingModel();
  users: UserModel[] = [];
}
