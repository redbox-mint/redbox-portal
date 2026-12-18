import { expect } from 'chai';
import { of } from 'rxjs';
import * as sinon from 'sinon';
import { type FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { createCoreRecordContractContributors, RecordContractCompiler } from '../../src/record-contract';
import { SharedReadCatalogueCache } from '../../src/record-catalogue/compiler-cache';
import { configuredRecordSchemaContributorRegistry } from '../../src/record-catalogue/contributor-state';
import { MongoReportingProvider } from '../../src/reporting/mongo';
import { runtimeReportingRegistry } from '../../src/reporting/runtime';
import { reportingPrincipal } from '../../src/reporting/authorization';
import { Services as ReportingServices } from '../../src/services/ReportingService';
import { ConstructFormConfigVisitor } from '../../src/visitor/construct.visitor';
import { BrandingModel, RoleModel } from '../../src/model';
import { configuration, installReportingTestSails, principal, storedRecord } from './fixtures';

const makeContributorState = () => ({
  registrations: createCoreRecordContractContributors().map(contributor => ({ contributor, source: 'core' as const })),
  registrationIssues: [],
  componentTypes: [],
});
const reporting = {
  source: 'catalogue',
  exposure: 'all-safe',
  enabled: true,
  allowedRoles: ['Reporter', 'Other'],
} as const;

describe('Reporting catalogue caches', () => {
  const globals = ['FormsService', 'RecordTypesService', 'WorkflowStepsService'];
  let restoreSails: () => void;
  let previous: Map<string, unknown>;
  let stage: string;
  let form: FormConfigFrame;
  let forms: sinon.SinonStub;
  let compile: sinon.SinonSpy;
  let construct: sinon.SinonSpy;
  beforeEach(() => {
    restoreSails = installReportingTestSails();
    previous = new Map(globals.map(name => [name, Reflect.get(globalThis, name)]));
    sails.config = {
      ...sails.config,
      auth: { ...sails.config.auth, defaultPortal: 'cache-test' },
      recordGraphql: { ...sails.config.recordGraphql, enabled: false },
      reporting: configuration,
      recordtype: {
        rdmp: { packageType: 'rdmp', reporting: { ...reporting, allowedRoles: [...reporting.allowedRoles] } },
      },
      recordContractContributorState: makeContributorState(),
      reusableFormDefinitions: {},
    };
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
    Reflect.set(globalThis, 'FormsService', { getFormByName: forms });
    Reflect.set(globalThis, 'RecordTypesService', {
      get: (_brand: BrandingModel, name: string) => {
        if (name !== 'rdmp') throw new Error('Unrelated record type should never load.');
        return of({ id: 'type-a', name });
      },
    });
    Reflect.set(globalThis, 'WorkflowStepsService', {
      getAllForRecordTypeIncludingHidden: () => of([{ name: stage, hidden: true, config: { form: 'rdmp-view' } }]),
    });
    compile = sinon.spy(RecordContractCompiler.prototype, 'compile');
    construct = sinon.spy(ConstructFormConfigVisitor.prototype, 'start');
  });
  afterEach(() => {
    sinon.restore();
    restoreSails();
    for (const [name, value] of previous) {
      if (value === undefined) Reflect.deleteProperty(globalThis, name);
      else Reflect.set(globalThis, name, value);
    }
  });

  it('shares builds on the service and Mongo provider passes and rechecks live configuration on each resolution', async () => {
    const aggregate = sinon.stub().returns({ toArray: async () => [{ count: 1 }] });
    const provider = new MongoReportingProvider({ aggregate }, runtimeReportingRegistry);
    const service = new ReportingServices.Reporting({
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

    sails.config.reusableFormDefinitions = { replacement: [title] };
    await service.getReportingSchema(principal, scope);
    expect(compile.callCount).to.equal(3);
    expect(construct.callCount).to.equal(3);

    stage = 'published';
    expect((await service.getReportingSchema(principal, scope)).workflowStageCoverage).to.deep.equal(['published']);
    expect(compile.callCount).to.equal(4);
    expect(construct.callCount).to.equal(4);

    sails.config.recordContractContributorState = makeContributorState();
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

    const previousReporting = sails.config.recordtype.rdmp.reporting!;
    sails.config.recordtype.rdmp.reporting = {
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
      registry: configuredRecordSchemaContributorRegistry()!,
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
