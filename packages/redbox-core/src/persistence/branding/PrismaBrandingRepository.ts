import type { PersistenceOwner } from '../owner.js';
import { brandingThemeAllowedVariableNames } from '../../services/BrandingThemeTokens.js';
import { ObjectId } from 'mongodb';
import type { CorePrismaClient, StoragePrismaClient } from '../prisma/client.js';
import { prismaModelValues } from '../prisma/modelValues.js';
import { prismaModelFilter } from '../prisma/modelFilter.js';
import { migrateBrandingSidebar } from './sidebarMigration.js';
import type { BrandingRepository, BrandRow, BrandingHistoryRow, BrandingValues } from './BrandingRepository.js';
import { normalizeBrandingFields } from './validation.js';
import { normalizeBrandingVariables } from './normalization.js';
import { persistenceStringTimestamps } from '../timestamps.js';
import { assertJsonValue } from '../cache/validation.js';
import { PersistenceError } from '../errors.js';
import type { RoleModel } from '../../model/storage/RoleModel.js';
import type { BrandingCollection } from './fields.js';

export interface BrandingDocuments {
  find(collection: BrandingCollection, where: BrandingValues): Promise<BrandingValues | null>;
  list(
    collection: BrandingCollection,
    where: BrandingValues,
    page?: { sort?: Record<string, 1 | -1> }
  ): Promise<BrandingValues[]>;
  create(collection: BrandingCollection, values: BrandingValues): Promise<BrandingValues>;
  update(collection: BrandingCollection, where: BrandingValues, values: BrandingValues): Promise<BrandingValues | null>;
  delete(collection: BrandingCollection, where: BrandingValues, many: boolean): Promise<unknown>;
}

function id(value: unknown): ObjectId | unknown {
  return typeof value === 'string' && /^[a-fA-F0-9]{24}$/.test(value) ? new ObjectId(value) : value;
}
export function decodeBranding<T>(row: BrandingValues | null, history: boolean, model = true): T | null {
  if (!row) return null;
  if (
    (model ? typeof row._id !== 'string' : !(row._id instanceof ObjectId)) ||
    (history && (model ? typeof row.branding !== 'string' : !(row.branding instanceof ObjectId)))
  )
    throw new PersistenceError(
      'model-mapping',
      'Unsupported branding identity/relationship. Review the stored data and migrate institution extensions before startup; inventory stored data.'
    );
  const result: BrandingValues = { id: row._id instanceof ObjectId ? row._id.toHexString() : row._id };
  for (const [field, value] of Object.entries(row)) {
    if (field === '_id') continue;
    if (['__proto__', 'constructor', 'prototype'].includes(field))
      throw new PersistenceError('model-mapping', 'Unsupported branding stored field.');
    result[field] = history && field === 'branding' && value instanceof ObjectId ? value.toHexString() : value;
  }
  try {
    assertJsonValue(result);
  } catch {
    throw new PersistenceError('model-mapping', 'Branding requires plain JSON; reads never rewrite unsupported BSON.');
  }
  return result as T;
}
function criteria(lookup: object): BrandingValues {
  return Object.fromEntries(
    Object.entries(lookup)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k === 'id' ? '_id' : k, k === 'id' || k === 'branding' ? id(v) : v])
  );
}
async function operation<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error && typeof error === 'object' && Reflect.get(error, 'code') === 11000)
      throw Object.assign(
        new Error('Would violate uniqueness constraint-- a record already exists with conflicting value(s).'),
        { code: 'E_UNIQUE', name: 'AdapterError' }
      );
    if (error instanceof Error && !error.name.startsWith('Mongo')) throw error;
    // Unknown transport/write outcomes MUST NOT become a certified-not-applied code.
    throw new PersistenceError(
      'branding-operation',
      'Branding persistence failed. Retain history and inspect the active snapshot before retrying.'
    );
  }
}
/** Concrete adapter over the two existing datastore owners; no sessions, retries or transactions. */
export function prismaBrandingRepository(
  application: CorePrismaClient,
  storage: StoragePrismaClient,
  app: PersistenceOwner
): BrandingRepository {
  const model = (collection: BrandingCollection) =>
    collection === 'brandingconfig' ? application.orm.brandingconfig : storage.orm.brandingconfighistory;
  return brandingRepository(
    {
      find: (name, where) => model(name).where(prismaModelFilter(where)).first(),
      async list(name, where, page) {
        let query = model(name).where(prismaModelFilter(where));
        if (page?.sort) query = query.orderBy(page.sort);
        return query.all().toArray();
      },
      create: (name, values) =>
        name === 'brandingconfig'
          ? application.orm.brandingconfig.create(prismaModelValues(values))
          : storage.orm.brandingconfighistory.create(prismaModelValues(values)),
      update: (name, where, values) =>
        name === 'brandingconfig'
          ? application.orm.brandingconfig.where(prismaModelFilter(where)).update(prismaModelValues(values))
          : storage.orm.brandingconfighistory.where(prismaModelFilter(where)).update(prismaModelValues(values)),
      delete: (name, where) => model(name).where(prismaModelFilter(where)).deleteAndCount(),
    },
    app,
    () => migrateBrandingSidebar(application, storage)
  );
}

