import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { of } from 'rxjs';
import * as sinon from 'sinon';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { mountFormDeliveryRoutes, type FormDeliveryHttpInput } from '../../src/http/express/formDelivery';
import { generationParser, generationErrors, mountGenerationLaunch, formGeneration } from '../../src/http/express/generationLaunch';
import { createHttpPolicies } from '../../src/http/express/policies';
import { beginHttpRequest } from '../../src/middleware/requestLifetime';
import { GenerationError } from '../../src/model/generation';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';
import { httpErrorHandler } from '../../src/http/express/middleware';
async function fixture(enabled = true, limit = 80) {
  const policy = httpPolicyFixture();
  policy.getRulesFromPath.returns([{ role: 'role-1' }]);
  const session = { passport: { user: policy.actor.id }, authenticationVersion: 6, branding: 'default', portal: 'portal' };
  const csrf = createHttpCsrf({ origins: ['https://portal.example'] });
  const router = express.Router();
  router.use(generationParser(limit));
  router.use((req, res, next) => {
    beginHttpRequest(req, res, sinon.spy());
    Reflect.set(req, 'session', session);
    Reflect.set(req, 'isAuthenticated', () => true);
    Reflect.set(req, 'user', policy.actor);
    if (!req.get('skip-token')) req.headers['x-csrf-token'] = csrf.generateToken(req);
    next();
  });
  const service = {
    launch: sinon.stub().resolves({ runId: 'run', targetUrl: '/nested/default/portal/record/plan/edit' }),
    getRun: sinon.stub().resolves({ runId: 'run', status: 'draft' }),
    resolveTargetSession: sinon.stub().resolves({ runId: 'run', autoOpen: true }),
    resolveActions: sinon.stub().resolves([{ id: 'action' }]),
    resolveCreateLaunches: sinon.stub().resolves([{ bindingKey: 'create' }]),
  };
  const generation = sinon.stub().returns(service);
  const canWrite = sinon.stub().returns(true);
  const input = { generation, csrf, policies: createHttpPolicies(policy.input), policyConfiguration: portalHttpPolicies(),
    pathRules: { ...policy.input.pathRules, canWrite } };
  const form = { name: 'draft', configuration: { type: 'plan', componentDefinitions: [] } };
  const delivery = {
    forms: { getFormByStartingWorkflowStep: () => of(form), getForm: async () => form,
      buildClientFormConfig: async () => form.configuration, discoverValidationOperations: async () => [] },
    recordTypes: { get: () => of({ name: 'plan' }) }, workflowSteps: { getFirst: () => of({ name: 'draft', config: { form: 'draft' } }) },
    canView: async () => true, canEdit: async () => true,
    loadRecord: async () => ({ redboxOid: 'oid', metaMetadata: { brandId: policy.brand.id, type: 'plan', form: 'draft' }, metadata: {} }),
    prehydrate: { build: async () => ({ ready: true }) }, fingerprint: async () => 'fingerprint',
  };
  mountFormDeliveryRoutes(router, {
    ...input, generation: enabled ? (req, signal) => formGeneration(req, input, signal) : undefined,
    delivery: delivery as unknown as FormDeliveryHttpInput['delivery'], log: {} as FormDeliveryHttpInput['log'],
    contextVariables: { evaluateContextVariables: () => ({}) }, translateFormError: (_brand, _language, key) => key,
  });
  const lifecycle = mountAfterRecords(router, input);
  router.use(generationErrors, httpErrorHandler({ warn: sinon.spy() } as unknown as Parameters<typeof httpErrorHandler>[0]));
  const server = express().use('/nested', router).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const request = (path: string, body?: string, headers = {}, method = body === undefined ? 'GET' : 'POST') =>
    fetch('http://127.0.0.1:' + address.port + '/nested/default/portal/' + path, {
      method, body,
      headers: { 'content-type': 'application/json', 'x-redbox-api-version': '2.0', ...headers },
    });
  return { policy, generation, service, session, canWrite, request, lifecycle,
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

describe('browser generation launch, polling and form delivery', () => {
  const launch = 'generation/launch', poll = 'generation/runs/run', body = '{"bindingKey":"create","sourceOid":"oid"}';
  const form = 'record/form/plan?edit=true', explicit = form + '&generationRunId=run';
  let f: Awaited<ReturnType<typeof fixture>>;
  afterEach(async () => { await f.close(); });

  it('mounts both operations for a researcher with version negotiation and private responses', async () => {
    f = await fixture();
    const started = await f.request(launch, body);
    assert.equal(started.status, 201);
    assert.equal(started.headers.get('cache-control'), 'private, no-store');
    assert.equal((await started.json()).data.runId, 'run');
    sinon.assert.calledWithExactly(f.service.launch, 'create', 'oid');
    const current = await f.request(poll);
    assert.equal(current.status, 200);
    assert.equal((await current.json()).data.status, 'draft');
    assert.equal((await (await f.request(poll, undefined, { 'x-redbox-api-version': '1.0' })).json()).status, 'draft');
  });

  it('rejects cross-origin, absent CSRF, bearer, malformed, oversized, ambiguous and mismatched sessions', async () => {
    f = await fixture();
    for (const headers of [{ origin: 'https://other.example' }, { 'skip-token': 'yes' }, { authorization: 'Bearer synthetic' }])
      assert.equal((await f.request(launch, body, headers)).status, 403);
    for (const invalid of ['[]', '{', '{}', '{"bindingKey":"create","userId":"other"}', '{"bindingKey":["create"]}'])
      assert.equal((await f.request(launch, invalid)).status, 400);
    assert.equal((await f.request(launch, 'x'.repeat(100))).status, 413);
    assert.equal((await f.request(poll + '?brand=other')).status, 400);
    f.session.portal = 'other';
    assert.equal((await f.request(poll)).status, 403);
    sinon.assert.notCalled(f.generation);
  });

  it('uses translated safe keys without echoing internal details', async () => {
    f = await fixture();
    f.service.launch.rejects(new GenerationError('GENERATION_RATE_LIMITED', 'private information', true, 'private'));
    const response = await f.request(launch, body);
    assert.equal(response.status, 429);
    assert.deepEqual(await response.json(), { errors: [{ code: 'GENERATION_RATE_LIMITED', detail: 'generation-error-generation-rate-limited' }], meta: {} });
    f.service.getRun.rejects(new Error('private'));
    assert(!(await (await f.request(poll)).text()).includes('private'));
  });

  it('delivers sessions, sorted controls, fingerprints and prehydration without granting API callers generation rights', async () => {
    f = await fixture();
    const result = await (await f.request(explicit)).json();
    assert.equal(result.meta.formFingerprint, 'fingerprint');
    assert.equal(result.meta.generationSession.runId, 'run');
    assert.equal(result.meta.generationLaunches[0].bindingKey, 'create');
    assert.deepEqual(result.prehydrate, { ready: true });
    const stored = await (await f.request('record/form/plan/oid?edit=true')).json();
    assert.equal(stored.meta.runtimeActions[0].id, 'action');
    const ordinary = await f.request(form, undefined, { authorization: 'Bearer synthetic' });
    assert.equal((await ordinary.json()).meta.generationEnabled, false);
    assert.equal((await f.request(explicit + '&formName=other')).status, 403);
    assert.equal((await f.request('record/form/plan?generationRunId=run')).status, 403);
  });

  it('checks generation paths separately and isolates optional failures from explicit errors', async () => {
    f = await fixture();
    f.canWrite.returns(false);
    assert.equal((await f.request(launch, body)).status, 403);
    assert.equal((await (await f.request(form)).json()).meta.generationEnabled, false);
    f.canWrite.returns(true);
    f.service.resolveCreateLaunches.rejects(new Error('private'));
    assert.equal((await (await f.request(form)).json()).meta.generationEnabled, false);
    assert.equal((await (await f.request(explicit)).json()).meta.generationSession.runId, 'run');
    f.policy.getRulesFromPath.withArgs('/default/portal/generation/runs/run').returns(null);
    assert.equal((await f.request(explicit)).status, 403);
    assert.equal((await f.request(poll)).status, 403);
  });

  it('keeps ordinary forms independent when generation is disabled', async () => {
    f = await fixture(false);
    assert.equal((await (await f.request(form)).json()).meta.generationEnabled, false);
    sinon.assert.notCalled(f.generation);
  });
});

describe('per-request form session error handling', () => {
  const form = 'record/form/plan?edit=true&generationRunId=run';
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => { f = await fixture(); });
  afterEach(async () => { await f.close(); });

  for (const version of ['1.0', '2.0']) {
    const headers = { 'x-redbox-api-version': version };
    it('sanitizes unexpected lookup failures at the form boundary for ' + version, async () => {
      f.service.resolveTargetSession.rejects(new Error('private lookup details'));
      const response = await f.request(form, undefined, headers);
      assert.equal(response.status, 500);
      assert.deepEqual(await response.json(), version === '1.0'
        ? { message: 'Internal server error', details: '' }
        : { errors: [{ detail: 'Internal server error' }], meta: {} });
      sinon.assert.calledOnce(f.service.resolveTargetSession);
      sinon.assert.notCalled(f.service.resolveCreateLaunches);
    });

    for (const [code, status] of [
      ['GENERATION_ACTION_NOT_AVAILABLE', 404], ['GENERATION_TARGET_FORBIDDEN', 403],
      ['GENERATION_ARTIFACT_EXPIRED', 410], ['GENERATION_PROVIDER_UNAVAILABLE', 503],
    ] as const) {
      it('retains the typed form response for ' + code + ' on ' + version, async () => {
        const error = new GenerationError(code, 'private details', false, 'private correlation');
        f.service.resolveTargetSession.rejects(error);
        const response = await f.request(form, undefined, headers);
        assert.equal(response.status, status);
        assert.deepEqual(await response.json(), version === '1.0'
          ? { message: code, details: '' }
          : { errors: [{ code, detail: error.toSafeJSON().messageKey }], meta: {} });
        sinon.assert.notCalled(f.service.resolveCreateLaunches);
      });
    }

    it('keeps unexpected direct generation failures private at 503 for ' + version, async () => {
      f.service.launch.rejects(new Error('private details'));
      f.service.getRun.rejects(new Error('private details'));
      for (const response of [await f.request('generation/launch', '{"bindingKey":"create"}', headers),
        await f.request('generation/runs/run', undefined, headers)]) {
        assert.equal(response.status, 503);
        const body = await response.text();
        assert.match(body, /GENERATION_PROVIDER_UNAVAILABLE/);
        assert(!body.includes('private details'));
      }
    });
  }
});

describe('mounted generation document mutations', () => {
  const path = 'generation/runs/run/documents';
  const headers = { 'content-type': 'multipart/form-data; boundary="test-boundary"' };
  const part = '--test-boundary\r\nContent-Disposition: form-data; name="document"; filename="private.txt"\r\nContent-Type: text/plain\r\n\r\n';
  const end = '\r\n--test-boundary--\r\n';
  const body = part + '1234' + end;
  let f: Awaited<ReturnType<typeof fixture>>;
  const addDocument = sinon.stub(), removeDocument = sinon.stub();
  beforeEach(async () => {
    f = await fixture();
    addDocument.reset();
    removeDocument.reset();
    addDocument.callsFake(async (id, receive) => {
      const upload = await receive(4);
      try {
        assert.equal(upload.bytes.toString(), '1234');
        assert.equal(upload.filename, 'private.txt');
        return { runId: id, documents: [{ id: 'doc' }] };
      } finally { upload.bytes.fill(0); }
    });
    removeDocument.resolves({ runId: 'run', documents: [] });
    Object.assign(f.service, { addDocument, removeDocument });
  });
  afterEach(async () => { await f.close(); });

  for (const version of ['1.0', '2.0']) {
    it('returns an authorized view at the exact file boundary and on removal for ' + version, async () => {
      const api = { 'x-redbox-api-version': version };
      const add = await f.request(path, body, { ...headers, ...api });
      assert.equal(add.status, 201);
      assert.equal(add.headers.get('cache-control'), 'private, no-store');
      const uploaded = await add.json();
      assert.deepEqual((version === '2.0' ? uploaded.data : uploaded).documents, [{ id: 'doc' }]);
      const remove = await f.request(path + '/doc', undefined, api, 'DELETE');
      assert.equal(remove.status, 200);
      const removed = await remove.json();
      assert.deepEqual((version === '2.0' ? removed.data : removed).documents, []);
      sinon.assert.calledOnceWithExactly(removeDocument, 'run', 'doc');
      sinon.assert.calledWith(f.policy.getRulesFromPath, '/default/portal/' + path + '/doc', f.policy.brand);
    });
  }

  it('denies both mutations without browser identity, write permission, CSRF or same origin', async () => {
    const denied = async (extra = {}) => {
      assert.equal((await f.request(path, body, { ...headers, ...extra })).status, 403);
      assert.equal((await f.request(path + '/doc', undefined, extra, 'DELETE')).status, 403);
    };
    await denied({ 'skip-token': 'yes' });
    await denied({ origin: 'https://foreign.example' });
    await denied({ authorization: 'Bearer synthetic' });
    f.canWrite.returns(false);
    await denied();
    f.canWrite.returns(true);
    f.session.passport.user = 'other';
    await denied();
    sinon.assert.notCalled(addDocument);
    sinon.assert.notCalled(removeDocument);
  });

  it('rejects malformed, truncated, extra or oversized parts and ambiguous parameters privately', async () => {
    for (const value of [body.slice(0, -4), body.replace('document', 'other'), body.replace('private.txt', '../private.txt'),
      body.replace('private.txt', ''), part + 'x\r\n' + body, body + 'unexpected', body.replace('filename=', 'other=')]) {
      const response = await f.request(path, value, headers);
      assert.equal(response.status, 400);
      assert(!/private|1234/.test(await response.text()));
    }
    assert.equal((await f.request(path, part + '12345' + end, headers)).status, 413);
    assert.equal((await f.request(path, body, { 'content-type': 'multipart/form-data' })).status, 400);
    assert.equal((await f.request(path + '?actor=other', body, headers)).status, 400);
    assert.equal((await f.request(path + '/doc', '{}', {}, 'DELETE')).status, 400);
    assert.equal((await f.request(path + '/bad%2Fid', undefined, {}, 'DELETE')).status, 400);
  });

  it('keeps private failures out of responses and quiesces only document operations', async () => {
    addDocument.rejects(new Error('private.txt 1234'));
    const response = await f.request(path, body, headers);
    assert.equal(response.status, 503);
    assert(!/private|1234/.test(await response.text()));
    f.lifecycle.quiesce();
    assert.equal((await f.request(path + '/doc', undefined, {}, 'DELETE')).status, 503);
    assert.equal((await f.request('generation/runs/run')).status, 200);
  });
});

describe('browser generation execution and cancellation', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  const execute = sinon.stub(), cancel = sinon.stub();
  const path = 'generation/runs/run/';
  const input = { answers: [{ id: 'consent', value: false }, { id: 'notes', value: '' }],
    targetDraft: { answer: 'private' }, targetForm: { recordType: 'plan', mode: 'create', formName: 'plan & draft' } };
  beforeEach(async () => {
    f = await fixture(true, 1024);
    execute.reset();
    cancel.reset();
    Object.assign(f.service, { execute, cancel });
    execute.resolves({ status: 'queued' });
    cancel.resolves({ status: 'cancelRequested' });
  });
  afterEach(async () => { await f.close(); });

  for (const version of ['1.0', '2.0']) {
    it('accepts reviewed input, explicit clearing and empty cancellation for ' + version, async () => {
      const headers = { 'x-redbox-api-version': version };
      const response = await f.request(path + 'execute', JSON.stringify(input), headers);
      assert.equal(response.status, 202);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const result = await response.json();
      assert.equal((version === '2.0' ? result.data : result).status, 'queued');
      assert.deepEqual(execute.firstCall.args[1].answers, input.answers);
      assert.equal(execute.firstCall.args[1].sourceOid, undefined);
      const clear = { ...input, sourceOid: null, documentIds: ['doc'], documentsReviewed: true, documentNotes: '' };
      assert.equal((await f.request(path + 'execute', JSON.stringify(clear), headers)).status, 202);
      assert.deepEqual(execute.secondCall.args, ['run', clear]);
      const stopped = await f.request(path + 'cancel', '{}', headers);
      assert.equal(stopped.status, 200);
      const view = await stopped.json();
      assert.equal((version === '2.0' ? view.data : view).status, 'cancelRequested');
      sinon.assert.calledOnceWithExactly(cancel, 'run');
      execute.rejects(new GenerationError('GENERATION_INVALID_STATE', 'private'));
      const error = await f.request(path + 'execute', JSON.stringify(input), headers);
      const value = await error.json();
      assert.equal((version === '2.0' ? value.errors[0] : value.error).code, 'GENERATION_INVALID_STATE');
      assert(!JSON.stringify(value).includes('private'));
    });
  }

  for (const operation of ['execute', 'cancel']) {
    it('requires origin, CSRF, session and exact write access for ' + operation, async () => {
      const url = path + operation;
      const body = operation === 'execute' ? JSON.stringify(input) : '{}';
      for (const headers of [{ origin: 'https://other.example' }, { 'skip-token': 'yes' }, { authorization: 'Bearer synthetic' }])
        assert.equal((await f.request(url, body, headers)).status, 403);
      assert.equal((await f.request(url + '?account=private', body)).status, 400);
      assert.equal((await f.request(url, 'x'.repeat(1025))).status, 413);
      f.canWrite.returns(false);
      assert.equal((await f.request(url, body)).status, 403);
      sinon.assert.calledWith(f.policy.getRulesFromPath, '/default/portal/' + url, f.policy.brand);
      f.canWrite.returns(true);
      f.session.portal = 'another';
      assert.equal((await f.request(url, body)).status, 403);
      sinon.assert.notCalled(execute);
      sinon.assert.notCalled(cancel);
    });
  }

  it('rejects malformed parameters before dispatch and suppresses internal errors', async () => {
    for (const change of [{ extra: true }, { answers: [{}] }, { answers: [{ id: 'x', value: {} }] }, { sourceOid: '' },
      { targetForm: { ...input.targetForm, mode: 'edit' } }, { targetDraft: [] }, { documentIds: [null] }, { documentsReviewed: 1 }])
      assert.equal((await f.request(path + 'execute', JSON.stringify({ ...input, ...change }))).status, 400);
    assert.equal((await f.request(path + 'cancel', '{"attempt":1}')).status, 400);
    sinon.assert.notCalled(execute);
    sinon.assert.notCalled(cancel);
    cancel.rejects(new Error('private'));
    assert(!(await (await f.request(path + 'cancel', '{}')).text()).includes('private'));
    f.lifecycle.quiesce();
    assert((await f.request(path + 'execute', JSON.stringify(input))).status >= 400);
    sinon.assert.notCalled(execute);
  });
});

