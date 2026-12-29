import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { retainedMounts } from './retainedMounts';
import * as reads from '../../../src/http/express/datastreamReads';

export const datastreamBaseline = 'a24fe7a99';
// Byte-for-byte F5 adapter. Keep this oracle independent of the F6 shared action.
const source = `import { validateApiRouteRequest } from '../../api-routes/validation';
import { sendApiValidationErrors } from './responses';
import type { Router, RequestHandler, Request, Response } from 'express';
import { pipeline } from 'node:stream/promises';
import { ERRORS as TUS_ERRORS } from '@tus/server';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { RecordsService } from '../../RecordsService';
import type { DatastreamService } from '../../DatastreamService';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { listDatastreamsRoute, getDataStreamRoute } from '../../api-routes/groups/records';
import type { PoliciesConfig } from '../../config/policies.config';
import { bindHttpPolicies, resolveEffectivePolicies, requestContext } from './policies';
import { httpAction } from './middleware';
import { sendApiData, sendApiErrors } from './responses';
export const datastreamReadRoutes = [
  listDatastreamsRoute,
  getDataStreamRoute,
  ...['record', 'companion/record'].map(prefix => ({
    method: 'get' as const,
    path: '/:branding/:portal/' + prefix + '/:oid/attach/:attachId',
    controller: 'RecordController',
    action: 'doAttachment',
    headBehavior: 'fallthrough' as const,
  })),
  {
    method: 'get' as const,
    path: '/:branding/:portal/record/:oid/attachments',
    controller: 'RecordController',
    action: 'getAttachments',
  },
  {
    method: 'get' as const,
    path: '/:branding/:portal/record/:oid/datastream*',
    controller: 'RecordController',
    action: 'getDataStream',
  },
];
export function mountDatastreamReadRoutes(
  router: Router,
  input: {
    readonly records: Pick<RecordsService, 'getMeta' | 'getAttachments' | 'hasViewAccess'>;
    readonly datastream: Pick<DatastreamService, 'getDatastream'>;
    readonly policies: Readonly<Record<string, RequestHandler>>;
    readonly policyConfiguration: PoliciesConfig;
    readonly log: ILogger;
    notFound?(req: Request, res: Response): Promise<void>;
  }
): void {
  const bindings = datastreamReadRoutes.map(route => ({
    route,
    policies: bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies),
  }));
  for (const { route, policies } of bindings)
    router.get(
      route.path.endsWith('datastream*') ? route.path.replace('datastream*', 'datastream{*tail}') : route.path,
      ...policies,
      httpAction(async (req, res, next) => {
        if ('headBehavior' in route && route.headBehavior === 'fallthrough' && req.method === 'HEAD') {
          next();
          return;
        }
        let pendingReadstream: NodeJS.ReadableStream | undefined;
        const releasePendingStream = () => {
          const stream = pendingReadstream;
          pendingReadstream = undefined;
          if (!stream) return;
          if ('destroy' in stream && typeof stream.destroy === 'function') stream.destroy();
          else stream.resume();
        };
        try {
          const { actor, brand } = requestContext(req);
          const validated = 'request' in route ? validateApiRouteRequest(req, route) : undefined;
          if (validated && !validated.valid) {
            sendApiValidationErrors(req, res, validated.issues);
            return;
          }
          const params = validated?.params ?? req.params;
          const query = validated?.query ?? req.query;
          const oid = params.oid;
          if (typeof oid !== 'string' || !oid.trim()) {
            sendApiErrors(req, res, 400, [{ detail: 'Record oid is required.' }]);
            return;
          }
          if (!actor) {
            sendApiErrors(req, res, 401, [{ detail: 'Authentication required' }]);
            return;
          }
          const record = await input.records.getMeta(oid);
          if (!record || record.metaMetadata?.brandId !== brand.id) {
            sendApiErrors(req, res, 404, [
              { detail: 'Record not found', ...(route === getDataStreamRoute ? { code: 'error-404-heading' } : {}) },
            ]);
            return;
          }
          const roles = actor.roles.map(r => ({ id: r.id, name: r.name, branding: { id: r.brandId } })),
            user = { ...actor, roles };
          if (!input.records.hasViewAccess(Object.assign(new BrandingModel(), brand), user, roles, record)) {
            sendApiErrors(req, res, 403, [
              { detail: 'Access Denied', ...(route === getDataStreamRoute ? { code: 'edit-error-no-permissions' } : {}) },
            ]);
            return;
          }
          const genericDatastream = route.controller === 'RecordController' && route.action === 'getDataStream';
          // Authorize the record before validating or disclosing its stored membership.
          const id = params.datastreamId ?? params.attachId ?? query.datastreamId;
          if (!['getAttachments', 'listDatastreams'].includes(route.action)) {
            if (typeof id !== 'string' || !id.trim() || (query.fileName != null && typeof query.fileName !== 'string')) {
              sendApiErrors(req, res, 400, [{ detail: 'Invalid datastream identifier or filename' }]);
              return;
            }
          }
          const attachments = await input.records.getAttachments(oid, undefined, { username: actor.username });
          if (route.action === 'getAttachments') {
            sendApiData(req, res, attachments);
            return;
          }
          if (route.action === 'listDatastreams') {
            sendApiData(req, res, {
              summary: { numFound: attachments.length, page: 1, start: 0 },
              records: attachments,
            });
            return;
          }
          if (typeof id !== 'string' || !id) {
            sendApiErrors(req, res, 400, [{ detail: 'Invalid datastream identifier' }]);
            return;
          }
          const missing = async () => {
            if (route.controller === 'RecordController' && req.get('X-Source') !== 'jsclient' && input.notFound)
              await input.notFound(req, res);
            else sendApiErrors(req, res, 404, [{ detail: 'Attachment not found' }]);
          };
          const found = attachments.find(a => a.fileId === id);
          if (!found) {
            await missing();
            return;
          }
          let response: Awaited<ReturnType<DatastreamService['getDatastream']>>;
          try {
            response = await input.datastream.getDatastream(oid, id, {
              username: actor.username,
              actorId: actor.id,
              brandId: brand.id,
            });
          } catch (error) {
            if (
              error === TUS_ERRORS.FILE_NOT_FOUND ||
              (error instanceof Error &&
                (error.message === 'attachment-not-found' || Reflect.get(error, 'code') === 'ENOENT'))
            ) {
              await missing();
              return;
            }
            throw error;
          }
          pendingReadstream = response.readstream;
          if (res.destroyed) { releasePendingStream(); return; }
          const fileName =
            typeof query.fileName === 'string' && query.fileName
              ? query.fileName
              : String(genericDatastream ? id : (found?.name ?? id));
          res
            .set(
              'Content-Type',
              route.action === 'doAttachment'
                ? String(found?.mimeType ?? 'application/octet-stream')
                : 'application/octet-stream'
            )
            .attachment(fileName);
          if (found?.size !== undefined && Number.isSafeInteger(Number(found.size)) && Number(found.size) >= 0)
            res.set('Content-Length', String(found.size));
          if (response.readstream) {
            if (res.destroyed) {
              if ('destroy' in response.readstream && typeof response.readstream.destroy === 'function')
                response.readstream.destroy();
              else response.readstream.resume();
              return;
            }
            const completion = pipeline(response.readstream, res);
            pendingReadstream = undefined;
            await completion;
          } else res.end(response.body ?? '');
        } catch (_error) {
          releasePendingStream();
          input.log.error('Datastream read failed');
          if (!res.headersSent && !res.destroyed)
            sendApiErrors(req, res, 500, [{ detail: 'Failed to load attachments' }]);
        }
      })
    );
}
`;

