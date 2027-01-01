import type { FastifyReply, FastifyRequest } from 'fastify';
import { apiRoute } from '../route-factory.js';
import {
  apiErrorResponseSchema,
  listApiResponseSchema,
  objectField,
  recordTypeSchema,
  responseField,
  stringField,
} from '../schemas/common.js';
import { defineRoutePlugin } from '../../http/fastify/routePlugins.js';
import { referenceRead } from '../../http/fastify/referenceReads.js';
import { getRecordType, listRecordTypes, type RecordTypeReadInput } from '../../http/actions/recordTypeReads.js';

const badRequestResponse = responseField(apiErrorResponseSchema, 'Bad request');
const internalServerErrorResponse = responseField(apiErrorResponseSchema, 'Internal server error');

export const getRecordTypeRoute = apiRoute(
  'get',
  '/:branding/:portal/api/recordtypes/get',
  'webservice/RecordTypeController',
  'getRecordType',
  { query: objectField({ name: stringField() }, ['name']) },
  {
    tags: ['RecordTypes'],
    summary: 'Get record type',
    responses: {
      200: responseField(recordTypeSchema, 'Record type'),
      400: badRequestResponse,
      500: internalServerErrorResponse,
    },
  }
);

export const listRecordTypesRoute = apiRoute(
  'get',
  '/:branding/:portal/api/recordtypes',
  'webservice/RecordTypeController',
  'listRecordTypes',
  {},
  {
    tags: ['RecordTypes'],
    summary: 'List record types',
    responses: {
      200: responseField(listApiResponseSchema(recordTypeSchema), 'List record types'),
      400: badRequestResponse,
      500: internalServerErrorResponse,
    },
  }
);

export const recordTypeApiRoutes = [getRecordTypeRoute, listRecordTypesRoute];

export function handleGetRecordType(input: RecordTypeReadInput, request: FastifyRequest, reply: FastifyReply) {
  return referenceRead(request, reply, (facts, valid) => getRecordType(input, facts, valid));
}

export function handleListRecordTypes(input: RecordTypeReadInput, request: FastifyRequest, reply: FastifyReply) {
  return referenceRead(request, reply, facts => listRecordTypes(input, facts));
}

/** The same Zod declarations validate the request and describe the public API. */
export const recordTypeRoutePlugin = defineRoutePlugin<RecordTypeReadInput>({
  preHandler: ({ nocache, brandingandportal, iswebserviceauthenticated, brandactor, checkauth }) => [
    nocache,
    brandingandportal,
    iswebserviceauthenticated,
    brandactor,
    checkauth,
  ],
  routes: [
    {
      api: getRecordTypeRoute,
      handler: input => (request, reply) => handleGetRecordType(input, request, reply),
    },
    {
      api: listRecordTypesRoute,
      handler: input => (request, reply) => handleListRecordTypes(input, request, reply),
    },
  ],
});
