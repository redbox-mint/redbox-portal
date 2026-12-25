import _ from 'lodash';
import {
  FigsharePublishing,
  resolveFigshareConnectionToken,
  type FigshareFixtureConfig,
  type FigsharePublishingConfigData,
} from '../configmodels/FigsharePublishing';
import type { FigshareDevConfig } from '../config/figshareDev.config';
import type { FigshareSourceIntent, FigshareSyncModel } from '../model/storage/FigshareSyncModel';
import type { IntegrationStatusSummary } from '../services/IntegrationAuditService';
export interface ResolvedFigsharePublishingConfigData extends FigsharePublishingConfigData {
  processingError?: string;
  runtime: { mode: 'live' | 'fixture'; fixtures?: FigshareFixtureConfig };
}
export function legacyDelayMs(value: string): number {
  const match = /^\s*(?:in\s+)?(\d+(?:\.\d+)?)\s*(milliseconds?|ms|seconds?|minutes?|hours?|days?|weeks?)\s*$/i.exec(
    value
  );
  if (!match)
    throw new Error(`Unsupported Figshare delay '${value}'; configure processing observationMs/cleanupMs explicitly`);
  const unit = match[2].toLowerCase();
  const multiplier =
    unit === 'ms' || unit.startsWith('millisecond')
      ? 1
      : unit.startsWith('second')
        ? 1000
        : unit.startsWith('minute')
          ? 60000
          : unit.startsWith('hour')
            ? 3600000
            : unit.startsWith('day')
              ? 86400000
              : 604800000;
  const result = Number(match[1]) * multiplier;
  if (!Number.isFinite(result) || result <= 0) throw new Error('Figshare delay must be positive');
  return result;
}

export function resolveFigsharePublishingConfigData(
  brandConfig: unknown,
  figshareDev: FigshareDevConfig,
  environment: string,
  options: { requireToken?: boolean; includeDisabled?: boolean } = {}
): ResolvedFigsharePublishingConfigData | null {
  const brandConfigRecord =
    brandConfig != null && typeof brandConfig === 'object' ? (brandConfig as Record<string, unknown>) : undefined;
  const figsharePublishing = brandConfigRecord?.figsharePublishing;
  const figsharePublishingConfig =
    figsharePublishing != null && typeof figsharePublishing === 'object'
      ? (figsharePublishing as Partial<FigsharePublishingConfigData>)
      : undefined;
  if (figsharePublishingConfig && (figsharePublishingConfig.enabled === true || options.includeDisabled)) {
    const resolvedConfig = _.merge(
      new FigsharePublishing(),
      _.cloneDeep(figsharePublishingConfig)
    ) as unknown as ResolvedFigsharePublishingConfigData;
    // This public diagnostic is computed here, never supplied by stored configuration.
    delete resolvedConfig.processingError;
    if (resolvedConfig.processing?.enabled) {
      const errors: string[] = [];
      for (const [setting, legacy] of [
        ['observationMs', 'publishAfterUploadDelay'],
        ['cleanupMs', 'uploadedFilesCleanupDelay'],
      ] as const) {
        if (figsharePublishingConfig.processing?.[setting] != null) continue;
        try {
          resolvedConfig.processing[setting] = legacyDelayMs(resolvedConfig.queue[legacy]);
        } catch {
          errors.push(`Cannot convert queue.${legacy} to milliseconds; configure processing.${setting} explicitly.`);
        }
      }
      if (errors.length) resolvedConfig.processingError = errors.join(' ');
    }
    const useFixtureRuntime =
      environment.toLowerCase() !== 'production' && figshareDev.enabled === true && figshareDev.mode === 'fixture';
    resolvedConfig.runtime = {
      mode: useFixtureRuntime ? 'fixture' : 'live',
      fixtures: useFixtureRuntime ? _.cloneDeep(figshareDev.fixtures) : undefined,
    };
    const resolvedConnection =
      resolvedConfig.connection != null && typeof resolvedConfig.connection === 'object'
        ? resolvedConfig.connection
        : { ...new FigsharePublishing().connection };
    resolvedConfig.connection = resolvedConnection;
    const connectionToken = resolvedConfig.connection?.token;
    const allowEmpty = resolvedConfig.runtime.mode === 'fixture' || options.requireToken === false;
    if (typeof connectionToken === 'string' && connectionToken.trim() !== '') {
      resolvedConfig.connection.token = resolveFigshareConnectionToken(connectionToken, { allowEmpty });
    } else if (!allowEmpty) {
      resolvedConfig.connection.token = resolveFigshareConnectionToken('', { allowEmpty: false });
    } else if (resolvedConfig.connection != null) {
      resolvedConfig.connection.token = '';
    }

    return resolvedConfig;
  }
  return null;
}