export function brandingRepository(
  documents: BrandingDocuments,
  app: PersistenceOwner,
  migrateSidebar: () => Promise<number>
): BrandingRepository {
  const collection = (history: boolean): BrandingCollection => (history ? 'brandingconfighistory' : 'brandingconfig');
  const prepare = (values: BrandingValues, patch: boolean, history: boolean): BrandingValues => {
    const result = normalizeBrandingFields(history ? 'brandingconfighistory' : 'brandingconfig', values, patch);
    Object.assign(result, persistenceStringTimestamps(values, patch));
    if (history) {
      if (!patch) result.dateCreated = values.dateCreated === undefined ? new Date().toISOString() : values.dateCreated;
      if (result.branding !== undefined) {
        const brandId = id(result.branding);
        if (!(brandId instanceof ObjectId))
          throw Object.assign(new Error('Invalid branding identity'), {
            code: patch ? 'E_INVALID_VALUES_TO_SET' : 'E_INVALID_NEW_RECORD',
          });
        result.branding = brandId;
      }
    } else {
      const variables = result.variables;
      const allowed = app.config.branding?.variableAllowList ?? brandingThemeAllowedVariableNames;
      if (
        variables != null &&
        (typeof variables !== 'object' ||
          Array.isArray(variables) ||
          !Object.keys(variables).every(k => allowed.includes(k.startsWith('$') ? k.slice(1) : k)))
      ) {
        throw Object.assign(new Error('Invalid variable key supplied (not in allowlist)'), {
          code: patch ? 'E_INVALID_VALUES_TO_SET' : 'E_INVALID_NEW_RECORD',
        });
      }
      normalizeBrandingVariables(result, allowed);
    }
    if (values.id !== undefined) {
      const value = id(values.id);
      if (!(value instanceof ObjectId))
        throw Object.assign(new Error('Invalid branding identity'), {
          code: patch ? 'E_INVALID_VALUES_TO_SET' : 'E_INVALID_NEW_RECORD',
        });
      result._id = value;
    }
    return result;
  };
  const get = async <T>(lookup: object, history: boolean): Promise<T | null> => {
    return decodeBranding<T>(await documents.find(collection(history), criteria(lookup)), history);
  };
  const create = async <T>(values: BrandingValues, history: boolean): Promise<T> => {
    const doc = prepare(values, false, history);
    const result = await documents.create(collection(history), doc);
    return decodeBranding<T>(result, history)!;
  };
  const revise = async <T>(lookup: object, values: BrandingValues, history = false): Promise<T | null> => {
    // Every caller selects a unique ID. TX-PARITY-01a permits the natural atomic
    // conditional write instead of reproducing Waterline's select-then-write race.
    const patch = prepare(values, true, history);
    return decodeBranding<T>(await documents.update(collection(history), criteria(lookup), patch), history);
  };
  // Explicit U-owned projection through the identity repository.
  const withRoles = async (brand: BrandRow | null): Promise<BrandRow | null> => {
    if (!brand) return null;
    const { getIdentityRepositories } = await import('../identity/runtime.js');
    brand.roles = (await getIdentityRepositories(app).list('role', { branding: brand.id })) as RoleModel[];
    return brand;
  };
  return {
    migrateAdminSidebarTextColor: () => operation(migrateSidebar),
    getBrand: (lookup, roles) =>
      operation(async () => {
        const row = await get<BrandRow>(lookup, false);
        return roles ? withRoles(row) : row;
      }),
    listBrands: roles =>
      operation(async () => {
        const rows = (await documents.list('brandingconfig', {})).map(row => decodeBranding<BrandRow>(row, false)!);
        return roles ? Promise.all(rows.map(async row => (await withRoles(row))!)) : rows;
      }),
    createBrand: values => operation(() => create<BrandRow>(values, false)),
    setBrandAssets: (id, values) =>
      operation(async () => {
        await documents.update('brandingconfig', criteria({ id }), prepare(values, true, false));
      }),
    reviseBrand: (id, values) => operation(() => revise<BrandRow>({ id }, values)),
    reviseDraft: (id, draftRevision, values) => operation(() => revise<BrandRow>({ id, draftRevision }, values)),
    publishBrand: (id, version, draftRevision, values) =>
      operation(() => revise<BrandRow>({ id, version, draftRevision }, values)),
    getHistory: lookup => operation(() => get<BrandingHistoryRow>(lookup, true)),
    listHistories: (branding, order) =>
      operation(async () => {
        return (
          await documents.list(
            'brandingconfighistory',
            criteria(branding === undefined ? {} : { branding }),
            order ? { sort: { version: order === 'DESC' ? -1 : 1 } } : undefined
          )
        ).map(row => decodeBranding<BrandingHistoryRow>(row, true)!);
      }),
    insertHistory: values => operation(() => create<BrandingHistoryRow>(values, true)),
    backfillHistoryImages: (id, images) =>
      operation(async () => {
        await documents.update('brandingconfighistory', criteria({ id }), prepare({ images }, true, true));
      }),
    removeHistory: id =>
      operation(async () => {
        await documents.delete('brandingconfighistory', criteria({ id }), true);
      }),
    backfillBrandTypeface: id =>
      operation(async () => {
        const brand = criteria({ id });
        const values: BrandingValues = {};
        // Normal model reads collapse missing and explicit null. Inspect physical
        // presence via model predicates so this frozen backfill remains idempotent.
        for (const field of ['typeface', 'draftTypeface'])
          if (await documents.find('brandingconfig', { ...brand, [field]: { $exists: false } })) values[field] = null;
        if (await documents.find('brandingconfig', { ...brand, draftRevision: null })) values.draftRevision = 0;
        if (Object.keys(values).length) await revise({ id }, values);
      }),
    backfillHistoryTypeface: id =>
      operation(async () => {
        await documents.update(
          'brandingconfighistory',
          {
            ...criteria({ id }),
            typeface: { $exists: false },
          },
          prepare({ typeface: null }, true, true)
        );
      }),
  };
}
