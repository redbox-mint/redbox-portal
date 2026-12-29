import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ejs from 'ejs';
import * as sinon from 'sinon';
import { Passport } from 'passport';
import fastify from 'fastify';
import { prepareNativeIdentityProviders } from '../../src/http/fastify/identityProviders';
import { AuthenticationAccounts, type OidcAuthConfig } from '../../src/authentication/Accounts';
import { installOidcAuthentication } from '../../src/http/express/identityProviders';
import { mountRecordReadRoutes } from '../../src/http/express/recordReads';
import { httpRecordMutationsFixture } from '../helpers/httpRecordMutationsFixture';
import { httpRouteFixture } from '../helpers/httpRouteFixture';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';
import { clientConfiguration } from '../../src/pages/clientConfiguration';
import { dompurify } from '../../src/config/dompurify.config';
import type { DomSanitizerInput } from '../../src/forms/DomSanitizer';
import { RecordSaveResponse } from '../../src/RecordSaveResponse';
import { Services as Prehydrate } from '../../src/services/FormPayloadPrehydrateService';
import {
  CheckboxTreeFieldComponentConfig,
  CheckboxTreeFieldComponentDefinition,
  CheckboxTreeFieldModelConfig,
  CheckboxTreeFieldModelDefinition,
  CheckboxTreeFormComponentDefinition,
  FormConfig,
  nothingLogger,
} from '@researchdatabox/sails-ng-common';
import lodash from 'lodash';
import { createTransport } from 'nodemailer';
import SMTPTransport from 'nodemailer/lib/smtp-transport';
import { ConfigurationError, convertLegacyDeployment, loadPortalConfiguration } from '../../src/configuration';
import { Services as Sanitizer } from '../../src/services/DomSanitizerService';
import { Services as Navigation } from '../../src/services/NavigationService';
import { Services } from '../../src/services/EmailService';
import { emailTemplateDefinition } from '../../src/services/EmailTemplateService';

