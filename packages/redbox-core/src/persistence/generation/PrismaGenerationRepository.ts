import type { MongoCollection } from '@prisma/orm-mongo/orm';
import type { Contract } from '../prisma/generated/contract.js';
import type { CorePrismaClient } from '../prisma/client.js';
import { prismaCommand } from '../prisma/documents.js';
import { prismaModelFilter } from '../prisma/modelFilter.js';
import type { GenerationRepository, GenerationValues as Values } from './GenerationRepository.js';
import type { GenerationCollection } from './fields.js';
import { generationRepository } from './repository.js';

export function prismaGenerationRepository(client: CorePrismaClient) {
  type Model = Exclude<keyof GenerationRepository, 'purgeExpiredArtifacts'>;
  const model = (collection: GenerationCollection) => client.orm[collection] as MongoCollection<Contract, Model>;
  const where = (collection: GenerationCollection, criteria: Values) =>
    model(collection).where(prismaModelFilter(criteria));
  return generationRepository({
    create: (collection, values) => model(collection).create(values),
    find: (collection, criteria) => where(collection, criteria).first(),
    list: (collection, criteria) => where(collection, criteria).all().toArray(),
    update: (collection, criteria, changes) => where(collection, criteria).update(changes),
    async count(collection, criteria) {
      const query = client.query
        .from(collection)
        .match(prismaModelFilter(criteria, ['_id']))
        .count('total');
      return (await prismaCommand<{ total: number } | undefined>(client, query.build()))?.total ?? 0;
    },
    async delete(collection, criteria, many) {
      const query = where(collection, criteria);
      if (!many) return query.delete();
      await query.deleteAndCount();
      return null;
    },
  });
}
