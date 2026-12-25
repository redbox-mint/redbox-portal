import * as domain from './owned-validation';
export * from './owned-validation';

export function inspectGraphqlNamedQuery(...args: Parameters<typeof domain.inspectGraphqlNamedQuery>) {
  args[3] ??= { getReadSchema: (...params) => RecordGraphqlService.getReadSchema(...params) };
  return domain.inspectGraphqlNamedQuery(...args);
}
