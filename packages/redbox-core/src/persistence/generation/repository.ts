import { domainOperation } from '../domainOperation.js';
import { PersistenceError } from '../errors.js';
import { persistenceObjectId } from '../mongodb/identity.js';
import { prismaModelRow } from '../prisma/modelRow.js';
import type { GenerationRepository, GenerationModel, GenerationValues as Values } from './GenerationRepository.js';
import { generationFields, type GenerationCollection as Collection } from './fields.js';
import { generationValues } from './validation.js';

interface Documents {
  create(collection: Collection, values: Values): Promise<Values>;
  find(collection: Collection, where: Values): Promise<Values | null>;
  list(collection: Collection, where: Values): Promise<Values[]>;
  update(collection: Collection, where: Values, values: Values): Promise<Values | null>;
  count(collection: Collection, where: Values): Promise<number>;
  delete(collection: Collection, where: Values, many: boolean): Promise<Values | null>;
}

function invalid(): never {
  throw new PersistenceError('invalid-generation', 'Invalid generation query or missing brand scope.');
}

function predicate(collection: Collection, criteria: Values): Values {
  const where: Values = {};
  for (const [key, value] of Object.entries(criteria)) {
    if (key === 'or') {
      if (!Array.isArray(value) || !value.length) invalid();
      where.$or = value.map(child => predicate(collection, child));
      continue;
    }
    const id = key === 'id';
    if (!id && key !== 'updatedAt' && key !== 'createdAt' && !Object.hasOwn(generationFields[collection], key))
      invalid();
    const field = id ? '_id' : key;
    const scalar = (item: unknown) => {
      if (id) return persistenceObjectId(item);
      if (item === null || typeof item === 'string' || typeof item === 'boolean' || Number.isFinite(item)) return item;
      return invalid();
    };
    if (Array.isArray(value)) where[field] = { $in: value.map(scalar) };
    else if (value && typeof value === 'object') {
      const entries = Object.entries(value);
      if (entries.length !== 1) invalid();
      const [operator, bound] = entries[0];
      if (operator === 'in' && Array.isArray(bound)) where[field] = { $in: bound.map(scalar) };
      else if (operator === '>=' || operator === '<=')
        where[field] = { [operator === '>=' ? '$gte' : '$lte']: scalar(bound) };
      else invalid();
    } else where[field] = scalar(value);
  }
  return where;
}

function operation<T>(work: () => Promise<T>) {
  return domainOperation(
    work,
    'generation-persistence',
    'Generation persistence failed.',
    'A generation entry with this key already exists.'
  );
}

export function generationRepository(documents: Documents): GenerationRepository {
  function model<T>(collection: Collection): GenerationModel<T> {
    const filter = (criteria: Values, list = false) => {
      const where = predicate(collection, criteria);
      // The maintenance scan is the sole read across brands. Updates recheck each observed brand and lease.
      const expiry = where.artifactExpiresAt;
      const sweep =
        list &&
        collection === 'generationrun' &&
        where.brandId === undefined &&
        expiry &&
        typeof expiry === 'object' &&
        '$lte' in expiry &&
        typeof expiry.$lte === 'string' &&
        Number.isFinite(Date.parse(expiry.$lte)) &&
        where.status !== undefined;
      if (!sweep && (typeof where.brandId !== 'string' || !where.brandId.trim())) invalid();
      if (collection === 'generationrunartifact') where.expiresAtDate = { $gt: new Date() };
      return where;
    };
    const row = (stored: Values | null) =>
      stored
        ? prismaModelRow<T>(Object.fromEntries(Object.entries(stored).filter(([, value]) => value != null)))
        : null;
    return {
      findOne: criteria => operation(async () => row(await documents.find(collection, filter(criteria)))),
      find: criteria =>
        operation(async () => (await documents.list(collection, filter(criteria, true))).map(item => row(item)!)),
      count: criteria => operation(() => documents.count(collection, filter(criteria))),
      create: input =>
        operation(async () => row(await documents.create(collection, generationValues(collection, input, false)))!),
      updateOne: (criteria, changes) =>
        operation(async () => {
          const where = filter(criteria);
          const values = generationValues(collection, changes, true);
          if (
            ['generationmodeldeployment', 'generationprofileversion', 'knowledgecollectionversion'].includes(collection)
          ) {
            // Only a draft may change its contents. Keep that check in the atomic write.
            if (Object.keys(values).some(key => !['status', 'retiredAt', 'retiredBy', 'updatedAt'].includes(key))) {
              if (where.status !== undefined && where.status !== 'draft') invalid();
              where.status = 'draft';
            }
          }
          return row(await documents.update(collection, where, values));
        }),
      destroyOne: criteria => operation(async () => row(await documents.delete(collection, filter(criteria), false))),
      destroy: criteria =>
        operation(async () => {
          await documents.delete(collection, filter(criteria), true);
        }),
    };
  }
  return {
    GenerationBinding: model('generationbinding'),
    GenerationFieldProvenance: model('generationfieldprovenance'),
    GenerationModelConnection: model('generationmodelconnection'),
    GenerationModelDeployment: model('generationmodeldeployment'),
    GenerationProfile: model('generationprofile'),
    GenerationProfileVersion: model('generationprofileversion'),
    GenerationRun: model('generationrun'),
    GenerationRunArtifact: model('generationrunartifact'),
    KnowledgeChunk: model('knowledgechunk'),
    KnowledgeCollection: model('knowledgecollection'),
    KnowledgeCollectionVersion: model('knowledgecollectionversion'),
    KnowledgeDocument: model('knowledgedocument'),
    purgeExpiredArtifacts: () =>
      operation(async () => {
        await documents.delete('generationrunartifact', { expiresAtDate: { $lte: new Date() } }, true);
      }),
  };
}
