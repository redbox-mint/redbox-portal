import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Logger from 'effect/Logger';
import * as References from 'effect/References';
import * as Schedule from 'effect/Schedule';
import type { IntegrationAuditContext } from '../../queries/IntegrationAudits.js';
import { IntegrationAuditAction } from '../../model/storage/IntegrationAuditModel.js';
import type {
  OniOcflRepository,
  OniPublishInput,
  OniPublishResult,
  OniRunContext,
  ResolvedOniPublishingConfigData,
} from '../../services/oni-v2/types.js';
import { RBValidationError } from '../../model/RBValidationError.js';
import { buildOniRoCrate, validateSourceAttachments } from '../../services/oni-v2/crate.js';
import { makeOniAuditLayer, type OniAuditService, OniAuditServiceTag } from './audit.js';
import { runEffectProgram } from '../../services/integration-v2/runtime.js';

export const OniConfigTag = Context.Service<ResolvedOniPublishingConfigData>('redbox/OniConfig');
export const OniRunContextTag = Context.Service<OniRunContext>('redbox/OniRunContext');
export const OniRepositoryTag = Context.Service<OniOcflRepository>('redbox/OniRepository');

export type OniRuntimeOptions = {
  auditContext?: IntegrationAuditContext | null;
  auditService: OniAuditService;
  operationTimeoutMs?: number;
  loadSource?(oid: string): Promise<import('../../services/oni-v2/types.js').OniRecordModel | undefined>;
};

export type OniLoggerSink = {
  debug?: (...args: unknown[]) => void;
  info?: (...args: unknown[]) => void;
  warn?: (...args: unknown[]) => void;
  error?: (...args: unknown[]) => void;
};

export function makeOniLoggerLayer(logger: OniLoggerSink) {
  const effectLogger = Logger.make<unknown, void>(({ logLevel, message, fiber }) => {
    const details = fiber.getRef(References.CurrentLogAnnotations);
    const output = Object.keys(details).length === 0 ? [message] : [message, details];
    if (logLevel === 'Error' || logLevel === 'Fatal') logger.error?.(...output);
    else if (logLevel === 'Warn') logger.warn?.(...output);
    else if (logLevel === 'Debug' || logLevel === 'Trace') logger.debug?.(...output);
    else logger.info?.(...output);
  });
  return Logger.layer([effectLogger, Logger.tracerLogger]);
}

export function makeRuntimeLayer(
  log: OniLoggerSink,
  config: ResolvedOniPublishingConfigData,
  runContext: OniRunContext,
  repository: OniOcflRepository
) {
  return makeRuntimeLayerWithServices(log, config, runContext, repository, {
    auditContext: null,
    auditService: { start: () => null, complete: () => undefined, fail: () => undefined },
  });
}

function makeRuntimeLayerWithServices(
  log: OniLoggerSink,
  config: ResolvedOniPublishingConfigData,
  runContext: OniRunContext,
  repository: OniOcflRepository,
  options: OniRuntimeOptions = {
    auditService: { start: () => null, complete: () => undefined, fail: () => undefined },
  }
) {
  return Layer.mergeAll(
    Layer.succeed(OniConfigTag, config),
    Layer.succeed(OniRunContextTag, runContext),
    Layer.succeed(OniRepositoryTag, repository),
    makeOniAuditLayer(options.auditService),
    makeOniLoggerLayer(log)
  );
}

