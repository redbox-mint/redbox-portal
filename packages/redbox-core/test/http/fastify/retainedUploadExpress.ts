import assert from 'node:assert/strict';
import sinon from 'sinon';
import * as branding from '../../../src/http/express/brandingUploads';
import * as datastream from '../../../src/http/express/datastreamWrites';
import * as tus from '../../../src/http/express/resumableUploads';
import { requireAdministrator } from '../../../src/http/express/actors';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { Services as Branding } from '../../../src/branding/Branding';
import type { Services as Logo } from '../../../src/branding/BrandingLogo';
import type { Services as Disks } from '../../../src/storage/StorageManager';
import { BRANDING_TYPEFACE_FACE_MAX_BYTES } from '../../../src/model/BrandingTypeface';
import { mapBrandingError } from '../../../src/branding/HttpErrors';
import { brandingFaceUploadRoute, brandingLogoRoute, brandingFaviconRoute } from '../../../src/api-routes/groups/branding';
import { validateApiRouteFiles } from '../../../src/api-routes/validation';
import type { PoliciesConfig } from '../../../src/config/policies.config';
import type { createHttpCsrf } from '../../../src/http/express/csrf';
import { bindHttpPolicies, resolveEffectivePolicies, requestContext } from '../../../src/http/express/policies';
import { httpAction } from '../../../src/http/express/middleware';
import { sendApiData, sendApiErrors } from '../../../src/http/express/responses';
import { StreamingMultipart, MultipartError } from '../../../src/http/express/multipart';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Request, Response, Router, RequestHandler } from 'express';
import { Server as TusServer } from '@tus/server';
import { TusStorageManagerDataStore } from '../../../src/storage/TusStorageManagerDataStore';
import type { RecordsService } from '../../../src/RecordsService';
import { BrandingModel } from '../../../src/model/storage/BrandingModel';
import type { AuthenticatedActor } from '../../../src/http/express/identity';
import type { DatastreamService } from '../../../src/DatastreamService';
import { RECORD_SCHEMA_WRITE_PRECONDITION_HEADER } from '../../../src/api-routes/schemas/common';
import Datastream from '../../../src/Datastream';
import type { ApiRouteDefinition } from '../../../src/api-routes/types';
import {
  validateApiRequest,
  validateApiRouteRequest,
  type ValidatedApiRouteRequest,
} from '../../../src/api-routes/validation';
import {
  parsePublicRecordConcurrencyRequest,
  recordRepresentationConcurrency,
  recordSaveResultHeaders,
} from '../../../src/RecordHttpConcurrency';
import {
  createRecordSaveContext,
  isRecordConflictStatus,
  readSaveRequestId,
  recordSaveDisplayErrors,
  recordSaveFailureStatus,
  recordSaveProblem,
} from '../../../src/RecordSaveResponse';
import { type MultipartResult } from '../../../src/http/express/multipart';
import { apiVersion, apiNoCacheHeaders } from '../../../src/http/apiResponses';
import { actionApiErrors, type ActionReply, type ActionRequest } from '../../../src/http/actions/actionReply';
import { addDataStreamsRoute } from '../../../src/api-routes/groups/records';

// SHA-256 of the F5 sources before relocating imports and combining modules.
const hashes = {
  brandingUploads: 'd126f96a69c9df3c105ae3fa353b742f8b7e4a79c3fce0bf9a555d36cea0fc6e',
  resumableUploads: 'e1881b0a5ec118fb0c297598651370c709d1c47a4d308264fe3fb5fb59653ac5',
  datastreamUpload: '9549c3cf4b09d1d461eedde22dcfc915ca1b8f981b60415b54261ccfba90ccf9',
  datastreamWrites: '02ad25e7e6ba0ee26ffc92a7aa7f307e29f3f731964a0618234f091af866d3fb',
};
export async function retainedUploadExpress() {
  return {
    hashes,
    install() {
      const sandbox = sinon.createSandbox();
      try {
        const stubs = [
          sandbox.stub(branding, 'mountBrandingUploadRoutes').callsFake(mountBrandingUploadRoutes),
          sandbox.stub(datastream, 'mountDatastreamWriteRoutes').callsFake(mountDatastreamWriteRoutes),
          sandbox.stub(tus, 'mountResumableUploadRoutes').callsFake(mountResumableUploadRoutes),
          sandbox.stub(tus, 'ResumableUploads').callsFake(input =>
            // F5 portal construction supplies neither optional chunk override.
            new ResumableUploads({ ...input, maxChunkSize: undefined, maxChunkBytes: undefined }) as unknown as tus.ResumableUploads
          ),
        ];
        return () => {
          try {
            for (const stub of stubs) assert.equal(stub.callCount, 1, 'One retained production acquisition/mount');
          } finally {
            sandbox.restore();
          }
        };
      } catch (error) {
        sandbox.restore();
        throw error;
      }
    },
    async close() {},
  };
}

