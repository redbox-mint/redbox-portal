import type { PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import { postgresqlDocuments } from '../prisma/postgresqlDocuments.js';
import { identityFields } from './fields.js';
import type { IdentityTable } from './PrismaIdentityRepositories.js';

export function postgresqlIdentityDocuments(prisma: PostgresqlPrismaClient) {
  return postgresqlDocuments<IdentityTable>(
    prisma,
    { ...identityFields, role_users__user_roles: { user_roles: { type: 'id' }, role_users: { type: 'id' } } },
    {
      user: row => prisma.orm.redbox.User.create(row),
      role: row => prisma.orm.redbox.Role.create(row),
      userlink: row => prisma.orm.redbox.UserLink.create(row),
      useraudit: row => prisma.orm.redbox.UserAudit.create(row),
      pathrule: row => prisma.orm.redbox.PathRule.create(row),
      workspaceapp: row => prisma.orm.redbox.WorkspaceApp.create(row),
      role_users__user_roles: row => prisma.orm.redbox.RoleMembership.create(row),
    },
    {},
    'An identity row with this ID already exists.'
  );
}
