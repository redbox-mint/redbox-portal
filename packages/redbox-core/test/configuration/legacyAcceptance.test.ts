import assert from 'node:assert/strict';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import lodash from 'lodash';
import { createTransport } from 'nodemailer';
import SMTPTransport from 'nodemailer/lib/smtp-transport';
import { ConfigurationError, loadPortalConfiguration } from '../../src/configuration';
import { Services } from '../../src/services/EmailService';
import { emailTemplateDefinition } from '../../src/services/EmailTemplateService';
import { Services as UserServices } from '../../src/services/UsersService';

describe('baseline configuration acceptance and production consumers', () => {
  const load = (emailnotification: unknown) =>
    loadPortalConfiguration({
      env: { REDBOX_SESSION_SECRET: 'fixture-configuration-secret-at-least-32-characters' },
      extensions: {
        providers: [
          {
            name: 'institution',
            root: __dirname,
            declaration: { apiVersion: 1, config: { emailnotification } },
          },
        ],
      },
    });

  it('accepts sparse email templates and native transport data without changing fallback behavior', async () => {
    const { emailnotification } = await load({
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
      const config = await load({ settings: { serverOptions: url } });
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
      await assert.rejects(load(invalid), ConfigurationError);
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