// F5 express/brandingUploads
const api = [brandingFaceUploadRoute, brandingLogoRoute, brandingFaviconRoute];
const brandingUploadRoutes = [
  ...api,
  ...api.map(r => ({
    ...r,
    path: r.path.replace('/api/branding/', '/app/branding/'),
    controller: 'BrandingAppController',
  })),
];
function mountBrandingUploadRoutes(
  router: Router,
  input: {
    readonly branding: Pick<Branding.Branding, 'uploadTypefaceFace'>;
    readonly logos: Pick<Logo.BrandingLogo, 'putLogo' | 'putFavicon'>;
    readonly multipart: StreamingMultipart;
    readonly faceMaxBytes?: number;
    readonly staging: Pick<Disks.IDisk, 'getBytes'>;
    audit(actor: { id: string; username: string }, action: string, context: { brandId: string }): Promise<unknown>;
    readonly csrf: Pick<ReturnType<typeof createHttpCsrf>, 'apiProtect' | 'protect'>;
    readonly policies: Readonly<Record<string, RequestHandler>>;
    readonly policyConfiguration: PoliciesConfig;
    readonly log: ILogger;
  }
): void {
  const bindings = brandingUploadRoutes.map(route => ({
    route,
    policies: bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies),
  }));
  for (const { route, policies } of bindings)
    router[route.method](
      route.path,
      ...policies,
      route.path.includes('/api/') ? input.csrf.apiProtect : input.csrf.protect,
      httpAction(async (req, res) => {
        const { actor, brand, portal } = requestContext(req);
        if (!requireAdministrator(req, res, actor, brand.id)) return;
        try {
          await input.multipart
            .receive(req, async received => {
              const field = route.action === 'uploadFace' ? 'face' : route.action;
              if (received.files.length !== 1 || received.files[0]!.field !== field)
                throw new MultipartError(400, 'Exactly one ' + field + ' file is required');
              const file = received.files[0]!;
              if (field === 'face' && file.size > (input.faceMaxBytes ?? BRANDING_TYPEFACE_FACE_MAX_BYTES))
                throw new MultipartError(413, 'Typeface face size limit exceeded');
              const files = validateApiRouteFiles(
                route,
                {
                  [field]: [{ fd: file.key, filename: file.filename, type: file.mimeType, size: file.size }],
                },
                {
                  maxBytesOverrides:
                    field === 'face' ? { face: input.faceMaxBytes ?? BRANDING_TYPEFACE_FACE_MAX_BYTES } : undefined,
                }
              );
              if (!files.valid) throw new MultipartError(400, 'Invalid ' + field + ' upload');
              const revision = received.fields.expectedDraftRevision;
              if (
                field !== 'face' && revision !== undefined &&
                (!/^\d+$/.test(revision) || !Number.isSafeInteger(Number(revision)))
              ) {
                throw new MultipartError(400, 'Invalid draft revision');
              }
              const body = {
                ...received.fields,
                ...(received.fields.expectedDraftRevision === undefined
                  ? {}
                  : { expectedDraftRevision: Number(received.fields.expectedDraftRevision) }),
              };
              const validated = validateApiRouteRequest(
                { params: req.params, query: req.query, headers: req.headers, body },
                route
              );
              if (!validated.valid) throw new MultipartError(400, 'Invalid upload fields');
              const bytes = Buffer.from(await input.staging.getBytes(file.key));
              let data: unknown;
              if (route.action === 'uploadFace')
                data = await input.branding.uploadTypefaceFace({
                  branding: brand.name ?? '',
                  slot: String(validated.params.slot),
                  bytes,
                  originalFilename: file.filename,
                  expectedDraftRevision: Reflect.get(body, 'expectedDraftRevision'),
                  actor,
                });
              else {
                const options = {
                  branding: brand.name ?? '',
                  portal: portal ?? '',
                  fileBuffer: bytes,
                  expectedDraftRevision: (validated.body as { expectedDraftRevision?: number }).expectedDraftRevision,
                  contentType: file.mimeType,
                };
                const result =
                  route.action === 'logo' ? await input.logos.putLogo(options) : await input.logos.putFavicon(options);
                data = route.path.includes('/api/') ? { hash: result.hash } : result.state;
              }
              await input.audit(actor, 'branding-upload-' + field, { brandId: brand.id });
              return data;
            })
            .then(data => sendApiData(req, res, data));
        } catch (error) {
          input.log.error('Branding upload failed');
          const mapped = mapBrandingError(error);
          sendApiErrors(req, res, error instanceof MultipartError ? error.status : mapped.status, [
            {
              ...(error instanceof MultipartError ? {} : { title: mapped.code, code: mapped.code }),
              detail:
                error instanceof MultipartError
                  ? error.message
                  : mapped.status < 500
                    ? (mapped.detail ?? mapped.code)
                    : 'Branding upload failed. Review current state before retrying.',
            },
          ]);
        }
      })
    );
}