describe('generation JSON profile identifiers', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  afterEach(async () => { await f.close(); });
  for (const version of ['1.0', '2.0']) {
    it('preserves exact profile names without relaxing URL or document validation for ' + version, async () => {
      f = await fixture(true, 2048);
      const execute = sinon.stub().resolves({ status: 'queued' });
      Object.assign(f.service, { execute });
      const body = { targetForm: { recordType: 'plan/draft', formName: 'Plan #1?', mode: 'create' },
        answers: ['project/summary', 'why?', ' padded ', 'a'.repeat(200)].map(id => ({ id, value: '' })), targetDraft: {} };
      const send = (change: object, id = 'run') => f.request('generation/runs/' + id + '/execute',
        JSON.stringify({ ...body, ...change }), { 'x-redbox-api-version': version });
      assert.equal((await send({})).status, 202);
      assert.deepEqual(execute.firstCall.args[1].answers, body.answers);
      assert.deepEqual(execute.firstCall.args[1].targetForm, body.targetForm);
      for (const id of ['', '  ', null, 4, 'x'.repeat(201)])
        assert.equal((await send({ answers: [{ id, value: '' }] })).status, 400);
      assert.equal((await send({ answers: [body.answers[0], body.answers[0]] })).status, 400);
      assert.equal((await send({ targetForm: { ...body.targetForm, formName: ' ' } })).status, 400);
      assert.equal((await send({ documentIds: ['doc/path'] })).status, 400);
      assert.equal((await send({}, 'run%2Fid')).status, 400);
      sinon.assert.calledOnce(execute);
    });
  }
});

