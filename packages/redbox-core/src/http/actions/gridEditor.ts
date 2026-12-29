import type { FastifyRequest, FastifyReply } from 'fastify';
import { requestContext } from '../context';
import { userFromActor } from '../actors';
import { editorFields, editorJson, editorFailure, editorDenied } from '../fastify/editors';
import type { ZodType } from 'zod';
import type { PathRules } from '../../authorization/PathRules';
import { BrandingModel } from '../../model/storage/BrandingModel';
import type { SavedGrids } from '../../queries/SavedGrids';
import { SavedGridError, savedGridId } from '../../queries/savedGrid';
import { createBody, updateBody, deleteBody, savedGridSchemaQuery, stageRecordType } from '../../queries/savedGridInputs';
import { publishedExplorations } from '../../services/named-query/owned-explorer';
import { requestPathname } from '../fastify/router';
import { nativeApiVersion } from '../fastify/responses';

export interface GridInput {
  grids: SavedGrids;
  listForBrand: Parameters<typeof publishedExplorations>[2];
  rootContext: string;
  translate(code: string): string;
  pathRules: Pick<PathRules, 'getRulesFromPath' | 'canRead' | 'canWrite'>;
}

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new SavedGridError(400, 'invalid-definition');
  return result.data;
}

export async function gridAction(input: GridInput,
  action: 'list' | 'create' | 'schema' | 'stages' | 'read' | 'update' | 'remove',
  req: FastifyRequest, reply: FastifyReply) {
  try {
    const query = editorFields(req.query);
    const params = editorFields(req.params);
    const path = (requestPathname(req.raw.url ?? '/') ?? '/').slice(input.rootContext.length) || '/';
    const { brand: snapshot, portal, actor } = requestContext(req);
    const brand = Object.assign(new BrandingModel(), snapshot);
    const rules = input.pathRules.getRulesFromPath(path, brand);
    const roles = actor?.roles.filter(role => role.brandId === brand.id);
    if (!actor || !roles || !rules?.length || !(['GET', 'HEAD'].includes(req.method)
      ? input.pathRules.canRead(rules, roles, brand.name)
      : input.pathRules.canWrite(rules, roles, brand.name)))
      return editorDenied(req, reply, 'grid');
    const scope = { brandId: brand.id, portal };
    const user = userFromActor(actor);
    const caller = { brand, portal, user: { ...user }, roles: user.roles };
    const publish = async (grid: Awaited<ReturnType<SavedGrids['read']>>) =>
      (await publishedExplorations(scope, [grid], input.listForBrand))[0];
    const grids = input.grids;
    let data: unknown;
    switch (action) {
      case 'list': {
        const after = query.after === undefined ? undefined : parse(savedGridId, query.after);
        const page = await grids.list(scope, after);
        data = { ...page, grids: await publishedExplorations(scope, page.grids, input.listForBrand) };
        break;
      }
      case 'schema': {
        const { recordType, workflowStage } = parse(savedGridSchemaQuery, query);
        if (workflowStage && !recordType) throw new SavedGridError(400, 'invalid-definition');
        data = await grids.schema(caller, recordType
          ? { recordType, ...(workflowStage ? { workflowStages: [workflowStage] } : {}) } : undefined);
        break;
      }
      case 'stages':
        data = await grids.stages(caller, parse(stageRecordType, params.recordType));
        break;
      case 'read':
        data = await publish(await grids.read(scope, parse(savedGridId, params.gridId)));
        break;
      case 'create':
        data = await publish(await grids.create(scope, parse(createBody, req.body).definition, caller));
        break;
      case 'update': {
        const body = parse(updateBody, req.body);
        data = await publish(await grids.update(scope, parse(savedGridId, params.gridId), body.revision, body.definition, caller));
        break;
      }
      case 'remove':
        data = await grids.remove(scope, parse(savedGridId, params.gridId), parse(deleteBody, req.body).revision);
        break;
    }
    return editorJson(req, reply, nativeApiVersion(req) === '2.0' ? { data, meta: {} } : data);
  } catch (error) {
    return editorFailure(req, reply, 'grid', error, input.translate);
  }
}
