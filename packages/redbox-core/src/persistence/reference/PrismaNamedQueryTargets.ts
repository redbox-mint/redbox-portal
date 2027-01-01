import type { PersistenceOwner } from '../owner.js';
import { ObjectId } from 'mongodb';
import type { NamedQueryRequest, NamedQueryPage } from './NamedQueryExecution.js';
import { namedQueryCriteria, namedQueryScalar, namedQueryFieldType } from './NamedQueryExecution.js';
import { projectNamedQueryRecords } from './projection.js';
import type { Definition, DefinitionValues } from './ReferenceRepositories.js';
import type { DocumentCollection } from '../prisma/documents.js';
import type { LogicalDatastore } from '../types.js';
import { PersistenceError } from '../errors.js';
import {
  prismaDatabase,
  persistenceOperation,
  getReferenceRepositories,
  getConfigurationRepositories,
  getProgressRepositories,
  getVocabularyRepositories,
  getBrandingRepository,
} from '../runtime.js';
import { referenceFields, referenceId, decodeReference, referenceOperation } from './physical.js';
import type { ReferenceCollection } from './physical.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import {
  configurationFields,
  configurationId,
  decodeConfiguration,
  configurationOperation,
} from '../configuration/physical.js';
import type { ConfigurationCollection } from '../configuration/physical.js';
import { progressFields, progressId, decodeProgress, progressOperation } from '../progress/physical.js';
import type { VocabularyCollection } from '../vocabulary/PrismaVocabularyRepositories.js';
import { vocabularyFields } from '../vocabulary/fields.js';
import { vocabularyId, decodeVocabulary, vocabularyOperation } from '../vocabulary/physical.js';
import { brandingFields } from '../branding/fields.js';
import { decodeBranding } from '../branding/PrismaBrandingRepository.js';

interface Target {
  datastore: LogicalDatastore;
  fields: Record<string, { type: string }>;
  id(value: unknown): unknown;
  decode(row: DefinitionValues): DefinitionValues;
  ready(app: PersistenceOwner): object;
  operation<T>(run: () => Promise<T>): Promise<T>;
}
function targets<K extends string>(
  names: readonly K[],
  fields: Record<K, Target['fields']>,
  id: Target['id'],
  decode: (collection: K, row: DefinitionValues) => DefinitionValues | null,
  ready: Target['ready'],
  operation: Target['operation']
): Record<string, Target> {
  return Object.fromEntries(
    names.map(collection => [
      collection,
      {
        datastore: 'mongodb',
        fields: fields[collection],
        id,
        decode: row => decode(collection, row)!,
        ready,
        operation,
      } satisfies Target,
    ])
  );
}
// A closed catalogue: metadata never discovers new query targets or datastore mappings.
const catalogue: Readonly<Record<string, Target>> = {
  ...targets(
    ['form', 'recordtype', 'dashboardtype', 'report', 'namedquery', 'workspacetype'] as const,
    referenceFields,
    referenceId,
    (name, row) => decodeReference<Definition>(name, row),
    getReferenceRepositories,
    referenceOperation
  ),
  ...targets(
    ['appconfig', 'dashboardconfiguration', 'i18nbundle', 'i18ntranslation'] as const,
    configurationFields,
    configurationId,
    decodeConfiguration<DefinitionValues>,
    getConfigurationRepositories,
    configurationOperation
  ),
  ...targets(
    ['asynchprogress'] as const,
    progressFields,
    progressId,
    decodeProgress<DefinitionValues>,
    getProgressRepositories,
    progressOperation
  ),
  ...targets(
    ['vocabulary', 'figsharevocabularysource', 'figsharevocabularycrosswalk', 'figsharevocabularysyncrun'],
    vocabularyFields,
    vocabularyId,
    decodeVocabulary<DefinitionValues>,
    getVocabularyRepositories,
    vocabularyOperation
  ),
  brandingconfighistory: {
    datastore: 'redboxStorage',
    fields: brandingFields.brandingconfighistory,
    id: value => (typeof value === 'string' && /^[a-f\d]{24}$/i.test(value) ? new ObjectId(value) : value),
    decode: row => decodeBranding<DefinitionValues>(row, true, false)!,
    ready: getBrandingRepository,
    operation: run => run(),
  },
};
function translate(criteria: DefinitionValues, target: Target): DefinitionValues {
  return Object.fromEntries(
    Object.entries(criteria)
      .map(([field, original]) => {
        if (field === '$and' || field === '$or')
          return [field, (original as DefinitionValues[]).map(value => translate(value, target))];
        let value = original;
        if (field === 'id' || target.fields[field]?.type === 'id') {
          const convert = (item: unknown) => (item === null ? null : target.id(item));
          value =
            value && typeof value === 'object' && !Array.isArray(value)
              ? Object.fromEntries(
                  Object.entries(value).map(([operator, item]) => [
                    operator,
                    Array.isArray(item) ? item.map(convert) : convert(item),
                  ])
                )
              : convert(value);
        }
        value = namedQueryScalar(value, namedQueryFieldType(field, target.fields));
        // Text operators are case sensitive; callers cannot supply native regex/options.
        if (value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, '$regex'))
          value = Object.fromEntries(Object.entries(value).filter(([operator]) => operator !== '$options'));
        return [field === 'id' ? '_id' : field, value];
      })
      .filter(
        ([, value]) => !(value && typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length)
      )
  );
}

