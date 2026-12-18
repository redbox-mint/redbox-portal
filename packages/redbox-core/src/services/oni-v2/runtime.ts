import type { OniPublishInput, OniPublishResult, ResolvedOniPublishingConfigData, OniRunContext, OniOcflRepository } from './types';
import * as owned from '../../integrations/oni/runtime';
export { OniConfigTag, OniRunContextTag, OniRepositoryTag, makeOniLoggerLayer } from '../../integrations/oni/runtime';

export function makeRuntimeLayer(
  config: ResolvedOniPublishingConfigData,
  runContext: OniRunContext,
  repository: OniOcflRepository
) {
  return owned.makeRuntimeLayer(sails.log, config, runContext, repository);
}

export async function runPublishDatasetProgram(
  input: OniPublishInput,
  config: ResolvedOniPublishingConfigData,
  runContext: OniRunContext,
  repository: OniOcflRepository,
  options: owned.OniRuntimeOptions = {
    auditService: { start: () => null, complete: () => undefined, fail: () => undefined },
  }
): Promise<OniPublishResult> {
  return owned.runPublishDatasetProgram(sails.log, input, config, runContext, repository, {
    ...options,
    source: oid => RecordsService.getMeta(oid),
  });
}
