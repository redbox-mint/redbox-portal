import type { PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import { postgresqlDocuments } from '../prisma/postgresqlDocuments.js';
import { siemFields } from './physical.js';
import { siemRepository } from './PrismaSiemRepository.js';

export function postgresqlSiemRepository(prisma: PostgresqlPrismaClient) {
  const { documents, count } = postgresqlDocuments(
    prisma,
    siemFields,
    {
      securityevent: row => prisma.orm.redbox.SecurityEvent.create(row),
      siemdeliveryattempt: row => prisma.orm.redbox.SiemDeliveryAttempt.create(row),
    },
    { securityevent: ['securityevent_eventId_1'] },
    'A security event with this ID already exists.'
  );
  return siemRepository({ ...documents, count });
}
