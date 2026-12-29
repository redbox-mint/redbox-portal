import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { RecordTypeModel } from '../../src/model/storage/RecordTypeModel';
import { record as recordConfig } from '../../src/config/record.config';
import { jsonld } from '../../src/config/jsonld.config';
import { MemoryStore } from 'express-session';
import type { RouteFormPorts } from '../../src/http/express/routeFormGrants';
import type { FormDeliveryInput } from '../../src/forms/FormDelivery';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { httpPagesFixture } from './httpPagesFixture';
import { mountFormDeliveryRoutes } from '../../src/http/express/formDelivery';

/** Actual page and form dispatch share one explicit record lookup port. */
export async function httpRecordPagesFixture(configure: Parameters<typeof httpPagesFixture>[0] = () => {}) {
  const record = {
    workflow: { stage: 'initial' },
    redboxOid: 'oid-1',
    revision: 3,
    metaMetadata: { brandId: 'brand-1', type: 'rdmp', form: 'saved-form' },
    metadata: { title: 'Saved title' },
    authorization: { view: ['alice'], edit: ['alice'] },
  };
  const form = {
    id: 'form-1',
    name: 'saved-form',
    branding: 'brand-1',
    configuration: { name: 'saved-form', type: 'rdmp', componentDefinitions: [] },
  };
  const loadRecord = sinon.stub().resolves(record),
    canCreate = sinon.stub().resolves(true);
  const forms = {
    getFormByName: sinon.stub().returns(of(form)),
    getFormByStartingWorkflowStep: sinon.stub().returns(of(form)),
    getForm: sinon.stub().resolves(form),
    buildClientFormConfig: sinon.stub().resolves(form.configuration),
    discoverValidationOperations: sinon.stub().resolves([]),
  };
  const delivery = {
    forms,
    loadRecord,
    recordTypes: { get: sinon.stub().returns(of({ name: 'rdmp' })) },
    workflowSteps: { getFirst: sinon.stub().returns(of({ name: 'draft', config: { form: 'saved-form' } })) },
    prehydrate: { build: sinon.stub().resolves({}) },
    canView: sinon.stub().resolves(true),
    canEdit: sinon.stub().resolves(true),
    fingerprint: sinon.stub().resolves('form-fingerprint-1'),
  };
  const store = new MemoryStore();
  let rowSession: { formRowProofKey?: string } | undefined;
  function capturedSession() {
    if (!rowSession) throw new Error('No form request captured');
    return rowSession;
  }
  const translated = new Set([
    'form-definition-changed',
    'Error getting form definition',
    'generation-error-generation-action-not-available',
  ]);
  const administration = { enabled: false, browser: false };
  const getRole = sinon.stub();

  const canTransition = sinon.stub().returns(true);
  const generation: { service?: FormDeliveryInput['generation'] } = {};
  let browserActorId: string | undefined;
  const f = await httpPagesFixture((pages, router) => {
    router.use((req, _res, next) => {
      rowSession = req.session;
      if (administration.browser) {
        Object.assign(req.session, { passport: { user: browserActorId } });
        Object.assign(req, { isAuthenticated: () => true });
      }
      Object.assign(req, { sessionID: 'form-fixture', sessionStore: store });
      next();
    });
    const recordType = Object.assign(new RecordTypeModel(), { name: 'rdmp' });
    const providers: RouteFormPorts['providers'] = {
      forms, recordTypes: delivery.recordTypes, log: pages.log, config: { record: recordConfig, jsonld },
      branding: {
        getDefault: sinon.stub(),
        getBrand: sinon.stub(),
        getBrandById: id => Object.assign(new BrandingModel(), { id }),
      },
      workflows: {
        getFirst: delivery.workflowSteps.getFirst,
        get: sinon.stub(),
        getAllForRecordType: sinon.stub(),
        getAllForRecordTypeIncludingHidden: () => of([
          { name: 'initial', starting: true, hidden: false, recordType,
            form: { id: form.id, name: form.name, branding: form.branding },
            config: { form: 'saved-form', workflow: { next: ['finish'] } } },
          { name: 'finish', starting: false, hidden: false, recordType,
            form: { id: 'form-2', name: 'default-1.0-draft', branding: form.branding },
            config: { form: 'default-1.0-draft' } },
        ]),
      },
    };
    const routeForms: RouteFormPorts = { providers, canTransition };
    Object.assign(pages, { routeForms } satisfies Pick<typeof pages, 'routeForms'>);
    Object.defineProperty(delivery, 'generation', { get: () => generation.service });
    pages.loadRecord = loadRecord;
    pages.canCreate = canCreate;
    pages.forms = forms;
    pages.translate = (_brand, _language, key) =>
      translated.has(key) ? 'translated:' + key :
      ({ 'default-title': 'Site', 'rdmp-title-label': 'RDMP', 'dataRecord-title-label': 'Data Record' })[key] ?? key;
    mountFormDeliveryRoutes(router, {
      translateFormError: (brand, language, key) => pages.translate(brand, language ?? 'en', key),
      ...pages, delivery,
      figshare: {
        settings: async brand => ({
          ...await pages.settings(brand),
          figsharePublishing: { administrationEnabled: administration.enabled },
        }),
        getRole,
      }, contextVariables: { evaluateContextVariables: () => ({}) } });
    configure(pages, router);
  });
  browserActorId = f.actor.id;
  return { ...f, rowSession: capturedSession, administration, getRole, canTransition, generation, store, record, form, loadRecord, canCreate, forms, delivery };
}