// F5 express/resumableUploads

const resumableUploadRoutes = ['', '/:attachId'].flatMap(suffix =>
  [false, true].map(companion => ({
    method: 'all' as const,
    path: `/:branding/:portal/${companion ? 'companion/' : ''}record/:oid/attach${suffix}`,
    controller: 'RecordController',
    action: 'doAttachment',
  }))
);
interface UploadContext {
  actor: AuthenticatedActor;
  brandId: string;
  oid: string;
  prefix: string;
}
interface ResumableUploadsInput {
  disk: Disks.IDisk;
  records: Pick<RecordsService, 'getMeta' | 'hasEditAccess'>;
  maxSize: number;
  maxChunkSize?: number;
  maxChunkBytes?: number;
  stagingFilesystem?: { root: string; reserveBytes: number };
  origins: readonly string[];
  rootContext?: string;
  log: ILogger;
  authorizePending(context: ReturnType<typeof requestContext>): Promise<boolean>;
  audit(
    actor: AuthenticatedActor,
    action: string,
    context: { brandId: string; oid: string; uploadId: string }
  ): Promise<unknown>;
}
/** One tus server and datastore per application. Resume state and ownership live on the selected disk. */
export class ResumableUploads {
  private readonly context = new AsyncLocalStorage<UploadContext>();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly datastore: TusStorageManagerDataStore;
  private readonly tus: TusServer;
  private closing = false;
  constructor(private readonly input: ResumableUploadsInput) {
    this.datastore = new TusStorageManagerDataStore({
      disk: input.disk,
      logger: input.log,
      maxSize: input.maxSize,
      maxChunkSize: input.maxChunkSize,
      maxChunkBytes: input.maxChunkBytes ?? 32 * 1024 * 1024,
    });
    const current = () => {
      const value = this.context.getStore();
      if (!value) throw new Error('Missing upload context');
      return value;
    };
    this.tus = new TusServer({
      path: '/attach',
      datastore: this.datastore,
      maxSize: input.maxSize,
      allowedOrigins: [...input.origins],
      respectForwardedHeaders: false,
      disableTerminationForFinishedUploads: true,
      generateUrl: (_req, { id }) => `${current().prefix}/attach/${id}`,
      onUploadCreate: async (_req, upload) => {
        const ctx = current();
        return {
          metadata: { ...upload.metadata, redboxActor: ctx.actor.id, redboxBrand: ctx.brandId, redboxRecord: ctx.oid },
        };
      },
      onIncomingRequest: async (req, id) => {
        if (req.method === 'POST' || !id) return;
        const ctx = current(),
          upload = await this.datastore.getUpload(id);
        if (
          upload.metadata?.redboxActor !== ctx.actor.id ||
          upload.metadata?.redboxBrand !== ctx.brandId ||
          upload.metadata?.redboxRecord !== ctx.oid
        )
          throw { status_code: 403, body: 'Access Denied' };
      },
      onUploadFinish: async (_req, upload) => {
        const ctx = current();
        await input.audit(ctx.actor, 'attachment-upload-completed', {
          brandId: ctx.brandId,
          oid: ctx.oid,
          uploadId: upload.id,
        });
        return {};
      },
      onResponseError: (_req, error) => {
        const code = error && typeof error === 'object' && 'status_code' in error ? error.status_code : 500;
        return {
          status_code: code,
          body:
            code === 403
              ? 'Access Denied'
              : code < 500
                ? 'Invalid upload request'
                : 'Upload operation failed; inspect resume state before retrying.',
        };
      },
    });
  }
  protected async checkDiskSpace(root: string): Promise<{ free: number }> {
    const { checkDiskSpace } = await import('check-disk-space');
    return checkDiskSpace(root);
  }
  handle(req: Request, res: Response): Promise<void> {
    if (this.closing) {
      res.status(503).end();
      return Promise.resolve();
    }
    const work = this.handleAccepted(req, res);
    this.pending.add(work);
    void work.then(
      () => this.pending.delete(work),
      () => this.pending.delete(work)
    );
    return work;
  }
  private async handleAccepted(req: Request, res: Response): Promise<void> {
    const facts = requestContext(req),
      { actor, brand } = facts;
    if (!actor) {
      sendApiErrors(req, res, 401, [{ detail: 'Authentication required' }]);
      return;
    }
    if (!actor.roles.some(role => role.brandId === brand.id)) {
      sendApiErrors(req, res, 403, [{ detail: 'Access Denied' }]);
      return;
    }
    const oid = String(req.params.oid),
      id = req.params.attachId;
    if (id !== undefined && !/^[a-f0-9]{32}$/.test(String(id))) {
      sendApiErrors(req, res, 400, [{ detail: 'Invalid upload identifier' }]);
      return;
    }
    if (oid === 'pending-oid') {
      if (!(await this.input.authorizePending(facts))) {
        sendApiErrors(req, res, 403, [{ detail: 'Access Denied' }]);
        return;
      }
    } else {
      const record = await this.input.records.getMeta(oid);
      if (!record || record.metaMetadata?.brandId !== brand.id) {
        sendApiErrors(req, res, 404, [{ detail: 'Record not found' }]);
        return;
      }
      const roles = actor.roles.map(role => ({ ...role, branding: { id: role.brandId } }));
      if (
        !this.input.records.hasEditAccess(Object.assign(new BrandingModel(), brand), { ...actor, roles }, roles, record)
      ) {
        sendApiErrors(req, res, 403, [{ detail: 'Access Denied' }]);
        return;
      }
    }
    const length = req.headers['upload-length'];
    if (this.input.stagingFilesystem && length !== undefined && typeof length === 'string' && /^\d+$/.test(length)) {
      const { root, reserveBytes } = this.input.stagingFilesystem;
      const { free } = await this.checkDiskSpace(root);
      if (free <= Number(length) + reserveBytes) {
        sendApiErrors(req, res, 500, [{ detail: 'not-enough-disk-space' }]);
        return;
      }
    }
    const prefix =
      (this.input.rootContext ? '/' + this.input.rootContext.replace(/^\/+|\/+$/g, '') : '') +
      req.path.replace(/\/attach(?:\/[^/]+)?\/?$/, '');
    // An asynchronous ownership or space check may outlive the connection.
    if (req.aborted || res.destroyed) return;
    const original = req.url;
    req.url = '/attach' + (id ? '/' + encodeURIComponent(String(id)) : '');
    try {
      await this.context.run({ actor, brandId: brand.id, oid, prefix }, async () => {
        await this.tus.handle(req, res);
        if (['POST', 'PATCH', 'DELETE'].includes(req.method) && res.statusCode < 400)
          await this.input.audit(actor, 'attachment-upload-' + req.method.toLowerCase(), {
            brandId: brand.id,
            oid,
            uploadId: String(id ?? 'created'),
          });
      });
    } finally {
      req.url = original;
    }
  }
  quiesce(): void {
    this.closing = true;
  }
  async drain(): Promise<void> {
    while (this.pending.size) await Promise.allSettled(this.pending);
  }
  async close(): Promise<void> {
    this.quiesce();
    await this.drain();
  }
}
function mountResumableUploadRoutes(
  router: Router,
  input: {
    uploads: Pick<ResumableUploads, 'handle'>;
    csrf: Pick<ReturnType<typeof createHttpCsrf>, 'apiProtect'>;
    policies: Readonly<Record<string, RequestHandler>>;
    policyConfiguration: PoliciesConfig;
  }
): void {
  const bindings = resumableUploadRoutes.map(route => ({
    route,
    policies: bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies),
  }));
  for (const { route, policies } of bindings)
    router.all(
      route.path,
      ...policies,
      input.csrf.apiProtect,
      httpAction(async (req, res) => {
        await input.uploads.handle(req, res);
      })
    );
}