/** Install the actual immutable preceding adapter during production preparation. */
export async function retainedDatastreamExpress() {
  const directory = await mkdtemp(path.join(tmpdir(), 'fm033-retained-'));
  try {
    const root = path.resolve(__dirname, '../../../../..');
    const relative = 'packages/redbox-core/src/http/express/datastreamReads.ts';
    const hash = createHash('sha256').update(source).digest('hex');
    assert.equal(hash, '0bb7cd9f0bdb536c3700af32d2bd428bf6219a659c722f3ba75b455e0176745b');
    const loader = createRequire(path.join(root, relative));
    const relocated = source.replace(
      /(['"])(\.\.?\/[^'"]+)\1/g,
      (_match, quote, specifier: string) => quote + path.resolve(root, path.dirname(relative), specifier) + quote
    );
    const compiled = ts
      .transpileModule(relocated, {
        compilerOptions: { target: ts.ScriptTarget.ES2024, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
      })
      .outputText.replace(
        /require\((['"])([^'"]+)\1\)/g,
        (_match, quote, specifier: string) => 'require(' + quote + loader.resolve(specifier) + quote + ')'
      );
    const file = path.join(directory, 'datastreamReads.cjs');
    await writeFile(file, compiled);
    const retained: typeof reads = require(file);
    return {
      hash,
      install: () => retainedMounts(sandbox => [
        sandbox.stub(reads, 'mountDatastreamReadRoutes').callsFake(retained.mountDatastreamReadRoutes),
      ]),
      close: () => rm(directory, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
