import { postgresqlRows, type PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import {
  type MongoAggExpr,
  MongoAggOperator as Op,
  MongoAggLiteral as Lit,
  MongoAggFieldRef as Ref,
  MongoAndExpr,
  MongoExprFilter,
} from '@prisma/orm-mongo/query-ast';
import type { CorePrismaClient } from '../prisma/client.js';
import { prismaCommand } from '../prisma/documents.js';
import { prismaModelFilter } from '../prisma/modelFilter.js';
import {
  figsharePreviews,
  reviewMs,
  retentionMs,
  type PreviewDocument,
  type PreviewKey,
} from '../../services/figshare-v2/admin-preview-store.js';

export function mongoPreviews(client: CorePrismaClient) {
  const collection = client.query.from('figshareadminpreview');
  const now = Ref.of('$NOW');
  const after = (name: string, ms: number) => Op.add(Ref.of(name), Lit.of(ms));
  return figsharePreviews({
    async insert(key, nonce, review) {
      const row = await prismaCommand<PreviewDocument>(
        client,
        collection.match(prismaModelFilter({ ...key, state: { $exists: false } })).findOneAndUpdate(
          f => [
            f.stage.set({
              state: Lit.of('ready'),
              nonce: Lit.of(nonce),
              review: Lit.of(JSON.parse(JSON.stringify(review))),
              expiresAt: after('$NOW', reviewMs),
            }),
          ],
          { upsert: true, returnDocument: 'after' }
        )
      );
      return row.expiresAt;
    },
    async read(key) {
      const result = await prismaCommand<{ row: PreviewDocument; now: Date } | undefined>(
        client,
        collection
          .match(prismaModelFilter(key))
          .limit(1)
          .project(() => ({
            row: { node: Ref.of('$ROOT'), _field: { codecId: 'mongo/json@1', nullable: false } },
            now: { node: now, _field: { codecId: 'mongo/date@1', nullable: false } },
          }))
          .build()
      );
      if (!result) return null;
      const { row, now: time } = result;
      if (row.state === 'ready') {
        if (row.expiresAt > time) return row;
        if (row.expiresAt.getTime() + retentionMs <= time.getTime()) return null;
        return { ...key, state: 'expired', expiresAt: row.expiresAt };
      }
      if (row.state === 'applying')
        return row.claimedAt && row.claimedAt.getTime() + retentionMs > time.getTime() ? row : null;
      return row.retainUntil && row.retainUntil > time ? row : null;
    },
    async transition(key, next) {
      const finish = 'finish' in next;
      const criteria = prismaModelFilter({ ...key, state: finish ? 'applying' : 'ready' });
      const conditions = [
        criteria,
        MongoExprFilter.of(Op.of('$gt', [finish ? after('claimedAt', retentionMs) : Ref.of('expiresAt'), now])),
      ];
      if ('claim' in next) conditions.push(MongoExprFilter.of(Op.of('$eq', [Ref.of('review'), Lit.of(next.claim)])));
      const values: Record<string, MongoAggExpr> =
        'claim' in next
          ? { state: Lit.of('applying'), action: Ref.of('review.input.action'), claimedAt: now }
          : {
              state: Lit.of(finish ? next.finish.state : 'cancelled'),
              retainUntil: after('$NOW', retentionMs),
              ...(finish ? { outcome: Lit.of(next.finish) } : {}),
            };
      const result = await prismaCommand(
        client,
        collection
          .match(MongoAndExpr.of(conditions))
          .findOneAndUpdate(f => [f.stage.set({ ...values, review: Ref.of('$REMOVE'), nonce: Ref.of('$REMOVE') })])
      );
      return !!result;
    },
  });
}

export function postgresqlPreviews(client: PostgresqlPrismaClient) {
  const params = ({ _id, brandId, userId, oid }: PreviewKey) => [_id, brandId, userId, oid];
  const match = '_id=$1 AND "brandId"=$2 AND "userId"=$3 AND oid=$4';
  const table = 'redbox.figshareadminpreview';
  const retention = "interval '24 hours'";
  return figsharePreviews({
    async insert(key, nonce, review) {
      await postgresqlRows(
        client,
        `DELETE FROM ${table} WHERE _id IN (SELECT _id FROM ${table}
       WHERE COALESCE("retainUntil","claimedAt"+${retention},"expiresAt"+${retention}) <= clock_timestamp()
       ORDER BY "expiresAt" LIMIT 100) RETURNING _id`,
        [],
        true
      );
      const [row] = await postgresqlRows<{ expiresAt: Date }>(
        client,
        `INSERT INTO ${table}
     (_id,"brandId","userId",oid,nonce,review,state,"expiresAt")
     VALUES ($1,$2,$3,$4,$5,$6,'ready',clock_timestamp()+interval '10 minutes') RETURNING "expiresAt"`,
        [...params(key), nonce, JSON.stringify(review)],
        true
      );
      return new Date(row.expiresAt);
    },
    async read(key) {
      const [row] = await postgresqlRows<{
        state: PreviewDocument['state'];
        expired: boolean;
        expiresAt: string;
        claimedAt: string | null;
        review: string | null;
      }>(
        client,
        `SELECT *, clock_timestamp()>="expiresAt" AS expired FROM ${table}
      WHERE ${match} AND COALESCE("retainUntil","claimedAt"+${retention},"expiresAt"+${retention})>clock_timestamp()`,
        params(key)
      );
      if (!row) return null;
      const expiresAt = new Date(row.expiresAt);
      if (row.state === 'ready' && row.expired) return { ...key, state: 'expired', expiresAt };
      return {
        ...row,
        expiresAt,
        claimedAt: row.claimedAt ? new Date(row.claimedAt) : undefined,
        review: row.review ? JSON.parse(row.review) : undefined,
      } as unknown as PreviewDocument;
    },
    async transition(key, next) {
      const finish = 'finish' in next;
      const state = 'claim' in next ? 'applying' : finish ? next.finish.state : 'cancelled';
      const changes =
        'claim' in next
          ? '"claimedAt"=clock_timestamp(),action=$6'
          : `"retainUntil"=clock_timestamp()+${retention}` + (finish ? ',outcome=$6::jsonb' : '');
      const filter = finish
        ? `state='applying' AND "claimedAt"+${retention}>clock_timestamp()`
        : `state='ready' AND "expiresAt">clock_timestamp()` + ('claim' in next ? ' AND review=$7' : '');
      const extra =
        'claim' in next
          ? [next.claim.input.action, JSON.stringify(next.claim)]
          : finish
            ? [JSON.stringify(next.finish)]
            : [];
      const rows = await postgresqlRows(
        client,
        `UPDATE ${table} SET state=$5,review=NULL,nonce=NULL,${changes}
       WHERE ${match} AND ${filter} RETURNING _id`,
        [...params(key), state, ...extra],
        true
      );
      return rows.length === 1;
    },
  });
}
