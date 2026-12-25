import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { handlebarsInstance } from '@researchdatabox/sails-ng-common';
import { portalEmailSchema } from '../../src/application/portal/emailTemplates';
import type { portalDataPlan } from '../../src/application/portal/data';
import type { portalProviderPlan } from '../../src/application/portal/providers';
import { emailnotification } from '../../src/config/emailnotification.config';
import { recordSchema } from '../../src/config/recordSchema.config';
import { reusableFormDefinitions } from '../../src/config/reusableFormDefinitions.config';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { Services as Fields } from '../../src/queries/FieldDescriptions';
import { EmailTemplateEditor } from '../../src/integrations/EmailTemplateEditor';
import { emailContextSchema, emailSchemaTargets } from '../../src/utilities/EmailContextSchema';
import { lintEmailTemplateSchema } from '../../src/utilities/EmailTemplateSchemaLint';
import { cleanupServiceTestGlobals, createMockSails, setupServiceTestGlobals } from './testHelper';

type Args = Parameters<typeof portalEmailSchema>;
const bind: (owner: Args[0], config: Args[1], data: ReturnType<typeof portalDataPlan>,
  providers: ReturnType<typeof portalProviderPlan>) => ReturnType<typeof portalEmailSchema> = portalEmailSchema;
const brand = Object.assign(new BrandingModel(), { id: 'a', name: 'brand-a' });
const caller = { brand, user: { id: 'reader', username: 'reader', type: 'local', name: 'Reader',
  email: 'reader@example.test', roles: [{ id: 'role', name: 'Admin' }] } };
const request = { brand, caller, portal: 'plans' };
const content = { subject: '{{title}}', body: '{{record.metadata.titel}}', format: 'text' as const };
const document = { type: 'object', properties: { title: { type: 'string' } }, additionalProperties: false };

