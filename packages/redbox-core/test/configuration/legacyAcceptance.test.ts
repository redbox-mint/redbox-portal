import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ejs from 'ejs';
import { of } from 'rxjs';
import { Controllers } from '../../src/controllers/webservice/RecordController';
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
import { Services as UserServices } from '../../src/services/UsersService';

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

  async function withGlobals<T>(values: Record<string, unknown>, action: () => T | Promise<T>): Promise<T> {
    const previous = Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    try {
      for (const [key, value] of Object.entries(values)) {
        Object.defineProperty(globalThis, key, { configurable: true, value });
      }
      return await action();
    } finally {
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  }

  it('restores absent and accessor globals after a consumer fails', async () => {
    await withGlobals({ sails: undefined, _: undefined }, async () => {
      Reflect.deleteProperty(globalThis, 'sails');
      const get = () => lodash;
      Object.defineProperty(globalThis, '_', { configurable: true, enumerable: true, get });
      const before = Object.getOwnPropertyDescriptor(globalThis, '_');
      await assert.rejects(
        withGlobals({ sails: {}, _: lodash }, async () => {
          throw new Error('consumer failed');
        }),
        /consumer failed/
      );
      assert.equal(Object.getOwnPropertyDescriptor(globalThis, 'sails'), undefined);
      assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, '_'), before);
    });
  });

  function recordRequest(rows?: number) {
    return {
      user: { username: 'tester', roles: [] },
      isAuthenticated: () => true,
      headers: { 'x-redbox-api-version': '2.0' },
      session: { branding: 'default' },
      query: {},
      apiRequest: {
        params: { recordType: 'dataset' },
        headers: {},
        query: rows === undefined ? {} : { rows },
        body: { title: 'Example' },
      },
    } as unknown as Sails.Req;
  }

  function recordResponse() {
    const headers: Record<string, string> = {};
    const statuses: number[] = [];
    const bodies: unknown[] = [];
    const response = {
      set(fields: Record<string, string>) {
        Object.assign(headers, fields);
        return this;
      },
      status(code: number) {
        statuses.push(code);
        return this;
      },
      json(body: unknown) {
        bodies.push(body);
        return this;
      },
    } as unknown as Sails.Res;
    return { response, headers, statuses, bodies };
  }

  function withRecordController(config: object, action: (controller: Controllers.Record) => Promise<void>) {
    return withGlobals(
      {
        _: lodash,
        sails: { config, log: nothingLogger },
        BrandingService: {
          getBrand: () => ({ id: 'brand', name: 'default' }),
          getBrandAndPortalPath: () => '/default/rdmp',
          getPortalFromReq: () => 'rdmp',
        },
        RecordTypesService: { get: () => of({ name: 'dataset' }) },
        TranslationService: { t: (key: string) => key },
      },
      () => action(Object.create(Controllers.Record.prototype))
    );
  }

  for (const rootContext of ['', '/research']) {
    it(`binds the canonical creation Location base (${rootContext || 'root'})`, async () => {
      const appUrl = 'https://portal.example.invalid' + rootContext;
      const config = await load(convertLegacyDeployment({ appUrl, http: { rootContext } }).values);
      assert.equal(config.server.publicUrl, appUrl);
      assert.equal(config.server.rootContext, rootContext);

      // The Sails host still reads appUrl independently of the converted server settings.
      await withRecordController({ ...config, appUrl }, async controller => {
        const saved = Object.assign(new RecordSaveResponse('00000000-0000-4000-8000-000000000000'), {
          oid: 'saved-id',
          outcome: 'saved',
          success: true,
        });
        Object.assign(controller, { RecordsService: { create: async () => saved } });
        const result = recordResponse();
        controller.create(recordRequest(), result.response);
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(result.statuses, [201]);
        assert.equal(result.headers.Location, appUrl + '/default/rdmp/api/records/metadata/saved-id');
      });
    });
  }

  it('uses the independent API limit, including its baseline default of 20', async () => {
    for (const limit of [20, 7]) {
      const config = await load(limit === 20 ? {} : { api: { max_requests: limit } });
      assert.equal(config.api.max_requests, limit);
      assert.equal(config.record.search.maxRecordsPerPage, 1_000_000);
      await withRecordController(config, async controller => {
        const reads: [string, number][] = [];
        const read = (name: string) => async (_state: unknown, _type: unknown, _start: unknown, rows: number) => {
          reads.push([name, rows]);
          return { totalItems: 0, items: [] };
        };
        Object.assign(controller, {
          RecordsService: { getRecords: read('listRecords'), getDeletedRecords: read('listDeletedRecords') },
        });
        for (const method of ['listRecords', 'listDeletedRecords'] as const) {
          reads.length = 0;
          const result = recordResponse();
          await controller[method](recordRequest(limit), result.response);
          assert.deepEqual(result.statuses, [200]);
          assert.deepEqual(lodash.get(result.bodies[0], 'data.records'), []);
          assert.deepEqual(reads, [[method, limit]]);
          await controller[method](recordRequest(limit + 1), result.response);
          assert.deepEqual(result.statuses, [200, 400]);
          assert.deepEqual(reads, [[method, limit]]);
        }
      });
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
        async getAncestorChain(_brand: string, ref: string, notation: string) {
          calls.push(ref + '/' + notation);
          return [{ id: notation }];
        },
        async getChildren() {
          calls.push('children');
          return { entries: [], meta: { total: 0 } };
        },
      };
      await withGlobals({ sails: { config, log: nothingLogger }, VocabularyService: vocabulary }, async () => {
        const service = new Prehydrate.FormPayloadPrehydrateService(nothingLogger);
        assert.deepEqual(service.extractTargets(formConfig), [
          { vocabRef: 'anzsrc', selectedValues: [{ notation: '01', genealogy: undefined }] },
        ]);
        const payload = await service.build({ branding: 'default', formConfig });
        assert.deepEqual(calls, enabled ? ['anzsrc/01', 'children'] : []);
        if (enabled) assert.deepEqual(payload?.vocabTrees?.anzsrc.selectedNotations, ['01']);
        else assert.equal(payload, undefined);
      });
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
        _: lodash,
        sails: { config: { ...config, appUrl: config.server.publicUrl, startupMinute: 123 } },
        req: { session: { branding: 'institution', portal: 'rdmp' } },
        lang,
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
        sails: { config: { ...config, startupMinute: 123 } },
        BrandingService: {
          getRootContext: () => '/research',
          getBrandNameFromReq: () => 'default',
          hasActiveCustomTypeface: () => true,
        },
        TranslationService: { t: (key: string) => key },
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

  function withSanitizer<T>(config: unknown, action: (service: Sanitizer.DomSanitizer) => T) {
    return withGlobals({ _: lodash, sails: { config, log: nothingLogger } }, () =>
      action(new Sanitizer.DomSanitizer())
    );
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
      withSanitizer({ dompurify: { profiles: { html } } }, service => service.sanitizeWithProfile(links, 'html'));
    const expected = await sanitize({});
    assert(
      expected.includes('https://example.invalid/') && expected.includes('mailto:') && !expected.includes('javascript:')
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
      withSanitizer({ dompurify: { profiles: { html: { ALLOWED_URI_REGEXP: expression } } } }, service =>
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
      await withGlobals(
        {
          _: lodash,
          sails: { config: { appmode, brandingAware: () => ({ menu }) }, log: nothingLogger },
          BrandingService: {
            getBrandNameFromReq: () => 'default',
            getBrand: () => null,
            getBrandAndPortalPath: () => '/default/rdmp',
          },
          TranslationService: { t: (key: string) => key },
        },
        async () => {
          const request: Sails.Req = Object.create(null);
          Object.assign(request, { path: '/', isAuthenticated: () => false, user: null });
          const result = await new Navigation.Navigation().resolveMenu(request);
          assert.equal(result.showSearch, false);
          assert.equal(result.items.length, workspaces ? 1 : 0);
        }
      );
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
    const previous = ['_', 'sails'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    try {
      Object.defineProperty(globalThis, '_', { configurable: true, value: lodash });
      Object.defineProperty(globalThis, 'sails', {
        configurable: true,
        value: { config: { emailnotification }, log: nothingLogger },
      });
      const definition = emailTemplateDefinition('institution');
      assert.equal(definition.fileName, 'institution');
      assert.equal(definition.format, emailnotification.defaults.format);
      const properties = new Services.Email(nothingLogger).evaluateProperties({ template: 'institution' });
      assert.equal(properties.subject, 'Institution subject');
      assert.equal(properties.cc, 'copy@example.invalid');
      assert.equal(properties.bcc, 'blind@example.invalid');
    } finally {
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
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

  class RegistrationUsers extends UserServices.Users {
    register() {
      this.openIdConnectAuth();
    }
  }

  type Strategy = {
    authorizationRequestParams(request: object, options: { prompt: string }): URLSearchParams;
  };

  async function register(auth: Awaited<ReturnType<typeof loadOidc>>) {
    const strategies: [string, Strategy][] = [];
    let ready: (() => Promise<void>) | undefined;
    const globals = {
      _: lodash,
      ConfigService: { getBrand: () => auth },
      BrandingService: { getDefault: () => ({ name: 'default' }) },
      sails: {
        log: nothingLogger,
        on(event: string, callback: () => Promise<void>) {
          assert.equal(event, 'ready');
          ready = callback;
        },
        config: { passport: { use: (name: string, strategy: Strategy) => strategies.push([name, strategy]) } },
      },
    };
    const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    try {
      for (const [key, value] of Object.entries(globals))
        Object.defineProperty(globalThis, key, { configurable: true, value });
      new RegistrationUsers().register();
      assert(ready);
      await ready();
      return strategies.map(([name, strategy]) => {
        const params = () => strategy.authorizationRequestParams({}, { prompt: 'login' });
        const first = params();
        assert.equal(first.get('claims'), JSON.stringify(claims));
        assert.equal(first.get('prompt'), 'login');
        assert(first.get('state'));
        assert.notEqual(first.get('state'), params().get('state'));
        return name;
      });
    } finally {
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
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

  it('registers named OIDC list entries only with positive attempts on Sails', async () => {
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
});
