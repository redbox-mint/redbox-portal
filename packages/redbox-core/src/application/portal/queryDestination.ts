import type { PathRules } from '../../authorization/PathRules';
import type { QueryWriteHttpInput } from '../../http/express/queryWrites';

// Rules use paths inside the mounted router, independent of the public deployment root.
export function queryDestination(pathRules: Pick<PathRules, 'getRulesFromPath' | 'canWrite'>): QueryWriteHttpInput['canCreate'] {
  return (brand, portal, user) => {
    if (!brand.id || !portal || !user.username || !Array.isArray(user.roles)) return false;
    const roles = user.roles.filter(role => role && typeof role.id === 'string');
    const rules = pathRules.getRulesFromPath(`/${brand.name}/${portal}/api/named-query`, brand);
    return !!rules?.length && pathRules.canWrite(rules, roles, brand.name);
  };
}
