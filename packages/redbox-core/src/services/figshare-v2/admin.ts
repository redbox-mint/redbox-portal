import { createFigshareAdministration } from '../../integrations/figshare/admin';
import { adminInput } from './admin-record';

export type { FigshareAdminAction, FigshareAdminOptions } from '../../integrations/figshare/admin';
export const { figshareAdmin } = createFigshareAdministration(adminInput);