// F5 actions/datastreamUpload
interface DatastreamUploadInput {
  readonly records: Pick<
    RecordsService,
    'getMeta' | 'getDeletedRecordMeta' | 'hasViewAccess' | 'hasEditAccess' | 'updateMeta'
  >;
  readonly datastream: Pick<DatastreamService, 'addDatastreams'>;
  readonly log: Pick<ILogger, 'error'>;
}
/** Shared guards and domain operations. Native transport owns when these run. */
function datastreamUploadActorPrelude(req: ActionRequest, res: ActionReply) {
  const { actor, brand: snapshot, portal } = req.context();
  if (!actor) {
    actionApiErrors(req, res, 401, [{ detail: 'Authentication required' }]);
    return;
  }
  if (!actor.roles.some(r => r.brandId === snapshot.id)) {
    actionApiErrors(req, res, 403, [{ detail: 'Access Denied' }]);
    return;
  }
  return { actor, snapshot, portal };
}
function datastreamUploadPreludeContract(route: Pick<ApiRouteDefinition, 'request'>) {
  const request = route.request;
  return {
    request: request && {
      params: request.params,
      query: request.query,
      headers: request.headers,
      queryExtractor: request.queryExtractor,
      legacyParamFallbacks: request.legacyParamFallbacks,
    },
  };
}
async function prepareDatastreamUpload(
  input: DatastreamUploadInput,
  req: ActionRequest,
  res: ActionReply,
  identity: NonNullable<ReturnType<typeof datastreamUploadActorPrelude>>,
  validated: ValidatedApiRouteRequest
) {
  const { actor, snapshot, portal } = identity;
  const oid = String(validated.params.oid),
    brand = Object.assign(new BrandingModel(), snapshot);
  const user = {
    ...actor,
    roles: actor.roles.map(r => ({ id: r.id, name: r.name, branding: { id: r.brandId } })),
  };
  const parsed = parsePublicRecordConcurrencyRequest(req.headers, oid);
  if (!parsed.valid) {
    actionApiErrors(req, res, 400, [{ detail: parsed.code }]);
    return;
  }
  const schemaIfMatch = req.headers[RECORD_SCHEMA_WRITE_PRECONDITION_HEADER.toLowerCase()];
  if (schemaIfMatch !== undefined && typeof schemaIfMatch !== 'string')
    throw new MultipartError(400, 'Invalid schema precondition');
  const context = createRecordSaveContext({
    recordSchemaIfMatch: schemaIfMatch,
    requestId: readSaveRequestId(req.headers),
    routeFamily: 'api',
    operation: 'update',
    portal,
    concurrency: parsed.context,
  });
  const permittedRecord = async () => {
    const record = await input.records.getMeta(oid);
    if (!record || record.metaMetadata?.brandId !== snapshot.id) throw new MultipartError(404, 'Record not found');
    if (!input.records.hasEditAccess(brand, user, user.roles, record)) throw new MultipartError(403, 'Access Denied');
    return record;
  };
  await permittedRecord();
  return { ...identity, validated, oid, brand, user, context, permittedRecord };
}
type PreparedDatastreamUpload = NonNullable<Awaited<ReturnType<typeof prepareDatastreamUpload>>>;

