import type { FastifyReply, FastifyRequest } from 'fastify';
import { reportingQuerySchema, reportingSchemaInput } from '../../../reporting/query.js';
import { ReportingError, type ReportingApi, type ReportingPrincipal } from '../../../reporting/types.js';
import { requestContext } from '../../context.js';
import { defineController } from '../../controllers.js';
import { sendApiData, sendApiErrors } from '../../fastify/responses.js';
import { resolvedRequestContract, validateRouteRequest } from '../../fastify/validation.js';

interface ReportingInput {
  reporting: ReportingApi;
  principal(brand: string, userId: string): Promise<ReportingPrincipal>;
}

const statuses = {
  INVALID_QUERY: 400,
  AUTHENTICATION_REQUIRED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  UNAVAILABLE: 503,
  LIMIT_EXCEEDED: 413,
};

export class ReportingController {
  constructor(private readonly input: ReportingInput) {}

  private async run(request: FastifyRequest, reply: FastifyReply, action: 'schema' | 'query') {
    try {
      const { brand, actor } = requestContext(request);
      if (!actor?.id || !brand.name) throw new ReportingError('AUTHENTICATION_REQUIRED');
      const valid = await validateRouteRequest(request, reply, resolvedRequestContract(request));
      if (!valid) return reply;
      const principal = await this.input.principal(brand.name, actor.id);
      if (principal.brand.id !== brand.id) throw new ReportingError('FORBIDDEN');
      if (action === 'schema') {
        const input = reportingSchemaInput.safeParse({ recordType: valid.params?.recordType });
        if (!input.success) throw new ReportingError('INVALID_QUERY');
        return sendApiData(
          request,
          reply,
          await this.input.reporting.getReportingSchema(principal, input.data, { channel: 'rest' })
        );
      }
      // Recheck the original body so request projection cannot silently drop extra fields.
      const input = reportingQuerySchema.safeParse(request.body);
      if (!input.success) throw new ReportingError('INVALID_QUERY');
      return sendApiData(
        request,
        reply,
        await this.input.reporting.execute(principal, input.data, { channel: 'rest' })
      );
    } catch (error) {
      const code = error instanceof ReportingError ? error.code : 'UNAVAILABLE';
      return sendApiErrors(request, reply, statuses[code], [
        { code, detail: 'Reporting request could not be completed.' },
      ]);
    }
  }

  schema(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'schema');
  }
  query(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'query');
  }
}

export const apiReportingController = defineController({
  name: 'webservice/ReportingController',
  actions: ['schema', 'query'],
  create: (input: ReportingInput) => new ReportingController(input),
});