describe('Owned email schema assistance', () => {
  let dir: string;
  let repository: sinon.SinonStub;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'email-schema-'));
    writeFileSync(join(dir, 'notice.hbs'), 'Default');
    repository = sinon.stub(require('../../src/persistence/branding/runtime'), 'getBrandingRepository')
      .returns({ getBrand: sinon.stub().resolves(brand) });
  });
  afterEach(() => {
    sinon.restore();
    rmSync(dir, { recursive: true, force: true });
  });

  function setup() {
    const owner = { config: {}, log: { warn: sinon.spy() } };
    const config = { ...emailnotification, settings: { ...emailnotification.settings, templateDir: dir,
      additionalContextRoots: ['hook'], exposedConfigPaths: ['public.support', 'constructor.hidden', 'toString.help'] },
      templates: { notice: { template: 'notice', subject: 'Default' }, integrationFailure: { template: 'notice', subject: 'Alert' } } };
    const access = sinon.stub().resolves(true);
    const describeStage = sinon.stub().resolves({ kind: 'resolved', completeness: 'complete', document });
    const getForm = sinon.stub().resolves({ branding: 'a', configuration: { fields: [{ name: 'fallback' }] } });
    const build = sinon.stub().callsFake(async form => form);
    const type = { name: 'plan', branding: 'a', id: 'p' };
    const fields = new Fields.FieldDescriptions({
      config: { recordSchema: { ...recordSchema, enabled: true }, reusableFormDefinitions },
      records: { hasCreateAccess: access },
      types: { get: sinon.stub().returns(of(type)), getAll: sinon.stub().returns(of([type, { ...type, branding: 'b' }])) },
      workflows: { getAllForRecordTypeIncludingHidden: sinon.stub().returns(of([
        { name: 'draft', starting: true, config: { form: 'plan-edit' } },
      ])) },
      schema: { describeStage }, forms: { getForm, buildClientFormConfig: build },
    });
    const fieldDescriptions = sinon.stub().returns(fields);
    const load = sinon.stub().resolves({});
    const getBrandById = sinon.stub().returns(brand);
    const display = sinon.stub().resolves({ portal: { brandUrl: 'https://portal.example/a/plans', secret: 'PRIVATE' },
      sailsConfig: { public: { support: 'PRIVATE' } } });
    const api = portalEmailSchema(owner, config, { reference: {
      branding: { get: () => ({ getBrandById }) }, fieldDescriptions,
      appConfigs: { get: () => ({ getAppConfigByBrandAndKey: load }) },
    } }, { email: { get: () => ({ buildPreviewContext: display }) } });
    return { owner, config, api, access, describeStage, getForm, build, fields, fieldDescriptions, load, display, getBrandById };
  }

  it('uses lazy portal bindings and forwards the actual caller on each authorized request', async () => {
    const p = setup();
    const other = setup();
    assert.equal(bind, portalEmailSchema);
    assert.equal(p.fieldDescriptions.callCount + p.getBrandById.callCount + p.load.callCount + p.display.callCount, 0);
    assert.deepEqual((await p.api.schemaTargets(request)).recordTypes.map(t => t.id), ['plan']);
    assert.equal(p.describeStage.callCount + p.getForm.callCount, 0);
    const result = await p.api.contextSchema(request, 'plan');
    assert.equal(result.completeness, 'complete');
    assert.equal(result.stage, 'draft');
    assert.equal(result.schema.properties!.imports.properties!.record.$ref, '#/properties/record');
    assert.equal(result.schema.properties!.hook.additionalProperties, true);
    assert.deepEqual(p.describeStage.firstCall.args[0], { brand: 'a', branding: 'brand-a', portal: 'plans',
      caller, recordType: 'plan', targetStep: 'draft' });
    assert.equal(p.describeStage.firstCall.args[0].caller, caller);
    assert.equal(p.access.lastCall.args[1], caller.user);
    assert.equal(p.load.callCount, 0);
    p.access.resolves(false);
    await assert.rejects(p.api.contextSchema(request, 'plan'), { code: 'FORBIDDEN' });
    await assert.rejects(p.api.schemaTargets({ ...request, caller: { ...caller, brand: { ...brand, id: 'b' } } }),
      { code: 'FORBIDDEN' });
    assert.equal(p.describeStage.callCount, 1);
    assert.equal(other.fieldDescriptions.callCount + other.load.callCount + other.display.callCount, 0);
  });

  it('allows only explicit unresolved fallback and never consults forms after denial or failure', async () => {
    const p = setup();
    const read = () => p.api.contextSchema(request, 'plan', 'draft');
    p.describeStage.resolves({ kind: 'unavailable', code: 'forbidden' });
    await assert.rejects(read(), { code: 'FORBIDDEN', message: 'Field assistance is unavailable.' });
    p.describeStage.rejects(new Error('PRIVATE'));
    assert.equal((await read()).precision, 'none');
    assert.equal(p.getForm.callCount, 0);
    p.describeStage.resolves({ kind: 'unavailable', code: 'not-resolvable' });
    assert.equal((await read()).precision, 'form-config');
    assert.equal(p.build.firstCall.args[1], 'edit');
    assert.equal(p.build.firstCall.args[7], caller);
    assert.deepEqual(p.build.firstCall.args[10], { hydrateVocabulary: false });
  });

  it('rebases only local references and matches the comparison helper with late field bindings', async () => {
    const p = setup();
    const schema = JSON.parse('{"$id":"PRIVATE","$schema":"PRIVATE","properties":{"local":{"$ref":"#/defs/name"},"remote":{"$ref":"https://PRIVATE"},"constructor":{},"__proto__":{}}}');
    p.describeStage.resolves({ kind: 'resolved', document: schema, completeness: 'partial' });
    const result = await p.api.contextSchema(request, 'plan');
    const metadata = result.schema.properties!.record.properties!.metadata;
    assert.equal(metadata.properties!.local.$ref, '#/properties/record/properties/metadata/defs/name');
    assert.equal(metadata.properties!.remote.$ref, undefined);
    assert.deepEqual(Object.keys(metadata.properties!), ['local', 'remote']);
    assert.ok(!JSON.stringify(result).includes('PRIVATE'));
    const mock = createMockSails();
    repository.restore(); // The comparison fixture installs its own branding repository.
    setupServiceTestGlobals(mock);
    try {
      mock.config.emailnotification = p.config;
      mock.services.fielddescriptionsservice = p.fields;
      assert.deepEqual(await emailSchemaTargets(brand, caller), await p.api.schemaTargets(request));
      assert.deepEqual(await emailContextSchema(brand, 'plans', caller, 'plan'), result);
    } finally {
      cleanupServiceTestGlobals();
    }
  });

  it('enforces response byte and metadata depth limits even for custom field providers', async () => {
    const p = setup();
    const large = 'ü'.repeat(262145);
    const describeMetadata = sinon.stub().resolves({ description: {}, metadataSchema: { title: large } });
    p.fieldDescriptions.returns({ schemaTargets: async () => ({ recordTypes: [{ label: large }] }), describeMetadata });
    await assert.rejects(p.api.schemaTargets(request), { code: 'LENGTH_LIMIT' });
    await assert.rejects(p.api.contextSchema(request, 'plan'), { code: 'LENGTH_LIMIT' });
    describeMetadata.resolves({ description: {}, metadataSchema: JSON.parse('['.repeat(66) + ']'.repeat(66)) });
    await assert.rejects(p.api.contextSchema(request, 'plan'), { code: 'LENGTH_LIMIT' });
  });

  it('resolves integration ownership by brand without field reads or private configuration samples', async () => {
    const p = setup();
    p.load.resolves({ channels: [{ type: 'email', template: 'notice', enabled: false }] });
    for (const id of ['notice', 'integrationFailure']) {
      const result = await p.api.contextSchema(request, undefined, undefined, id);
      assert.equal(result.contextKind, 'integration');
      assert.equal(result.recordType, '');
      assert.equal(result.stage, '');
      assert.equal(result.schema.properties!.record, undefined);
      assert.ok(result.schema.required!.includes('summary'));
      assert.ok(!result.schema.required!.includes('recordUrl'));
      assert.deepEqual(result.schema.properties!.portal.properties!.brandUrl.examples, ['https://portal.example/a/plans']);
      const exposed = result.schema.properties!.sailsConfig.properties!;
      assert.ok(exposed.public.properties!.support);
      assert.ok(Object.hasOwn(exposed, 'toString'));
      assert.ok(!Object.hasOwn(exposed, 'constructor'));
      assert.ok(!JSON.stringify(result).includes('PRIVATE'));
      sinon.assert.calledWithExactly(p.display, id, {}, 'a');
    }
    sinon.assert.alwaysCalledWithExactly(p.load, 'a', 'integrationNotification');
    assert.equal(p.fieldDescriptions.callCount, 0);
    p.load.resolves({});
    assert.equal((await p.api.contextSchema(request, 'plan', 'draft', 'notice')).contextKind, 'record');
  });

  it('checks the supplied default before reading content and tolerates revoked guidance only', async () => {
    const p = setup();
    const body = sinon.stub().returns({ content, recordType: 'plan' });
    await assert.rejects(p.api.validate(request, 'missing', body), { code: 'UNKNOWN_TEMPLATE' });
    assert.equal(body.callCount, 0);
    p.access.resolves(false);
    assert.deepEqual(await p.api.validate(request, 'notice', body), { blocking: false, diagnostics: [] });
    sinon.assert.alwaysCalledWithExactly(repository, p.owner);
    assert.equal(p.access.callCount, 1);
    assert.equal(p.describeStage.callCount + p.getForm.callCount, 0);
    body.returns({ recordType: 'plan', content: { ...content, body: '{{PRIVATE}}' } });
    const blocked = await p.api.validate(request, 'notice', body);
    assert.equal(blocked.blocking, true);
    assert.ok(!JSON.stringify(blocked).includes('PRIVATE'));
    assert.equal(p.access.callCount, 1);
  });

  it('reuses structural ASTs for advisory warnings and matches comparison lint', async () => {
    const p = setup();
    const validate = sinon.spy(EmailTemplateEditor.prototype, 'validate');
    const parse = sinon.spy(handlebarsInstance(), 'parse');
    // Kind resolution follows policy parsing and precedes advisory schema traversal.
    let policyInputs: unknown[] = [];
    p.load.onFirstCall().callsFake(async () => {
      policyInputs = parse.getCalls().map(call => call.args[0]);
      parse.resetHistory();
      return {};
    });
    const result = await p.api.validate(request, 'notice', () => ({ content, recordType: 'plan' }));
    assert.ok(policyInputs.length > 0);
    assert.ok(policyInputs.includes(content.subject));
    assert.ok(policyInputs.includes(content.body));
    const parsed = validate.firstCall.args[1]!;
    assert.ok(parsed.subject && parsed.body);
    sinon.assert.notCalled(parse);
    assert.equal(result.blocking, false);
    assert.equal(result.diagnostics[0].suggestion, 'title');
    assert.equal(result.diagnostics[0].severity, 'warning');
    const schema = await p.api.contextSchema(request, 'plan');
    const mock = createMockSails();
    mock.config.emailnotification = p.config;
    repository.restore(); // The comparison fixture installs its own branding repository.
    setupServiceTestGlobals(mock);
    try {
      parse.resetHistory();
      assert.deepEqual(lintEmailTemplateSchema(content, schema.schema, false, schema.precision, parsed), result.diagnostics);
      sinon.assert.notCalled(parse);
    } finally {
      cleanupServiceTestGlobals();
    }
  });

  it('keeps integration typos blocking and optional payload hints advisory', async () => {
    const p = setup();
    const run = (body: string) => p.api.validate(request, 'integrationFailure', () => ({ content: { ...content, body } }));
    const typo = await run('{{summray}}');
    assert.equal(typo.blocking, true);
    assert.equal(typo.diagnostics[0].suggestion, 'summary');
    assert.equal(typo.diagnostics[0].field, 'body');
    assert.equal(typo.diagnostics[0].severity, 'error');
    const optional = await run('{{recordUrl}}');
    assert.equal(optional.blocking, false);
    assert.equal(optional.diagnostics[0].code, 'OPTIONAL_UNGUARDED');
    assert.equal(p.fieldDescriptions.callCount, 0);
  });
});