describe('baseline configuration acceptance and production consumers', () => {
  const sessionSecret = 'fixture-configuration-secret-at-least-32-characters';
  const load = (config: Record<string, unknown>) =>
    loadPortalConfiguration({
      env: { REDBOX_SESSION_SECRET: sessionSecret },
      extensions: {
        providers: [
          {
            name: 'institution',
            root: __dirname,
            declaration: { apiVersion: 1, config },
          },
        ],
      },
    });

  it('preserves absent and accessor properties after a consumer fails', async () => {
    const scope = Object.defineProperty({ record: {} }, '_', { configurable: true, enumerable: true, get: () => lodash });
    const before = Object.getOwnPropertyDescriptor(scope, '_');
    const ambient = ['sails', '_'].map(key => Object.getOwnPropertyDescriptor(globalThis, key));
    await assert.rejects(withSanitizer(scope, () => { throw new Error('consumer failed'); }), /consumer failed/);
    assert.equal(Object.getOwnPropertyDescriptor(scope, 'sails'), undefined);
    assert.deepEqual(Object.getOwnPropertyDescriptor(scope, '_'), before);
    assert.deepEqual(['sails', '_'].map(key => Object.getOwnPropertyDescriptor(globalThis, key)), ambient);
  });

  const headers = { 'X-ReDBox-Api-Version': '2.0' };
  for (const rootContext of ['', '/research']) {
    it(`binds the canonical creation Location base (${rootContext || 'root'})`, async () => {
      const appUrl = 'https://portal.example.invalid' + rootContext;
      const config = await load(convertLegacyDeployment({ appUrl, http: { rootContext } }).values);
      assert.equal(config.server.publicUrl, appUrl);
      assert.equal(config.server.rootContext, rootContext);

      const fixture = await httpRecordMutationsFixture(config.server.rootContext, config.server.publicUrl);
      try {
        const saved = Object.assign(new RecordSaveResponse('00000000-0000-4000-8000-000000000000'), {
          oid: 'saved-id',
          outcome: 'saved',
          success: true,
        });
        fixture.records.create.resolves(saved);
        const result = await fixture.request('/default/portal/api/records/metadata/dataset', {
          method: 'POST', headers, body: { metadata: { title: 'Example' } },
        });
        assert.equal(result.status, 201);
        assert.equal(result.headers.get('location'), appUrl + '/default/portal/api/records/metadata/saved-id');
      } finally {
        await fixture.close();
      }
    });
  }

  it('uses the independent API limit, including its baseline default of 20', async () => {
    for (const limit of [20, 7]) {
      const config = await load(limit === 20 ? {} : { api: { max_requests: limit } });
      assert.equal(config.api.max_requests, limit);
      assert.equal(config.record.search.maxRecordsPerPage, 1_000_000);
      const reads: [string, number][] = [];
      const read = (name: string) => sinon.stub().callsFake(async (_state: unknown, _type: unknown, _start: unknown, rows: number) => {
        reads.push([name, rows]);
        return { totalItems: 0, items: [] };
      });
      const fixture = await httpRouteFixture((router, input) => mountRecordReadRoutes(router, {
        ...input, maxRows: config.api.max_requests, maxSearchRows: config.record.search.maxRecordsPerPage,
        records: { getRecords: read('listRecords'), getDeletedRecords: read('listDeletedRecords'),
          getConsumerView: async <T extends Record<string, unknown>>(record: T) => structuredClone(record),
          getRecordsForDisplay: sinon.stub() },
        storage: { getMeta: sinon.stub(), getDeletedRecordMeta: sinon.stub(), getTombstone: sinon.stub(),
          getRelatedRecords: sinon.stub(), exportAllPlans: sinon.stub() },
        schemas: { resolveCreate: sinon.stub(), resolveUpdate: sinon.stub(), resolveImmutable: sinon.stub() },
        audit: { getRecordAudit: sinon.stub(), getResolvedPermissionsSummary: sinon.stub() },
        forms: { getFormByName: sinon.stub(), getFormByStartingWorkflowStep: sinon.stub(), buildClientFormConfig: sinon.stub() },
        contextVariables: { evaluateContextVariables: sinon.stub().returns({}) },
        recordTypes: { get: sinon.stub() }, search: { searchFuzzy: sinon.stub() },
        returnFields: [], translate: key => key,
      }));
      try {
        for (const [method, resource] of [['listRecords', 'records'], ['listDeletedRecords', 'deletedrecords']]) {
          reads.length = 0;
          const url = '/default/portal/api/' + resource + '/list?rows=';
          const result = await fixture.request(url + limit, { headers });
          assert.equal(result.status, 200);
          assert.deepEqual(result.body.data.records, []);
          assert.deepEqual(reads, [[method, limit]]);
          const rejected = await fixture.request(url + (limit + 1), { headers });
          assert.deepEqual([result.status, rejected.status], [200, 400]);
          assert.deepEqual(reads, [[method, limit]]);
        }
      } finally {
        await fixture.close();
      }
    }
  });

  it('passes enabled and selection limits into production form prehydration', async () => {
    const formConfig = Object.assign(new FormConfig(), {
      name: 'test',
      componentDefinitions: [
        Object.assign(new CheckboxTreeFormComponentDefinition(), {
          name: 'tree',
          component: Object.assign(new CheckboxTreeFieldComponentDefinition(), {
            config: Object.assign(new CheckboxTreeFieldComponentConfig(), { vocabRef: 'anzsrc' }),
          }),
          model: Object.assign(new CheckboxTreeFieldModelDefinition(), {
            config: Object.assign(new CheckboxTreeFieldModelConfig(), {
              value: [{ notation: '01' }, { notation: '02' }],
            }),
          }),
        }),
      ],
    });
    for (const enabled of [true, false]) {
      const config = await load({ form: { prehydrate: { enabled, maxVocabSelections: 1 } } });
      const calls: string[] = [];
      const vocabulary = {
        getEntryByNotation: sinon.stub().throws('Unexpected lookup'),
        getAncestorChain: sinon.stub().callsFake(async (_brand: string, ref: string, notation: string) => {
          calls.push(ref + '/' + notation);
          return [{ id: notation }];
        }),
        getChildren: sinon.stub().callsFake(async () => {
          calls.push('children');
          return { entries: [], meta: { total: 0 } };
        }),
      };
      const service = new Prehydrate.FormPayloadPrehydrateService({ config, log: nothingLogger, vocabulary });
      assert.deepEqual(service.extractTargets(formConfig), [
        { vocabRef: 'anzsrc', selectedValues: [{ notation: '01', genealogy: undefined }] },
      ]);
      const payload = await service.build({ branding: 'default', formConfig });
      assert.deepEqual(calls, enabled ? ['anzsrc/01', 'children'] : []);
      if (enabled) assert.deepEqual(payload?.vocabTrees?.anzsrc.selectedNotations, ['01']);
      else assert.equal(payload, undefined);
    }
  });

  function view(name: string) {
    return readFileSync(resolve(__dirname, '../../../../views', name + '.ejs'), 'utf8');
  }

  it('merges explicitly public client overrides last and excludes general server secrets', async () => {
    const template = view('apiClientConfig');
    const config = await load({
      api: {
        additionalClientConfig: {
          maxSearchRowsPerPage: 17,
          institution: { enabled: true },
          i18NextOpts: { debug: false },
        },
      },
      redbox: { apiKey: 'private-test-marker' },
      brandingConfigurationDefaults: { auth: { local: { default: { adminPw: 'admin-test-marker' } } } },
      i18n: { editor: { allowedClasses: { p: ['class-a'] } } },
    });
    const before = JSON.stringify(config);
    for (const lang of ['en', 'de']) {
      const output = ejs.render(template, {
        pageClientConfiguration: clientConfiguration(
          { ...config, appUrl: config.server.publicUrl, startupMinute: 123 }, 'institution', 'rdmp', lang
        ),
      });
      const client = JSON.parse(output);
      assert.equal(client.lang, lang);
      assert.equal(client.maxSearchRowsPerPage, 17);
      assert.deepEqual(client.institution, { enabled: true });
      assert.equal(client.i18NextOpts.debug, false);
      assert.deepEqual(client.i18NextOpts.supportedLngs, [lang]);
      assert.deepEqual(client.i18NextOpts.preload, [lang]);
      assert.deepEqual(client.translationEditor, { allowedClasses: { p: ['class-a'] } });
      assert(!('backend' in client.i18NextOpts));
      for (const key of ['redboxSession', 'brandingConfigurationDefaults', 'redbox', 'server'])
        assert(!(key in client));
      for (const marker of [sessionSecret, 'private-test-marker', 'admin-test-marker'])
        assert(!output.includes(marker));
      assert.equal(JSON.stringify(config), before);
    }
  });

  it('retains the Angular development bundle switch used by workspace pages', async () => {
    const template = view('default/default/listWorkspaces');
    for (const angularDev of [true, false]) {
      const config = await load({ angularDev });
      const html = ejs.render(template, {
        page: {
          config: { ...config, startupMinute: 123 }, root: '/research',
          typeface: { regularUrl: '/research/font.woff2' }, t: (key: string) => key,
        },
        req: {},
        data: { branding: 'default', portal: 'rdmp' },
        contentSecurityPolicyNonce: 'workspace-nonce',
      });
      assert(html.includes('ngCspNonce="workspace-nonce"'));
      assert(html.includes('/research/angular/workspace_list/main.bundle.js?ts=123'));
      assert.equal(html.includes('vendor.bundle.js'), angularDev);
      assert.equal(html.includes('styles.bundle.js'), angularDev);
      assert.equal(html.includes('styles.bundle.css'), !angularDev);
    }
  });

  async function withSanitizer<T>(config: DomSanitizerInput['config'], action: (service: Sanitizer.DomSanitizer) => T) {
    const service = new Sanitizer.DomSanitizer({ config, log: nothingLogger });
    try {
      return await action(service);
    } finally {
      await service.close();
    }
  }

  it('applies a configured SVG byte limit before sanitization', async () => {
    const config = await load({ record: { form: { svgMaxBytes: 32 } } });
    await withSanitizer(config, sanitizer => {
      assert(sanitizer.sanitize('<svg>' + ' '.repeat(33) + '</svg>').errors.includes('too-large'));
    });
  });

  it('applies custom URI flags like a native RegExp without mutating startup data', async () => {
    const rule = { source: '^https://allowed[.]example[.]invalid/', flags: 'i' };
    const config = await load({ dompurify: { profiles: { html: { ALLOWED_URI_REGEXP: rule } } } });
    const { profiles } = config.dompurify;
    const loaded = profiles.html.ALLOWED_URI_REGEXP;
    assert(Object.isFrozen(loaded));
    const native = { ...profiles.html, ALLOWED_URI_REGEXP: /^https:\/\/allowed[.]example[.]invalid\//i };
    const links =
      '<a href="https://ALLOWED.example.invalid/yes">yes</a><a href="https://other.example.invalid/no">no</a>';
    const sanitize = (service: Sanitizer.DomSanitizer) => service.sanitizeWithProfile(links, 'html');
    const expected = await withSanitizer(
      { dompurify: { ...config.dompurify, profiles: { ...profiles, html: native } } },
      sanitize
    );
    assert(expected.includes('ALLOWED.example.invalid') && !expected.includes('other.example.invalid'));
    assert.equal(await withSanitizer(config, sanitize), expected);
    assert.equal(profiles.html.ALLOWED_URI_REGEXP, loaded);
    assert.deepEqual(loaded, rule);
  });

  it('uses the DOMPurify default for malformed direct Sails URI rules', async () => {
    const links =
      '<a href="https://example.invalid/">safe</a><a href="mailto:test@example.invalid">mail</a><a href="javascript:alert(1)">unsafe</a>';
    const sanitize = (html: object) =>
      withSanitizer({ dompurify: { ...dompurify, profiles: { html } } }, service => service.sanitizeWithProfile(links, 'html'));
    const expected = await sanitize({});
    assert.equal(
      expected,
      '<a href="https://example.invalid/">safe</a><a href="mailto:test@example.invalid">mail</a><a>unsafe</a>'
    );
    const unexpectedRead = () => {
      throw new Error('URI data must not invoke accessors or coerce objects');
    };
    for (const rule of [
      '^https:',
      {},
      { flags: 'i' },
      [],
      { source: 1 },
      { source: { toString: unexpectedRead } },
      { source: '^https:', flags: [] },
      { source: '^https:', flags: 'g' },
      { source: '^https:', flags: 'y' },
      { source: '^https:', flags: 'ii' },
      { source: '[' },
      { source: 'a'.repeat(4097) },
      { source: '.*', extra: true },
      Object.create({ source: '.*' }),
      Object.defineProperty({}, 'source', { get: unexpectedRead }),
      Object.defineProperty({ source: '.*' }, 'flags', { get: unexpectedRead }),
    ]) {
      assert.equal(await sanitize({ ALLOWED_URI_REGEXP: rule }), expected);
    }
  });

  it('accepts frozen direct Sails URI data without flags at the source length limit', async () => {
    const source = 'a'.repeat(4096);
    const rule = Object.freeze({ source });
    const links = `<a href="https://allowed.example.invalid/${source}">yes</a><a href="https://other.example.invalid/">no</a>`;
    const sanitize = (expression: RegExp | typeof rule) =>
      withSanitizer({ dompurify: { ...dompurify, profiles: { html: { ALLOWED_URI_REGEXP: expression } } } }, service =>
        service.sanitizeWithProfile(links, 'html')
      );
    const expected = await sanitize(new RegExp(source));
    assert(expected.includes('allowed.example.invalid') && !expected.includes('other.example.invalid'));
    assert.equal(await sanitize(rule), expected);
    assert.deepEqual(rule, { source });
  });

  it('rejects invalid URI sources and stateful flags during startup', async () => {
    for (const rule of [
      { source: '[', flags: 'i' },
      { source: 'a', flags: 'g' },
    ]) {
      await assert.rejects(
        load({ dompurify: { profiles: { html: { ALLOWED_URI_REGEXP: rule } } } }),
        ConfigurationError
      );
    }
  });

  it('retains institution feature flags used by navigation', async () => {
    for (const workspaces of [true, false]) {
      const { appmode } = await load({ appmode: { institution: { workspaces } } });
      const menu = {
        items: [
          { labelKey: 'workspaces', href: '/workspaces', requiresAuth: false, featureFlag: 'institution.workspaces' },
        ],
        showSearch: false,
      };
      const navigation = new Navigation.Navigation({
        context: { isAuthenticated: false, user: null, currentPath: '/', brand: null, brandPortalPath: '/default/rdmp' },
        configuration: { menu }, appmode, log: nothingLogger, translate: key => key, hasRole: () => false,
      });
      const result = await navigation.resolveMenu();
      assert.equal(result.showSearch, false);
      assert.equal(result.items.length, workspaces ? 1 : 0);
    }
  });

  it('accepts native Mongo index declarations', async () => {
    const config = await load({
      storage: {
        mongodb: {
          indices: [{ key: { 'metadata.title': 'text' }, name: 'institution-title', sparse: true }],
          deletedRecordIndices: [],
          recordIdentityIndices: [{ key: { redboxOid: 1 }, unique: true }],
        },
      },
    });
    assert.equal(config.storage.mongodb?.indices?.[0].name, 'institution-title');
  });

  it('accepts uppercase API methods used by baseline fixtures', async () => {
    const config = await load({ record: { api: { search: { method: 'GET' } } } });
    assert.equal(config.record.api.search.method, 'GET');
  });

  it('accepts native Mongo session serialization settings', async () => {
    const config = await load({ redboxSession: { stringify: false } });
    assert.equal(config.redboxSession.stringify, false);
  });

  const loadEmail = (emailnotification: unknown) => load({ emailnotification });

  it('accepts sparse email templates and native transport data without changing fallback behavior', async () => {
    const { emailnotification } = await loadEmail({
      templates: { institution: { subject: 'Institution subject' } },
      settings: { serverOptions: { jsonTransport: true } },
      defaults: {
        cc: 'copy@example.invalid',
        bcc: 'blind@example.invalid',
        otherSendOptions: { replyTo: 'reply@example.invalid' },
      },
    });
    const definition = emailTemplateDefinition('institution', emailnotification);
    assert.equal(definition.fileName, 'institution');
    assert.equal(definition.format, emailnotification.defaults.format);
    const unexpected = (): never => assert.fail('Unexpected email delivery or template lookup');
    const properties = new Services.Email({
      config: emailnotification, log: nothingLogger, templateContext: {}, brand: unexpected,
      resolveTemplate: unexpected, enrich: unexpected, sanitize: unexpected, resolveHook: unexpected,
    }).evaluateProperties({ template: 'institution' });
    assert.equal(properties.subject, 'Institution subject');
    assert.equal(properties.cc, 'copy@example.invalid');
    assert.equal(properties.bcc, 'blind@example.invalid');
    assert.equal(emailnotification.defaults.otherSendOptions?.replyTo, 'reply@example.invalid');
    const { serverOptions } = emailnotification.settings;
    assert(typeof serverOptions !== 'string');
    assert.equal(serverOptions.jsonTransport, true);
    const transport = createTransport(serverOptions);
    try {
      assert.equal(transport.transporter.name, 'JSONTransport');
    } finally {
      transport.close();
    }
  });

  for (const [url, port, secure] of [
    ['smtp://mail.example.invalid:2525?secure=false', 2525, false],
    ['smtps://mail.example.invalid:465', 465, true],
  ] as const) {
    it(`retains native email URL transport ${url.split(':')[0]}`, async () => {
      const config = await loadEmail({ settings: { serverOptions: url } });
      const serverOptions = config.emailnotification.settings.serverOptions;
      assert.equal(serverOptions, url);
      assert(typeof serverOptions === 'string');
      const transport = createTransport(serverOptions);
      try {
        const nativeTransport = transport.transporter;
        assert(nativeTransport instanceof SMTPTransport);
        const nativeOptions = nativeTransport.options;
        assert.equal(nativeOptions.host, 'mail.example.invalid');
        assert.equal(nativeOptions.port, port);
        assert.equal(nativeOptions.secure, secure);
      } finally {
        transport.close();
      }
    });
  }

  for (const [name, invalid] of Object.entries({
    'SMTP host': { settings: { serverOptions: { host: 1 } } },
    'SMTP port': { settings: { serverOptions: { port: '25' } } },
    'SMTP security': { settings: { serverOptions: { secure: 'false' } } },
    'TLS verification': { settings: { serverOptions: { tls: { rejectUnauthorized: 'true' } } } },
    authentication: { settings: { serverOptions: { auth: { user: false, pass: 'fixture' } } } },
    'transport array': { settings: { serverOptions: [] } },
    'executable transport option': { settings: { serverOptions: { custom: () => true } } },
    'executable send option': { defaults: { otherSendOptions: { custom: () => true } } },
    'send options array': { defaults: { otherSendOptions: [] } },
    cc: { defaults: { cc: false } },
    bcc: { defaults: { bcc: 1 } },
    'template filename': { templates: { institution: { template: 1 } } },
    'template format': { templates: { institution: { format: 'binary' } } },
    'template description': { templates: { institution: { description: false } } },
    'exposed paths': { settings: { exposedConfigPaths: [{}] } },
    'body size': { settings: { maxBodyBytes: '10' } },
    'preview size': { settings: { maxPreviewContextBytes: '10' } },
    'history limit': { settings: { historyMaxVersions: false } },
    'nesting limit': { settings: { maxTemplateNesting: '10' } },
  })) {
    it(`rejects invalid email ${name}`, async () => {
      await assert.rejects(loadEmail(invalid), ConfigurationError);
    });
  }

  const loadOidc = async (oidc: unknown) => {
    const config = { brandingConfigurationDefaults: { auth: { active: ['oidc'], oidc } } };
    const before = structuredClone(config);
    const startup = await loadPortalConfiguration({
      env: { REDBOX_SESSION_SECRET: 'fixture-configuration-secret-at-least-32-characters' },
      extensions: { providers: [{ name: 'institution', root: __dirname, declaration: { apiVersion: 1, config } }] },
    });
    assert.deepEqual(config, before);
    assert(!Object.isFrozen(oidc));
    const auth = startup.brandingConfigurationDefaults.auth;
    assert(Object.isFrozen(auth.oidc));
    return auth;
  };

  it('keeps named OIDC identifiers as unrestricted configured strings', async () => {
    for (const identifier of ['research.local', 'urn:institution:oidc', 'Université']) {
      const { oidc } = await loadOidc({ identifier });
      assert(oidc && !Array.isArray(oidc));
      assert.equal(oidc.identifier, identifier);
      assert.equal(oidc.discoverAttemptsMax, 5);
    }
  });

  const issuer = {
    issuer: 'https://id.example.invalid',
    authorization_endpoint: 'https://id.example.invalid/authorize',
    token_endpoint: 'https://id.example.invalid/token',
    jwks_uri: 'https://id.example.invalid/keys',
    code_challenge_methods_supported: ['S256'],
  };
  const client = { client_id: 'institution', redirect_uris: ['https://portal.example.invalid/user/login_oidc'] };
  const claims = { userinfo: { email: { essential: true } } };
  const provider = {
    userInfoSource: 'tokenset_claims',
    claimMappingOptions: { usernameToLowercase: true },
    postHookTimeoutMs: 28000,
    opts: { issuer, client, params: { scope: 'openid profile', claims } },
  };

  it('accepts sparse OIDC lists with string and metadata issuers without adding provider defaults', async () => {
    const providers = [{ opts: { issuer: issuer.issuer, client } }, { opts: { issuer, client, params: {} } }];
    assert.deepEqual((await loadOidc(providers)).oidc, providers);
  });

  async function register(auth: Awaited<ReturnType<typeof loadOidc>>) {
    const passport = new Passport();
    const use = sinon.spy(passport, 'use');
    const unexpected = (): never => assert.fail('Registration must not access account data');
    const accounts = new AuthenticationAccounts({
      log: nothingLogger, repository: { one: unexpected, create: unexpected, update: unexpected,
        replaceMemberships: unexpected, verifyPassword: unexpected },
      defaultBrand: unexpected, getBrand: unexpected, authConfig: unexpected, defaultAuthenticatedRole: unexpected,
      nestedRoles: unexpected, authorizedEmails: unexpected, resolveHook: unexpected, event: unexpected,
    });
    for (const entry of Array.isArray(auth.oidc) ? auth.oidc : [auth.oidc])
      assert.equal(typeof entry.opts.issuer, 'object', 'Never perform discovery in this suite');
    assert.equal(use.callCount, 0);
    await installOidcAuthentication({ passport, accounts, config: auth, brand: unexpected });
    assert(use.called, 'The awaited installer must publish the strategies');
    const request = httpPolicyFixture().req;
    return use.getCalls().map(call => {
      const [name, strategy] = Array.from<unknown>(call.args);
      assert.equal(typeof name, 'string');
      assert(strategy && typeof strategy === 'object' && 'authorizationRequestParams' in strategy);
      const authorize = strategy.authorizationRequestParams;
      assert(typeof authorize === 'function');
      const params = () => {
        const result: unknown = authorize.call(strategy, request, { prompt: 'login' });
        assert(result instanceof URLSearchParams);
        return result;
      };
      const first = params();
      assert.equal(first.get('claims'), JSON.stringify(claims));
      assert.equal(first.get('prompt'), 'login');
      assert(first.get('state'));
      assert.notEqual(first.get('state'), params().get('state'));
      return name;
    });
  }

  it('registers the default OIDC strategy from static metadata with claims and fresh state', async () => {
    const auth = await loadOidc(provider);
    assert(!Array.isArray(auth.oidc));
    assert.equal(auth.oidc.claimMappingOptions?.usernameToLowercase, true);
    assert.equal(auth.oidc.postHookTimeoutMs, provider.postHookTimeoutMs);
    assert.equal(auth.oidc.userInfoSource, provider.userInfoSource);
    assert.equal(auth.oidc.opts.params?.scope, provider.opts.params.scope);
    assert.deepEqual(await register(auth), ['oidc']);
  });

  it('registers named OIDC list entries only with positive attempts', async () => {
    const providers = [
      { ...provider, identifier: 'omitted' },
      { ...provider, identifier: 'disabled', discoverAttemptsMax: 0 },
      { ...provider, identifier: 'first', discoverAttemptsMax: 1 },
      { ...provider, identifier: 'second', discoverAttemptsMax: 1 },
    ];
    const auth = await loadOidc(providers);
    assert.deepEqual(auth.oidc, providers);
    assert.deepEqual(await register(auth), ['oidc-first', 'oidc-second']);
  });

  for (const [name, invalid] of Object.entries({
    identifier: { identifier: 42 },
    source: { userInfoSource: false },
    claims: { opts: { params: { claims: 42 } } },
    attempts: { discoverAttemptsMax: '1' },
    normalization: { claimMappingOptions: { usernameToLowercase: 'true' } },
    timeout: { postHookTimeoutMs: '1000' },
    redirects: { opts: { client: { redirect_uris: [false] } } },
    'list options': [{ identifier: 'missing' }],
    'list issuer': [{ opts: { client } }],
    'metadata issuer': [{ opts: { issuer: {}, client } }],
    'client ID': [{ opts: { issuer, client: {} } }],
    'list scope': [{ opts: { issuer, client, params: { scope: false } } }],
    'list claims': [provider, { opts: { issuer, client, params: { claims: [] } } }],
  })) {
    it(`rejects invalid OIDC ${name}`, async () => {
      await assert.rejects(loadOidc(invalid), ConfigurationError);
    });
  }

  function nativeOidc(oidc: OidcAuthConfig | OidcAuthConfig[]) {
    return prepareNativeIdentityProviders({
      config: { active: ['oidc'], oidc },
      get accounts(): never { return assert.fail('OIDC initiation must not access accounts'); },
      brand: () => assert.fail('OIDC initiation must not resolve a brand'),
    });
  }

  it('selects only positive-attempt list entries and retains single-provider defaults on Fastify', async () => {
    const list = await nativeOidc([
      { ...provider, identifier: 'omitted' },
      { ...provider, identifier: 'zero', discoverAttemptsMax: 0 },
      { ...provider, identifier: 'negative', discoverAttemptsMax: -1 },
      { ...provider, identifier: 'enabled', discoverAttemptsMax: 1 },
    ]);
    const single = await nativeOidc(provider);
    const zero = await nativeOidc({ ...provider, discoverAttemptsMax: 0 });
    const app = fastify();
    try {
      app.get('/', async request => {
        Object.defineProperty(request, 'session', { value: {} });
        await assert.rejects(list.begin(request, 'omitted'), /Unknown OIDC provider/);
        await assert.rejects(list.begin(request, 'zero'), /Unknown OIDC provider/);
        await assert.rejects(list.callback(request, 'negative'), /Unknown OIDC provider/);
        await assert.rejects(list.begin(request, undefined), /Unknown OIDC provider/);
        const clientId = (url: string) => new URL(url).searchParams.get('client_id');
        return [
          clientId(await list.begin(request, 'enabled')),
          clientId(await single.begin(request, undefined)),
          clientId(await zero.begin(request, undefined)),
        ];
      });
      const response = await app.inject({ method: 'GET', url: '/' });
      assert.equal(response.statusCode, 200, response.body);
      assert.deepEqual(response.json<unknown>(), [client.client_id, client.client_id, client.client_id]);
    } finally {
      await app.close();
    }
  });

  it('skips disabled OIDC list entries before client setup and still validates active providers', async () => {
    const invalid = { ...provider, opts: { issuer, client: {} } };
    await nativeOidc([invalid, { ...invalid, discoverAttemptsMax: 0 }]);
    await assert.rejects(nativeOidc([{ ...invalid, discoverAttemptsMax: 1 }]), /OIDC client_id is required/);
    await assert.rejects(nativeOidc(invalid), /OIDC client_id is required/);
    await assert.rejects(nativeOidc([]), /OIDC is active without provider configuration/);
  });
});
