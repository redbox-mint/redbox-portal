import { EmailMongoFake } from '../helpers/EmailMongoFake';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { compileFunction } from 'node:vm';
import _ from 'lodash';
import Module, { createRequire } from 'node:module';
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript';
import { firstValueFrom } from 'rxjs';
import { Services as EmailServices } from '../../src/services/EmailService';
import { EmailTemplatePreview } from '../../src/services/EmailTemplateAdminService';
import { Services as SanitizerServices } from '../../src/services/DomSanitizerService';
import { dompurify } from '../../src/config/dompurify.config';
import { validateEmailTemplate as validateConfigured } from '../../src/services/EmailTemplateService';
import { emailnotification } from '../../src/config/emailnotification.config';
import { createDomainFixture } from './testHelper';

// Synthetic record covering the fields the bundled core templates read.
const person = (name: string) => ({ text_full_name: name, email: `${name.toLowerCase()}@example.edu` });
const record = {
  oid: 'record-123',
  dateCreated: '2026-01-01T00:00:00.000Z',
  lastSaveDate: '2026-02-01T00:00:00.000Z',
  workflow: { stage: 'draft', stageLabel: 'Draft' },
  metaMetadata: { type: 'rdmp', brandId: 'a', createdBy: 'researcher' },
  metadata: {
    title: 'Representative project',
    dataowner_name: 'Data Owner',
    contributor_ci: person('Investigator'),
    contributor_data_manager: person('Manager'),
    contributor_supervisor: person('Supervisor'),
    creators: [person('Researcher')],
  },
};

// Optional private-hook check. Hook templates are not copied into this public
// repository: point SCU_EMAIL_REPO at a local hook checkout and SCU_EMAIL_FIXTURE
// at a local JSON file providing { record } shaped for that hook's templates.
const scuRepo = process.env.SCU_EMAIL_REPO;
const scuFixture = process.env.SCU_EMAIL_FIXTURE;

