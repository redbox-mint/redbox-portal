import type { PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import { postgresqlDocuments } from '../prisma/postgresqlDocuments.js';
import { brandingFields } from './fields.js';
import { sidebarVariables } from './sidebarMigration.js';

export function postgresqlBrandingDocuments(prisma: PostgresqlPrismaClient) {
  const result = postgresqlDocuments(
    prisma,
    brandingFields,
    {
      brandingconfig: row => prisma.orm.redbox.BrandingConfig.create(row),
      brandingconfighistory: row => prisma.orm.redbox.BrandingConfigHistory.create(row),
    },
    {},
    'A branding row with this identity already exists.'
  );
  return {
    ...result,
    async migrateSidebar() {
      let updated = 0;
      for (const table of ['brandingconfig', 'brandingconfighistory'] as const) {
        const rows = await result.listPage(table, {}, { select: ['_id', 'variables'] });
        for (const row of rows) {
          const variables = sidebarVariables(row.variables as Record<string, unknown> | null);
          if (variables) {
            await result.documents.update(table, { _id: row._id }, { variables });
            updated++;
          }
        }
      }
      return updated;
    },
  };
}
