import type { MongoFilterExpr } from '@prisma/orm-mongo/query-ast';
import type { CorePrismaClient } from '../prisma/client.js';
import { prismaModelFilter } from '../prisma/modelFilter.js';
import { emailStore, type Values } from './EmailStore.js';
export function prismaEmailStore(client: CorePrismaClient) {
  const updates = {
    emailtemplate: (where: MongoFilterExpr, values: Values) => client.orm.emailtemplate.where(where).update(values),
    emailtemplatedraft: (where: MongoFilterExpr, values: Values) =>
      client.orm.emailtemplatedraft.where(where).update(values),
    emailtemplatedraftrevision: (where: MongoFilterExpr, values: Values) =>
      client.orm.emailtemplatedraftrevision.where(where).update(values),
    emailtemplatehistory: (where: MongoFilterExpr, values: Values) =>
      client.orm.emailtemplatehistory.where(where).update(values),
    emailtemplatelifecyclehead: (where: MongoFilterExpr, values: Values) =>
      client.orm.emailtemplatelifecyclehead.where(where).update(values),
    emailtemplatereconciliation: (where: MongoFilterExpr, values: Values) =>
      client.orm.emailtemplatereconciliation.where(where).update(values),
  };
  return emailStore({
    create: (name, values) => client.orm[name].create(values),
    update: (name, filter, values) => updates[name](prismaModelFilter(filter), values),
    async list(name, filter, page) {
      let q = client.orm[name].where(prismaModelFilter(filter));
      if (page?.sort) q = q.orderBy(page.sort);
      if (page?.rows) q = q.limit(page.rows);
      return q.all().toArray();
    },
    async delete(name, filter, many) {
      const rows = client.orm[name].where(prismaModelFilter(filter));
      if (many) {
        await rows.deleteAndCount();
        return null;
      }
      return rows.delete();
    },
  });
}
