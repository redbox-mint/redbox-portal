import { postgresqlAffectedRows, type PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import { postgresqlDocumentRow, postgresqlDocuments } from '../prisma/postgresqlDocuments.js';
import { isPostgresqlUniqueViolation } from '../prisma/postgresqlErrors.js';
import { PersistenceError } from '../errors.js';
import { configurationFields } from './physical.js';
import type { SecretLeaseRepository } from './ConfigurationRepositories.js';

const duplicateMessage = 'Q unique key or lease owner conflict.';

export function postgresqlConfigurationDocuments(prisma: PostgresqlPrismaClient) {
  const models = prisma.orm.redbox;
  const base = postgresqlDocuments(
    prisma,
    configurationFields,
    {
      appconfig: row => models.AppConfig.create(row),
      dashboardconfiguration: row => models.DashboardConfiguration.create(row),
      i18nbundle: row => models.I18nBundle.create(row),
      i18ntranslation: row => models.I18nTranslation.create(row),
    },
    { dashboardconfiguration: 'branding', i18nbundle: 'uid', i18ntranslation: 'uid' },
    duplicateMessage
  );
  return {
    ...base,
    documents: {
      ...base.documents,
      async addTranslations(values: Record<string, unknown>[]) {
        try {
          await models.I18nTranslation.createAll(values.map(postgresqlDocumentRow));
        } catch (error) {
          if (['i18ntranslation_uid_key', 'i18ntranslation_pkey'].some(key => isPostgresqlUniqueViolation(error, key)))
            throw new PersistenceError('E_UNIQUE', duplicateMessage);
          throw error;
        }
      },
    },
  };
}

export function postgresqlSecretLeases(prisma: PostgresqlPrismaClient): SecretLeaseRepository {
  const leases = prisma.orm.redbox.AppConfigSecretLease;
  const table = 'redbox.appconfigsecretlocks';
  const owned = ' WHERE _id = $1 AND owner = $2 AND "expiresAt" > $3';
  return {
    async inspect(name, owner) {
      const row = await leases.where({ id: name, ...(owner === undefined ? {} : { owner }) }).first();
      return row
        ? {
            owner: row.owner ?? undefined,
            expiresAt: row.expiresAt.getTime(),
            cacheToken: row.cacheToken ?? undefined,
          }
        : null;
    },
    async acquire(name, owner, now, expiresAt) {
      const result = await postgresqlAffectedRows(
        prisma,
        'INSERT INTO ' +
          table +
          ' AS lease (_id, owner, "expiresAt") VALUES ($1, $2, $3)' +
          ' ON CONFLICT (_id) DO UPDATE SET owner = EXCLUDED.owner, "expiresAt" = EXCLUDED."expiresAt"' +
          ' WHERE lease."expiresAt" <= $4',
        [name, owner, new Date(expiresAt), new Date(now)]
      );
      if (result !== 1) throw new PersistenceError('E_UNIQUE', duplicateMessage);
    },
    async renew(name, owner, now, expiresAt) {
      return (
        (await postgresqlAffectedRows(
          prisma,
          'UPDATE ' + table + ' SET "expiresAt" = GREATEST("expiresAt", $4)' + owned,
          [name, owner, new Date(now), new Date(expiresAt)]
        )) === 1
      );
    },
    async publishToken(name, owner, now, token) {
      return (
        (await postgresqlAffectedRows(prisma, 'UPDATE ' + table + ' SET "cacheToken" = $4' + owned, [
          name,
          owner,
          new Date(now),
          token,
        ])) === 1
      );
    },
    async release(name, owner) {
      return (
        (await postgresqlAffectedRows(
          prisma,
          'UPDATE ' + table + ' SET owner = NULL, "expiresAt" = to_timestamp(0) WHERE _id = $1 AND owner = $2',
          [name, owner]
        )) === 1
      );
    },
  };
}