describe('Email template compatibility', () => {
  const validateEmailTemplate = (content: Parameters<typeof validateConfigured>[0]) =>
    validateConfigured(content, true, undefined, owner.config.emailnotification);
  let directory: string;
  let owner: any;
  let input: import('../../src/integrations/Email').EmailInput;
  let sanitizer: SanitizerServices.DomSanitizer;
  const unexpected = (): never => { throw new Error('Unexpected compatibility dependency'); };
  function createPreview(email: EmailServices.Email) {
    return new EmailTemplatePreview({
      config: input.config, repository: () => new EmailMongoFake().repository(),
      brand: async id => id === 'a', warn: unexpected,
    }, { integrationConfig: async () => ({}), cleanupFailed: unexpected }, {
      brand: input.brand, email: () => email, storage: unexpected, records: unexpected,
      sanitizeEmail: (body, detail) => sanitizer.sanitizeEmail(body, detail), label: () => undefined,
    });
  }
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'email-compatibility-'));
    owner = createDomainFixture({ config: {
      appUrl: 'https://portal.example.edu',
      emailnotification: { ...emailnotification, settings: { ...emailnotification.settings, templateDir: directory,
        additionalContextRoots: ['scuEmail'] } },
    } });
    owner.config.dompurify = dompurify;
    sanitizer = new SanitizerServices.DomSanitizer({ config: owner.config, log: owner.log });
    input = {
      config: owner.config.emailnotification, templateContext: owner.config, log: owner.log,
      brand: id => ({ id, name: id, css: '', roles: [] }), enrich: unexpected, resolveHook: unexpected,
      resolveTemplate: unexpected, sanitize: body => sanitizer.sanitizeEmail(body),
    };
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('renders all 8 core bodies and selected subjects as supplied files and DB overrides', async () => {
    const sourceDir = join(__dirname, '../../../../views/emailTemplates');
    owner.config.emailnotification.settings.templateDir = sourceDir;
    const data = { name: 'Researcher', data: 'Test payload', oid: 'record-123', record,
      kind: 'failure', title: 'Integration alert', summary: 'An integration alert', severity: 'error', brandId: 'a',
      integrationName: 'Example', integrationAction: 'sync', status: 'failed', redboxOid: 'record-123',
      traceId: 'trace', spanId: 'span', timestamp: '2026-10-01', startedAt: '2026-10-01' };
    const files = readdirSync(sourceDir).filter(file => file.endsWith('.hbs'));
    assert.equal(files.length, 8, 'Update the compatibility expectation when adding templates.');
    const email = new EmailServices.Email(input);
    const admin = createPreview(email);
    owner.config.dompurify = dompurify;
    for (const file of files) {
      const id = file.slice(0, -4);
      const body = readFileSync(join(sourceDir, file), 'utf8');
      const subject = emailnotification.templates[id]?.subject ?? emailnotification.defaults.subject;
      validateEmailTemplate({ body, subject, format: 'html' });
      const supplied = await firstValueFrom(email.buildFromTemplate(id, data, {}));
      assert.equal(supplied.status, 200, `${file}: ${supplied.ex}`);
      assert.ok(String(supplied.body).length > 0);
      input.resolveTemplate = async templateId => ({ templateId, body, subject, format: 'html', source: 'override' });
      const override = await firstValueFrom(email.buildFromTemplate(id, data, { brandId: 'a' }));
      assert.equal(override.status, 200, `${file} override: ${override.ex}`);
      assert.equal(override.body, supplied.body);
      assert.equal(override.subject, supplied.subject);
      const context = await email.buildPreviewContext(id, data, 'a');
      const preview = await admin.preview('a', id, { subject, body, format: 'html' }, JSON.stringify(context));
      assert.deepEqual(preview.diagnostics, []);
      assert.equal(preview.subject, supplied.subject);
      assert.equal(preview.html, sanitizer.sanitizeEmail(String(supplied.body)).sanitized);
    }
  });

  (scuRepo && scuFixture ? it : it.skip)('renders every SCU hook body and configured subject with hook-injected view data for both sources', async () => {
    const fixture = JSON.parse(readFileSync(scuFixture!, 'utf8'));
    const liveConfig = { ...require(join(scuRepo!, 'src/config/emailnotification.ts')).emailnotification };
    // Newer hook versions keep their template registry in scu/notifications/defaults.ts and
    // leave the config map empty; use whichever is populated (in memory only).
    const registryPath = join(scuRepo!, 'src/scu/notifications/defaults.ts');
    if (!Object.keys(liveConfig.templates ?? {}).length && existsSync(registryPath)) {
      liveConfig.templates = require(registryPath).knownEmailTemplates;
    }

    const templates = readdirSync(join(scuRepo!, 'views/emailTemplates')).filter(file => file.endsWith('.hbs')).map(file => ({
      id: file.slice(0, -4), body: readFileSync(join(scuRepo!, 'views/emailTemplates', file), 'utf8'),
      subject: liveConfig.templates[file.slice(0, -4)].subject,
    }));
    assert.ok(templates.length > 0);
    // Execute SCU's actual source/exports. Substitute only its core base import
    // so the private hook inherits this checkout's source rather than a stale installed dist.
    class HookBase extends EmailServices.Email {
      constructor() { super(input); }
      // Older private hooks export the constructed receiver through this method.
      exports() { return this; }
    }
    const hookPath = join(scuRepo!, 'src/api/services/EmailService.ts');
    const hookModule = new Module(hookPath, module);
    const hookRequire = createRequire(hookPath);
    hookModule.require = ((name: string) => name === '@researchdatabox/redbox-core/dist/services/EmailService'
      ? { Services: { ...EmailServices, Email: HookBase } } : hookRequire(name)) as NodeJS.Require;
    const compiled = transpileModule(readFileSync(hookPath, 'utf8'), { compilerOptions: {
      module: ModuleKind.CommonJS, target: ScriptTarget.ES2024, esModuleInterop: true,
    } });
    // Supply the external CommonJS hook's host bindings lexically, scoped to this module.
    const services = owner.collaborators;
    const loadHook = compileFunction(compiled.outputText,
      ['exports', 'require', 'module', '__filename', '__dirname', 'sails', '_'], { filename: hookPath });
    loadHook.call(hookModule.exports, hookModule.exports, hookModule.require.bind(hookModule),
      hookModule, hookPath, dirname(hookPath), { config: owner.config, log: owner.log, services }, _);
    const email: EmailServices.Email = hookModule.exports;
    const data = { record: fixture.record, oid: fixture.record.oid };
    const admin = createPreview(email);
    owner.config.dompurify = dompurify;
    owner.config.emailnotification.templates = Object.fromEntries(templates.map((template: any) =>
      [template.id, { subject: template.subject, template: template.id }]));
    for (const template of templates) {
      writeFileSync(join(directory, `${template.id}.hbs`), template.body);
      validateEmailTemplate({ ...template, format: 'html' });
      const supplied = await firstValueFrom(email.buildFromTemplate(template.id, data, {}));
      assert.equal(supplied.status, 200, `${template.id}: ${supplied.ex}`);
      assert.ok(String(supplied.body).length > 0);
      assert.ok(String(supplied.subject).length > 0);
      input.resolveTemplate = async templateId => ({ templateId, ...template, format: 'html', source: 'override' });
      const override = await firstValueFrom(email.buildFromTemplate(template.id, data, { brandId: 'a' }));
      assert.equal(override.status, 200, `${template.id} override: ${override.ex}`);
      assert.equal(override.body, supplied.body);
      assert.equal(override.subject, supplied.subject);
      const context = await email.buildPreviewContext(template.id, data, 'a');
      assert.ok(context.scuEmail, 'The real SCU display function must run through the async preview hook seam');
      const preview = await admin.preview('a', template.id, { subject: template.subject, body: template.body, format: 'html' }, JSON.stringify(context));
      assert.deepEqual(preview.diagnostics, []);
      assert.equal(preview.subject, supplied.subject);
      assert.equal(preview.html, sanitizer.sanitizeEmail(String(supplied.body)).sanitized);
    }
    // Resolve record-backed editor context with the trusted caller before
    // curation. Rendering edited JSON performs no further server lookups.
    const linked = { redboxOid: 'plan', metaMetadata: { type: 'rdmp', brandId: 'a' },
      metadata: { 'irma-id': { oid: 'activity' }, title: 'Stale title',
        contributor_ci: { name: 'Stale CI', email: 'stale@example.invalid' } } };
    const original = structuredClone(linked);
    const user = { username: 'preview-user' };
    let reads = 0;
    let denied = false;
    services.brandingservice = { getBrandById: () => ({ id: 'a' }) };
    services.recordsservice = { resolveRelatedMetadata: async (_record: unknown, caller: any) => {
      reads++;
      assert.equal(caller.user, user);
      assert.equal(caller.serviceId, 'SCUTriggerService');
      return { primaryActivity: denied ? { status: 'unavailable', records: [] } : {
        status: 'resolved', records: [{ metadata: { title: 'Current Alpha title',
          contributor_ci: { given_name: 'Alice', family_name: 'Alpha' } } }],
      } };
    } };
    const selected = templates.find((template: any) => template.id === 'e01RdmpSubmittedResearcher')!;
    input.resolveTemplate = async templateId => ({ templateId, ...selected, format: 'html', source: 'override' });
    const context = await email.buildPreviewContext(selected.id, { record: linked, oid: 'plan' }, 'a', user);
    assert.equal(Reflect.get(Reflect.get(Object(context.record), 'metadata'), 'title'), 'Current Alpha title');
    assert.equal(Reflect.get(Object(context.scuEmail), 'ciName'), 'Alice Alpha');
    const preview = await admin.preview('a', selected.id, { ...selected, format: 'html' }, JSON.stringify(context));
    assert.deepEqual(preview.diagnostics, []);
    assert.ok(preview.html!.includes('Current Alpha title'));
    assert.equal(reads, 1);
    assert.deepEqual(linked, original);
    denied = true;
    await assert.rejects(email.buildPreviewContext(selected.id, { record: linked, oid: 'plan' }, 'a', user), /Primary activity is unavailable/);
    assert.deepEqual(linked, original);
  });
});
