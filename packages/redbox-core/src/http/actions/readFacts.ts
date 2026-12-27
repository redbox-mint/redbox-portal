import type { ReferenceRequest } from './reference';
import type { HttpRequestContext } from '../context';
import type { ReadCaller } from '../../record-graphql/read-record';

export interface ReadFacts extends ReferenceRequest {
  readonly path: string;
  readonly baseUrl: string;
  sessionValue(key: 'branding' | 'portal'): unknown;
  browserSession(actor: NonNullable<HttpRequestContext['actor']>): boolean;
  verifiedCaller(brand: ReadCaller['brand'], portal: string, user: ReadCaller['user'] & { roles: object[] }, requireHeader?: boolean): ReadCaller | undefined;
}
