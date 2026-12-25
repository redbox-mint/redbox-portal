import assert from 'node:assert/strict';
import axios from 'axios';
import sinon from 'sinon';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { of } from 'rxjs';
import { portalDataPlan, type PortalStorageInput } from '../../src/application/portal/data';
import type { RecordValidationInput } from '../../src/forms/RecordValidation';
import { portalReferencePlan } from '../../src/application/portal/reference';
import { APP_CONFIG_SECRET_CLEAR, APP_CONFIG_SECRET_MASK } from '../../src/configuration/AppConfigs';
import { ConfigModelRegistry } from '../../src/configuration/ConfigModelRegistry';
import * as configuration from '../../src/persistence/configuration/runtime';
import * as probes from '../../src/services/IntegrationConnectionTest';
import { ApplicationRuntime } from '../../src/application';
import { portalDomain } from '../../src/application/portal/domain';

describe('production domain composition', () => {
  it('defers validation related reads and forwards the exact candidate, authority and request to this portal', async () => {
    const result = { primaryActivity: { records: [] } };
    const resolveRelatedMetadata = sinon.stub().resolves(result);
    const records = sinon.stub().returns({ resolveRelatedMetadata });
    const { validation } = portalReferencePlan(
      {} as never, { server: { rootContext: '' } } as Parameters<typeof portalReferencePlan>[1], nothingLogger,
      { records, models: new ConfigModelRegistry() } as unknown as Parameters<typeof portalReferencePlan>[3]
    );
    let readers!: RecordValidationInput['readers'];
    const module = validation.bind({ provider: 'core', declaration: {
      ...validation.declaration,
      create(input: RecordValidationInput) {
        readers = input.readers;
        return validation.declaration.create(input);
      },
    } })();
    try {
      await module.initialize();
      sinon.assert.notCalled(records);
      const resolve = readers.resolveRelatedMetadata;
      assert(resolve);
      const candidate = Object.freeze({ metadata: { title: 'Detached' }, metaMetadata: { brandId: 'b' } });
      const authority = { brand: { id: 'b' }, user: { username: 'editor' }, audience: 'browser' } as Parameters<typeof resolve>[1];
      const request = { relations: [{ relationId: 'primaryActivity' }] };
      assert.equal(await resolve(candidate, authority, request), result);
      sinon.assert.calledOnce(records);
      sinon.assert.calledOnceWithExactly(resolveRelatedMetadata, sinon.match.same(candidate),
        sinon.match.same(authority), sinon.match.same(request));
      assert(!Object.hasOwn(candidate, 'relatedMetadata'));
      resolveRelatedMetadata.rejects(new Error('denied'));
      await assert.rejects(resolve(candidate, authority, request), /denied/);
    } finally {
      await module.close();
    }
  });

  it('binds storage preflight lazily to the selected brand, type, workflow and form', async () => {
    const plan = portalDataPlan({} as never, {
      server: { rootContext: '' }, auth: { defaultPortal: 'rdmp' }, record: {}, recordSchema: {}, recordtype: {},
    } as unknown as Parameters<typeof portalDataPlan>[1], nothingLogger, { models: new ConfigModelRegistry() } as never);
    let ports!: PortalStorageInput['collaborators'];
    const module = plan.bindStorage({ provider: 'mongo', declaration: {
      name: 'storage',
      create(input: PortalStorageInput) {
        ports = input.collaborators;
        return { storage: { getMeta: async () => null }, initialize: async () => {}, close: async () => {} };
      },
    } })();
    const sandbox = sinon.createSandbox();
    try {
      await module.initialize();
      const type = { name: 'plan', relatedTo: [{
        id: 'activity', recordType: 'activity', localField: 'metadata.activity', foreignField: 'redboxOid',
        resolution: { metadataFields: ['/title'] },
      }] };
      const get = sandbox.stub().returns(of(type));
      const steps = sandbox.stub().returns(of([{ config: { form: 'plan-form' } }]));
      const form = sandbox.stub().returns(of({ configuration: { componentDefinitions: [{
        name: 'display', component: { class: 'SimpleInputComponent' }, relatedDisplay: { relationId: 'activity' },
      }] } }));
      sandbox.stub(plan.reference.branding, 'get').returns({ getDefault: () => ({ id: 'b' }) } as never);
      sandbox.stub(plan.reference.types, 'get').returns({ get } as never);
      sandbox.stub(plan.reference.workflows, 'get').returns({ getAllForRecordType: steps } as never);
      sandbox.stub(plan.reference.forms, 'get').returns({ getFormByName: form } as never);
      const local = { metadata: { activity: null } };
      const active = { metadata: { activity: 'source' } };
      await assert.rejects(ports.preflightRelatedBatch('plan', [local, active]), {
        code: 'related-display-batch-not-supported',
      });
      sinon.assert.calledOnceWithExactly(get, { id: 'b' }, 'plan');
      sinon.assert.calledOnceWithExactly(steps, type);
      sinon.assert.calledOnceWithExactly(form, 'plan-form', true, 'b');
      await ports.preflightRelatedBatch('plan', [local]);
      form.returns(of(null));
      await assert.rejects(ports.preflightRelatedBatch('plan', [active]), {
        code: 'related-display-contract-invalid',
      });
    } finally {
      sandbox.restore();
      await module.close();
    }
  });

  it('checks credential provenance before the selected portal probe can call transport', async () => {
    const sandbox = sinon.createSandbox();
    try {
      sandbox.stub(Date, 'now').returns(10000);
      sandbox.stub(configuration, 'getConfigurationRepositories').returns({} as never);
      const request = sandbox.stub(axios, 'request');
      const transport = sandbox.spy(probes, 'testIntegrationConnection');
      const baseUrl = 'https://saved.invalid/api';
      const changed = 'https://draft.invalid/api';
      const token = 'synthetic-saved';
      const fresh = 'synthetic-fresh';
      const account = { username: 'client', clientId: 'app' };
      const site = (apiUrl: string, adminToken: string) => ({ enabled: true, ingestion: { enabled: true, apiUrl, adminToken } });
      const defaults = {
        figsharePublishing: { connection: { baseUrl, token } },
        doiPublishing: { connection: { baseUrl, username: 'client', password: token } },
        raidPublishing: { connection: { baseUrl, token, oauth: { ...account, url: 'https://auth.invalid/token', password: token } } },
        oniPublishing: { defaultSite: 'one', sites: { one: site(baseUrl, token), 'two.site': site(baseUrl, token) } },
      };
      const original = structuredClone(defaults);
      const { appConfigs } = portalReferencePlan(
        {} as never,
        { server: { rootContext: '' }, brandingConfigurationDefaults: defaults } as unknown as Parameters<typeof portalReferencePlan>[1],
        nothingLogger,
        { models: new ConfigModelRegistry() } as unknown as Parameters<typeof portalReferencePlan>[3]
      );
      const resource = appConfigs.bind({ provider: 'core', declaration: appConfigs.declaration })();
      try {
        await resource.initialize();
        const settings = appConfigs.get();
        type Key = Parameters<typeof settings.testConnection>[2];
        let actor = 0;
        const deny = async (key: Key, draft: Record<string, unknown>) => {
          const user = 'actor-' + ++actor;
          const response = await settings.testConnection('default', user, key, draft);
          assert.deepEqual(response, { result: {
            ok: false, status: 'misconfigured', latencyMs: 0, message: 'Check the connection settings and credentials.',
          } });
          assert.equal((await settings.testConnection('default', user, 'figsharePublishing')).retryAfter, 5);
          assert.equal(request.callCount, 0);
          assert.equal(transport.callCount, 0);
        };
        for (const url of [changed, 'http://saved.invalid/api', 'https://saved.invalid:8443/api', baseUrl + '/other']) {
          for (const override of [{}, { token: '' }, { token: APP_CONFIG_SECRET_MASK }, { token }])
            await deny('figsharePublishing', { connection: { baseUrl: url, ...override } });
        }
        await deny('figsharePublishing', { connection: { token: ' $DRAFT_ONLY' } });
        await deny('doiPublishing', { connection: { password: '$DRAFT_ONLY' } });
        await deny('doiPublishing', { connection: { password: APP_CONFIG_SECRET_CLEAR } });
        await deny('doiPublishing', { connection: { password: '   ' } });
        await deny('doiPublishing', { connection: { username: 'other' } });
        await deny('doiPublishing', { connection: { baseUrl: changed, username: 'client', password: '' } });
        await deny('raidPublishing', { connection: { baseUrl: changed } });
        const clear = APP_CONFIG_SECRET_CLEAR;
        await deny('raidPublishing', { connection: { token: clear, baseUrl: changed, oauth: { ...account } } });
        await deny('raidPublishing', { connection: { token: clear, oauth: { ...account, url: changed } } });
        await deny('raidPublishing', { connection: { token: clear, oauth: { clientId: 'other' } } });
        await deny('oniPublishing', { defaultSite: 'two.site' });
        await deny('oniPublishing', { sites: { one: site(changed, APP_CONFIG_SECRET_MASK) } });
        await deny('oniPublishing', { defaultSite: 'two.site', sites: { 'two.site': site(changed, '') } });

        const success = async (key: Key, draft: Record<string, unknown>, data: unknown, url: string, auth: string) => {
          request.reset();
          request.resolves({ status: 200, data });
          const response = await settings.testConnection('default', 'actor-' + ++actor, key, draft);
          assert.equal(response.result.status, 'ok');
          assert.equal(request.callCount, 1);
          const options = request.firstCall.args[0];
          assert.equal(options.url, url);
          assert.equal(options.headers?.Authorization, auth);
          assert.equal(options.maxRedirects, 0);
          assert.doesNotMatch(JSON.stringify(response), /synthetic-|upstream-only/);
        };
        await success('figsharePublishing', { connection: { token: APP_CONFIG_SECRET_MASK } },
          { id: 1, private: 'upstream-only' }, baseUrl + '/account', 'token ' + token);
        assert.equal(request.firstCall.args[0].method, 'get');
        assert.equal(request.firstCall.args[0].timeout, 10000);
        await success('figsharePublishing', { connection: { baseUrl: changed, token: fresh } },
          { id: 1 }, changed + '/account', 'token ' + fresh);
        const client = { data: { type: 'clients', id: 'client' } };
        const basic = (password: string) => 'Basic ' + Buffer.from('client:' + password).toString('base64');
        await success('doiPublishing', { connection: { password: '' } }, client, baseUrl + '/clients/client', basic(token));
        await success('doiPublishing', { connection: { baseUrl: changed, username: 'client', password: fresh } },
          client, changed + '/clients/client', basic(fresh));
        await success('raidPublishing', {}, [], baseUrl + '/service-point/', 'Bearer ' + token);
        await success('raidPublishing', { connection: { baseUrl: changed, token: fresh } },
          [], changed + '/service-point/', 'Bearer ' + fresh);
        await success('oniPublishing', {}, { count: 0 }, baseUrl + '/admin/index/structural', 'Bearer ' + token);
        await success('oniPublishing', { defaultSite: 'two.site', sites: { 'two.site': site(changed, fresh) } },
          { count: 0 }, changed + '/admin/index/structural', 'Bearer ' + fresh);

        request.reset();
        request.onFirstCall().resolves({ status: 200, data: { access_token: 'synthetic-issued' } });
        request.onSecondCall().resolves({ status: 200, data: [] });
        const oauth = { ...account, url: 'https://grant.invalid/token', password: fresh };
        const granted = await settings.testConnection('other', 'actor-1', 'raidPublishing',
          { connection: { baseUrl: changed, token: clear, oauth } });
        assert.equal(granted.result.status, 'ok');
        assert.equal(request.callCount, 2);
        assert.equal(transport.callCount, 9);
        assert.equal(request.firstCall.args[0].url, oauth.url);
        assert.equal(request.secondCall.args[0].url, changed + '/service-point/');
        assert.equal(request.secondCall.args[0].headers?.Authorization, 'Bearer synthetic-issued');
        assert.deepEqual(defaults, original);
      } finally {
        await resource.close();
      }
    } finally {
      sandbox.restore();
    }
  });

  it('preserves class lifecycle methods and receivers when composing a selected factory', async () => {
    const calls: string[] = [];
    class Resource {
      async initialize() {
        calls.push('initialize');
      }
      async activate() {
        calls.push('activate');
      }
      quiesce() {
        calls.push('quiesce');
      }
      async drain() {
        calls.push('drain');
      }
      async close() {
        calls.push('close');
      }
    }
    const domain = portalDomain(
      'proof',
      [],
      () => new Resource(),
      value => value,
      (value): value is Resource => value instanceof Resource,
      () => ({})
    );
    const application = new ApplicationRuntime({ config: {}, log: { warn() {} } }, [
      { name: 'proof', create: domain.bind({ provider: 'core', declaration: domain.declaration }) },
    ]);
    await application.initialize();
    await application.activate();
    assert(domain.get() instanceof Resource);
    await application.stop();
    assert.deepEqual(calls, ['initialize', 'activate', 'quiesce', 'quiesce', 'drain', 'close']);
    assert.throws(() => domain.get(), /unavailable/);
  });

  it('forwards the application stop deadline through module composition', async () => {
    let observed: number | undefined;
    const application = new ApplicationRuntime({ config: {}, log: { warn() {} } }, [
      {
        name: 'deadline',
        create: () => ({
          initialize: async () => {},
          drain: async options => {
            observed = options?.deadline;
          },
          close: async () => {},
        }),
      },
    ]);
    await application.initialize();
    const before = Date.now();
    await application.stop({ deadlineMs: 500 });
    assert(observed && observed >= before + 500 && observed <= Date.now() + 500);
  });
});
