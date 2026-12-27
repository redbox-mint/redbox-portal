import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import sinon from 'sinon';
import * as generation from '../../../src/application/portal/generationLaunch';
import { GenerationError } from '../../../src/model/generation/errors';
import { BackgroundExports, ExportServiceError } from '../../../src/exports/BackgroundExports';
import { Services as Parties, PartyImportError } from '../../../src/records/PartyImport';
import { RelatedHttpError } from '../../../src/related-records/http';
import { NamedQueryAssistanceError } from '../../../src/utilities/NamedQueryPreview';
import { queryAssistanceRoutes, mutationDeclarations } from '../../../src/http/mutationRoutes';
import type { Fixture } from './mutationDifferentialSupport';

type Route = (typeof mutationDeclarations)[number];
export const jobId = '11111111-1111-4111-8111-111111111111';
export const csv = 'name,email\r\nAlice Example,invalid\r\n';
export const partyRequest = { csv, mapping: { fullName: 0, email: 1 } };
export const documentText = 'FM026 document λ';
export const documentBody = '--fm026\r\nContent-Disposition: form-data; name="document"; filename="source.txt"\r\n' +
  'Content-Type: text/plain\r\n\r\n' + documentText + '\r\n--fm026--\r\n';
export const downloadText = 'title\r\nMutation λ\r\n';
export const failure = 'private-backend-password-token-marker';
export const faultCase = (scenario: string) =>
  ['domain-failure', 'typed-denial', 'typed-missing', 'serialization-failure'].includes(scenario);

export function family(route: Route) {
  if (route.controller === 'GenerationController') return 'generation';
  if (route.controller === 'ExportController') return 'export';
  if (route.controller === 'PartyImportController') return 'party';
  if (route.action === 'bulkDeletedRecords') return 'bulk';
  if (route.action === 'getResolved' || route.action === 'resolveRelatedMetadata') return 'related';
  if (queryAssistanceRoutes.some(row => row.controller === route.controller && row.action === route.action)) return 'assistance';
  return undefined;
}
export function browserOnly(route: Route) {
  const kind = family(route);
  return kind === 'generation' || kind === 'export' || kind === 'party' || kind === 'bulk' ||
    route.action === 'resolveRelatedMetadata';
}

export function successStatus(route: Route) {
  if (route.action === 'retiredOperation') return 410;
  if (['launch', 'addDocument'].includes(route.action)) return 201;
  if (['createJob', 'execute'].includes(route.action)) return 202;
  if (route.action === 'deleteJob') return 204;
  if (route.action === 'create') return route.controller.startsWith('webservice/') ? 201 : 200;
  return route.action.startsWith('create') ? 201 : 200;
}

// Test-only late-bound seams. Check that the requested method exists, preserve its
// receiver for real operations and remove inherited-method shadows after each wire.
export function intercept(target: object, method: string,
  run: (args: unknown[], original: () => unknown) => unknown) {
  const original: unknown = Reflect.get(target, method);
  assert.equal(typeof original, 'function', method + ' fault seam');
  if (typeof original !== 'function') throw new Error('Missing domain method ' + method);
  const own = Object.getOwnPropertyDescriptor(target, method);
  Object.defineProperty(target, method, {
    configurable: true, writable: true,
    value(this: object, ...args: unknown[]) { return run(args, () => Reflect.apply(original, this, args)); },
  });
  return { restore() {
    if (own) Object.defineProperty(target, method, own);
    else assert(Reflect.deleteProperty(target, method));
  } };
}

function faultValue(kind: ReturnType<typeof family>, scenario: string) {
  if (scenario === 'serialization-failure') return { toJSON() { throw new Error(failure); } };
  if (scenario === 'typed-denial' || scenario === 'typed-missing') {
    const status = scenario === 'typed-denial' ? 403 : 404;
    const code = status === 403 ? 'FORBIDDEN' : 'QUERY_NOT_FOUND';
    if (kind === 'generation') throw new GenerationError(status === 403
      ? 'GENERATION_SOURCE_FORBIDDEN' : 'GENERATION_ACTION_NOT_AVAILABLE', failure);
    if (kind === 'export') throw new ExportServiceError(status, 'export-refused', 'Typed export refusal');
    if (kind === 'party') throw new PartyImportError(status, 'import-refused');
    if (kind === 'related') throw new RelatedHttpError(status);
    if (kind === 'assistance') throw new NamedQueryAssistanceError(code, status);
  }
  throw new Error(failure);
}

