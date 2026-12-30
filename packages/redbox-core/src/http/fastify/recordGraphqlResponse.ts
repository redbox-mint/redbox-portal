import type { FastifyReply } from 'fastify';
import type { RecordGraphqlResponse } from '../../record-graphql/response.js';

export function sendRecordGraphql(reply: FastifyReply, result: RecordGraphqlResponse) {
  return reply
    .headers({ 'Cache-Control': 'private, no-store', Vary: 'Authorization, Cookie, Accept' })
    .type('application/graphql-response+json')
    .code(result.status)
    .send(result.data);
}
