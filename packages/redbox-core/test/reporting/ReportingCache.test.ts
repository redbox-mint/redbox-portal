import { createReportingRuntime, type ReportingRuntimeInput } from '../../src/reporting/runtime.js';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { expect } from 'chai';
import { of } from 'rxjs';
import sinon from 'sinon';
import { type FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { RecordContractCompiler } from '../../src/record-contract/index.js';
import { SharedReadCatalogueCache } from '../../src/record-catalogue/compiler-cache.js';
import { MongoReportingProvider } from '../../src/reporting/mongo.js';
import { reportingPrincipal } from '../../src/reporting/authorization.js';
import { Services as ReportingServices } from '../../src/services/ReportingService.js';
import { ConstructFormConfigVisitor } from '../../src/visitor/construct.visitor.js';
import { BrandingModel, RoleModel } from '../../src/model/storage/index.js';
import { runtimeInput, makeRegistry, principal, storedRecord } from './fixtures.js';

const reporting = {
  source: 'catalogue',
  exposure: 'all-safe',
  enabled: true,
  allowedRoles: ['Reporter', 'Other'],
} as const;

describe('Reporting catalogue caches', () => {
  let input: ReportingRuntimeInput;
  let runtimeReportingRegistry: ReturnType<typeof createReportingRuntime>['registry'];
  let stage: string;
  let form: FormConfigFrame;
  let forms: sinon.SinonStub;
  let compile: sinon.SinonSpy;
  let construct: sinon.SinonSpy;
  beforeEach(() => {
    input = runtimeInput();
    input.config.auth = { defaultPortal: 'cache-test' };
    input.config.recordtype.rdmp.reporting = { ...reporting, allowedRoles: [...reporting.allowedRoles] };
    runtimeReportingRegistry = createReportingRuntime(input).registry;
    stage = 'draft';
    form = {
      name: 'rdmp-view',
      type: 'rdmp',
      componentDefinitions: [
        {
          name: 'title',
          component: { class: 'SimpleInputComponent' },
          model: { class: 'SimpleInputModel', config: {} },
          constraints: { authorization: { allowRoles: ['Reporter'] } },
        },
      ],
    };
    forms = sinon
      .stub()
      .callsFake((name: string, _edit: boolean, branding: string) =>
        of({ name, branding, configuration: structuredClone(form) })
      );
    input.sources.forms.getFormByName = forms;
    input.sources.types = {
      get: (_brand: BrandingModel, name: string) => {
        if (name !== 'rdmp') throw new Error('Unrelated record type should never load.');
        return of({ id: 'type-a', name });
      },
    } as unknown as ReportingRuntimeInput['sources']['types'];
    input.sources.workflows = {
      getAllForRecordTypeIncludingHidden: () => of([{ name: stage, hidden: true, config: { form: 'rdmp-view' } }]),
    } as unknown as ReportingRuntimeInput['sources']['workflows'];
    compile = sinon.spy(RecordContractCompiler.prototype, 'compile');
    construct = sinon.spy(ConstructFormConfigVisitor.prototype, 'start');
  });
  afterEach(() => {
    sinon.restore();
  });

  it('shares builds on the service and Mongo provider passes and rechecks live configuration on each resolution', async () => {
    const aggregate = sinon.stub().returns({ toArray: async () => [{ count: 1 }] });
    const provider = new MongoReportingProvider({ aggregate }, runtimeReportingRegistry);
    const service = new ReportingServices.Reporting({
      log: nothingLogger,
      registry: runtimeReportingRegistry,
      provider: () => provider,
      records: { getMeta: async () => storedRecord(), hasViewAccess: () => true },
      project: async () => ({}),
      search: async () => [],
    });
    const scope = { recordType: 'rdmp' };
    const schema = await service.getReportingSchema(principal, scope);
    expect(schema.fields.some(field => field.id === 'title')).to.equal(true);
    expect(await service.execute(principal, { ...scope, operation: 'count' })).to.deep.equal({ count: 1 });
    expect(forms.callCount).to.equal(3);
    expect(compile.callCount).to.equal(1);
    expect(construct.callCount).to.equal(1);
    expect(aggregate.callCount).to.equal(1);

    const title = form.componentDefinitions[0];
    title.layout = { class: 'DefaultLayout', config: { label: 'Updated title' } };
    const updated = await service.getReportingSchema(principal, scope);
    expect(updated.schemaRevision).not.to.equal(schema.schemaRevision);
    expect(updated.fields.find(field => field.id === 'title')?.label).to.equal('Updated title');
    expect(compile.callCount).to.equal(2);
    expect(construct.callCount).to.equal(2);

    input.config.reusableFormDefinitions = { replacement: [title] };
    await service.getReportingSchema(principal, scope);
    expect(compile.callCount).to.equal(3);
    expect(construct.callCount).to.equal(3);

    stage = 'published';
    expect((await service.getReportingSchema(principal, scope)).workflowStageCoverage).to.deep.equal(['published']);
    expect(compile.callCount).to.equal(4);
    expect(construct.callCount).to.equal(4);

    input.registry = makeRegistry();
    await service.getReportingSchema(principal, scope);
    expect(compile.callCount).to.equal(5);
    expect(construct.callCount).to.equal(4);

    const other = Object.assign(new RoleModel(), { id: 'other-a', name: 'Other', branding: principal.brand });
    const brand = Object.assign(new BrandingModel(), principal.brand, { roles: [...principal.brand.roles, other] });
    const otherPrincipal = reportingPrincipal(brand, { ...principal.user, roles: [other] });
    const reduced = await service.getReportingSchema(otherPrincipal, scope);
    expect(reduced.fields.some(field => field.id === 'title')).to.equal(false);
    expect(compile.callCount).to.equal(5);
    expect(construct.callCount).to.equal(5);

    const previousReporting = input.config.recordtype.rdmp.reporting!;
    input.config.recordtype.rdmp.reporting = {
      ...previousReporting,
      exposure: 'allowlist',
      include: ['metadata:/title'],
      overrides: { 'metadata:/title': { id: 'renamed' } },
    };
    const renamed = await service.getReportingSchema(principal, scope);
    expect(renamed.fields.map(field => field.id)).to.deep.equal(['renamed']);
    expect(renamed.schemaRevision).not.to.equal(reduced.schemaRevision);
    expect(compile.callCount).to.equal(5);
    expect(construct.callCount).to.equal(5);

    const brandB = Object.assign(new BrandingModel(), { id: 'brand-b', name: brand.name });
    const roleB = Object.assign(new RoleModel(), { id: 'reporter-b', name: 'Reporter', branding: brandB });
    brandB.roles = [roleB];
    await service.getReportingSchema(reportingPrincipal(brandB, { ...principal.user, roles: [roleB] }), scope);
    expect(compile.callCount).to.equal(6);
    expect(construct.callCount).to.equal(6);
    expect(forms.lastCall.args[2]).to.equal(brandB.id);
  });

  it('coalesces pending builds and evicts failures before retrying the same fingerprint', async () => {
    const cache = new SharedReadCatalogueCache();
    const request = {
      brand: principal.brand,
      portal: 'cache-test',
      recordType: 'rdmp',
      registry: input.registry,
      candidates: [{ recordType: 'rdmp', workflowStep: stage, form: form.name, configuration: form }],
      reusableFormDefinitions: {},
    };
    (compile as sinon.SinonSpy & { restore(): void }).restore();
    const compiler = sinon.stub(RecordContractCompiler.prototype, 'compile');
    compiler.onFirstCall().rejects(new Error('temporary failure'));
    compiler.callThrough();
    const first = cache.get(request);
    expect(cache.get(request).catalogue).to.equal(first.catalogue);
    const failure = await first.catalogue.catch((error: unknown) => error);
    expect(failure).to.be.instanceOf(Error).with.property('message', 'temporary failure');
    const retried = cache.get(request);
    expect(retried.catalogue).not.to.equal(first.catalogue);
    expect((await retried.catalogue).fields.some(field => field.canonicalId === 'metadata:/title')).to.equal(true);
    expect(compiler.callCount).to.equal(2);
  });
});