export async function runPublishDatasetProgram(
  log: OniLoggerSink,
  input: OniPublishInput,
  config: ResolvedOniPublishingConfigData,
  runContext: OniRunContext,
  repository: OniOcflRepository,
  options: OniRuntimeOptions = {
    auditService: { start: () => null, complete: () => undefined, fail: () => undefined },
  }
): Promise<OniPublishResult> {
  const program = Effect.gen(function* () {
    const resolvedConfig = yield* OniConfigTag;
    const resolvedRunContext = yield* OniRunContextTag;
    const resolvedRepository = yield* OniRepositoryTag;
    const audit = yield* OniAuditServiceTag;

    const buildAudit = audit.start(
      input.oid,
      IntegrationAuditAction.buildOniRoCrate,
      resolvedRunContext,
      {
        site: resolvedRunContext.siteName,
        phase: 'build-ro-crate',
      },
      options.auditContext
    );
    const crate = yield* Effect.tryPromise({
      try: () =>
        buildOniRoCrate({
          config: resolvedConfig,
          site: resolvedConfig.sites[resolvedRunContext.siteName],
          siteName: resolvedRunContext.siteName,
          oid: input.oid,
          record: input.record,
          creator: input.creator,
          approver: input.user,
        }),
      catch: error => error,
    }).pipe(
      Effect.tapError(error =>
        Effect.promise(async () => {
          await audit.fail(buildAudit, error, {
            message: 'Oni RO-Crate build failed.',
            responseSummary: { phase: 'build-ro-crate', site: resolvedRunContext.siteName },
          });
        })
      )
    );
    const excluded = crate.excludedByClassification ?? 0;
    const invalid = crate.invalidUrlCount ?? 0;
    const warnings: string[] = [];
    if (excluded) {
      warnings.push(
        `Classification policy excluded ${excluded} selected data location${excluded === 1 ? '' : 's'} from the Oni RO-Crate.`
      );
    }
    if (invalid) warnings.push(`Oni excluded ${invalid} invalid URL${invalid === 1 ? '' : 's'}.`);
    yield* Effect.promise(async () => {
      await audit.complete(buildAudit, {
        message: warnings.join(' ') || 'Oni RO-Crate build completed.',
        responseSummary: {
          ...(excluded
            ? { warning: 'oni-locations-excluded-by-classification', excludedByClassification: excluded }
            : {}),
          ...(invalid ? { invalidUrlCount: invalid } : {}),
          ...(invalid && !excluded ? { warning: 'oni-invalid-urls-excluded' } : {}),
          site: resolvedRunContext.siteName,
          rootId: crate.rootId,
          attachmentCount: crate.attachments.length,
        },
      });
    });

    const writeAudit = audit.start(
      input.oid,
      IntegrationAuditAction.writeOniOcflObject,
      resolvedRunContext,
      {
        site: resolvedRunContext.siteName,
        phase: 'write-ocfl',
        rootId: crate.rootId,
      },
      options.auditContext
    );
    const writeOperation = Effect.tryPromise({
      try: async () => {
        // Recheck on every attempt, before creating a repository or writing any artifacts.
        if (crate.attachments.length) {
          const source = await options.loadSource?.(crate.dataRecordOid);
          validateSourceAttachments(crate, source, resolvedRunContext.brandId, resolvedConfig);
        }
        await resolvedRepository.ensureStorageRoot();
        await resolvedRepository.ensureRootCollection(
          resolvedConfig,
          resolvedConfig.sites[resolvedRunContext.siteName]
        );
        await resolvedRepository.writeDatasetObject(crate, input);
      },
      catch: error => {
        return error;
      },
    }).pipe(
      Effect.timeout(`${options.operationTimeoutMs ?? 120_000} millis`),
      Effect.retry({
        schedule: Schedule.exponential('100 millis'),
        times: 2,
        while: error => !(error instanceof RBValidationError),
      }),
      Effect.tapError(error =>
        Effect.promise(async () => {
          await audit.fail(writeAudit, error, {
            message: 'Oni OCFL write failed.',
            responseSummary: { phase: 'write-ocfl', site: resolvedRunContext.siteName, rootId: crate.rootId },
          });
        }).pipe(Effect.andThen(Effect.logError('Oni OCFL write failed', error)))
      )
    );
    yield* writeOperation;
    yield* Effect.promise(async () => {
      await audit.complete(writeAudit, {
        message: 'Oni OCFL write completed.',
        responseSummary: {
          site: resolvedRunContext.siteName,
          rootId: crate.rootId,
          attachmentCount: crate.attachments.length,
        },
      });
    });

    return {
      ...crate,
      siteName: resolvedRunContext.siteName,
      storageDriver: resolvedConfig.sites[resolvedRunContext.siteName].storage.driver,
    };
  }).pipe(
    Effect.annotateLogs({
      integration: 'oni',
      recordOid: runContext.recordOid,
      site: runContext.siteName,
      correlationId: runContext.correlationId,
    }),
    Effect.provide(makeRuntimeLayerWithServices(log, config, runContext, repository, options))
  );

  return runEffectProgram(program);
}
