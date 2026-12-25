import * as Effect from 'effect/Effect';
import { Observable } from 'rxjs';
import _ from 'lodash';
const hooks = new Map<string, unknown>();
const collaborators: any = {};
import {createSinonStubLogger} from "../logger.test";

let expect: Chai.ExpectStatic;
import("chai").then(mod => expect = mod.expect);
import * as sinon from 'sinon';
import { installRepositoryFixtures, restoreRepositoryFixtures, createDomainFixture } from './testHelper';
import nodemailer = require('nodemailer');
import * as fs from 'graceful-fs';
import * as os from 'os';
import * as path from 'path';
import { of, firstValueFrom } from 'rxjs';

describe('EmailService', function() {
  let fixture: any;
  let EmailService: any;
  let transportStub: any;
  let retained: Promise<unknown>[];
  let active: number;
  async function runAcceptedWork<T>(work: () => Promise<T>) {
    active++;
    try { return await work(); } finally { active--; }
  }

  beforeEach(function() {
    fixture = createDomainFixture({
      config: {
        appPath: '/app',
        emailnotification: {
          defaults: {
            subject: 'Default Subject',
            from: 'default@example.com',
            format: 'text',
            cc: '',
            bcc: '',
            otherSendOptions: {}
          },
          settings: {
            enabled: true,
            templateDir: '/app/templates/',
            serverOptions: { jsonTransport: true }
          },
          templates: {
            'test-template': {
              subject: 'Template Subject'
            }
          }
        }
      },
      log: createSinonStubLogger(sinon),
    });

    installRepositoryFixtures();

    // Stub the CommonJS export rather than a non-configurable namespace binding.
    transportStub = {
      sendMail: sinon.stub().resolves({ messageId: '123' })
    };
    sinon.stub(nodemailer, 'createTransport').returns(transportStub);

    // Mock fs - SKIPPED
    /*
    if ((fs.readFileSync as any).restore) (fs.readFileSync as any).restore();
    sinon.stub(fs, 'readFileSync').callThrough();
    */

    const { Services } = require('../../src/integrations/Email');
    hooks.clear();
    retained = [];
    active = 0;
    EmailService = new Services.Email({ config: fixture.config.emailnotification, log: fixture.log, templateContext: { get branding() { return collaborators.BrandingService; } }, resolveHook: (name: string) => hooks.get(name), runAcceptedWork, retainFollowup: (work: Promise<unknown>) => retained.push(work) });
  });

  afterEach(function() {
    restoreRepositoryFixtures();
    // if ((nodemailer.createTransport as any).restore) (nodemailer.createTransport as any).restore();
    // if ((fs.readFileSync as any).restore) (fs.readFileSync as any).restore();
    // if ((ejs.render as any).restore) (ejs.render as any).restore();
    sinon.restore();
  });

  afterEach(function() {
    restoreRepositoryFixtures();
    // if ((nodemailer.createTransport as any).restore) (nodemailer.createTransport as any).restore();
    // if ((fs.readFileSync as any).restore) (fs.readFileSync as any).restore();
    sinon.restore();
  });

  describe('sendMessage', function() {
    it('should send email successfully without mutating caller options', async function() {
      const options = { replyTo: 'support@example.com', headers: { 'X-Test': 'value' } };
      const original = _.cloneDeep(options);
      const result = await firstValueFrom(EmailService.sendMessage(
        'to@example.com', 'Body', 'Subject', 'from@example.com', 'text', '', '', options
      ));

      expect(result).to.have.property('success', true);
      expect(options).to.deep.equal(original);
    });

    it('should not mutate defaults or leak message fields into subsequent sends', async function() {
      const defaults = fixture.config.emailnotification.defaults.otherSendOptions;
      defaults.replyTo = 'default-reply@example.com';
      const original = _.cloneDeep(defaults);
      expect(await firstValueFrom(EmailService.sendMessage('first@example.com', 'First body', 'First subject')))
        .to.have.property('success', true);
      expect(defaults).to.deep.equal(original);
      expect(await firstValueFrom(EmailService.sendMessage(
        'override@example.com', 'Override body', 'Override subject', undefined, undefined, undefined, undefined,
        { replyTo: 'request-reply@example.com' }
      ))).to.have.property('success', true);
      expect(await firstValueFrom(EmailService.sendMessage('second@example.com', 'Second body', 'Second subject')))
        .to.have.property('success', true);
      expect(defaults).to.deep.equal(original);

      expect(transportStub.sendMail.callCount).to.equal(3);
      expect(transportStub.sendMail.firstCall.args[0]).to.deep.include({
        to: 'first@example.com', subject: 'First subject', replyTo: 'default-reply@example.com'
      });
      expect(transportStub.sendMail.secondCall.args[0]).to.deep.include({
        to: 'override@example.com', subject: 'Override subject', replyTo: 'request-reply@example.com'
      });
      expect(transportStub.sendMail.thirdCall.args[0]).to.deep.include({
        to: 'second@example.com', subject: 'Second subject', replyTo: 'default-reply@example.com'
      });
    });
  });

  describe('buildFromTemplate', function() {
    // graceful-fs makes fs.readFileSync non-configurable, so we exercise the real
    // file read against a temporary template directory instead of stubbing fs.
    let tmpDir: string;

    beforeEach(function() {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emailtpl-'));
      fixture.config.emailnotification.settings.templateDir = tmpDir + path.sep;
    });

    afterEach(function() {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    function notify(...names: string[]) {
      fs.writeFileSync(path.join(tmpDir, 'test-template.hbs'), 'Notification');
      return EmailService.sendRecordNotification('oid-1', {}, {
        forceRun: true, template: 'test-template', to: 'to@example.com',
        onNotifySuccess: names.map(name => ({ function: name })),
      }, {}, {});
    }

    it('owns the returned Effect through settlement and continues after an observed asynchronous failure', async function() {
      let enter!: () => void;
      let release!: () => void;
      const entered = new Promise<void>(resolve => { enter = resolve; });
      const gate = new Promise<void>(resolve => { release = resolve; });
      const order: string[] = [];
      hooks.set('effect', () => Effect.promise(async () => {
        enter();
        await gate;
        order.push('effect');
      }));
      hooks.set('reject', async () => { order.push('reject'); throw new Error('private failure'); });
      hooks.set('stream', () => new Observable(subscriber => {
        subscriber.next(true);
        return () => { order.push('teardown'); };
      }));
      hooks.set('last', () => { order.push('last'); });
      const sending = notify('effect', 'reject', 'stream', 'last');
      try {
        await Promise.race([entered, sending.then(() => { throw new Error('Effect was bypassed'); })]);
        expect(active).to.equal(1);
        expect(retained).to.have.length(1);
        expect(order).to.deep.equal([]);
      } finally {
        release();
        await sending;
      }
      expect(retained).to.have.length(4);
      await Promise.all(retained);
      expect(active).to.equal(0);
      expect(order).to.deep.equal(['effect', 'reject', 'teardown', 'last']);
    });

    for (const wrapped of [true, false]) {
      it('propagates synchronous callback throws with accepted work ' + wrapped, async function() {
        if (!wrapped) delete EmailService.input.runAcceptedWork;
        const failure = new Error('callback failed');
        let continued = false;
        hooks.set('throw', () => { throw failure; });
        hooks.set('later', () => { continued = true; });
        expect(await notify('throw', 'later').catch((error: unknown) => error)).to.equal(failure);
        await Promise.all(retained);
        expect(continued).to.equal(false);
        expect(active).to.equal(0);
      });
    }

    it('should read and render a Handlebars template', async function() {
      fs.writeFileSync(path.join(tmpDir, 'greeting.hbs'), '<p>Hello {{name}}</p>');

      const result = await EmailService.buildFromTemplateAsync('greeting', { name: 'World' });

      expect(result.status).to.equal(200);
      expect(result.body).to.equal('<p>Hello World</p>');
    });

    it('should render shared helpers (pluck + join)', async function() {
      fs.writeFileSync(path.join(tmpDir, 'creators.hbs'), '{{join (pluck creators "email") ","}}');

      const result = await EmailService.buildFromTemplateAsync('creators', {
        creators: [{ email: 'a@x' }, { email: 'b@x' }],
      });

      expect(result.status).to.equal(200);
      expect(result.body).to.equal('a@x,b@x');
    });

    it('should fail when required template data is missing', async function() {
      fs.writeFileSync(path.join(tmpDir, 'required.hbs'), '<p>Hello {{name}}</p>');

      const result = await EmailService.buildFromTemplateAsync('required', {});

      expect(result.status).to.equal(500);
      expect(result.body).to.equal('Templating error.');
    });

    it('should allow missing data in guarded optional blocks', async function() {
      fs.writeFileSync(path.join(tmpDir, 'optional.hbs'), '{{#if nickname}}<p>{{nickname}}</p>{{/if}}');

      const result = await EmailService.buildFromTemplateAsync('optional', {});

      expect(result.status).to.equal(200);
      expect(result.body).to.equal('');
    });

    it('should handle read error for a missing template', async function() {
      const result = await EmailService.buildFromTemplateAsync('does-not-exist', {});

      expect(result.status).to.equal(500);
      expect(result.body).to.equal('Templating error.');
    });
  });

  describe('runTemplate', function() {
    it('should run Handlebars template', function() {
      const template = 'Hello {{name}}';
      const variables = { name: 'World' };

      const result = EmailService.runTemplate(template, variables);

      expect(result).to.equal('Hello World');
    });

    it('should return string as is if no template tags', function() {
      const result = EmailService.runTemplate('Hello World', {});
      expect(result).to.equal('Hello World');
    });
  });

  describe('evaluateProperties', function() {
    it('should evaluate properties with defaults', function() {
      const options = { msgTo: 'test@example.com' };
      const config = {};
      const templateData = {};

      const result = EmailService.evaluateProperties(options, config, templateData);

      expect(result.to).to.equal('test@example.com');
      expect(result.toRendered).to.equal('test@example.com');
      expect(result.from).to.equal('default@example.com');
    });

    it('should render properties with templates', function() {
      const options = { msgTo: 'user_{{id}}@example.com' };
      const templateData = { id: '123' };

      const result = EmailService.evaluateProperties(options, {}, templateData);

      expect(result.toRendered).to.equal('user_123@example.com');
    });
  });

  describe('sendRecordNotification', function() {
    it('should not mutate record notification send options', async function() {
      const record = { id: '1' };
      const options = { template: 'test-template', to: 'to@example.com',
        otherSendOptions: { replyTo: 'record-support@example.com' } };
      const original = _.cloneDeep(options);
      sinon.stub(EmailService, 'metTriggerCondition').returns('true');
      sinon.stub(EmailService, 'buildFromTemplate').returns(of({ status: 200, body: 'Email Body' }));

      expect(await EmailService.sendRecordNotification('oid-1', record, options, {}, {})).to.equal(record);
      expect(options).to.deep.equal(original);
    });

    it('should send notification if condition met', async function() {
      const record = { id: '1', metadata: { title: 'Test' } };
      const options = {
        template: 'test-template',
        to: 'to@example.com',
        triggerCondition: 'true'
      };

      sinon.stub(EmailService, 'metTriggerCondition').returns('true');
      sinon.stub(EmailService, 'buildFromTemplateAsync').resolves({ status: 200, body: 'Email Body' });
      sinon.stub(EmailService, 'sendMessage').returns(of({ success: true, msg: 'sent' }));

      const result = await EmailService.sendRecordNotification('oid-1', record, options, {}, {});

      expect(EmailService.sendMessage.called).to.be.true;
      expect(result).to.deep.equal(record);
    });

    it('should skip if condition not met', async function() {
      const record = { id: '1' };
      const options = { triggerCondition: 'false' };

      sinon.stub(EmailService, 'metTriggerCondition').returns('false');
      sinon.spy(EmailService, 'sendMessage');

      await EmailService.sendRecordNotification('oid-1', record, options, {}, {});

      expect(EmailService.sendMessage.called).to.be.false;
    });
  });
});
