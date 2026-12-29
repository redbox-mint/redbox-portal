import { trimSlashes } from '../../utilities/trimSlashes';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ActionRequest, ActionReply } from './actionReply';
import { actionApiErrors } from './actionReply';
import type { HttpRequestContext } from '../context';
import { Server as TusServer } from '@tus/server';
import type { Services as Disks } from '../../storage/StorageManager';
import { TusStorageManagerDataStore } from '../../storage/TusStorageManagerDataStore';
import type { RecordsService } from '../../RecordsService';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import { BrandingModel } from '../../model/storage/BrandingModel';
import type { AuthenticatedActor } from '../context';

/** srvx can return before finish, or await an end callback that Node drops
 * after disconnect. Observe publication before TUS starts so a fast finish,
 * premature close or error is remembered while provider work is still owned. */
function observePublication(response: ServerResponse) {
  const terminal = Promise.withResolvers<boolean>();
  const finished = () => terminal.resolve(true);
  const failed = () => terminal.resolve(false);
  response.once('finish', finished);
  response.once('close', failed);
  response.once('error', failed);
  if (response.errored) failed();
  else if (response.writableFinished) finished();
  else if (response.closed || response.destroyed) failed();

  const end = response.end;
  const ownEnd = Object.getOwnPropertyDescriptor(response, 'end');
  response.end = function (this: ServerResponse, ...args: unknown[]) {
    const callback = args[0];
    if (args.length === 1 && typeof callback === 'function') {
      // Only bridge srvx's bodyless end(callback). Cancellation unblocks the
      // callback without turning a partial 204 into a successful publication.
      let completed = false;
      const complete = (...values: unknown[]) => {
        if (completed) return;
        completed = true;
        Reflect.apply(callback, response, values);
      };
      args[0] = complete;
      Reflect.apply(end, this, args);
      if ((response.destroyed || response.closed || response.errored) && !response.writableFinished) failed();
      void terminal.promise.then(success => {
        if (!success) complete();
      });
    } else {
      Reflect.apply(end, this, args);
    }
    return this;
  };
  return {
    published: terminal.promise,
    restore() {
      response.removeListener('finish', finished);
      response.removeListener('close', failed);
      response.removeListener('error', failed);
      if (ownEnd) Object.defineProperty(response, 'end', ownEnd);
      else Reflect.deleteProperty(response, 'end');
    },
  };
}

interface UploadContext {
  actor: AuthenticatedActor;
  brandId: string;
  oid: string;
  prefix: string;
}
export interface ResumableUploadsInput {
  disk: Disks.IDisk;
  records: Pick<RecordsService, 'getMeta' | 'hasEditAccess'>;
  maxSize: number;
  maxChunkSize?: number;
  maxChunkBytes?: number;
  stagingFilesystem?: { root: string; reserveBytes: number };
  origins: readonly string[];
  rootContext?: string;
  log: ILogger;
  authorizePending(context: HttpRequestContext): Promise<boolean>;
  audit(
    actor: AuthenticatedActor,
    action: string,
    context: { brandId: string; oid: string; uploadId: string }
  ): Promise<unknown>;
}
export interface ResumableUploadRequest extends ActionRequest {
  readonly method: string;
  /** Parsed origin-form pathname, relative to rootContext. Never URL authority. */
  readonly path: string;
}
export type ResumablePublisher = (
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>
) => Promise<void>;
/** One tus server and datastore per application. Resume state and ownership live on the selected disk. */
export abstract class ResumableUploadOwner {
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
  protected handleUpload(
    req: ResumableUploadRequest,
    res: ActionReply,
    publish: ResumablePublisher,
    unavailable: () => void
  ): Promise<void> {
    if (this.closing) {
      unavailable();
      return Promise.resolve();
    }
    const work = this.handleAccepted(req, res, publish);
    this.pending.add(work);
    void work.then(
      () => this.pending.delete(work),
      () => this.pending.delete(work)
    );
    return work;
  }
  private async handleAccepted(
    req: ResumableUploadRequest,
    res: ActionReply,
    publish: ResumablePublisher
  ): Promise<void> {
    const facts = req.context(),
      { actor, brand } = facts;
    if (!actor) {
      actionApiErrors(req, res, 401, [{ detail: 'Authentication required' }]);
      return;
    }
    if (!actor.roles.some(role => role.brandId === brand.id)) {
      actionApiErrors(req, res, 403, [{ detail: 'Access Denied' }]);
      return;
    }
    const oid = String(req.params?.oid),
      id = req.params?.attachId;
    if (id !== undefined && !/^[a-f0-9]{32}$/.test(String(id))) {
      actionApiErrors(req, res, 400, [{ detail: 'Invalid upload identifier' }]);
      return;
    }
    if (oid === 'pending-oid') {
      if (!(await this.input.authorizePending(facts))) {
        actionApiErrors(req, res, 403, [{ detail: 'Access Denied' }]);
        return;
      }
    } else {
      const record = await this.input.records.getMeta(oid);
      if (!record || record.metaMetadata?.brandId !== brand.id) {
        actionApiErrors(req, res, 404, [{ detail: 'Record not found' }]);
        return;
      }
      const roles = actor.roles.map(role => ({ ...role, branding: { id: role.brandId } }));
      if (
        !this.input.records.hasEditAccess(Object.assign(new BrandingModel(), brand), { ...actor, roles }, roles, record)
      ) {
        actionApiErrors(req, res, 403, [{ detail: 'Access Denied' }]);
        return;
      }
    }
    const length = req.headers['upload-length'];
    if (this.input.stagingFilesystem && length !== undefined && typeof length === 'string' && /^\d+$/.test(length)) {
      const { root, reserveBytes } = this.input.stagingFilesystem;
      const { free } = await this.checkDiskSpace(root);
      if (free <= Number(length) + reserveBytes) {
        actionApiErrors(req, res, 500, [{ detail: 'not-enough-disk-space' }]);
        return;
      }
    }
    const prefix =
      (this.input.rootContext ? '/' + trimSlashes(this.input.rootContext, 'both') : '') +
      req.path.replace(/\/attach(?:\/[^/]+)?\/?$/, '');
    await publish(async (incoming, outgoing) => {
      // Ownership, space and session checks can outlive the connection.
      if (incoming.aborted || outgoing.destroyed) return;
      const original = incoming.url;
      incoming.url = '/attach' + (id ? '/' + encodeURIComponent(String(id)) : '');
      try {
        await this.context.run({ actor, brandId: brand.id, oid, prefix }, async () => {
          const publication = observePublication(outgoing);
          try {
            await this.tus.handle(incoming, outgoing);
            if (!['POST', 'PATCH', 'DELETE'].includes(req.method) || incoming.aborted) return;
            if (!(await publication.published) || incoming.aborted || outgoing.statusCode >= 400) return;
          } finally {
            publication.restore();
          }
          await this.input.audit(actor, 'attachment-upload-' + req.method.toLowerCase(), {
            brandId: brand.id,
            oid,
            uploadId: String(id ?? 'created'),
          });
        });
      } finally {
        incoming.url = original;
      }
    });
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

export class ResumableUploads extends ResumableUploadOwner {
  handle(req: ResumableUploadRequest, res: ActionReply, publish: ResumablePublisher): Promise<void> {
    return this.handleUpload(req, res, publish, () => res.status(503).json(undefined));
  }
}
