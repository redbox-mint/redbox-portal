import * as domain from './owned-execution';
export * from './owned-execution';

export function executeGraphqlNamedQuery(...args: Parameters<typeof domain.executeGraphqlNamedQuery>) {
  args[9] ??= {
    getReadSchema: (...params) => RecordGraphqlService.getReadSchema(...params),
    execute: (...params) => RecordGraphqlService.execute(...params),
  };
  return domain.executeGraphqlNamedQuery(...args);
}
