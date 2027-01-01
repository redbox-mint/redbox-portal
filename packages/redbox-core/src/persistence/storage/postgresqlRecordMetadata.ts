import type { PersistenceOwner } from '../owner.js';
import { postgresqlPrismaDatabase } from '../postgresqlRuntime.js';
import { inspectPostgresqlModelIndexes } from '../prisma/postgresqlIndexes.js';
import { postgresqlDocuments } from '../prisma/postgresqlDocuments.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { storageAuditFields } from './auditFields.js';

const text = { type: 'string' } as const;
const date = { type: 'date' } as const;
const fields = {
  recordschemaartifact: {
    digest: text,
    document: { type: 'json' },
    contractFormat: text,
    completeness: text,
    byteLength: { type: 'number' },
    createdAt: date,
    updatedAt: date,
    lastAccessedAt: date,
  },
  recordschemareference: {
    referenceKey: text,
    digest: text,
    kind: text,
    brand: text,
    portal: text,
    schemaKind: text,
    recordType: text,
    oid: text,
    operation: text,
    owner: text,
    purpose: text,
    expiresAt: date,
    createdAt: date,
    updatedAt: date,
  },
  recordaudit: storageAuditFields('recordaudit'),
  integrationaudit: storageAuditFields('integrationaudit'),
} as const;

export async function postgresqlRecordMetadata(app: PersistenceOwner) {
  const url = postgresqlRepositoryUrl(app, 'recordMetadata');
  if (!url) return;
  const prisma = await postgresqlPrismaDatabase(app, url);
  return postgresqlDocuments(
    prisma,
    fields,
    {
      recordschemaartifact: row => prisma.orm.redbox.RecordSchemaArtifact.create(row),
      recordschemareference: row => prisma.orm.redbox.RecordSchemaReference.create(row),
      recordaudit: row => prisma.orm.redbox.RecordAudit.create(row),
      integrationaudit: row => prisma.orm.redbox.IntegrationAudit.create(row),
    },
    { recordschemaartifact: 'digest', recordschemareference: 'referenceKey' },
    'A record schema identity already exists.'
  );
}

export async function inspectPostgresqlRecordMetadata(app: PersistenceOwner) {
  const url = postgresqlRepositoryUrl(app, 'recordMetadata');
  if (!url) return [];
  return inspectPostgresqlModelIndexes(app, url, [
    { collection: 'recordschemaartifact', key: 'digest' },
    { collection: 'recordschemareference', key: 'referenceKey' },
    { collection: 'recordaudit' },
    { collection: 'integrationaudit' },
  ]);
}
