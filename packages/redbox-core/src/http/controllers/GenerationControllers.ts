import { z } from 'zod';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { defineController } from '../controllers.js';
import { requestContext } from '../context.js';
import { userFromActor, administratorRefusal } from '../actors.js';
import { safeApiVersion } from '../apiResponses.js';
import { receiveMultipart } from '../fastify/rawMultipart.js';
import { MultipartError, type StreamingMultipart } from '../integrations/multipart.js';
import { GenerationError, asGenerationError, type GenerationActorContext } from '../../model/generation/index.js';
import type { BrandingModel, UserModel } from '../../model/index.js';
import type { createGeneration } from '../../generation/create.js';
import { parseAdminInput, publishModelSchema } from '../../generation/model-admin-validation.js';
import { generationRoutes } from '../generationRoutes.js';

type Generation = ReturnType<typeof createGeneration>;
export interface GenerationHttpInput {
  generation(): Pick<Generation, 'runs' | 'models' | 'profileAdmin' | 'provenance'>;
  brand(id: string): BrandingModel;
  upload?(): { multipart: StreamingMultipart; read(key: string): Promise<Uint8Array> };
}

type Caller = {
  actor: GenerationActorContext;
  user: UserModel;
  brand: BrandingModel;
  params: Record<string, string>;
  body: unknown;
};
function caller(input: GenerationHttpInput, request: FastifyRequest, admin: boolean): Caller {
  const { brand: routeBrand, actor, portal } = requestContext(request);
  const brand = input.brand(routeBrand.id);
  if (
    !actor?.id ||
    !brand ||
    request.headers.authorization !== undefined ||
    request.session?.get('passport')?.user !== actor.id ||
    !actor.roles.some(role => role.brandId === brand.id) ||
    (admin &&
      (administratorRefusal(actor, brand.id) ||
        !brand.roles.some(
          role =>
            role.name === 'Admin' &&
            actor.roles.some(held => held.brandId === brand.id && held.id === role.id && held.name === 'Admin')
        )))
  ) {
    throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'An authenticated brand session is required');
  }
  const user = userFromActor(actor);
  return {
    user,
    brand,
    body: request.body,
    params: request.params as Record<string, string>,
    actor: {
      brandId: brand.id,
      branding: brand.name,
      portal,
      userId: user.id,
      username: user.username,
      roles: user.roles.map(role => role.name),
    },
  };
}

const text = z.string().trim().min(1);
const launchSchema = z.object({ bindingKey: text, sourceOid: text.optional() });
const executeSchema = z.object({
  answers: z.array(z.object({ id: text, value: z.unknown() })),
  targetForm: z.object({ mode: z.literal('create'), recordType: text, formName: text.optional() }),
  targetDraft: z.record(z.string(), z.unknown()),
  sourceOid: text.nullable().optional(),
  documentIds: z.array(text).optional(),
  documentsReviewed: z.boolean().optional(),
  documentNotes: z.string().optional(),
});
const commitSchema = z.object({
  targetOid: text,
  candidateDigest: text,
  appliedFieldIds: z.array(z.string()),
  reviewedFieldIds: z.array(z.string()),
});
async function authorizeUpload(
  input: GenerationHttpInput,
  runs: Generation['runs'],
  actor: GenerationActorContext,
  id: string
) {
  await runs.getForActor(actor, id);
  const upload = input.upload?.();
  if (!upload) throw new GenerationError('GENERATION_NOT_CONFIGURED', 'Document upload is disabled');
  return upload;
}

export const generationController = defineController({
  name: 'GenerationController',
  actions: generationRoutes.map(route => route.action),
  create(input: GenerationHttpInput) {
    function run(
      operation: (
        services: ReturnType<GenerationHttpInput['generation']>,
        context: Caller,
        request: FastifyRequest
      ) => Promise<unknown>,
      status = 200
    ) {
      return async (request: FastifyRequest, reply: FastifyReply) => {
        reply.header('Cache-Control', 'no-store');
        const v2 = safeApiVersion(request) === '2.0';
        try {
          const context = caller(input, request, false);
          const data = await operation(input.generation(), context, request);
          return reply.code(status).send(v2 ? { data, meta: {} } : data);
        } catch (error) {
          const safe = asGenerationError(error);
          return reply
            .code(safe.status)
            .send(
              v2
                ? { errors: [{ code: safe.code, detail: safe.toSafeJSON().messageKey }], meta: {} }
                : { error: safe.toSafeJSON() }
            );
        }
      };
    }
    return {
      launch: run(
        ({ runs }, { actor, user, brand, body }) =>
          runs.launch({ actor, user, brand, ...parseAdminInput(launchSchema, body) }),
        201
      ),
      getRun: run(({ runs }, { actor, params }) => runs.getForActor(actor, params.id)),
      execute: run(
        ({ runs }, { actor, user, brand, body, params }) =>
          runs.execute({ actor, user, brand, runId: params.id, ...parseAdminInput(executeSchema, body) }),
        202
      ),
      cancel: run(({ runs }, { actor, params }) => runs.requestCancel(actor, params.id)),
      commit: run(({ runs }, { actor, user, brand, body, params }) => {
        const parsed = commitSchema.safeParse(body);
        if (!parsed.success) throw new GenerationError('GENERATION_COMMIT_INVALID', 'Invalid field receipt');
        return runs.commit(actor, user, brand, params.id, parsed.data);
      }),
      getProvenance: run(({ provenance }, { actor, user, brand, params }) =>
        provenance.getForRecord(actor, user, brand, params.oid)
      ),
      reviewProvenance: run(({ provenance }, { actor, user, brand, params }) =>
        provenance.review(actor, user, brand, params.id)
      ),
      removeDocument: run(({ runs }, { actor, params }) => runs.removeDocument(actor, params.id, params.documentId)),
      addDocument: run(async ({ runs }, { actor, params }, request) => {
        // The run owner must be authorized before the raw request is consumed.
        const upload = await authorizeUpload(input, runs, actor, params.id);
        try {
          return await receiveMultipart(request, upload.multipart, async ({ files }) => {
            if (files.length !== 1 || files[0].field !== 'document')
              throw new GenerationError('GENERATION_DOCUMENT_INVALID', 'Expected one document');
            const bytes = Buffer.from(await upload.read(files[0].key));
            try {
              return await runs.addDocument(actor, params.id, files[0].filename, bytes);
            } finally {
              bytes.fill(0);
            }
          });
        } catch (error) {
          if (error instanceof MultipartError && error.status !== 503)
            throw new GenerationError(
              error.status === 413 ? 'GENERATION_DOCUMENT_LIMIT' : 'GENERATION_DOCUMENT_INVALID',
              'Invalid upload'
            );
          throw error;
        }
      }, 201),
    };
  },
});

