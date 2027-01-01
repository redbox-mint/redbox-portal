import type { MongoFilterExpr } from '@prisma/orm-mongo/query-ast';
import type { CorePrismaClient } from './client.js';
import { prismaCommand } from './documents.js';
import { prismaModelValues } from './modelValues.js';
import { prismaModelFilter } from './modelFilter.js';
import type { PostgresqlDocumentPage } from './postgresqlDocuments.js';

type Collection = 'harvestrun' | 'harvestrunchunk' | 'harvestrecordevent' | 'securityevent' | 'siemdeliveryattempt';
type Values = Record<string, unknown>;

export function mongoRepositoryDocuments(client: CorePrismaClient) {
  const updates = {
    harvestrun: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.harvestrun.where(where).update(values),
    harvestrunchunk: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.harvestrunchunk.where(where).update(values),
    harvestrecordevent: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.harvestrecordevent.where(where).update(values),
    securityevent: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.securityevent.where(where).update(values),
    siemdeliveryattempt: (where: MongoFilterExpr, values: Record<string, unknown>) =>
      client.orm.siemdeliveryattempt.where(where).update(values),
  };
  const model = (collection: Collection) => client.orm[collection];
  return {
    create: (collection: Collection, values: Values) => model(collection).create(prismaModelValues(values)),
    find: (collection: Collection, where: Values) => model(collection).where(prismaModelFilter(where)).first(),
    update: (collection: Collection, where: Values, values: Values) =>
      updates[collection](prismaModelFilter(where), prismaModelValues(values)),
    async list(collection: Collection, where: Values, page: PostgresqlDocumentPage = {}) {
      let query = model(collection).where(prismaModelFilter(where));
      if (page.sort) query = query.orderBy(page.sort);
      if (page.select?.length === 1 && page.select[0] === '_id') query = query.select('_id');
      if (page.start !== undefined) query = query.offset(page.start);
      if (page.rows !== undefined) query = query.limit(page.rows);
      return query.all().toArray();
    },
    async count(collection: Collection, where: Values) {
      const query = client.query.from(collection).match(prismaModelFilter(where)).count('total');
      return (await prismaCommand<{ total: number } | undefined>(client, query.build()))?.total ?? 0;
    },
    async delete(collection: Collection, where: Values, many: boolean) {
      const query = model(collection).where(prismaModelFilter(where));
      if (many) await query.deleteAndCount();
      else await query.delete();
    },
  };
}
