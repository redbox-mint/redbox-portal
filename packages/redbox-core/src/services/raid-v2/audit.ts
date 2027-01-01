import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { type IntegrationAuditAction, IntegrationAuditName } from '../../model/storage/IntegrationAuditModel.js';
import type { IntegrationAuditContext } from '../../queries/IntegrationAudits.js';
import { RaidAuditTag, RaidRunContextTag } from './tags.js';

export interface AuditAdapter {
  startAudit(
    oid: string,
    action: IntegrationAuditAction,
    options: Record<string, unknown>
  ): IntegrationAuditContext | null;
  completeAudit(ctx: IntegrationAuditContext | null, details?: Record<string, unknown>): void | Promise<void>;
  failAudit(
    ctx: IntegrationAuditContext | null,
    error: unknown,
    details?: Record<string, unknown>
  ): void | Promise<void>;
}

export function makeAuditLayer(adapter?: AuditAdapter) {
  return Layer.effect(
    RaidAuditTag,
    Effect.gen(function* () {
      const context = yield* RaidRunContextTag;
      const bestEffort = <A>(fn: () => A, fallback: A): Effect.Effect<A> =>
        Effect.try({ try: fn, catch: () => fallback }).pipe(Effect.catch(() => Effect.succeed(fallback)));
      return {
        start(action: string, summary: Record<string, unknown> = {}, parent?: IntegrationAuditContext | null) {
          if (!adapter) return Effect.succeed(null);
          return bestEffort(
            () =>
              adapter.startAudit(context.oid, action as IntegrationAuditAction, {
                integrationName: IntegrationAuditName.raid,
                brandId: context.brandId,
                triggeredBy: context.triggerSource,
                requestSummary: summary,
                traceId: parent?.traceId,
                parentSpanId: parent?.spanId,
              }),
            null
          );
        },
        complete(ctx: IntegrationAuditContext | null, details: Record<string, unknown> = {}) {
          return Effect.tryPromise({
            try: async () => {
              await adapter?.completeAudit(ctx, details);
            },
            catch: () => undefined,
          }).pipe(Effect.catch(() => Effect.void));
        },
        fail(ctx: IntegrationAuditContext | null, error: unknown, details: Record<string, unknown> = {}) {
          return Effect.tryPromise({
            try: async () => {
              await adapter?.failAudit(ctx, error, details);
            },
            catch: () => undefined,
          }).pipe(Effect.catch(() => Effect.void));
        },
      };
    })
  );
}
