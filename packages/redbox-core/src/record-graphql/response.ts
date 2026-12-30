import type { ContractJsonObject } from '../record-contract/index.js';

export interface RecordGraphqlResponse {
  readonly status: number;
  readonly data: ContractJsonObject;
}

export function graphqlFailure(status: number, code: string, message: string): RecordGraphqlResponse {
  return { status, data: { errors: [{ message, extensions: { code } }] } };
}
