import type { CorePrismaClient } from '../prisma/client.js';
import { prismaModelFilter } from '../prisma/modelFilter.js';
import { exportJobRow, type ExportJobStore } from './ExportJobs.js';

export function prismaExportJobs(client: CorePrismaClient): ExportJobStore {
  const jobs = client.orm.exportjob;
  return {
    async insert(row) {
      await jobs.create({ ...row });
    },
    async findOne(criteria) {
      const row = await jobs.where(prismaModelFilter(criteria)).first();
      return row ? exportJobRow(row) : null;
    },
    async list(criteria, limit) {
      const rows = await jobs
        .where(prismaModelFilter(criteria))
        .orderBy({ createdAt: -1, jobId: -1 })
        .limit(limit)
        .all()
        .toArray();
      return rows.map(exportJobRow);
    },
    async updateOne(criteria, patch) {
      const row = await jobs.where(prismaModelFilter(criteria)).update(patch);
      return row ? exportJobRow(row) : null;
    },
    async updateMany(criteria, patch) {
      await jobs.where(prismaModelFilter(criteria)).updateAndCount(patch);
    },
    async deleteMany(criteria) {
      await jobs.where(prismaModelFilter(criteria)).deleteAndCount();
    },
    async cleanupPage(criteria, limit) {
      const rows = await jobs.where(prismaModelFilter(criteria)).orderBy({ jobId: 1 }).limit(limit).all().toArray();
      return rows.map(exportJobRow);
    },
    async distinctDiskNames() {
      // Use the leading diskName index to skip all jobs on each visited disk.
      const names: string[] = [];
      let after = '';
      for (;;) {
        const record = await jobs
          .where(prismaModelFilter({ diskName: { $gt: after } }))
          .select('diskName')
          .orderBy({ diskName: 1 })
          .first();
        if (!record?.diskName) return names;
        names.push(record.diskName);
        after = record.diskName;
      }
    },
  };
}