function exportResult(method: string, args: unknown[]) {
  const row = {
    id: jobId, recordType: 'dataRecord', format: 'csv', filename: 'records.csv',
    modifiedBefore: null, modifiedAfter: null, createdAt: '2026-01-01T00:00:00Z', startedAt: null,
    completedAt: null, expiresAt: '2026-01-02T00:00:00Z', byteLength: null,
    downloadUrl: null, errorCode: null, errorMessage: null,
    status: method === 'cancelJob' ? 'cancelled' : 'queued',
  };
  if (method === 'createJob') return { ...row, filename: args[2] };
  if (method === 'listJobs') return [row];
  if (method === 'deleteJob') return undefined;
  if (method === 'openDownload') {
    const bytes = Buffer.from(downloadText);
    return { stream: Readable.from([bytes.subarray(0, 2), bytes.subarray(2)]), filename: row.filename, byteLength: bytes.length };
  }
  return row;
}

export function mutationDomains() {
  const sandbox = sinon.createSandbox();
  const factory = generation.portalGenerationLaunch;
  let generationCase: { action: string; scenario: string; calls: unknown[] } | undefined;
  // Both application compositions capture the factory before host initialization.
  sandbox.stub(generation, 'portalGenerationLaunch').callsFake((...args) => {
    const create = factory(...args);
    return (...input) => {
      const service = create(...input);
      const current = generationCase;
      if (current) intercept(service, current.action, async values => {
        const [context, signal, check] = input;
        check?.();
        signal.throwIfAborted();
        const [id, detail] = values;
        const call = { action: current.action, brand: context.brand.name, portal: context.portal,
          actor: context.actor?.username, id, detail: typeof detail === 'function' ? 'upload' : detail };
        current.calls.push(call);
        if (current.action === 'addDocument') {
          assert.equal(typeof detail, 'function');
          if (typeof detail !== 'function') throw new Error('Missing document reader');
          const upload = await detail(4096);
          current.calls.push({ filename: upload.filename, bytes: upload.bytes.toString('utf8') });
        }
        if (faultCase(current.scenario)) return faultValue('generation', current.scenario);
        if (current.action === 'getProvenance') return { oid: id, entries: [] };
        return { id: jobId, action: current.action, status: current.action === 'cancel' ? 'cancelled' : 'queued' };
      });
      return service;
    };
  });
  return {
    close: () => sandbox.restore(),
    start(f: Fixture, route: Route, scenario: string) {
      const kind = family(route);
      if (!kind) return;
      const calls: unknown[] = [];
      const action = route.action;
      if (kind === 'generation') {
        generationCase = { action, scenario, calls };
        return { calls, restore() { generationCase = undefined; } };
      }
      const method = kind === 'related' ? 'resolveRelatedMetadata' : kind === 'bulk' ? 'restoreRecord' :
        action === 'downloadJob' ? 'openDownload' : action;
      const refs = f.data.reference;
      const domain = kind === 'party' ? Parties.PartyImport.prototype :
        kind === 'export' ? BackgroundExports.prototype :
        kind === 'assistance' ? action === 'reviewUpdate' ? refs.queries.get() :
          action === 'describeQuery' ? refs.reports.get() : refs.editor.get() : f.data.records.get();
      const stub = intercept(domain, method, async (args, original) => {
        calls.push({ method, args: kind === 'export' ? args.slice(1) :
          kind === 'party' ? args.slice(0, 2) : kind === 'related' ? args[2] :
          kind === 'bulk' ? args[0] : action === 'reviewUpdate' ? args.slice(1, 3) : args.slice(3) });
        if (faultCase(scenario)) return faultValue(kind, scenario);
        if (kind === 'export') return exportResult(method, args);
        if (kind === 'assistance') return { action, fields: ['title'], diagnostics: [], records: [] };
        if (kind === 'related') return { owned: { status: 'empty', records: [], issues: [] } };
        return original();
      });
      return { calls, restore: stub.restore };
    },
  };
}
