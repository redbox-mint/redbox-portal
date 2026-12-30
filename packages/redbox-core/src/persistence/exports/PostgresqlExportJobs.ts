import { postgresqlRows, type PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import { postgresqlDocuments } from '../prisma/postgresqlDocuments.js';
import { exportJobRow, type ExportJobStore } from './ExportJobs.js';

const fields = {
  exportjob: {
    jobId: { type: 'string' },
    brandId: { type: 'string' },
    portal: { type: 'string' },
    requestedByUserId: { type: 'string' },
    recordType: { type: 'string' },
    format: { type: 'string' },
    modifiedBefore: { type: 'string' },
    modifiedAfter: { type: 'string' },
    status: { type: 'string' },
    createdAt: { type: 'number' },
    enqueuedAt: { type: 'number' },
    startedAt: { type: 'number' },
    completedAt: { type: 'number' },
    expiresAt: { type: 'number' },
    attemptId: { type: 'string' },
    heartbeatAt: { type: 'number' },
    deadlineAt: { type: 'number' },
    cleanupAfter: { type: 'number' },
    diskName: { type: 'string' },
    objectKey: { type: 'string' },
    byteLength: { type: 'number' },
    filename: { type: 'string' },
    authorizationContext: { type: 'string' },
    errorCode: { type: 'string' },
    errorMessage: { type: 'string' },
    cleanedAt: { type: 'number' },
  },
} as const;

export function postgresqlExportJobs(prisma: PostgresqlPrismaClient): ExportJobStore {
  const { documents } = postgresqlDocuments(
    prisma,
    fields,
    { exportjob: row => prisma.orm.redbox.ExportJob.create(row) },
    { exportjob: ['exportjob_jobId_1'] },
    'An export with this job ID already exists.'
  );
  return {
    async insert(row) {
      await documents.create('exportjob', { ...row });
    },
    async findOne(criteria) {
      const row = await documents.find('exportjob', criteria);
      return row ? exportJobRow(row) : null;
    },
    async list(criteria, limit) {
      const rows = await documents.list('exportjob', criteria, { sort: { createdAt: -1, jobId: -1 }, rows: limit });
      return rows.map(exportJobRow);
    },
    async updateOne(criteria, patch) {
      // postgresqlDocuments uses SELECT FOR UPDATE inside UPDATE ... RETURNING.
      const row = await documents.update('exportjob', criteria, patch);
      return row ? exportJobRow(row) : null;
    },
    async updateMany(criteria, patch) {
      await documents.updateAll('exportjob', criteria, patch);
    },
    async deleteMany(criteria) {
      await documents.delete('exportjob', criteria, true);
    },
    async cleanupPage(criteria, limit) {
      const rows = await documents.list('exportjob', criteria, { sort: { jobId: 1 }, rows: limit });
      return rows.map(exportJobRow);
    },
    async distinctDiskNames() {
      const rows = await postgresqlRows<{ diskName: string }>(
        prisma,
        'SELECT DISTINCT "diskName" FROM redbox.exportjob ORDER BY "diskName"',
        []
      );
      return rows.map(row => row.diskName);
    },
  };
}