import { PathRules } from '../../src/authorization/PathRules';

describe('browser generation receipts and record history', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  const commitPath = 'generation/runs/run/commit';
  const reviewPath = 'generation/provenance/field/review';
  const readPath = 'record/saved/generation-provenance';
  const receipt = { targetOid: 'saved', candidateDigest: 'a'.repeat(64),
    appliedFieldIds: ['plan/summary?', ' spaced '], reviewedFieldIds: ['plan/summary?'] };
  const commit = sinon.stub(), getProvenance = sinon.stub(), reviewProvenance = sinon.stub();
  beforeEach(async () => {
    f = await fixture(true, 1024);
    commit.reset();
    getProvenance.reset();
    reviewProvenance.reset();
    commit.resolves({ committed: true, provenanceCount: 2 });
    getProvenance.resolves({ recordOid: 'saved', fields: [] });
    reviewProvenance.resolves({ id: 'field', reviewRequired: false });
    Object.assign(f.service, { commit, getProvenance, reviewProvenance });
    const rules = new PathRules(async () => [commitPath, readPath, reviewPath].map(path => ({
      branding: f.policy.brand, role: 'role-1', path: '/default/portal/' + path, can_read: true, can_update: path !== readPath,
    })));
    await rules.loadRules();
    f.policy.getRulesFromPath.callsFake(rules.getRulesFromPath.bind(rules));
    f.policy.canRead.callsFake(rules.canRead.bind(rules));
    f.canWrite.callsFake(rules.canWrite.bind(rules));
  });
  afterEach(async () => { await f.close(); });

  for (const version of ['1.0', '2.0']) {
    it('uses the saved record path and exact receipt fields for ' + version, async () => {
      const headers = { 'x-redbox-api-version': version };
      const read = async (response: Response) => {
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'private, no-store');
        const value = await response.json();
        return version === '2.0' ? value.data : value;
      };
      assert.equal((await read(await f.request(commitPath, JSON.stringify(receipt), headers))).committed, true);
      assert.equal((await read(await f.request(readPath, undefined, headers))).recordOid, 'saved');
      assert.equal((await read(await f.request(reviewPath, '{}', headers))).reviewRequired, false);
      sinon.assert.calledOnceWithExactly(commit, 'run', receipt);
      sinon.assert.calledOnceWithExactly(getProvenance, 'saved');
      sinon.assert.calledOnceWithExactly(reviewProvenance, 'field');
      sinon.assert.calledWith(f.policy.getRulesFromPath, '/default/portal/' + readPath, f.policy.brand);
      sinon.assert.calledTwice(f.canWrite);
      getProvenance.rejects(new GenerationError('GENERATION_NOT_CONFIGURED', 'sensitive'));
      const response = await f.request(readPath, undefined, headers);
      const failure = await response.json();
      assert.equal((version === '2.0' ? failure.errors[0] : failure.error).code, 'GENERATION_NOT_CONFIGURED');
      assert(!JSON.stringify(failure).includes('sensitive'));
    });
  }

  it('rejects invalid receipts, ambiguous versions, extra review data and malformed IDs', async () => {
    for (const change of [{ candidateDigest: 'invalid' }, { targetOid: ' ' }, { appliedFieldIds: ['x', 'x'] },
      { appliedFieldIds: [null] }, { reviewedFieldIds: ['unknown'] }, { reviewedFieldIds: [' spaced ', ' spaced '] },
      { actor: 'other' }, { appliedFieldIds: ['x'.repeat(201)] }])
      assert.equal((await f.request(commitPath, JSON.stringify({ ...receipt, ...change }))).status, 400);
    assert.equal((await f.request(reviewPath, '{"id":"other"}')).status, 400);
    assert.equal((await f.request(commitPath, 'x'.repeat(1025))).status, 413);
    assert.equal((await f.request(readPath + '?apiVersion=1.0')).status, 400);
    assert.equal((await f.request(readPath + '?id=other')).status, 400);
    assert.equal((await f.request('record/a%2Fb/generation-provenance')).status, 400);
    sinon.assert.notCalled(f.generation);
  });

  it('requires write grants, CSRF, origin and a current browser session', async () => {
    for (const path of [commitPath, reviewPath]) {
      const body = path === commitPath ? JSON.stringify(receipt) : '{}';
      for (const headers of [{ 'skip-token': 'yes' }, { origin: 'https://other.example' }, { authorization: 'Bearer synthetic' }])
        assert.equal((await f.request(path, body, headers)).status, 403);
      f.canWrite.returns(false);
      assert.equal((await f.request(path, body)).status, 403);
    }
    assert.equal((await f.request(readPath)).status, 200);
    f.session.portal = 'other';
    assert.equal((await f.request(readPath)).status, 403);
    sinon.assert.notCalled(commit);
    sinon.assert.notCalled(reviewProvenance);
  });

  it('blocks new work during teardown and never returns failure details', async () => {
    commit.rejects(new Error('sensitive'));
    const response = await f.request(commitPath, JSON.stringify(receipt));
    assert(!(await response.text()).includes('sensitive'));
    f.lifecycle.quiesce();
    assert((await f.request(reviewPath, '{}')).status >= 400);
    assert((await f.request(readPath)).status >= 400);
    sinon.assert.notCalled(reviewProvenance);
    sinon.assert.notCalled(getProvenance);
  });
});