/** Raw Mongo translation is limited to validated stored expressions. Identity/records own their semantics. */
export async function executePrismaNamedQuery(
  app: PersistenceOwner,
  request: NamedQueryRequest,
  count: boolean
): Promise<NamedQueryPage> {
  const target = Object.hasOwn(catalogue, request.target) ? catalogue[request.target] : undefined;
  if (!target) throw new PersistenceError('named-query-compatibility', 'Unsupported repository named-query target.');
  if (request.target === 'brandingconfighistory') namedQueryCriteria(request.expression, false);
  for (const entry of request.sort ?? [])
    for (const field of Object.keys(entry)) namedQueryFieldType(field, target.fields);
  for (const field of request.select ?? []) namedQueryFieldType(field, target.fields);
  const active = target.ready(app);
  const where = translate(namedQueryCriteria(request.expression, true), target);
  const sort: Record<string, 1 | -1> = Object.assign(
    {},
    ...(request.sort ?? []).map(entry =>
      Object.fromEntries(
        Object.entries(entry).map(([field, order]) => [field === 'id' ? '_id' : field, order === 'DESC' ? -1 : 1])
      )
    )
  );
  const isReference = Object.hasOwn(referenceFields, request.target);
  const isConfiguration = Object.hasOwn(configurationFields, request.target);
  const isProgress = request.target === 'asynchprogress';
  const isBranding = request.target === 'brandingconfighistory';
  const isVocabulary = Object.hasOwn(vocabularyFields, request.target);
  const group = isReference
    ? 'reference'
    : isConfiguration
      ? 'configuration'
      : isProgress
        ? 'progress'
        : isBranding
          ? 'branding'
          : isVocabulary
            ? 'vocabulary'
            : undefined;
  const url = group && postgresqlRepositoryUrl(app, group);
  if (url) {
    return persistenceOperation(app, () =>
      target.operation(async () => {
        const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
        const prisma = await postgresqlPrismaDatabase(app, url);
        const page = { sort, start: request.start, rows: request.rows };
        const read = async (total: number, fetch: () => Promise<DefinitionValues[]>) => {
          const rows = request.rows === 0 || (count && !total) ? [] : await fetch();
          const records = rows.map(row =>
            isReference
              ? decodeReference<Definition>(request.target as ReferenceCollection, row, true)!
              : isConfiguration
                ? decodeConfiguration<DefinitionValues>(request.target as ConfigurationCollection, row, true)!
                : isProgress
                  ? decodeProgress<DefinitionValues>('asynchprogress', row, true)!
                  : isBranding
                    ? decodeBranding<DefinitionValues>(row, true, true)!
                    : decodeVocabulary<DefinitionValues>(request.target as VocabularyCollection, row, true)!
          );
          return { total, records: projectNamedQueryRecords(records, request.select) };
        };
        if (target.ready(app) !== active)
          throw new PersistenceError('lifecycle', 'Resolve the active named-query repository after initialization.');
        if (isReference) {
          const { postgresqlReferenceDocuments } = await import('./PostgresqlReferenceDocuments.js');
          const documents = postgresqlReferenceDocuments(prisma);
          const collection = request.target as ReferenceCollection;
          return read(count ? await documents.count(collection, where) : 0, () =>
            documents.listPage(collection, where, page)
          );
        }
        if (isProgress) {
          const { postgresqlProgressDocuments } = await import('../progress/PostgresqlProgressDocuments.js');
          const documents = postgresqlProgressDocuments(prisma);
          return read(count ? await documents.count('asynchprogress', where) : 0, () =>
            documents.listPage('asynchprogress', where, page)
          );
        }
        if (isBranding) {
          const { postgresqlBrandingDocuments } = await import('../branding/PostgresqlBrandingDocuments.js');
          const documents = postgresqlBrandingDocuments(prisma);
          return read(count ? await documents.count('brandingconfighistory', where) : 0, () =>
            documents.listPage('brandingconfighistory', where, page)
          );
        }
        if (isVocabulary) {
          const { postgresqlVocabularyDocuments } = await import('../vocabulary/PostgresqlVocabularyDocuments.js');
          const documents = postgresqlVocabularyDocuments(prisma);
          const collection = request.target as VocabularyCollection;
          return read(count ? await documents.count(collection, where) : 0, () =>
            documents.listPage(collection, where, page)
          );
        }
        const { postgresqlConfigurationDocuments } =
          await import('../configuration/PostgresqlConfigurationDocuments.js');
        const documents = postgresqlConfigurationDocuments(prisma);
        const collection = request.target as ConfigurationCollection;
        return read(count ? await documents.count(collection, where) : 0, () =>
          documents.listPage(collection, where, page)
        );
      })
    );
  }
  let query: (pipeline: DefinitionValues[]) => Promise<DefinitionValues[]>;
  if (target.datastore === 'redboxStorage') {
    const client = await prismaDatabase(app, 'redboxStorage');
    query = async pipeline =>
      (await client.runtime())
        .query(client.raw.collection('brandingconfighistory').aggregate(pipeline).build())
        .toArray();
  } else {
    const client = await prismaDatabase(app, 'mongodb');
    query = async pipeline =>
      (await client.runtime())
        .query(
          client.raw
            .collection(request.target as DocumentCollection)
            .aggregate(pipeline)
            .build()
        )
        .toArray();
  }
  if (target.ready(app) !== active)
    throw new PersistenceError('lifecycle', 'Resolve the active named-query repository after initialization.');
  return persistenceOperation(app, () =>
    target.operation(async () => {
      const total = count ? Number((await query([{ $match: where }, { $count: 'total' }]))[0]?.total ?? 0) : 0;
      const pipeline: DefinitionValues[] = [{ $match: where }];
      if (Object.keys(sort).length) pipeline.push({ $sort: sort });
      if (request.start) pipeline.push({ $skip: request.start });
      if (request.rows) pipeline.push({ $limit: request.rows });
      if (request.select)
        pipeline.push({
          $project: Object.fromEntries(
            [
              '_id',
              ...(target.datastore === 'redboxStorage' ? ['branding'] : []),
              ...request.select.map(field => (field === 'id' ? '_id' : field.split('.')[0])),
            ].map(field => [field, 1])
          ),
        });
      const records =
        request.rows === 0 || (count && !total) ? [] : (await query(pipeline)).map(row => target.decode(row));
      return { total, records: projectNamedQueryRecords(records, request.select) };
    })
  );
}
