import type { PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import { postgresqlDocuments } from '../prisma/postgresqlDocuments.js';
import { attachmentFields } from './attachmentFields.js';

export function postgresqlAttachmentDocuments(prisma: PostgresqlPrismaClient) {
  return postgresqlDocuments(
    prisma,
    attachmentFields,
    {
      attachmentmetadata: row => prisma.orm.redbox.AttachmentMetadata.create(row),
      attachmentaccessaudit: row => prisma.orm.redbox.AttachmentAccessAudit.create(row),
    },
    { attachmentmetadata: ['attachmentmetadata_storageKey_1', 'attachmentmetadata_oid_1_fileId_1'] },
    'An attachment already uses this storage key or record and file ID.'
  );
}