export function createFigshareStatusReader(
  readState: (oid: string) => Promise<FigshareSyncModel | null | undefined>,
  provider: () => { processingError(record: Record<string, unknown>): string | undefined }
) {
  return async (oid: string, record: Record<string, unknown>) =>
    summarizeFigshareStatus(oid, record, await readState(oid), () => provider().processingError(record));
}

export function summarizeFigshareStatus(
  oid: string,
  record: Record<string, unknown>,
  state: FigshareSyncModel | null | undefined,
  diagnostic?: string | (() => string | undefined)
): IntegrationStatusSummary | null {
  const intent = record.figshareSyncIntent as FigshareSourceIntent | undefined;
  const queued =
    intent?.pending && intent.readiness === 'ready' && intent.generation > (state?.importedGeneration ?? 0);
  if (!state && !queued) return null;
  const processingError = typeof diagnostic === 'function' ? diagnostic() : diagnostic;
  const unresolvedFailure =
    state?.error?.terminal &&
    (!state.error.kind || state.error.kind === 'sync') &&
    state.work.sync.requested > state.work.sync.processed;
  const status = processingError
    ? 'configuration_error'
    : queued
      ? 'queued'
      : unresolvedFailure
        ? state.error!.category === 'repair'
          ? 'repair_required'
          : 'failed'
        : state!.status;
  const failed = ['failed', 'repair_required', 'configuration_error'].includes(status);
  const waiting = ['waiting', 'queued', 'retrying'].includes(status);
  const waitReason = state?.publish?.outcome === 'rejected' &&
    (state.waitingReason === 'publication_confirmation' || state.waitingReason === 'review')
    ? 'publication_rejected' : state?.waitingReason;
  const failureMessage = state?.create && !state.binding?.articleId
    ? 'Figshare draft creation could not be confirmed. Contact your repository administrator before creating another draft.'
    : status === 'repair_required'
      ? 'Figshare synchronisation needs repair. Contact your repository administrator.'
      : 'Figshare synchronisation failed. Contact your repository administrator.';
  const outcomeState = processingError
    ? 'configuration_error'
    : queued
      ? 'queued'
      : status === 'waiting'
        ? (waitReason ?? 'pending')
        : status;
  return {
    integrationName: 'figshare',
    status: failed ? 'failed' : status === 'running' ? 'started' : waiting ? 'pending' : 'success',
    startedAt: state?.audit?.startedAt ?? intent?.requestedAt ?? '',
    traceId: state?.audit?.traceId ?? `figshare-live:${oid}`,
    message: processingError ?? (failed ? failureMessage : undefined),
    outcome: {
      state: outcomeState,
      severity: failed ? 'error' : status === 'running' ? 'in-progress' : waiting ? 'pending' : 'success',
      labelKey: `@figshare-live-${outcomeState}`,
    },
    keyResult: {
      articleId: state?.binding?.articleId,
      publication: state?.publication,
      embargoed: state?.embargoed,
      lastObservation: state?.observedAt,
      localBytesRetained: true,
      nextCheckAt: processingError ? undefined : state?.nextActionAt,
    },
  };
}