import { generationRequest } from '../../src/http/express/generationLaunch';
import { mountRecordReadRoutes, type RecordReadHttpInput } from '../../src/http/express/recordReads';

function mountAfterRecords(router: express.Router, input: Parameters<typeof mountGenerationLaunch>[1]) {
  mountRecordReadRoutes(router, {
    ...input, maxRows: 100, returnFields: [], log: {}, storage: {},
    recordTypes: { get: () => of({ name: 'generation-provenance' }) },
    search: { searchFuzzy: async (_core: string, type: string, _workflow: string, query: string) => ({ type, query }) },
  } as unknown as RecordReadHttpInput);
  return mountGenerationLaunch(router, input);
}

describe('generation history precedence and deferred construction', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => { f = await fixture(false, 2048); });
  afterEach(async () => { await f.close(); });

  for (const prefix of ['type', 'wfSteps', 'form', 'integrationStatus', 'metadata', 'default', 'delete', 'search']) {
    it('leaves raw record literals with the earlier handler or falls through for ' + prefix, async () => {
      const path = 'record/' + prefix.toUpperCase() + '/Generation-Provenance/';
      for (const method of ['GET', 'HEAD']) {
        assert.equal(generationRequest({ method, path: '/default/portal/' + path } as express.Request), false);
        if (prefix !== 'form' && prefix !== 'search' && prefix !== 'metadata' && prefix !== 'default' && prefix !== 'delete') {
          const response = await f.request(path, undefined, {}, method);
          assert.equal(response.status, 404);
        }
      }
      sinon.assert.notCalled(f.generation);
    });
  }

  it('delivers real forms and searches ahead of history without rejecting their queries', async () => {
    const form = await f.request('record/FoRm/generation-provenance/?edit=true', undefined, { authorization: 'Bearer synthetic' });
    assert.equal(form.status, 200);
    assert.equal((await form.json()).meta.formFingerprint, 'fingerprint');
    const search = 'record/search/generation-provenance?searchStr=example&page=2';
    const result = await f.request(search);
    assert.equal(result.status, 200);
    assert.deepEqual((await result.json()).data, { type: 'generation-provenance', query: 'example', page: 2 });
    assert.equal((await f.request(search, undefined, {}, 'HEAD')).status, 200);
    sinon.assert.notCalled(f.generation);
  });

  it('keeps encoded nonliteral segments and ordinary record IDs private and guarded', async () => {
    const getProvenance = sinon.stub().resolves({ fields: [] });
    Object.assign(f.service, { getProvenance });
    for (const oid of ['%66orm', 'saved-record']) {
      const path = 'record/' + oid + '/generation-provenance';
      assert.equal((await f.request(path + '?edit=true')).status, 400);
      assert.equal((await f.request(path, undefined, { authorization: 'Bearer synthetic' })).status, 403);
      const response = await f.request(path, undefined, {}, 'HEAD');
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      sinon.assert.calledWith(getProvenance, decodeURIComponent(oid));
      sinon.assert.calledWith(f.policy.getRulesFromPath, '/default/portal/' + path, f.policy.brand);
    }
    sinon.assert.calledTwice(getProvenance);
  });

  it('checks permissions before rejecting malformed JSON shapes without constructing a service', async () => {
    const input = { answers: [], targetDraft: {}, targetForm: { mode: 'create', recordType: 'plan' } };
    for (const [path, body] of [
      ['launch', { bindingKey: 'create', sourceOid: 'a/b' }],
      ['launch', { bindingKey: 'a'.repeat(201) }],
      ['runs/run/execute', { ...input, answers: [{ id: ' ' }] }],
      ['runs/run/execute', { ...input, documentIds: ['one', 'one'] }],
      ['runs/run/cancel', { id: 'other' }],
      ['runs/run/commit', { candidateDigest: 'invalid' }],
      ['provenance/field/review', { reviewer: 'other' }],
    ] as const) {
      assert.equal((await f.request('generation/' + path, JSON.stringify(body))).status, 400);
    }
    assert.equal(f.canWrite.callCount, 7);
    f.canWrite.returns(false);
    assert.equal((await f.request('generation/runs/run/commit', '{}')).status, 403);
    sinon.assert.notCalled(f.generation);
    sinon.assert.notCalled(f.service.launch);
  });
});
