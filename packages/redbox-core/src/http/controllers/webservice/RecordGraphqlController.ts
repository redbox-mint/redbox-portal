import type { FastifyReply, FastifyRequest } from 'fastify';
import { validateApiRouteRequest } from '../../../api-routes/validation.js';
import { BrandingModel } from '../../../model/storage/BrandingModel.js';
import { graphqlFailure, type Services } from '../../../record-graphql/RecordGraphql.js';
import { userFromActor } from '../../actors.js';
import { requestContext } from '../../context.js';
import { defineController } from '../../controllers.js';
import { sendRecordGraphql } from '../../fastify/recordGraphqlResponse.js';
import { resolvedRequestContract } from '../../fastify/validation.js';

type RecordGraphqlInput = Pick<Services.RecordGraphql, 'execute'>;

export class RecordGraphqlController {
  constructor(private readonly service: RecordGraphqlInput) {}

  async execute(request: FastifyRequest, reply: FastifyReply) {
    const { actor, brand, portal } = requestContext(request);
    if (!actor?.username || !actor.roles.every(role => typeof role.id === 'string'))
      return sendRecordGraphql(reply, graphqlFailure(401, 'UNAUTHENTICATED', 'Authentication is required.'));
    const contract = resolvedRequestContract(request);
    // Generic REST extraction projects known keys before validation. Check the
    // original envelope as well, so extra keys cannot bypass the strict schema.
    const envelope = contract.request?.body?.content?.['application/json']?.schema;
    const valid = validateApiRouteRequest(
      {
        params: request.params as Record<string, unknown>,
        query: request.query as Record<string, unknown>,
        body: request.body,
        headers: request.headers,
      },
      contract
    );
    if (!valid.valid || (envelope && !envelope.safeParse(request.body).success))
      return sendRecordGraphql(reply, graphqlFailure(400, 'INVALID_REQUEST', 'A JSON GraphQL query is required.'));
    const user = userFromActor(actor);
    try {
      const result = await this.service.execute(
        { brand: Object.assign(new BrandingModel(), brand), portal, user: { ...user }, roles: user.roles },
        valid.body
      );
      return sendRecordGraphql(reply, result);
    } catch {
      return sendRecordGraphql(reply, graphqlFailure(503, 'UNAVAILABLE', 'Record GraphQL is unavailable.'));
    }
  }
}

export const apiRecordGraphqlController = defineController({
  name: 'webservice/RecordGraphqlController',
  actions: ['execute'],
  create: (input: RecordGraphqlInput) => new RecordGraphqlController(input),
});
