import type { MongoCollection } from '@prisma/orm-mongo/orm';
import type { Contract } from '../prisma/generated/contract.js';
import type { CorePrismaClient } from '../prisma/client.js';
import { prismaModelValues } from '../prisma/modelValues.js';
import { prismaModelFilter } from '../prisma/modelFilter.js';
import { assertPersistencePatch, coercePersistenceQueryScalar, persistenceQueryFields } from '../scalars.js';
import type {
  ConfigurationRepositories,
  AppConfiguration,
  DashboardAggregate,
  TranslationBundle,
  TranslationEntry,
  SecretLeaseRepository,
} from './ConfigurationRepositories.js';
import {
  configurationId as id,
  encodeConfiguration as encode,
  decodeConfiguration as decode,
  configurationOperation as operation,
} from './physical.js';
import type { ConfigurationCollection } from './physical.js';
import { prismaSecretLeases } from './PrismaSecretLeases.js';

type Values = Record<string, unknown>;
export interface ConfigurationDocuments {
  list(name: ConfigurationCollection, where: Values, options?: { sort?: Record<string, 1 | -1> }): Promise<Values[]>;
  find(name: ConfigurationCollection, where: Values): Promise<Values | null>;
  create(name: ConfigurationCollection, values: Values): Promise<Values>;
  update(name: ConfigurationCollection, where: Values, values: Values): Promise<Values | null>;
  delete(name: ConfigurationCollection, where: Values, many: boolean): Promise<Values | null>;
  addTranslations(values: Values[]): Promise<void>;
}

/** Model CRUD with submitted-field patches; decoded nulls are never written back. */
export function prismaConfigurationRepositories(client: CorePrismaClient): ConfigurationRepositories {
  // A union of model handles shares one Prisma collection API; its decoded row type is the model union.
  const model = (name: ConfigurationCollection) =>
    client.orm[name] as MongoCollection<
      Contract,
      'AppConfig' | 'DashboardConfiguration' | 'I18nBundle' | 'I18nTranslation'
    >;
  return configurationRepositories(
    {
      list(name, where, options) {
        let query = model(name).where(prismaModelFilter(where));
        if (options?.sort) query = query.orderBy(options.sort);
        return query.all().toArray();
      },
      find: (name, where) => model(name).where(prismaModelFilter(where)).first(),
      create: (name, values) => model(name).create(prismaModelValues(values)),
      update: (name, where, values) => model(name).where(prismaModelFilter(where)).update(prismaModelValues(values)),
      async delete(name, where, many) {
        const query = model(name).where(prismaModelFilter(where));
        if (!many) return query.delete();
        await query.deleteAndCount();
        return null;
      },
      async addTranslations(values) {
        await client.orm.i18ntranslation.createAll(values.map(prismaModelValues)).toArray();
      },
    },
    prismaSecretLeases(client)
  );
}

