import assert from 'node:assert/strict';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import lodash from 'lodash';
import { createTransport } from 'nodemailer';
import SMTPTransport from 'nodemailer/lib/smtp-transport';
import { ConfigurationError, loadPortalConfiguration } from '../../src/configuration';
import { Services } from '../../src/services/EmailService';
import { emailTemplateDefinition } from '../../src/services/EmailTemplateService';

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
});
