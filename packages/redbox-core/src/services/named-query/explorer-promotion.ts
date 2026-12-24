import type { ReadCaller } from '../../record-graphql/read-record';
import { prepareExplorerNamedQuery as prepare } from './owned-promotion';

export function prepareExplorerNamedQuery(input: unknown, caller: ReadCaller) {
  return prepare(input, caller, { execute: (actor, body) => RecordGraphqlService.execute(actor, body) });
}
