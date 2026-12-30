import type { PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import { postgresqlDocuments } from '../prisma/postgresqlDocuments.js';
import { referenceFields } from './physical.js';

export function postgresqlReferenceDocuments(prisma: PostgresqlPrismaClient) {
  const models = prisma.orm.redbox;
  return postgresqlDocuments(
    prisma,
    referenceFields,
    {
      themeconfig: row => models.ThemeConfig.create(row),
      form: row => models.Form.create(row),
      recordtype: row => models.RecordType.create(row),
      workflowstep: row => models.WorkflowStep.create(row),
      dashboardtype: row => models.DashboardType.create(row),
      report: row => models.RBReport.create(row),
      savedgrid: row => models.SavedGrid.create(row),
      namedquery: row => models.NamedQuery.create(row),
      workspacetype: row => models.WorkspaceType.create(row),
    },
    { recordtype: 'key', dashboardtype: 'key', report: 'key', namedquery: 'key' },
    'A reference definition with this key already exists.'
  );
}