/** Complete multipart fields and metadata only; callers own staging and cleanup. */
function validateDatastreamUploadBody(
  req: ActionRequest,
  route: Pick<ApiRouteDefinition, 'request'>,
  received: MultipartResult
): void {
  // receive joins all staging writes before this callback. Extract once
  // from the complete multipart fields and metadata, then validate only
  // body/files once. Rejections remain inside receive's staging cleanup.
  const filesByField: Record<string, unknown[]> = Object.create(null);
  for (const f of received.files)
    (filesByField[f.field] ??= []).push({
      fd: f.key,
      filename: f.filename,
      type: f.mimeType,
      size: f.size,
    });
  const complete = { ...req, body: received.fields, files: filesByField };
  const body = route.request?.extractor ? route.request.extractor(complete) : received.fields;
  const validation = validateApiRequest(
    { ...complete, body },
    route.request && {
      body: route.request.body,
      files: route.request.files,
      legacyParamFallbacks: route.request.legacyParamFallbacks,
    },
    { files: filesByField }
  );
  if (
    validation.issues.some(
      issue => issue.path === 'body' || issue.path.startsWith('body.') || issue.path.startsWith('body[')
    )
  )
    throw new MultipartError(400, 'Invalid multipart fields');
  if (route.request?.files && received.files.some(f => !Object.hasOwn(route.request!.files!, f.field)))
    throw new MultipartError(400, 'Unexpected file field');
  if (!validation.valid) throw new MultipartError(400, 'Invalid datastream files');
}
async function writeDatastreamUpload(
  input: DatastreamUploadInput,
  prepared: PreparedDatastreamUpload,
  received: MultipartResult
) {
  const { actor, oid, brand, user, context, permittedRecord } = prepared;
  const record = await permittedRecord();
  const saved = await input.records.updateMeta(
    brand,
    oid,
    record,
    user,
    false,
    false,
    {},
    { metadata: {}, mode: 'merge' },
    context
  );
  if (!saved.wasPersisted()) return { failure: saved };
  const files = received.files.map(
    f =>
      new Datastream({
        fileId: f.key,
        name: f.filename,
        mimeType: f.mimeType,
        size: f.size,
        uploadedBy: actor.username,
      })
  );
  try {
    const result = await input.datastream.addDatastreams(oid, files);
    if (!result.isSuccessful()) throw new Error('Datastream finalization failed');
    Object.assign(result, { fileIds: files });
    return { saved, result };
  } catch {
    input.log.error('Datastream finalization failed');
    saved.addProblem({
      kind: 'processing',
      phase: 'attachments',
      issues: [{ code: 'datastream-finalization-failed', message: '@datastream-finalization-failed' }],
    });
    return { saved, finalizationFailed: true };
  }
}
type UploadResponse = Awaited<ReturnType<typeof writeDatastreamUpload>>;
async function respondDatastreamUpload(
  input: DatastreamUploadInput,
  req: ActionRequest,
  res: ActionReply,
  prepared: PreparedDatastreamUpload,
  response: UploadResponse
): Promise<void> {
  const { oid, snapshot, brand, user } = prepared;
  if (response.failure) {
    const failure = response.failure;
    // A certified non-write can expose only a freshly authorized snapshot,
    // never the candidate carried back by a losing save.
    if (
      failure.outcome === 'not-saved' &&
      failure.problems.some(problem => problem.kind === 'conflict' || problem.kind === 'authorization')
    ) {
      failure.setProjectedMetadata(null);
      const active = await input.records.getMeta(oid);
      let latest = active?.metaMetadata?.brandId === snapshot.id ? active : null;
      if (!latest)
        try {
          const deleted = await input.records.getDeletedRecordMeta(oid, brand);
          if (deleted?.metaMetadata?.brandId === snapshot.id) latest = deleted;
        } catch {
          /* Missing/deleted objects remain private on a failed recovery read. */
        }
      if (!latest || !input.records.hasViewAccess(brand, user, user.roles, latest)) {
        actionApiErrors(req, res, 403, [{ code: 'not-authorised', detail: 'Not authorised.' }]);
        return;
      }
      if (!input.records.hasEditAccess(brand, user, user.roles, latest))
        failure.problems = [
          recordSaveProblem(
            'authorization',
            'response',
            '@record-save-record-validation-edit-unauthorized',
            'record-validation-edit-unauthorized'
          ),
        ];
      failure.setProjectedMetadata(latest.metadata);
      failure.setConcurrencyMetadata({
        ...failure.concurrency,
        ...recordRepresentationConcurrency(latest).metadata,
      });
    }
    const detail = 'Error sending datastreams upstream.';
    const status = recordSaveFailureStatus(failure);
    res.set(apiNoCacheHeaders).set(recordSaveResultHeaders(failure));
    if (apiVersion(req) === '2.0')
      res.status(status).json({ errors: recordSaveDisplayErrors(failure, detail), meta: { ...failure } });
    else {
      const schemaMalformed = failure.problems.some(
        problem =>
          problem.kind === 'validation' && problem.issues.some(issue => issue.code === 'record-schema.invalid-request')
      );
      res.status(status === 412 || isRecordConflictStatus(status) ? status : schemaMalformed ? 400 : 500).json({
        message: detail,
      });
    }
    return;
  }
  if (response.finalizationFailed) {
    const detail = 'Attachment finalization failed. Review current attachments before retrying.';
    res.set(recordSaveResultHeaders(response.saved));
    if (apiVersion(req) === '2.0')
      res
        .set(apiNoCacheHeaders)
        .status(500)
        .json({ errors: [{ detail }], meta: { ...response.saved } });
    else actionApiErrors(req, res, 500, [{ detail }]);
    return;
  }
  res
    .set({ ...apiNoCacheHeaders, ...recordSaveResultHeaders(response.saved) })
    .json(
      apiVersion(req) === '2.0'
        ? { data: { message: response.result }, meta: { ...response.saved } }
        : { message: response.result }
    );
}
function rejectDatastreamUpload(
  input: Pick<DatastreamUploadInput, 'log'>,
  req: ActionRequest,
  res: ActionReply,
  error: unknown
): void {
  input.log.error('Datastream upload failed');
  if (!res.headersSent)
    actionApiErrors(req, res, error instanceof MultipartError ? error.status : 500, [
      {
        detail:
          error instanceof MultipartError
            ? error.message
            : 'Datastream upload failed. Review record and attachments before retrying.',
      },
    ]);
}
/** No route validation or parsing lives in the replaceable native action. */
async function executePreparedDatastreamUpload(
  input: DatastreamUploadInput,
  req: ActionRequest,
  res: ActionReply,
  prepared: PreparedDatastreamUpload,
  receive: <T>(consume: (result: MultipartResult) => Promise<T>) => Promise<T>
): Promise<void> {
  try {
    const response = await receive(received => writeDatastreamUpload(input, prepared, received));
    await respondDatastreamUpload(input, req, res, prepared, response);
  } catch (error) {
    rejectDatastreamUpload(input, req, res, error);
  }
}
/** Express keeps its original transport ordering around the same shared logic. */
async function executeDatastreamUpload(
  input: DatastreamUploadInput,
  req: ActionRequest,
  res: ActionReply,
  route: Pick<ApiRouteDefinition, 'request'>,
  receive: <T>(consume: (result: MultipartResult) => Promise<T>) => Promise<T>
): Promise<void> {
  try {
    const identity = datastreamUploadActorPrelude(req, res);
    if (!identity) return;
    const validated = validateApiRouteRequest(req, datastreamUploadPreludeContract(route));
    if (!validated.valid) {
      actionApiErrors(
        req,
        res,
        400,
        validated.issues.map(i => ({ title: i.path, detail: i.message }))
      );
      return;
    }
    const prepared = await prepareDatastreamUpload(input, req, res, identity, validated);
    if (!prepared) return;
    await executePreparedDatastreamUpload(input, req, res, prepared, consume =>
      receive(async received => {
        validateDatastreamUploadBody(req, route, received);
        return consume(received);
      })
    );
  } catch (error) {
    rejectDatastreamUpload(input, req, res, error);
  }
}

// F5 express/datastreamWrites
interface DatastreamWritesHttpInput extends DatastreamUploadInput {
  readonly multipart: StreamingMultipart;
  readonly csrf: Pick<ReturnType<typeof createHttpCsrf>, 'apiProtect'>;
  readonly policies: Readonly<Record<string, RequestHandler>>;
  readonly policyConfiguration: PoliciesConfig;
}
function mountDatastreamWriteRoutes(router: Router, input: DatastreamWritesHttpInput): void {
  const route = addDataStreamsRoute;
  router.post(
    route.path,
    ...bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies),
    input.csrf.apiProtect,
    httpAction(async (req, res) =>
      executeDatastreamUpload(
        input,
        { params: req.params, query: req.query, headers: req.headers, context: () => requestContext(req) },
        res,
        route,
        consume => input.multipart.receive(req, consume)
      )
    )
  );
}
