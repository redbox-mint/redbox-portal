import { z } from 'zod';
import { BrandingModel } from '../../model/storage/BrandingModel.js';
import { publishedExplorations } from '../../services/named-query/explorer-links.js';
import {
  SavedGridError,
  savedGridId,
  savedGridRevision,
  type Services,
  type SavedGridCaller,
} from '../../services/SavedGridService.js';
import { administratorRefusal, userFromActor } from '../actors.js';
import { referenceData, referenceErrors, type ReferenceRequest, type ReferenceResult } from './reference.js';

const createBody = z.strictObject({ definition: z.unknown() });
const updateBody = createBody.extend({ revision: savedGridRevision });
const deleteBody = z.strictObject({ revision: savedGridRevision });
const schemaQuery = z
  .strictObject({
    recordType: z.string().min(1).max(200).optional(),
    workflowStage: z.string().min(1).max(200).optional(),
  })
  .refine(query => !query.workflowStage || !!query.recordType);
const session = z.object({ passport: z.object({ user: z.string().min(1) }) });
const noStore = { 'Cache-Control': 'no-store' };

/** Always derive the tenant from the resolved route. A bearer identity alone cannot edit explorer queries. */
export function savedGridContext(request: ReferenceRequest) {
  const { brand, actor, portal } = request.context;
  const browser = session.safeParse(request.session);
  if (
    !portal ||
    !actor ||
    administratorRefusal(actor, brand.id) ||
    request.headers?.authorization !== undefined ||
    !browser.success ||
    browser.data.passport.user !== actor.id
  )
    throw new SavedGridError(403, 'auth-required');
  const user = userFromActor(actor);
  const caller: SavedGridCaller = {
    brand: Object.assign(new BrandingModel(), brand),
    portal,
    user: { ...user },
    roles: user.roles,
  };
  return { scope: { brandId: brand.id, portal }, caller };
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new SavedGridError(400, 'invalid-definition');
  return result.data;
}

export type SavedGridAction = 'list' | 'read' | 'create' | 'update' | 'remove' | 'schema' | 'stages';
export async function savedGridAction(
  service: Pick<Services.SavedGrids, SavedGridAction | 'publications'>,
  action: SavedGridAction,
  request: ReferenceRequest
): Promise<ReferenceResult> {
  const { scope, caller } = savedGridContext(request);
  const id = () => parse(savedGridId, request.params.gridId);
  const data = (value: unknown) => referenceData(request, value, noStore);
  const published = async (grid: Awaited<ReturnType<typeof service.read>>) =>
    data((await publishedExplorations(service, scope, [grid]))[0]);
  switch (action) {
    case 'list': {
      const page = await service.list(scope, parse(savedGridId.optional(), request.query.after));
      return data({ ...page, grids: await publishedExplorations(service, scope, page.grids) });
    }
    case 'stages':
      return data(await service.stages(caller, parse(z.string().min(1).max(120), request.params.recordType)));
    case 'schema': {
      const { recordType, workflowStage } = parse(schemaQuery, request.query);
      return data(
        await service.schema(
          caller,
          recordType
            ? {
                recordType,
                ...(workflowStage ? { workflowStages: [workflowStage] } : {}),
              }
            : undefined
        )
      );
    }
    case 'read':
      return published(await service.read(scope, id()));
    case 'create':
      return published(await service.create(scope, parse(createBody, request.body).definition, caller));
    case 'update': {
      const body = parse(updateBody, request.body);
      return published(await service.update(scope, id(), body.revision, body.definition, caller));
    }
    case 'remove':
      return data(await service.remove(scope, id(), parse(deleteBody, request.body).revision));
  }
}

export function savedGridFailure(request: ReferenceRequest, error: unknown): ReferenceResult {
  const { status, code } = error instanceof SavedGridError ? error : new SavedGridError(500, 'persistence-failed');
  const errors = [{ status: String(status), code, title: code }];
  const result = referenceErrors(request, status, errors);
  return { ...result, headers: { ...result.headers, ...noStore } };
}