export function configurationRepositories(
  documents: ConfigurationDocuments,
  leases: SecretLeaseRepository
): ConfigurationRepositories {
  async function list<T>(
    name: ConfigurationCollection,
    where: Record<string, unknown>,
    sort?: Record<string, 1 | -1>
  ): Promise<T[]> {
    return (await documents.list(name, where, { sort })).map(row => decode<T>(name, row, true)!);
  }
  async function find<T>(name: ConfigurationCollection, where: Record<string, unknown>): Promise<T | null> {
    return decode<T>(name, await documents.find(name, where), true);
  }
  async function insert<T>(name: ConfigurationCollection, values: object): Promise<T> {
    return decode<T>(name, await documents.create(name, encode(name, values)), true)!;
  }
  const revise = async <T>(
    name: ConfigurationCollection,
    key: string,
    patch: Record<string, unknown>
  ): Promise<T | null> => decode<T>(name, await documents.update(name, { _id: id(key) }, patch), true);
  function patchBundle(
    branding: string,
    locale: string,
    namespace: string,
    values: { enabled: boolean } | { displayName: string }
  ) {
    return operation(async () =>
      decode<TranslationBundle>(
        'i18nbundle',
        await documents.update(
          'i18nbundle',
          { branding: id(branding), ...persistenceQueryFields({ locale, namespace }) },
          encode('i18nbundle', values, true)
        ),
        true
      )
    );
  }
  return {
    appConfigs: {
      listForBrand: (branding, configKey) =>
        operation(() =>
          list<AppConfiguration>('appconfig', {
            branding: id(branding),
            ...(configKey === undefined ? {} : persistenceQueryFields({ configKey })),
          })
        ),
      findForBrandAndKey: (branding, configKey) =>
        operation(() =>
          find<AppConfiguration>('appconfig', { branding: id(branding), ...persistenceQueryFields({ configKey }) })
        ),
      createConfiguration: values => operation(() => insert<AppConfiguration>('appconfig', values)),
      replaceForBrandAndKey: (branding, configKey, configData) =>
        operation(async () => {
          const patch = encode('appconfig', { configData }, true);
          return decode<AppConfiguration>(
            'appconfig',
            await documents.update(
              'appconfig',
              { branding: id(branding), ...persistenceQueryFields({ configKey }) },
              patch
            ),
            true
          );
        }),
      removeForBrandAndKey: (branding, configKey) =>
        operation(async () => {
          await documents.delete(
            'appconfig',
            { branding: id(branding), ...persistenceQueryFields({ configKey }) },
            true
          );
        }),
    },
    dashboards: {
      findForBrand: branding =>
        operation(() =>
          find<DashboardAggregate>('dashboardconfiguration', {
            branding: coercePersistenceQueryScalar(branding, 'string'),
          })
        ),
      createAggregate: values => operation(() => insert<DashboardAggregate>('dashboardconfiguration', values)),
      compareAndSwap: (branding, revision, next) =>
        operation(async () => {
          assertPersistencePatch(next);
          // update() returns the matched after-image, including when the supplied patch is a no-op.
          // Unlike updateAndCount(), this does not confuse matched with modified count.
          return (await documents.update('dashboardconfiguration', { branding, revision }, next)) !== null;
        }),
    },
    bundles: {
      findByUid: uid =>
        operation(() => find<TranslationBundle>('i18nbundle', { uid: coercePersistenceQueryScalar(uid, 'string') })),
      findById: key => operation(() => find<TranslationBundle>('i18nbundle', { _id: id(key) })),
      findForLocale: (branding, locale, namespace) =>
        operation(() =>
          find<TranslationBundle>('i18nbundle', {
            branding: id(branding),
            ...persistenceQueryFields({ locale, namespace }),
          })
        ),
      listForBrand: (branding, ordered) =>
        operation(() =>
          list<TranslationBundle>('i18nbundle', { branding: id(branding) }, ordered ? { locale: 1 } : undefined)
        ),
      createBundle: values => operation(() => insert<TranslationBundle>('i18nbundle', values)),
      reviseBundle: (key, values) =>
        operation(() => revise<TranslationBundle>('i18nbundle', key, encode('i18nbundle', values, true))),
      setEnabled: (branding, locale, namespace, enabled) => patchBundle(branding, locale, namespace, { enabled }),
      setDisplayName: (branding, locale, namespace, displayName) =>
        patchBundle(branding, locale, namespace, { displayName }),
    },
    translations: {
      findByUid: uid =>
        operation(() =>
          find<TranslationEntry>('i18ntranslation', { uid: coercePersistenceQueryScalar(uid, 'string') })
        ),
      listForLocale: (branding, locale, namespace, prefix, ordered) =>
        operation(() =>
          list<TranslationEntry>(
            'i18ntranslation',
            {
              branding: id(branding),
              ...persistenceQueryFields({ locale, namespace }),
              ...(ordered && prefix
                ? {
                    key: {
                      $regex:
                        '^' +
                        String(coercePersistenceQueryScalar(prefix, 'string')).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
                    },
                  }
                : {}),
            },
            ordered ? { key: 1 } : undefined
          )
        ),
      createEntry: values => operation(() => insert<TranslationEntry>('i18ntranslation', values)),
      reviseEntry: (key, values) =>
        operation(() => revise<TranslationEntry>('i18ntranslation', key, encode('i18ntranslation', values, true))),
      removeByUid: uid =>
        operation(async () => {
          return decode<TranslationEntry>(
            'i18ntranslation',
            await documents.delete('i18ntranslation', persistenceQueryFields({ uid }), false),
            true
          );
        }),
      addEntries: values =>
        operation(async () => {
          if (values.length) {
            const now = new Date().toISOString();
            await documents.addTranslations(values.map(value => encode('i18ntranslation', value, false, now)));
          }
        }),
    },
    secretLeases: {
      inspect: (name, owner) => operation(() => leases.inspect(name, owner)),
      acquire: (name, owner, now, until) => operation(() => leases.acquire(name, owner, now, until)),
      renew: (name, owner, now, until) => operation(() => leases.renew(name, owner, now, until)),
      publishToken: (name, owner, now, token) => operation(() => leases.publishToken(name, owner, now, token)),
      release: (name, owner) => operation(() => leases.release(name, owner)),
    },
  };
}