type AdminAction<T> = (
  service: T,
  brand: string,
  actor: string,
  params: Record<string, string>,
  body: unknown
) => Promise<unknown>;
function adminAction<T>(input: GenerationHttpInput, kind: 'models' | 'profiles', service: () => T) {
  return (operate: AdminAction<T>) => async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('Cache-Control', 'no-store');
    try {
      const { actor, params, body } = caller(input, request, true);
      return reply.send(await operate(service(), actor.brandId, actor.userId, params, body));
    } catch (error) {
      const safe = asGenerationError(error);
      const prefix = kind === 'models' ? 'ai-models-provider-error-' : 'ai-profiles-error-';
      return reply.code(safe.status).send({
        error: {
          code: safe.code,
          messageKey: prefix + safe.code.toLowerCase().replaceAll('_', '-'),
          retryable: safe.retryable,
        },
      });
    }
  };
}
export const generationModelAdminController = defineController({
  name: 'GenerationModelAdminController',
  actions: [
    'overview',
    'createConnection',
    'updateConnection',
    'testConnection',
    'createModel',
    'newVersion',
    'updateDraft',
    'publish',
    'retire',
    'tryPrompt',
    'deleteConnection',
    'discardDraft',
    'deleteModel',
  ],
  create(input: GenerationHttpInput) {
    const run = adminAction(input, 'models', () => input.generation().models);
    return {
      overview: run((s, b) => s.adminOverview(b)),
      createConnection: run((s, b, a, p, body) => s.saveAdminConnection(b, body, a)),
      updateConnection: run((s, b, a, p, body) => s.saveAdminConnection(b, body, a, p.connectionId)),
      testConnection: run((s, b, a, p, body) => s.testConnectionDraft(b, a, body)),
      createModel: run((s, b, a, p, body) => s.createModel(b, body, a)),
      newVersion: run((s, b, a, p) => s.newDeploymentVersion(b, p.deploymentId, a)),
      updateDraft: run((s, b, a, p, body) => s.updateDeploymentDraft(b, p.deploymentId, body)),
      publish: run((s, b, a, p, body) =>
        s.publishDeployment(b, p.deploymentId, a, parseAdminInput(publishModelSchema, body).expectedContentHash)
      ),
      retire: run((s, b, a, p) => s.retireDeployment(b, p.deploymentId)),
      tryPrompt: run((s, b, a, p, body) => s.tryPrompt(b, a, body)),
      deleteConnection: run((s, b, a, p) => s.deleteConnection(b, p.connectionId)),
      discardDraft: run((s, b, a, p) => s.discardDeployment(b, p.deploymentId)),
      deleteModel: run((s, b, a, p) => s.deleteModel(b, p.key)),
    };
  },
});
export const generationProfileAdminController = defineController({
  name: 'GenerationProfileAdminController',
  actions: [
    'overview',
    'create',
    'save',
    'publish',
    'newVersion',
    'duplicate',
    'discard',
    'remove',
    'retire',
    'runTests',
  ],
  create(input: GenerationHttpInput) {
    const run = adminAction(input, 'profiles', () => input.generation().profileAdmin);
    return {
      overview: run((s, b) => s.overview(b)),
      create: run((s, b, a, p, body) => s.create(b, body, a)),
      save: run((s, b, a, p, body) => s.save(b, p.versionId, body, a)),
      publish: run((s, b, a, p, body) => s.publish(b, p.versionId, body, a)),
      newVersion: run((s, b, a, p) => s.newVersion(b, p.versionId, a)),
      duplicate: run((s, b, a, p, body) => s.duplicate(b, p.key, body, a)),
      discard: run((s, b, a, p) => s.discard(b, p.versionId)),
      remove: run((s, b, a, p) => s.remove(b, p.key)),
      retire: run((s, b, a, p) => s.retire(b, p.versionId, a)),
      runTests: run((s, b, a, p) => s.runTests(b, p.versionId, a)),
    };
  },
});
