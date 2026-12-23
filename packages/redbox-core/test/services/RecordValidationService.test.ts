import {
  ValidatorsSupport,
  formValidatorsSharedDefinitions,
  type FormConfigFrame,
  type FormValidatorSummaryErrors,
} from '@researchdatabox/sails-ng-common';
import { performance } from 'node:perf_hooks';
import { Writable } from 'node:stream';
import * as sinon from 'sinon';
import { log } from '../../src/config/log.config';
import { issueRouteFormContract } from '../../src/RecordRouteForm';
import type {
  RecordValidationRequest,
  RecordValidationResult,
  ResolvedRecordValidationResult,
} from '../../src/services/RecordValidationService';

const {
  clearCapturedOpenTelemetryMeasurements,
  getCapturedOpenTelemetryMeasurements,
} = require('../setup') as typeof import('../setup');
const { ServiceExports } = require('../../src/services') as typeof import('../../src/services');
const {
  RECORD_VALIDATION_DIAGNOSTIC_CODES,
  resolveValidationMode,
  Services,
} = require('../../src/services/RecordValidationService') as
  typeof import('../../src/services/RecordValidationService');
const { createRecordValidationFixture, validationForm } = require('../fixtures/record-validation.fixtures') as
  typeof import('../fixtures/record-validation.fixtures');
const { createMockSails } = require('./testHelper') as typeof import('./testHelper');
const domSanitizerModule = require('../../src/services/DomSanitizerService') as
  typeof import('../../src/services/DomSanitizerService');
const { Services: DomSanitizerServices } = domSanitizerModule;

let expect: Chai.ExpectStatic;

function configure(mode: 'shadow' | 'enforce' = 'shadow', operations?: Record<string, unknown>): void {
  (global as unknown as { sails: { config: Record<string, unknown> } }).sails.config.recordValidation = {
    mode,
    timeoutMs: 5_000,
    allowedRequestParameters: ['locale', 'nested'],
    ...(operations ? { operations } : {}),
  };
}

function requireResolved(result: RecordValidationResult): ResolvedRecordValidationResult {
  expect(result.status, JSON.stringify(result.diagnostics)).to.equal('resolved');
  if (result.status !== 'resolved') throw new Error('Expected record validation resolution to succeed.');
  return result;
}

function codes(result: { diagnostics: readonly { code: string }[] }): string[] {
  return result.diagnostics.map(item => item.code);
}

function resolutionEvents(): Record<string, unknown>[] {
  return (global as any).sails.log.info.args
    .map((args: unknown[]) => args[1])
    .filter((event: Record<string, unknown> | undefined) => event?.event === 'record_validation_completed')
    .map((event: Record<string, unknown>) => ({
      requestId: event.request_id,
      recordType: event.record_type,
      formName: event.form,
      operation: event.validation_operation,
      writeKind: event.write_kind,
      phase: event.phase,
      mode: event.mode,
      status: event.status,
      outcome: event.outcome,
      shouldBlock: event.should_block,
      wouldBlock: event.would_block,
      blockingErrorCount: event.blocking_error_count,
      advisoryErrorCount: event.advisory_error_count,
      timeoutKind: event.timeout_kind,
      configurationDiagnosticCount: event.configuration_diagnostic_count,
      diagnosticCodes: event.diagnostic_codes,
      diagnosticIdentities: event.diagnostic_identities,
      durationMs: event.duration_ms,
    }));
}

function latestResolutionEvent(): Record<string, unknown> {
  return resolutionEvents().at(-1) ?? {};
}

function performanceEvents(): Record<string, unknown>[] {
  const verbose = sails.log.verbose as sinon.SinonStub<unknown[], void>;
  return verbose.args.flatMap(([, payload]) => {
    const event = payload as Record<string, unknown> | undefined;
    return event?.event === 'record_validation_performance' ? [event] : [];
  });
}

function suggestedSummary(groups: unknown): Record<string, unknown> {
  return {
    name: 'suggestions',
    component: {
      class: 'SuggestedValidationSummaryComponent',
      config: { enabledValidationGroups: groups },
    },
  };
}

function validatorSummary(overrides: Partial<FormValidatorSummaryErrors> = {}): FormValidatorSummaryErrors {
  return {
    id: 'contributors',
    message: '@field-contributors',
    errors: [
      {
        class: 'required',
        message: '@validator-error-required',
        params: { minimum: 1, actual: { private: 'raw-value' } as never },
        targetField: { angularComponents: ['contributors', 0, 'name'] },
      },
    ],
    lineagePaths: {
      formConfig: ['componentDefinitions', 2, 'component', 'config', 'elementTemplate'],
      dataModel: ['contributors', 0, 'name'],
      angularComponents: ['contributors', 0, 'name'],
      angularComponentsJsonPointer: '/contributors/0/name',
      layout: ['contributors-layout', 0, 'name-layout'],
      layoutJsonPointer: '/contributors-layout/0/name-layout',
    },
    ...overrides,
  };
}

function validatorExecution(summaries: readonly FormValidatorSummaryErrors[] = []) {
  return { summaries, transformations: [] };
}

function richHtmlTransformation(
  sourceValue: string,
  value: string,
  dataModelPath: readonly (string | number)[] = ['description']
) {
  return {
    kind: 'rich-html-sanitized' as const,
    dataModelPath,
    sourceValue,
    value,
    advisorySummary: validatorSummary({
      id: String(dataModelPath[dataModelPath.length - 1] ?? 'richText'),
      errors: [{ class: 'htmlSanitized', message: '@validator-warning-html-sanitized', params: {} }],
    }),
  };
}

describe('RecordValidationService', function () {
  let priorSails: unknown;
  let priorDomSanitizerService: unknown;

  before(async function () {
    expect = (await import('chai')).expect;
  });

  beforeEach(function () {
    clearCapturedOpenTelemetryMeasurements();
    priorSails = (global as Record<string, unknown>).sails;
    priorDomSanitizerService = (global as Record<string, unknown>).DomSanitizerService;
    (global as Record<string, unknown>).sails = createMockSails();
    (global as Record<string, unknown>).DomSanitizerService = new DomSanitizerServices.DomSanitizer();
    (global as unknown as { sails: { config: Record<string, unknown> } }).sails.config.dompurify = {
      profiles: {
        html: { USE_PROFILES: { html: true } },
        svg: { USE_PROFILES: { svg: true } },
      },
      defaultProfile: 'html',
    };
    configure();
  });

  afterEach(function () {
    if (priorSails === undefined) {
      delete (global as Record<string, unknown>).sails;
    } else {
      (global as Record<string, unknown>).sails = priorSails;
    }
    if (priorDomSanitizerService === undefined) {
      delete (global as Record<string, unknown>).DomSanitizerService;
    } else {
      (global as Record<string, unknown>).DomSanitizerService = priorDomSanitizerService;
    }
  });

  it('is registered through the core service export convention', function () {
    expect(ServiceExports).to.have.property('RecordValidationService');
    expect(ServiceExports.RecordValidationService).to.have.property('resolve').that.is.a('function');
    expect(ServiceExports.RecordValidationService).to.have.property('resolveContractContext').that.is.a('function');
    expect(ServiceExports.RecordValidationService).to.have.property('discoverOperations').that.is.a('function');
  });

  it('uses an isolated Sails fixture without mutating a suite-global config stub', function () {
    expect((global as Record<string, unknown>).sails).not.to.equal(priorSails);
    if (priorSails && typeof priorSails === 'object' && 'config' in priorSails) {
      const priorConfig = (priorSails as { config?: Record<string, unknown> }).config;
      expect(priorConfig?.recordValidation).not.to.equal(
        (global as unknown as { sails: { config: Record<string, unknown> } }).sails.config.recordValidation
      );
    }
  });

  it('resolves rollout precedence in one pure helper', function () {
    expect(
      resolveValidationMode(
        { mode: 'enforce', operations: { submit: { mode: 'shadow' } } },
        { mode: 'enforce', operations: { submit: { mode: 'shadow' } } },
        'submit'
      )
    ).to.deep.equal({ mode: 'shadow', malformedModeCount: 0 });

    expect(resolveValidationMode({ mode: 'invalid' } as never, { mode: 'also-invalid' } as never)).to.deep.equal({
      mode: 'shadow',
      malformedModeCount: 2,
    });
  });

  it('preserves safe malformed-mode diagnostics while using the shared resolver', async function () {
    (global as any).sails.config.recordValidation = {
      mode: 'invalid-global',
      timeoutMs: 5_000,
      operations: { submit: { mode: 'enforce' } },
    };
    const fixture = createRecordValidationFixture({
      recordType: {
        id: 'record-type-1',
        name: 'dataset',
        recordValidation: {
          mode: 'invalid-record-type',
          operations: { submit: { mode: 'shadow' } },
        },
      } as never,
    });
    const result = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'submit',
    });

    expect(result.mode).to.equal('shadow');
    expect(
      codes(result).filter(code => code === RECORD_VALIDATION_DIAGNOSTIC_CODES.rolloutModeMalformed)
    ).to.have.length(2);
  });

  it('resolves the exact starting workflow form for create', async function () {
    const fixture = createRecordValidationFixture();
    const service = new Services.RecordValidation(fixture.dependencies);
    const result = await service.resolve({ ...fixture.request, writeKind: 'create' });

    expect(result.status).to.equal('resolved');
    expect(result).to.have.property('blockingErrors').that.deep.equals([]);
    expect(result).to.have.property('advisoryErrors').that.deep.equals([]);
    expect(result.formName).to.equal('dataset-2.4-draft');
    expect(fixture.calls.startingSteps).to.equal(1);
    expect(fixture.calls.forms).to.deep.equal([{ formName: 'dataset-2.4-draft', brand: 'brand-1' }]);
  });

  it('treats a null record-type schema attribute as an unset override', async function () {
    (global as unknown as { sails: { config: Record<string, unknown> } }).sails.config.recordSchema = {
      unknownProperties: 'allow',
    };
    const fixture = createRecordValidationFixture({
      recordType: { id: 'record-type-1', name: 'dataset', recordSchema: null },
    });
    const context = await new Services.RecordValidation(fixture.dependencies).resolveContractContext({
      kind: 'create',
      brand: 'brand-1',
      portal: 'portal',
      recordType: 'dataset',
      targetStep: 'draft',
      actor: { authenticated: true, roles: ['Researcher'] },
    });

    expect(context.publicContext.unknownProperties).to.equal('allow');
  });

  it('resolves a requested create target independently of the operation', async function () {
    const targetForm = validationForm({ name: 'dataset-2.4-review' });
    const fixture = createRecordValidationFixture({ form: targetForm });
    const service = new Services.RecordValidation(fixture.dependencies);
    const result = await service.resolve({ ...fixture.request, writeKind: 'create', targetStep: 'review' });

    expect(result.status).to.equal('resolved');
    expect(result.formName).to.equal('dataset-2.4-review');
    expect(result.effectiveOperation).to.equal(undefined);
    expect(fixture.calls.workflowSteps).to.deep.equal(['review']);
    expect(fixture.calls.startingSteps).to.equal(0);
  });

  it('uses the candidate form, brand, and type for updates including candidate changes', async function () {
    const changedForm = validationForm({ name: 'alternate-7.1-edit', type: 'alternate' });
    const fixture = createRecordValidationFixture({
      form: changedForm,
      candidate: {
        metaMetadata: { brandId: 'brand-2', type: 'alternate', form: 'alternate-7.1-edit' },
      },
      recordType: { id: 'alternate-type', name: 'alternate' },
    });
    const result = await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);

    expect(result.status).to.equal('resolved');
    expect(fixture.calls.recordTypes).to.deep.equal([{ brand: 'brand-2', recordType: 'alternate' }]);
    expect(fixture.calls.forms).to.deep.equal([{ formName: 'alternate-7.1-edit', brand: 'brand-2' }]);
  });

  it('uses the exact target-step form for transitions instead of the candidate form', async function () {
    const targetForm = validationForm({ name: 'dataset-2.4-published' });
    const fixture = createRecordValidationFixture({ form: targetForm });
    const result = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      writeKind: 'transition',
      targetStep: 'published',
    });

    expect(result.status).to.equal('resolved');
    expect(result.formName).to.equal('dataset-2.4-published');
    expect(fixture.calls.forms).to.deep.equal([{ formName: 'dataset-2.4-published', brand: 'brand-1' }]);
  });

  it('diagnoses missing, blank, malformed, or changed workflow-candidate form references', async function () {
    configure('enforce');
    for (const candidateForm of [undefined, '', '../malformed-form', 'hook-selected-form']) {
      const targetForm = validationForm({ name: 'dataset-2.4-published' });
      const fixture = createRecordValidationFixture({
        form: targetForm,
        candidate: {
          metaMetadata: {
            brandId: 'brand-1',
            type: 'dataset',
            ...(candidateForm === undefined ? {} : { form: candidateForm }),
          },
        },
      });
      const result = requireResolved(await new Services.RecordValidation(fixture.dependencies).resolve({
        ...fixture.request,
        writeKind: 'transition',
        targetStep: 'published',
      }));
      expect(result.shouldBlock).to.equal(true);
      expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.formReferenceDivergence);
      expect(result.formName).to.equal('dataset-2.4-published');
    }
  });

  it('preserves version-in-name identity and never requests a fallback form', async function () {
    const fixture = createRecordValidationFixture();
    fixture.dependencies.loadForm = async (formName, brand) => {
      fixture.calls.forms.push({ formName, brand });
      return null;
    };
    const result = await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);

    expect(result.status).to.equal('unresolved');
    expect(fixture.calls.forms).to.deep.equal([{ formName: 'dataset-2.4-draft', brand: 'brand-1' }]);
    expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.formNotFound);
  });

  it('blocks missing, malformed, and unresolved form references only in enforce mode', async function () {
    configure('enforce');
    const missing = createRecordValidationFixture({
      candidate: { metaMetadata: { brandId: 'brand-1', type: 'dataset' } },
    });
    const missingResult = await new Services.RecordValidation(missing.dependencies).resolve(missing.request);
    expect(missingResult.shouldBlock).to.equal(true);
    expect(codes(missingResult)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.formReferenceMissing);

    configure('shadow');
    const malformed = createRecordValidationFixture({
      candidate: { metaMetadata: { brandId: 'brand-1', type: 'dataset', form: '../secret' } },
    });
    const malformedResult = await new Services.RecordValidation(malformed.dependencies).resolve(malformed.request);
    expect(malformedResult.shouldBlock).to.equal(false);
    expect(codes(malformedResult)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.formReferenceMalformed);

    configure('enforce');
    const enforceMalformed = createRecordValidationFixture({
      candidate: { metaMetadata: { brandId: 'brand-1', type: 'dataset', form: '../secret' } },
    });
    const enforceMalformedResult = await new Services.RecordValidation(enforceMalformed.dependencies).resolve(
      enforceMalformed.request
    );
    expect(enforceMalformedResult.status).to.equal('unresolved');
    expect(enforceMalformedResult.shouldBlock).to.equal(true);
    expect(codes(enforceMalformedResult)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.formReferenceMalformed);
  });

  it('diagnoses missing or malformed candidate brand/type before doing any lookup', async function () {
    const missing = createRecordValidationFixture({
      candidate: { metaMetadata: { form: 'dataset-2.4-draft' } },
    });
    const missingResult = await new Services.RecordValidation(missing.dependencies).resolve(missing.request);
    expect(codes(missingResult)).to.include.members([
      RECORD_VALIDATION_DIAGNOSTIC_CODES.brandReferenceMissing,
      RECORD_VALIDATION_DIAGNOSTIC_CODES.recordTypeReferenceMissing,
    ]);
    expect(missing.calls.recordTypes).to.deep.equal([]);

    const malformed = createRecordValidationFixture({
      candidate: {
        metaMetadata: { brandId: '../brand', type: 'bad type', form: 'dataset-2.4-draft' },
      },
    });
    const malformedResult = await new Services.RecordValidation(malformed.dependencies).resolve(malformed.request);
    expect(codes(malformedResult)).to.include.members([
      RECORD_VALIDATION_DIAGNOSTIC_CODES.brandReferenceMalformed,
      RECORD_VALIDATION_DIAGNOSTIC_CODES.recordTypeReferenceMalformed,
    ]);
  });

  it('uses configured record-type enforce mode when runtime record-type resolution fails', async function () {
    (global as any).sails.config.recordtype = {
      dataset: { recordValidation: { mode: 'enforce' } },
    };
    const fixture = createRecordValidationFixture({ recordType: null });
    const result = await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);
    expect(result).to.deep.include({ status: 'unresolved', mode: 'enforce', shouldBlock: true });
    expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.recordTypeNotFound);
  });

  it('keeps malformed stored current-step references mode-aware so shadow records remain repairable', async function () {
    const shadowFixture = createRecordValidationFixture();
    const shadow = requireResolved(await new Services.RecordValidation(shadowFixture.dependencies).resolve({
      ...shadowFixture.request,
      currentStep: '../legacy-bad-step',
    }));
    expect(codes(shadow)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.workflowStepReferenceMalformed);
    expect(shadow.shouldBlock).to.equal(false);

    configure('enforce');
    const enforceFixture = createRecordValidationFixture();
    const enforce = requireResolved(await new Services.RecordValidation(enforceFixture.dependencies).resolve({
      ...enforceFixture.request,
      currentStep: '../legacy-bad-step',
    }));
    expect(enforce.shouldBlock).to.equal(false);
    expect(
      enforce.diagnostics.find(item => item.code === RECORD_VALIDATION_DIAGNOSTIC_CODES.workflowStepReferenceMalformed)
    ).to.have.property('severity', 'warning');

    const namedOperation = requireResolved(await new Services.RecordValidation(enforceFixture.dependencies).resolve({
      ...enforceFixture.request,
      currentStep: '../legacy-bad-step',
      validationOperation: 'submit',
    }));
    expect(namedOperation.shouldBlock).to.equal(true);
    expect(
      namedOperation.diagnostics.find(item => item.code === RECORD_VALIDATION_DIAGNOSTIC_CODES.workflowStepReferenceMalformed)
    ).to.have.property('severity', 'error');
  });

  it('diagnoses missing target workflows and missing/malformed step form references', async function () {
    const absent = createRecordValidationFixture({ workflowSteps: { absent: null } });
    const absentResult = await new Services.RecordValidation(absent.dependencies).resolve({
      ...absent.request,
      writeKind: 'transition',
      targetStep: 'absent',
    });
    expect(codes(absentResult)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.workflowStepNotFound);

    const missingForm = createRecordValidationFixture({
      workflowSteps: { review: { name: 'review', config: {} } },
    });
    const missingFormResult = await new Services.RecordValidation(missingForm.dependencies).resolve({
      ...missingForm.request,
      writeKind: 'transition',
      targetStep: 'review',
    });
    expect(codes(missingFormResult)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.workflowStepFormMissing);

    const malformedForm = createRecordValidationFixture({
      workflowSteps: { review: { name: 'review', config: { form: '../fallback' } } },
    });
    const malformedFormResult = await new Services.RecordValidation(malformedForm.dependencies).resolve({
      ...malformedForm.request,
      writeKind: 'transition',
      targetStep: 'review',
    });
    expect(codes(malformedFormResult)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.formReferenceMalformed);
    expect(malformedForm.calls.forms).to.deep.equal([]);
  });

  it('continues update form resolution when an irrelevant current-stage policy cannot resolve', async function () {
    configure('enforce');
    const fixture = createRecordValidationFixture({ workflowSteps: { draft: null }, startingStep: null });
    const result = await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);
    expect(result.status).to.equal('resolved');
    expect(result.shouldBlock).to.equal(false);
    expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.workflowStepNotFound);
    expect(
      result.diagnostics.find(item => item.code === RECORD_VALIDATION_DIAGNOSTIC_CODES.workflowStepNotFound)
    ).to.have.property('severity', 'warning');
    expect(fixture.calls.forms).to.deep.equal([{ formName: 'dataset-2.4-draft', brand: 'brand-1' }]);

    const operationFixture = createRecordValidationFixture({ workflowSteps: { draft: null }, startingStep: null });
    const operationResult = await new Services.RecordValidation(operationFixture.dependencies).resolve({
      ...operationFixture.request,
      validationOperation: 'submit',
    });
    expect(operationResult.status).to.equal('resolved');
    expect(operationResult.shouldBlock).to.equal(true);
    expect(requireResolved(operationResult).effectiveGroups).to.deep.equal(['submit']);
    expect(operationFixture.calls.validatorGroups).to.deep.equal([['submit']]);
  });

  describe('route-authorised source contracts', function () {
    const grant = {
      oid: 'oid-1',
      brandId: 'brand-1',
      username: 'user-1',
      recordType: 'dataset',
      storedForm: 'dataset-2.4-draft',
      stage: 'draft',
      formName: 'dataset-finalise',
    };

    it('validates a source-only named operation without persisting the alternate form', async function () {
      configure('enforce');
      const fixture = createRecordValidationFixture({
        form: validationForm({ name: grant.formName }),
        workflowSteps: {
          'other-draft': { name: 'other-draft', config: { form: 'other-form', workflow: { stage: 'draft' } } },
        },
      });
      const result = requireResolved(
        await new Services.RecordValidation(fixture.dependencies).resolve({
          ...fixture.request,
          validationOperation: 'submit',
          routeFormContract: issueRouteFormContract(grant),
        })
      );
      expect(result.shouldBlock).to.equal(false);
      expect(result.formName).to.equal(grant.formName);
      expect(result.effectiveGroups).to.deep.equal(['submit']);
      expect(result.transformedCandidate?.metaMetadata.form).to.equal(grant.storedForm);
      expect(result.transformedCandidate?.workflow?.stage).to.equal('draft');
    });

    for (const scenario of ['request-shaped', 'serialized', 'changed-stage', 'changed-form']) {
      it(`rejects a ${scenario} source-contract capability`, async function () {
        configure('enforce');
        const fixture = createRecordValidationFixture({
          form: validationForm({ name: grant.formName }),
          candidate: {
            ...(scenario === 'changed-stage' ? { workflow: { stage: 'published' } } : {}),
            ...(scenario === 'changed-form'
              ? {
                  metaMetadata: {
                    brandId: 'brand-1',
                    type: 'dataset',
                    form: 'dataset-other',
                  },
                }
              : {}),
          },
        });
        const capability = issueRouteFormContract(grant);
        const result = await new Services.RecordValidation(fixture.dependencies).resolve({
          ...fixture.request,
          validationOperation: 'submit',
          routeFormContract:
            scenario === 'request-shaped'
              ? grant
              : scenario === 'serialized'
                ? JSON.parse(JSON.stringify(capability))
                : capability,
        });
        expect(result.shouldBlock).to.equal(true);
        expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.formReferenceDivergence);
        expect(fixture.calls.forms).to.have.length(0);
      });
    }

    it('selects the route form for update schemas while retaining the stored authorization snapshot', async function () {
      configure('enforce');
      sails.config.recordSchema = { ...sails.config.recordSchema, unknownProperties: 'declared' };
      const fixture = createRecordValidationFixture({ form: validationForm({ name: grant.formName }) });
      const context = await new Services.RecordValidation(fixture.dependencies).resolveContractContext({
        kind: 'update',
        brand: 'brand-1',
        portal: 'portal',
        oid: 'oid-1',
        operation: 'submit',
        actor: { authenticated: true, roles: ['Researcher'] },
        routeFormContract: issueRouteFormContract(grant),
      });
      expect(context.publicContext.form).to.equal(grant.formName);
      expect(context.publicContext.unknownProperties).to.equal('declared');
      if (context.publicContext.kind !== 'update') throw new Error('Expected update context');
      expect(context.resolution.existingRecord?.metaMetadata).to.deep.equal(fixture.request.candidate.metaMetadata);
    });
  });

  for (const scenario of ['alias', 'name-collision', 'shared-stage', 'ambiguous-stage']) {
    it(`resolves persisted workflow stages for named updates (${scenario})`, async function () {
      configure('enforce');
      const form = 'dataset-2.4-draft';
      const fixture = createRecordValidationFixture({
        candidate: { workflow: { stage: 'under-review' } },
        workflowSteps: {
          draft: null,
          'review-step': {
            name: 'review-step',
            config: {
              form,
              workflow: { stage: 'under-review' },
              recordValidation: { operations: { submit: { roles: ['Researcher'] } } },
            },
          },
          ...(scenario === 'name-collision'
            ? {
                'under-review': {
                  name: 'under-review',
                  config: {
                    form,
                    workflow: { stage: 'unrelated' },
                    recordValidation: { operations: { submit: { roles: ['Admin'] } } },
                  },
                },
              }
            : {}),
          ...(['shared-stage', 'ambiguous-stage'].includes(scenario)
            ? {
                'other-step': {
                  name: 'other-step',
                  config: {
                    form: scenario === 'shared-stage' ? 'other-form' : form,
                    workflow: { stage: 'under-review' },
                    recordValidation: { operations: { submit: { roles: ['Admin'] } } },
                  },
                },
              }
            : {}),
        },
        startingStep: null,
      });
      const result = requireResolved(
        await new Services.RecordValidation(fixture.dependencies).resolve({
          ...fixture.request,
          validationOperation: 'submit',
        })
      );
      expect(result.shouldBlock).to.equal(scenario === 'ambiguous-stage');
      if (scenario !== 'ambiguous-stage') expect(result.resolved.workflowStep).to.equal('review-step');
    });
  }

  it('does not borrow permissive named-operation policy from an unrelated same-name stage', async function () {
    configure('enforce');
    const fixture = createRecordValidationFixture({
      candidate: { workflow: { stage: 'under-review' } },
      workflowSteps: {
        'review-step': {
          name: 'review-step',
          config: {
            form: 'dataset-2.4-draft',
            workflow: { stage: 'under-review' },
            recordValidation: { operations: { submit: { roles: ['Admin'] } } },
          },
        },
        'under-review': { name: 'under-review', config: { workflow: { stage: 'unrelated' } } },
      },
    });
    const result = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'submit',
    });
    expect(result.shouldBlock).to.equal(true);
    expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.operationRoleUnauthorized);
  });

  it('keeps named-operation policy authoritative when the final stage is absent or malformed', async function () {
    for (const stage of [undefined, '../malformed-stage'] as const) {
      configure('shadow');
      const shadowFixture = createRecordValidationFixture({
        candidate: { workflow: stage === undefined ? {} : { stage } },
      });
      const shadow = requireResolved(await new Services.RecordValidation(shadowFixture.dependencies).resolve({
        ...shadowFixture.request,
        validationOperation: 'submit',
      }));
      expect(shadow.shouldBlock).to.equal(false);
      expect(shadow.effectiveGroups).to.deep.equal(['submit']);
      expect(shadowFixture.calls.validatorGroups).to.deep.equal([['submit']]);
      expect(codes(shadow)).to.include(
        stage === undefined
          ? RECORD_VALIDATION_DIAGNOSTIC_CODES.workflowStepReferenceMissing
          : RECORD_VALIDATION_DIAGNOSTIC_CODES.workflowStepReferenceMalformed
      );

      configure('enforce');
      const enforceFixture = createRecordValidationFixture({
        candidate: { workflow: stage === undefined ? {} : { stage } },
      });
      const enforce = requireResolved(await new Services.RecordValidation(enforceFixture.dependencies).resolve({
        ...enforceFixture.request,
        validationOperation: 'submit',
      }));
      expect(enforce.shouldBlock).to.equal(true);
      expect(enforce.effectiveGroups).to.deep.equal(['submit']);
    }
  });

  it('classifies missing and unconstructable exact form configuration safely', async function () {
    configure('enforce');
    const fixture = createRecordValidationFixture();
    fixture.dependencies.loadForm = async () =>
      ({ id: 'form-1', name: 'dataset-2.4-draft', branding: 'brand-1' }) as never;
    const missingConfig = await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);
    expect(missingConfig.shouldBlock).to.equal(true);
    expect(codes(missingConfig)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.formConfigurationMissing);

    configure('shadow');
    const broken = createRecordValidationFixture();
    broken.dependencies.constructForm = async () => {
      throw new Error('secret compiler exception');
    };
    const brokenResult = await new Services.RecordValidation(broken.dependencies).resolve(broken.request);
    expect(brokenResult.shouldBlock).to.equal(false);
    expect(codes(brokenResult)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.formConfigurationMalformed);
    expect(JSON.stringify(brokenResult)).not.to.contain('secret compiler exception');
  });

  it('converts dependency failures into one safe mode-aware unresolved result', async function () {
    const shadow = createRecordValidationFixture();
    shadow.dependencies.loadForm = async () => {
      throw new Error('mongo timeout: connection refused to 10.0.0.5');
    };
    const shadowResult = await new Services.RecordValidation(shadow.dependencies).resolve(
      shadow.request
    );
    expect(shadowResult).to.deep.include({ status: 'unresolved', shouldBlock: false });
    expect(codes(shadowResult)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.resolutionFailed);
    expect(resolutionEvents()).to.have.length(1);
    expect(JSON.stringify(shadowResult)).not.to.match(/mongo|10\.0\.0\.5|connection refused/);
    const resolutionLog = (global as any).sails.log.warn.args
      .map((args: unknown[]) => String(args[0] ?? ''))
      .find((message: string) => message.includes('Record validation resolution could not be completed'));
    expect(resolutionLog).to.include('errorType=Error');
    expect(resolutionLog).not.to.match(/mongo|10\.0\.0\.5|connection refused/);

    configure('enforce');
    const enforce = createRecordValidationFixture();
    enforce.dependencies.loadForm = shadow.dependencies.loadForm;
    const enforceResult = await new Services.RecordValidation(enforce.dependencies).resolve(
      enforce.request
    );
    expect(enforceResult).to.deep.include({ status: 'unresolved', shouldBlock: true });
    expect(resolutionEvents()).to.have.length(2);
  });

  it('projects metadata through native JSON serialization', async function () {
    const metadata = { title: 'Final title', hookValue: () => 'not-cloneable' };
    const fixture = createRecordValidationFixture({ candidate: { metadata } });
    const result = requireResolved(await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request));
    expect(result.shouldBlock).to.equal(false);
    expect(result.resolved.expressionContext?.formData).to.deep.equal({ title: 'Final title' });
    expect(codes(result)).not.to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.expressionContextUnsupported);
  });

  it('passes configured reusable form definitions to the production form constructor', async function () {
    const form = validationForm({
      componentDefinitions: [
        {
          name: 'shared-validation',
          component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
          overrides: { reusableFormName: 'shared-validation-fields' },
        } as never,
      ],
    });
    const fixture = createRecordValidationFixture({ form });
    const { constructForm: _fixtureConstructor, ...productionConstructorDependencies } = fixture.dependencies;
    (global as unknown as { sails: { config: Record<string, unknown> } }).sails.config.reusableFormDefinitions = {
      'shared-validation-fields': [
        {
          name: 'expanded-validator-field',
          component: { class: 'SimpleInputComponent' },
          expressions: [
            {
              name: 'expanded-group-expression',
              config: {
                target: 'form.enabledValidationGroups',
                conditionKind: 'jsonata',
                condition: 'formData.activate',
                template: '{"groups":{"include":["conditional"]}}',
              },
            },
          ],
        },
      ],
    };

    const result = await new Services.RecordValidation(productionConstructorDependencies).resolve(fixture.request);
    const resolved = requireResolved(result);
    expect(JSON.stringify(resolved.resolved.constructedForm)).to.contain('expanded-validator-field');
    expect(resolved.resolved.conditionalGroups).to.deep.equal(['base', 'conditional']);
    expect(resolved.effectiveGroups).to.deep.equal([]);
  });

  it('rejects malformed operation syntax without echoing the supplied value', async function () {
    const fixture = createRecordValidationFixture();
    const result = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'bad operation secret',
    });

    expect(result.shouldBlock).to.equal(true);
    expect(result.status).to.equal('unresolved');
    expect(codes(result)).to.deep.equal([RECORD_VALIDATION_DIAGNOSTIC_CODES.operationMalformed]);
    expect(JSON.stringify(result.diagnostics)).not.to.contain('bad operation secret');
  });

  it('trims safe case-sensitive operation names and rejects unknown names even in shadow', async function () {
    const fixture = createRecordValidationFixture();
    const known = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: ' submit ',
      targetStep: 'review',
    });
    expect(known.effectiveOperation).to.equal('submit');
    expect(known.shouldBlock).to.equal(false);

    const unknown = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'Submit',
    });
    expect(unknown.shouldBlock).to.equal(true);
    expect(codes(unknown)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.operationUnknown);

    const prototypeName = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'constructor',
    });
    expect(prototypeName.shouldBlock).to.equal(true);
    expect(codes(prototypeName)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.operationUnknown);
  });

  it('applies replacement, intersection, and operation mode precedence without a stage mode layer', async function () {
    configure('enforce', { submit: { mode: 'enforce' } });
    const form = validationForm();
    const fixture = createRecordValidationFixture({
      form,
      recordType: {
        id: 'record-type-1',
        name: 'dataset',
        recordValidation: {
          mode: 'shadow',
          operations: {
            submit: {
              mode: 'shadow',
              enabledValidationGroups: ['conditional'],
              roles: ['Librarian', 'Admin'],
              allowedTargetSteps: ['published', 'archived'],
            },
          },
        },
      },
      workflowSteps: {
        published: {
          name: 'published',
          config: {
            form: 'dataset-2.4-draft',
            recordValidation: {
              operations: {
                submit: {
                  mode: 'enforce', // malformed runtime input is ignored; the type disallows it
                  enabledValidationGroups: ['stage'],
                  roles: ['Librarian'],
                  allowedTargetSteps: ['published'],
                },
              },
            },
          },
        },
      },
    });
    const result = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      writeKind: 'transition',
      validationOperation: 'submit',
      targetStep: 'published',
      actor: { authenticated: true, roles: ['Librarian'] },
    });

    expect(result.mode).to.equal('shadow');
    const resolved = requireResolved(result);
    expect(resolved.effectiveGroups).to.deep.equal(['stage']);
    expect(resolved.resolved.operationPolicy?.roles).to.deep.equal(['Librarian']);
    expect(resolved.resolved.operationPolicy?.allowedTargetSteps).to.deep.equal(['published']);
  });

  it('lets an explicit record-type mode override the less-specific global operation mode', async function () {
    configure('shadow', { submit: { mode: 'shadow' } });
    const fixture = createRecordValidationFixture({
      recordType: { id: 'record-type-1', name: 'dataset', recordValidation: { mode: 'enforce' } },
    });
    const result = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'submit',
    });
    expect(result.mode).to.equal('enforce');
  });

  it('discovers and enforces migrated create-and-submit and synchronous post-save operations without a source step', async function () {
    configure('enforce');
    const { MigrationV4ToV5FormConfigVisitor, linkMigrationWorkflow } = require('../../src');
    const { consoleLogger } = require('@researchdatabox/sails-ng-common');
    async function migrate(name: string, fields: unknown[]) {
      const visitor = new MigrationV4ToV5FormConfigVisitor(consoleLogger);
      const form = await visitor.start({ data: { name, type: 'dataset', fields } });
      return { form, graph: visitor.graph };
    }
    const source = await migrate('dataset-2.4-draft', [{ class: 'SaveButton', definition: { name: 'send', targetStep: 'queued' } }]);
    const dest = await migrate('dataset-2.4-queued', [{ class: 'TextField', definition: { name: 'title', required: true } }]);
    const queued = { name: 'queued', config: { form: dest.form.name, workflow: { stage: 'submitted' } } };
    linkMigrationWorkflow([source, dest], [queued]);
    (global as any).sails.config.validators = { definitions: formValidatorsSharedDefinitions };
    const fixture = createRecordValidationFixture({
      mode: 'enforce', form: dest.form, workflowSteps: { queued }, candidate: {
        metadata: { title: 'Ready' },
        metaMetadata: { brandId: 'brand-1', type: 'dataset', form: dest.form.name },
        workflow: queued.config.workflow,
      },
    });
    const { constructForm: _construct, executeValidators: _execute, ...dependencies } = fixture.dependencies;
    const service = new Services.RecordValidation(dependencies);
    const request = { ...fixture.request, validationOperation: 'submit-queued', targetStep: 'queued' };
    const operations = await service.discoverOperations({
      candidate: request.candidate, actor: request.actor, writeKind: 'create', canEdit: true, authorizedTargetSteps: ['queued'],
    });
    expect(operations).to.deep.include({ name: 'submit-queued', allowedTargetSteps: ['queued'] });
    for (const scenario of [
      { writeKind: 'create' as const },
      { writeKind: 'transition' as const, phase: 'post-save' as const, currentStep: 'queued' },
    ]) {
      const valid = requireResolved(await service.resolve({ ...request, ...scenario }));
      expect(valid.shouldBlock, JSON.stringify(valid.diagnostics)).to.equal(false);
      const invalid = requireResolved(await service.resolve({
        ...request, ...scenario, candidate: { ...request.candidate, metadata: {} },
      }));
      expect(invalid.shouldBlock).to.equal(true);
      expect(invalid.blockingErrors).to.have.length(1);
    }
  });

  it('returns stable role and target authorization diagnostics', async function () {
    const fixture = createRecordValidationFixture();
    const noMovement = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'submit',
    });
    expect(noMovement.status).to.equal('resolved');
    expect(noMovement.shouldBlock).to.equal(false);

    const roleFailure = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'submit',
      targetStep: 'review',
      actor: { authenticated: true, roles: ['Guest'] },
    });
    expect(roleFailure.shouldBlock).to.equal(true);
    expect(codes(roleFailure)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.operationRoleUnauthorized);

    const targetFailure = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'submit',
      targetStep: 'archived',
    });
    expect(targetFailure.shouldBlock).to.equal(true);
    expect(codes(targetFailure)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.operationTargetUnauthorized);
  });

  it('resolves and authorizes supplied operations without evaluating form validators when requested', async function () {
    for (const mode of ['shadow', 'enforce'] as const) {
      configure(mode);
      const authorizedFixture = createRecordValidationFixture();
      const authorized = await new Services.RecordValidation(authorizedFixture.dependencies).resolve({
        ...authorizedFixture.request,
        validationOperation: 'submit',
        evaluateFormValidators: false,
      });

      expect(authorized).to.deep.include({ status: 'resolved', shouldBlock: false, mode });
      expect(authorizedFixture.calls.validatorGroups).to.deep.equal([]);

      const unknownFixture = createRecordValidationFixture();
      const unknown = await new Services.RecordValidation(unknownFixture.dependencies).resolve({
        ...unknownFixture.request,
        validationOperation: 'missing-operation',
        evaluateFormValidators: false,
      });
      expect(unknown.shouldBlock).to.equal(true);
      expect(codes(unknown)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.operationUnknown);
      expect(unknownFixture.calls.validatorGroups).to.deep.equal([]);

      const unauthorizedFixture = createRecordValidationFixture();
      const unauthorized = await new Services.RecordValidation(unauthorizedFixture.dependencies).resolve({
        ...unauthorizedFixture.request,
        validationOperation: 'submit',
        evaluateFormValidators: false,
        actor: { authenticated: true, roles: ['Guest'] },
      });
      expect(unauthorized.shouldBlock).to.equal(true);
      expect(codes(unauthorized)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.operationRoleUnauthorized);
      expect(unauthorizedFixture.calls.validatorGroups).to.deep.equal([]);
    }
  });

  it('does not project expression context when form validators are disabled', async function () {
    configure('enforce');
    const metadata: Record<string, unknown> = { title: 'unchanged' };
    metadata.cycle = metadata;
    const fixture = createRecordValidationFixture({ candidate: { metadata } });

    const result = requireResolved(
      await new Services.RecordValidation(fixture.dependencies).resolve({
        ...fixture.request,
        validationOperation: 'submit',
        evaluateFormValidators: false,
      })
    );

    expect(result.shouldBlock).to.equal(false);
    expect(result.resolved).not.to.have.property('expressionContext');
    expect(codes(result)).not.to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.expressionContextUnsupported);
    expect(fixture.calls.validatorGroups).to.deep.equal([]);
  });

  it('discovers deterministic, authorization-filtered operation metadata without policy leaks', async function () {
    const form = validationForm({
      validationOperations: {
        publish: {
          enabledValidationGroups: ['submit'],
          label: ' Publish ',
          description: 'Publish this record',
          roles: ['Librarian'],
          allowedTargetSteps: ['published', 'private-stage'],
        },
        draft: {
          enabledValidationGroups: ['base'],
          label: 'Save draft',
          roles: ['Researcher', 'Librarian'],
        },
        hidden: {
          enabledValidationGroups: ['all'],
          roles: ['Admin'],
        },
        'bad operation': {
          enabledValidationGroups: ['all'],
        },
      },
    });
    Object.assign(form.validationOperations!.publish, { exceptionText: 'database password' });
    const fixture = createRecordValidationFixture({
      form,
      workflowSteps: {
        archived: { name: 'archived', config: { form: 'dataset-2.4-archived' } },
      },
    });
    fixture.dependencies.loadForm = async (formName, brand) => {
      fixture.calls.forms.push({ formName, brand });
      return {
        id: `form-${formName}`,
        name: formName,
        branding: brand,
        configuration: { ...form, name: formName },
      } as never;
    };
    const service = new Services.RecordValidation(fixture.dependencies);
    const operations = await service.discoverOperations({
      candidate: fixture.request.candidate,
      writeKind: 'update',
      actor: { authenticated: true, roles: ['Librarian'] },
      canEdit: true,
      authorizedTargetSteps: ['archived', 'published'],
    });

    expect(operations).to.deep.equal([
      { name: 'draft', label: 'Save draft', allowedTargetSteps: ['archived', 'published'] },
      {
        name: 'publish',
        label: 'Publish',
        description: 'Publish this record',
        allowedTargetSteps: ['published'],
      },
    ]);
    const transported = JSON.stringify(operations);
    for (const forbidden of [
      'roles',
      'enabledValidationGroups',
      'exceptionText',
      'database password',
      'validators',
    ]) {
      expect(transported).not.to.include(forbidden);
    }
    expect(fixture.calls.validatorGroups).to.deep.equal([]);
  });

  it('falls back once for a hidden current workflow step omitted from the bulk list', async function () {
    const fixture = createRecordValidationFixture();
    const loadWorkflowSteps = fixture.dependencies.loadWorkflowSteps;
    fixture.dependencies.loadWorkflowSteps = async recordType =>
      (await loadWorkflowSteps(recordType)).filter(step => step.name !== 'draft');

    const operations = await new Services.RecordValidation(fixture.dependencies).discoverOperations({
      candidate: fixture.request.candidate,
      writeKind: 'update',
      actor: { authenticated: true, roles: ['Researcher'] },
      canEdit: true,
      authorizedTargetSteps: [],
    });

    expect(operations).to.deep.equal([{ name: 'submit' }]);
    expect(fixture.calls.workflowStepLists).to.equal(1);
    expect(fixture.calls.workflowSteps).to.deep.equal(['draft']);
  });

  it('advertises targets only when their effective forms define the operation', async function () {
    const baseForm = validationForm({
      validationOperations: {
        save: { enabledValidationGroups: ['base'] },
      },
    });
    const reviewForm = validationForm({
      name: 'dataset-2.4-review',
      validationOperations: {
        submit: { enabledValidationGroups: ['submit'] },
      },
    });
    const publishedForm = validationForm({
      name: 'dataset-2.4-published',
      validationOperations: {
        publish: { enabledValidationGroups: ['submit'] },
      },
    });
    const fixture = createRecordValidationFixture({ form: baseForm });
    const forms = new Map([
      [String(baseForm.name), baseForm],
      [String(reviewForm.name), reviewForm],
      [String(publishedForm.name), publishedForm],
    ]);
    fixture.dependencies.loadForm = async (formName, brand) => {
      fixture.calls.forms.push({ formName, brand });
      const configuration = forms.get(formName);
      return configuration ? {
        id: `form-${formName}`,
        name: formName,
        branding: brand,
        configuration,
      } as never : null;
    };

    const operations = await new Services.RecordValidation(fixture.dependencies).discoverOperations({
      candidate: fixture.request.candidate,
      writeKind: 'update',
      actor: { authenticated: true, roles: ['Researcher'] },
      canEdit: true,
      authorizedTargetSteps: ['review', 'published'],
    });

    expect(operations).to.deep.equal([
      { name: 'publish', allowedTargetSteps: ['published'] },
      { name: 'save' },
      { name: 'submit', allowedTargetSteps: ['review'] },
    ]);
  });

  it('uses explicit deterministic presentation precedence for operations shared by forms', async function () {
    const baseForm = validationForm({
      validationOperations: {
        shared: { enabledValidationGroups: ['base'], label: 'Current form label' },
      },
    });
    const reviewForm = validationForm({
      name: 'dataset-2.4-review',
      validationOperations: {
        shared: { enabledValidationGroups: ['submit'], label: 'Review label' },
        targetOnly: { enabledValidationGroups: ['submit'], label: 'Review target label' },
      },
    });
    const publishedForm = validationForm({
      name: 'dataset-2.4-published',
      validationOperations: {
        shared: { enabledValidationGroups: ['submit'], label: 'Published label' },
        targetOnly: { enabledValidationGroups: ['submit'], label: 'Published target label' },
      },
    });
    const fixture = createRecordValidationFixture({ form: baseForm });
    const forms = new Map([
      [String(baseForm.name), baseForm],
      [String(reviewForm.name), reviewForm],
      [String(publishedForm.name), publishedForm],
    ]);
    fixture.dependencies.loadForm = async (formName, brand) => {
      fixture.calls.forms.push({ formName, brand });
      const configuration = forms.get(formName);
      return configuration ? {
        id: `form-${formName}`,
        name: formName,
        branding: brand,
        configuration,
      } as never : null;
    };

    const operations = await new Services.RecordValidation(fixture.dependencies).discoverOperations({
      candidate: fixture.request.candidate,
      writeKind: 'update',
      actor: { authenticated: true, roles: ['Researcher'] },
      canEdit: true,
      authorizedTargetSteps: ['review', 'published'],
    });

    expect(operations).to.deep.equal([
      {
        name: 'shared',
        label: 'Current form label',
        allowedTargetSteps: ['published', 'review'],
      },
      {
        name: 'targetOnly',
        label: 'Published target label',
        allowedTargetSteps: ['published', 'review'],
      },
    ]);
  });

  it('logs one sanitized diagnostic per failed constructed form during discovery', async function () {
    const fixture = createRecordValidationFixture({
      workflowSteps: {
        review: { name: 'review', config: { form: 'dataset-2.4-draft' } },
        published: { name: 'published', config: { form: 'dataset-2.4-draft' } },
      },
    });
    fixture.dependencies.constructForm = async () => {
      throw new Error('secret compiler exception for oid-1');
    };

    const operations = await new Services.RecordValidation(fixture.dependencies).discoverOperations({
      candidate: fixture.request.candidate,
      writeKind: 'update',
      actor: { authenticated: true, roles: ['Researcher'] },
      canEdit: true,
      authorizedTargetSteps: ['review', 'published'],
    });

    const warn = (global as any).sails.log.warn as sinon.SinonStub;
    expect(operations).to.deep.equal([]);
    expect(warn.callCount).to.equal(1);
    expect(String(warn.firstCall.args[0])).to.include('errorType=Error');
    expect(String(warn.firstCall.args[0])).not.to.include('secret compiler exception');
    expect(String(warn.firstCall.args[0])).not.to.include('oid-1');
  });

  it('bounds workflow queries and constructs each distinct discovered form once', async function () {
    const form = validationForm({
      validationOperations: {
        submit: { enabledValidationGroups: ['submit'], roles: ['Researcher'] },
      },
    });
    const fixture = createRecordValidationFixture({
      form,
      workflowSteps: {
        review: { name: 'review', config: { form: 'dataset-shared-target' } },
        published: { name: 'published', config: { form: 'dataset-shared-target' } },
      },
    });
    const constructions: string[] = [];
    fixture.dependencies.loadForm = async (formName, brand) => {
      fixture.calls.forms.push({ formName, brand });
      return {
        id: `form-${formName}`,
        name: formName,
        branding: brand,
        configuration: { ...form, name: formName },
      } as never;
    };
    fixture.dependencies.constructForm = async rawForm => {
      constructions.push(String(rawForm.name));
      return rawForm as never;
    };

    const operations = await new Services.RecordValidation(fixture.dependencies).discoverOperations({
      candidate: fixture.request.candidate,
      writeKind: 'update',
      actor: { authenticated: true, roles: ['Researcher'] },
      canEdit: true,
      authorizedTargetSteps: ['review', 'published'],
    });

    expect(operations).to.deep.equal([{
      name: 'submit',
      allowedTargetSteps: ['published', 'review'],
    }]);
    expect(fixture.calls.workflowStepLists).to.equal(1);
    expect(fixture.calls.workflowSteps).to.deep.equal([]);
    expect(fixture.calls.forms).to.deep.equal([
      { formName: 'dataset-2.4-draft', brand: 'brand-1' },
      { formName: 'dataset-shared-target', brand: 'brand-1' },
    ]);
    expect(constructions).to.deep.equal(['dataset-2.4-draft', 'dataset-shared-target']);
  });

  it('uses explicit discovery intent without applying a fabricated discovery operation', async function () {
    const form = validationForm({
      validationOperations: {
        discovery: { enabledValidationGroups: ['all'], roles: ['Admin'] },
        submit: { enabledValidationGroups: ['submit'], roles: ['Researcher'] },
      },
    });
    const fixture = createRecordValidationFixture({ form });

    const operations = await new Services.RecordValidation(fixture.dependencies).discoverOperations({
      candidate: fixture.request.candidate,
      writeKind: 'update',
      actor: { authenticated: true, roles: ['Researcher'] },
      canEdit: true,
      authorizedTargetSteps: [],
    });

    expect(operations).to.deep.equal([{ name: 'submit' }]);
  });

  it('discovers the effective form, record-type, and current-stage operation policy', async function () {
    const form = validationForm({
      validationOperations: {
        submit: {
          enabledValidationGroups: ['submit'],
          label: 'Form submit',
          roles: ['Researcher', 'Librarian'],
          allowedTargetSteps: ['review', 'published'],
        },
      },
    });
    const fixture = createRecordValidationFixture({
      form,
      recordType: {
        id: 'record-type-1',
        name: 'dataset',
        recordValidation: {
          operations: {
            submit: {
              label: 'Record type submit',
              description: 'Record type description',
              roles: ['Librarian'],
              allowedTargetSteps: ['published'],
            },
          },
        },
      },
      workflowSteps: {
        draft: {
          name: 'draft',
          config: {
            form: 'dataset-2.4-draft',
            recordValidation: {
              operations: {
                submit: {
                  label: 'Stage submit',
                  allowedTargetSteps: ['published'],
                },
              },
            },
          },
        },
      },
    });
    const service = new Services.RecordValidation(fixture.dependencies);
    fixture.dependencies.loadForm = async (formName, brand) => {
      fixture.calls.forms.push({ formName, brand });
      return {
        id: `form-${formName}`,
        name: formName,
        branding: brand,
        configuration: { ...form, name: formName },
      } as never;
    };
    const request = {
      candidate: fixture.request.candidate,
      writeKind: 'update' as const,
      actor: { authenticated: true, roles: ['Librarian'] },
      canEdit: true,
      authorizedTargetSteps: ['review', 'published'],
    };

    expect(await service.discoverOperations(request)).to.deep.equal([{
      name: 'submit',
      label: 'Stage submit',
      description: 'Record type description',
      allowedTargetSteps: ['published'],
    }]);
    expect(await service.discoverOperations({
      ...request,
      actor: { authenticated: true, roles: ['Researcher'] },
    })).to.deep.equal([]);
  });

  it('fails operation discovery safely when edit, actor, target, or policy authorization is absent', async function () {
    const fixture = createRecordValidationFixture();
    const service = new Services.RecordValidation(fixture.dependencies);
    const base = {
      candidate: fixture.request.candidate,
      writeKind: 'transition' as const,
      targetStep: 'published',
      actor: { authenticated: true, roles: ['Researcher'] },
      canEdit: true,
      authorizedTargetSteps: ['published'],
    };

    expect(await service.discoverOperations({ ...base, canEdit: false })).to.deep.equal([]);
    expect(await service.discoverOperations({
      ...base,
      actor: { authenticated: false, roles: ['Researcher'] },
    })).to.deep.equal([]);
    expect(await service.discoverOperations({ ...base, authorizedTargetSteps: ['review'] })).to.deep.equal([]);
    expect(await service.discoverOperations({
      ...base,
      actor: { authenticated: true, roles: ['Guest'] },
    })).to.deep.equal([]);

    const missingStage = createRecordValidationFixture({
      startingStep: null,
      workflowSteps: { draft: null },
    });
    expect(await new Services.RecordValidation(missingStage.dependencies).discoverOperations({
      candidate: missingStage.request.candidate,
      writeKind: 'update',
      actor: { authenticated: true, roles: ['Researcher'] },
      canEdit: true,
      authorizedTargetSteps: [],
    })).to.deep.equal([]);
  });

  it('diagnoses malformed policy arrays and fails closed only when enforced', async function () {
    const form = validationForm({
      validationOperations: {
        submit: { enabledValidationGroups: ['submit'], roles: ['Researcher'] },
      },
    });
    const malformedOverride = {
      id: 'record-type-1',
      name: 'dataset',
      recordValidation: { operations: { submit: { roles: ['Researcher', 42] } } },
    };
    const shadow = createRecordValidationFixture({ form, recordType: malformedOverride });
    const shadowResult = await new Services.RecordValidation(shadow.dependencies).resolve({
      ...shadow.request,
      validationOperation: 'submit',
    });
    expect(shadowResult.shouldBlock).to.equal(false);
    expect(codes(shadowResult)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.operationPolicyMalformed);

    configure('enforce');
    const enforce = createRecordValidationFixture({ form, recordType: malformedOverride });
    const enforceResult = await new Services.RecordValidation(enforce.dependencies).resolve({
      ...enforce.request,
      validationOperation: 'submit',
    });
    expect(enforceResult.shouldBlock).to.equal(true);
  });

  it('runs the strict all-validators sentinel when operation is omitted', async function () {
    const fixture = createRecordValidationFixture();
    const result = await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);
    expect(requireResolved(result).effectiveGroups).to.deep.equal([]);
    expect(fixture.calls.validatorGroups).to.deep.equal([[]]);
  });

  it('never treats client group arrays in record metadata as validation authority', async function () {
    const fixture = createRecordValidationFixture({
      candidate: {
        metadata: {
          title: 'Final title',
          enabledValidationGroups: ['none'],
          validationGroups: ['client-selected-group'],
        },
      },
    });
    const result = requireResolved(await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'submit',
    }));

    expect(result.effectiveGroups).to.deep.equal(['submit']);
    expect(fixture.calls.validatorGroups).to.deep.equal([['submit']]);
  });

  it('never traverses submitted object branches as expressions, summaries, or nested form groups', async function () {
    const injectedCandidateConfiguration = {
      expressions: [{
        name: 'candidate-selects-none',
        config: { target: 'form.enabledValidationGroups', template: '{"initial":"none"}' },
      }],
      component: {
        class: 'SuggestedValidationSummaryComponent',
        config: { enabledValidationGroups: ['conditional'] },
      },
      tabs: [{ expressions: [{
        name: 'nested-candidate-selects-none',
        config: { target: 'form.enabledValidationGroups', template: '{"initial":"none"}' },
      }] }],
    };
    const form = validationForm({ componentDefinitions: [{
      name: 'payload',
      component: { class: 'SimpleInputComponent' },
      model: { class: 'SimpleInputModel', config: {} },
    } as never] });
    const fixture = createRecordValidationFixture({ form, candidate: { metadata: { payload: injectedCandidateConfiguration } } });
    fixture.dependencies.constructForm = async rawForm => {
      fixture.calls.constructions += 1;
      const constructed = structuredClone(rawForm) as unknown as {
        componentDefinitions: Array<{ model?: { config?: Record<string, unknown> } }>;
      };
      constructed.componentDefinitions[0].model!.config!.value = injectedCandidateConfiguration;
      return constructed as never;
    };

    const result = requireResolved(await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request));
    expect(result.resolved.conditionalGroups).to.deep.equal(['base']);
    expect(result.effectiveGroups).to.deep.equal([]);
    expect(result.advisoryGroups).to.deep.equal([]);
    expect(fixture.calls.validatorGroups).to.deep.equal([[]]);
  });

  it('preserves an empty operation group array as the shared all-validators sentinel', async function () {
    const form = validationForm({ validationOperations: { submit: { enabledValidationGroups: [] } } });
    const fixture = createRecordValidationFixture({ form });
    const result = requireResolved(
      await new Services.RecordValidation(fixture.dependencies).resolve({
        ...fixture.request,
        validationOperation: 'submit',
      })
    );
    expect(result.effectiveGroups).to.deep.equal([]);
  });

  it('builds a final-state, allowlisted, explicit, normalized, privacy-preserving context', async function () {
    const fixture = createRecordValidationFixture({
      candidate: { metadata: { title: 'Merged final title', nested: { valid: true } } },
    });
    const adversarialRequest = {
      ...fixture.request,
      validationOperation: 'submit',
      targetStep: 'review',
      currentStep: 'draft',
      actor: {
        authenticated: true,
        roles: [' Researcher ', 'Admin', 'Researcher'],
        username: 'private-user',
        id: 'private-id',
        token: 'private-token',
      },
      requestParameters: JSON.parse(
        '{"locale":"en-AU","token":"request-token","nested":{"safe":true},"__proto__":{"polluted":true}}'
      ),
      allowedRequestParameterNames: ['locale', 'nested', 'token', '__proto__'],
      runtimeContext: { clock: '2026-08-22T00:00:00Z' },
      rawRequest: { authorization: 'Bearer secret' },
      session: { secret: 'session-secret' },
      user: { password: 'password-secret' },
    } as unknown as RecordValidationRequest;
    const result = await new Services.RecordValidation(fixture.dependencies).resolve(adversarialRequest);
    const context = requireResolved(result).resolved.expressionContext!;

    expect(context.formData).to.deep.equal({ title: 'Merged final title', nested: { valid: true } });
    expect(context.formData).not.to.equal(fixture.request.candidate.metadata);
    expect(context.requestParams).to.deep.equal({ locale: 'en-AU', nested: { safe: true } });
    expect(context.runtimeContext).to.deep.equal({ clock: '2026-08-22T00:00:00Z' });
    expect(context.actor).to.deep.equal({ authenticated: true, roles: ['Admin', 'Researcher'] });
    expect(context.workflow).to.deep.equal({ currentStep: 'draft', targetStep: 'review' });
    expect(JSON.stringify(context)).not.to.match(
      /private-|request-token|Bearer|session-secret|password-secret|username|rawRequest/
    );
  });

  it('treats projection cycles as failures', async function () {
    let getterRuns = 0;
    const metadata: Record<string, unknown> = { title: 'safe' };
    Object.defineProperty(metadata, 'getterSecret', {
      enumerable: true,
      get: () => {
        getterRuns += 1;
        return 'must-not-run';
      },
    });
    metadata.functionSecret = () => 'must-not-run';
    metadata.cycle = metadata;
    const fixture = createRecordValidationFixture({ candidate: { metadata } });
    const shadow = await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);
    expect(getterRuns).to.equal(0);
    expect(shadow.status).to.equal('unresolved');
    expect(codes(shadow)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.expressionContextUnsupported);
    expect(shadow.shouldBlock).to.equal(false);

    configure('enforce');
    const enforceFixture = createRecordValidationFixture({ candidate: { metadata } });
    const enforce = await new Services.RecordValidation(enforceFixture.dependencies).resolve(enforceFixture.request);
    expect(enforce.status).to.equal('unresolved');
    expect(enforce.shouldBlock).to.equal(true);
    expect(getterRuns).to.equal(0);
  });

  it('projects undefined, dates, and class instances with native JSON semantics', async function () {
    configure('enforce');
    class MetadataDetails {
      public constructor(
        public readonly label: string,
        public readonly omitted: unknown = undefined
      ) {}
    }
    const metadata = {
      title: 'safe',
      omitted: undefined,
      created: new Date('2026-08-23T01:02:03.000Z'),
      details: new MetadataDetails('class value'),
    };
    const fixture = createRecordValidationFixture({ candidate: { metadata } });

    const result = requireResolved(
      await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request)
    );

    expect(result.shouldBlock).to.equal(false);
    expect(result.resolved.expressionContext?.formData).to.deep.equal({
      title: 'safe',
      created: '2026-08-23T01:02:03.000Z',
      details: { label: 'class value' },
    });
    expect(codes(result)).not.to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.expressionContextUnsupported);
  });

  it('uses the server allowlist when caller-side request-parameter narrowing is omitted', async function () {
    const fixture = createRecordValidationFixture();
    const result = requireResolved(
      await new Services.RecordValidation(fixture.dependencies).resolve({
        ...fixture.request,
        requestParameters: { locale: 'en-AU' },
      })
    );
    expect(result.resolved.expressionContext?.requestParams).to.deep.equal({ locale: 'en-AU' });
    expect(codes(result)).not.to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.requestParameterDropped);
  });

  it('diagnoses dropped request parameters without exposing their names or values', async function () {
    const fixture = createRecordValidationFixture();
    const result = requireResolved(
      await new Services.RecordValidation(fixture.dependencies).resolve({
        ...fixture.request,
        requestParameters: { forbiddenSecretName: 'forbidden-secret-value' },
      })
    );
    expect(result.resolved.expressionContext?.requestParams).to.deep.equal({});
    expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.requestParameterDropped);
    expect(JSON.stringify(result.diagnostics)).not.to.match(/forbiddenSecretName|forbidden-secret-value/);
  });

  it('discovers and folds conditional expressions in deterministic declaration/traversal order', async function () {
    const expression = (name: string, template: string) => ({
      name,
      config: {
        target: 'form.enabledValidationGroups',
        conditionKind: 'jsonata',
        condition: 'formData.activate',
        template,
      },
    });
    const form = validationForm({
      componentDefinitions: [
        {
          name: 'first',
          expressions: [expression('include', '{"initial":"current","groups":{"include":["conditional"]}}')],
        } as never,
        {
          name: 'second',
          expressions: [expression('exclude', '{"initial":"current","groups":{"exclude":["base"]}}')],
        } as never,
      ],
    });
    const fixture = createRecordValidationFixture({ form });
    const result = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'submit',
      targetStep: 'review',
    });

    const resolved = requireResolved(result);
    expect(resolved.resolved.conditionalGroups).to.deep.equal(['conditional']);
    expect(resolved.effectiveGroups).to.deep.equal(['submit']);

    const withoutOperation = await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);
    const conditionallyResolved = requireResolved(withoutOperation);
    expect(conditionallyResolved.resolved.conditionalGroups).to.deep.equal(['conditional']);
    expect(conditionallyResolved.effectiveGroups).to.deep.equal([]);
  });

  it('rejects browser-routed and browser-context conditions without changing groups', async function () {
    const form = validationForm({
      componentDefinitions: [
        {
          name: 'field',
          expressions: [
            {
              name: 'final-state',
              config: {
                target: 'form.enabledValidationGroups',
                conditionKind: 'jsonpointer',
                condition: '/activate',
                template: '{"groups":{"include":["conditional"]}}',
              },
            },
            {
              name: 'history',
              config: {
                target: 'form.enabledValidationGroups',
                conditionKind: 'jsonpointer',
                condition: '/activate::field.value.changed',
                template: '{"groups":{"exclude":["base"]}}',
              },
            },
            {
              name: 'event-context',
              config: {
                target: 'form.enabledValidationGroups',
                conditionKind: 'jsonata',
                condition: 'event.value != null',
                template: '{"groups":{"include":["conditional"]}}',
              },
            },
            {
              name: 'query-context',
              config: {
                target: 'form.enabledValidationGroups',
                conditionKind: 'jsonata_query',
                condition: 'querySource.enabled',
                template: '{"groups":{"include":["conditional"]}}',
              },
            },
            {
              name: 'operation-only',
              config: {
                target: 'form.enabledValidationGroups',
                operation: 'clientOnlyGroupOperation',
              },
            },
          ],
        } as never,
      ],
    });
    const fixture = createRecordValidationFixture({ form });
    const result = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'submit',
      targetStep: 'review',
    });
    expect(requireResolved(result).resolved.conditionalGroups).to.deep.equal(['base']);
    expect(
      codes(result).filter(code => code === RECORD_VALIDATION_DIAGNOSTIC_CODES.expressionUnsupported)
    ).to.have.length(4);
    const historyDiagnostic = result.diagnostics.find(item => item.message.includes('browser event history'));
    expect(historyDiagnostic).not.to.equal(undefined);
  });

  it('lets JSONata evaluate absent browser-only roots in the server context', async function () {
    configure('enforce');
    for (const condition of [
      '$count(formData.items{event: value}) > 0',
      '$count(formData.items{value: event}) > 0',
      '$count(formData.items^(event)) > 0',
    ]) {
      const form = validationForm({ componentDefinitions: [{
        name: 'nested-browser-context',
        expressions: [{
          name: 'nested-browser-context-expression',
          config: {
            target: 'form.enabledValidationGroups',
            conditionKind: 'jsonata',
            condition,
            template: '{"groups":{"include":["conditional"]}}',
          },
        }],
      } as never] });
      const fixture = createRecordValidationFixture({
        form,
        candidate: { metadata: { items: [{ value: 1 }] } },
      });

      const result = requireResolved(
        await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request)
      );

      expect(codes(result), condition).not.to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.expressionUnsupported);
    }
  });

  it('allows value identifiers in predicates and bound JSONata lambdas', async function () {
    const form = validationForm({ componentDefinitions: [{
      name: 'legitimate-value-identifiers',
      expressions: [{
        name: 'predicate-and-lambda',
        config: {
          target: 'form.enabledValidationGroups',
          conditionKind: 'jsonata',
          condition: '$count(formData.items[value > 0]) > 0',
          template: '($mapped := $map(formData.items, function($value){$value}); {"groups":{"include":["conditional"]}})',
        },
      }],
    } as never] });
    const fixture = createRecordValidationFixture({ form, candidate: { metadata: { items: [{ value: 1 }] } } });
    const result = requireResolved(await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request));
    expect(result.resolved.conditionalGroups).to.deep.equal(['base', 'conditional']);
    expect(codes(result)).not.to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.expressionUnsupported);
  });

  it('evaluates JSONata containing quoted double-colons without treating the literal as browser history', async function () {
    const form = validationForm({
      componentDefinitions: [
        {
          name: 'quoted-literal',
          expressions: [
            {
              name: 'quoted-literal-expression',
              config: {
                target: 'form.enabledValidationGroups',
                conditionKind: 'jsonata',
                condition: 'formData.title = "a::b"',
                template: '{"groups":{"include":["conditional"]},"note":"x::y"}',
              },
            },
          ],
        } as never,
      ],
    });
    const fixture = createRecordValidationFixture({
      form,
      candidate: { metadata: { title: 'a::b' } },
    });
    const result = requireResolved(await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request));
    expect(result.resolved.conditionalGroups).to.deep.equal(['base', 'conditional']);
    expect(result.effectiveGroups).to.deep.equal([]);
    expect(codes(result)).not.to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.expressionUnsupported);
  });

  it('skips validation-group expressions disabled on form ready', async function () {
    const form = validationForm({
      componentDefinitions: [
        {
          name: 'interaction-only',
          expressions: [
            {
              name: 'interaction-only-expression',
              config: {
                target: 'form.enabledValidationGroups',
                conditionKind: 'jsonata',
                condition: 'true',
                runOnFormReady: false,
                template: '{"groups":{"include":["conditional"]}}',
              },
            },
          ],
        } as never,
      ],
    });
    const fixture = createRecordValidationFixture({ form });
    const result = requireResolved(await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request));
    expect(result.resolved.conditionalGroups).to.deep.equal(['base']);
    expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.expressionUnsupported);
  });

  it('propagates the legacy empty-initial deprecation from an expression fold', async function () {
    const form = validationForm({
      componentDefinitions: [
        {
          name: 'legacy-empty',
          expressions: [
            {
              name: 'legacy-empty-expression',
              config: {
                target: 'form.enabledValidationGroups',
                template: '{"initial":"empty","groups":{"include":["conditional"]}}',
              },
            },
          ],
        } as never,
      ],
    });
    const fixture = createRecordValidationFixture({ form });
    const result = requireResolved(await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request));
    expect(result.resolved.conditionalGroups).to.deep.equal(['conditional']);
    expect(result.effectiveGroups).to.deep.equal([]);
    expect(codes(result)).to.include('validation-group-initial-empty-deprecated');
  });

  it('fails closed for malformed blocking expressions in enforce and remains non-blocking in shadow', async function () {
    const form = validationForm({
      componentDefinitions: [
        {
          name: 'broken',
          expressions: [
            {
              name: 'broken-expression',
              config: {
                target: 'form.enabledValidationGroups',
                conditionKind: 'jsonata',
                condition: '(',
                template: '{"groups":{"include":["conditional"]}}',
              },
            },
          ],
        } as never,
      ],
    });
    const shadow = createRecordValidationFixture({ form });
    const shadowResult = await new Services.RecordValidation(shadow.dependencies).resolve({
      ...shadow.request,
      validationOperation: 'submit',
      targetStep: 'review',
    });
    expect(shadowResult.shouldBlock).to.equal(false);
    expect(codes(shadowResult)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.expressionEvaluationFailed);

    configure('enforce');
    const enforce = createRecordValidationFixture({ form });
    const enforceResult = await new Services.RecordValidation(enforce.dependencies).resolve({
      ...enforce.request,
      validationOperation: 'submit',
      targetStep: 'review',
    });
    expect(enforceResult.shouldBlock).to.equal(true);
  });

  it('diagnoses malformed expression results and unknown effective groups safely', async function () {
    configure('enforce');
    const form = validationForm({
      validationOperations: { submit: { enabledValidationGroups: ['not-declared'] } },
      componentDefinitions: [
        {
          name: 'bad-result',
          expressions: [
            {
              name: 'bad-result-expression',
              config: { target: 'form.enabledValidationGroups', template: '"not-a-change"' },
            },
          ],
        } as never,
      ],
    });
    const fixture = createRecordValidationFixture({ form });
    const result = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'submit',
    });
    expect(result.shouldBlock).to.equal(true);
    expect(result.status).to.equal('unresolved');
    expect(codes(result)).to.include.members([
      RECORD_VALIDATION_DIAGNOSTIC_CODES.expressionResultMalformed,
      RECORD_VALIDATION_DIAGNOSTIC_CODES.validationGroupUnknown,
    ]);
  });

  it('returns unknown operation groups as non-executable unresolved state in shadow', async function () {
    const form = validationForm({
      validationOperations: { submit: { enabledValidationGroups: ['not-declared'] } },
    });
    const fixture = createRecordValidationFixture({ form });
    const result = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'submit',
    });
    expect(result).to.deep.include({ status: 'unresolved', shouldBlock: false });
    expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.validationGroupUnknown);
  });

  it('only returns resolved groups accepted by ValidatorsSupport', async function () {
    const fixture = createRecordValidationFixture();
    const result = requireResolved(await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request));
    expect(() =>
      new ValidatorsSupport().checkValidationGroups(result.resolved.constructedForm.validationGroups ?? {}, [
        ...result.effectiveGroups,
      ])
    ).not.to.throw();
  });

  it('emits duration, mode/outcome, error, timeout, and configuration telemetry per resolution', async function () {
    const fixture = createRecordValidationFixture();
    const result = await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'submit',
      requestParameters: { secret: 'never-observed' },
    });
    expect(result.status).to.equal('resolved');
    expect(resolutionEvents()).to.have.length(1);
    expect(latestResolutionEvent()).to.deep.include({
      requestId: 'request-1',
      recordType: 'dataset',
      formName: 'dataset-2.4-draft',
      operation: 'submit',
      writeKind: 'update',
      phase: 'pre-save',
      mode: 'shadow',
      status: 'resolved',
      outcome: 'valid',
      shouldBlock: false,
      wouldBlock: false,
      blockingErrorCount: 0,
      advisoryErrorCount: 0,
      timeoutKind: 'none',
      configurationDiagnosticCount: 0,
    });
    expect(latestResolutionEvent().durationMs).to.be.a('number').and.at.least(0);
    expect(JSON.stringify(resolutionEvents())).not.to.contain('never-observed');

    const log = (global as any).sails.log.info.lastCall.args[1];
    expect(log).to.deep.include({
      event: 'record_validation_completed',
      request_id: 'request-1',
      record_type: 'dataset',
      form: 'dataset-2.4-draft',
      validation_operation: 'submit',
      write_kind: 'update',
      phase: 'pre-save',
      mode: 'shadow',
      outcome: 'valid',
    });
    expect(JSON.stringify(log)).not.to.contain('never-observed');

    const failing = createRecordValidationFixture();
    failing.dependencies.loadForm = async () => null;
    await new Services.RecordValidation(failing.dependencies).resolve(failing.request);
    expect(latestResolutionEvent()).to.deep.include({
      recordType: 'dataset',
      formName: 'dataset-2.4-draft',
      status: 'unresolved',
      outcome: 'configuration-error',
      wouldBlock: true,
    });
    expect(latestResolutionEvent().configurationDiagnosticCount).to.equal(1);
  });

  it('logs one value-free performance event for a resolved validation', async function () {
    sails.log.level = 'verbose';
    sails.config.recordValidation.timeoutMs = 0;
    const form = validationForm({
      validationGroups: {
        ...validationForm().validationGroups,
        advisory: { description: 'advisory', initialMembership: 'none' },
      },
      componentDefinitions: [suggestedSummary(['advisory']) as never],
    });
    const fixture = createRecordValidationFixture({
      form,
      candidate: { metadata: { title: 'private-record-content' } },
    });
    fixture.dependencies.executeValidators = async (_form, groups) =>
      validatorExecution(groups.includes('submit')
        ? [validatorSummary({ id: 'private-field-name', message: 'private-validator-message' })]
        : []);
    const result = requireResolved(await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'submit',
      phase: 'post-save',
      requestParameters: { locale: 'private-request-parameter' },
      runtimeContext: { token: 'private-runtime-context' },
    }));
    expect(result.blockingErrors).to.have.length(1);
    expect(result.blockingErrors[0].field).to.equal('private-field-name');
    expect(performanceEvents()).to.have.length(1);
    expect(resolutionEvents()).to.have.length(1);
    const [event] = performanceEvents();
    expect(event).to.include({
      request_id: 'request-1',
      record_type: 'dataset',
      form: 'dataset-2.4-draft',
      validation_operation: 'submit',
      write_kind: 'update',
      mode: 'shadow',
      blocking_error_count: 1,
      validation_budget_ms: 5_000,
      deadline_overrun_ms: 0,
    });
    expect(event).to.have.all.keys(
      'event', 'request_id', 'record_type', 'form', 'validation_operation', 'write_kind', 'mode',
      'blocking_error_count', 'advisory_error_count', 'duration_ms', 'step_durations_ms',
      'validation_budget_ms', 'deadline_overrun_ms'
    );
    expect(event.duration_ms).to.be.a('number').and.at.least(0);
    const durations = event.step_durations_ms as Record<string, unknown>;
    for (const step of [
      'authoritative_context',
      'form_definition_clone',
      'form_construction',
      'transformation_form_clone',
      'transformation_collection',
      'transformation_application',
      'group_resolution',
      'blocking_validators',
      'advisory_validators',
    ]) {
      expect(durations[step], step).to.be.a('number').and.at.least(0);
    }
    expect(event).not.to.have.property('sanitizer_state_at_start');
    expect(JSON.stringify(event)).not.to.include('private-');
    expect(JSON.stringify(event)).not.to.include('raw-value');
  });

  it('captures a shadow timeout before transformations make the candidate safe', async function () {
    sails.log.level = 'verbose';
    sails.config.recordValidation.timeoutMs = 30;
    let sanitizerState: 'cold' | 'warm' = 'cold';
    const sanitizerSnapshot = sinon.stub(domSanitizerModule, 'getSanitizerState').callsFake(() => sanitizerState);
    let now = 100;
    const clock = sinon.stub(performance, 'now').callsFake(() => now);
    const timers = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let markCollectionStarted: () => void;
    const collectionStarted = new Promise<void>(resolve => { markCollectionStarted = resolve; });
    let releaseCollection: (() => void) | undefined;
    const fixture = createRecordValidationFixture();
    fixture.dependencies.collectTransformations = async () => {
      sanitizerState = 'warm';
      markCollectionStarted();
      await new Promise<void>(resolve => { releaseCollection = resolve; });
      return [];
    };
    try {
      const validation = new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);
      await collectionStarted;
      now += 30;
      await timers.tickAsync(30);
      const result = await validation;
      expect(result).to.deep.include({ status: 'unresolved', shouldBlock: true });
      expect(result.transformedCandidate).to.equal(undefined);
      expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.blockingTimeout);
      expect(performanceEvents()).to.have.length(1);
      const [event] = performanceEvents();
      expect(event).to.include({
        validation_budget_ms: 30,
        last_completed_step: 'transformation_form_clone',
        safe_persistence_candidate: false,
        sanitizer_state_at_start: 'cold',
      });
      expect(sanitizerSnapshot.callCount).to.equal(1);
      expect(sanitizerState).to.equal('warm');
      expect(event.event_loop_delay_estimate_ms).to.be.a('number').and.at.least(0);
      expect(event.deadline_overrun_ms).to.be.a('number').and.at.least(0);
      expect(event.step_durations_ms).to.have.property('transformation_collection');
      expect(event.step_durations_ms).not.to.have.property('transformation_application');

      releaseCollection?.();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(event.step_durations_ms).not.to.have.property('transformation_application');
      expect(performanceEvents()).to.have.length(1);
    } finally {
      releaseCollection?.();
      timers.restore();
      clock.restore();
      sanitizerSnapshot.restore();
    }
  });

  for (const stallDuring of ['transformation_collection', 'blocking_validators'] as const) {
    it(`reports a shadow timeout and measures timer drift after ${stallDuring} overruns`, async function () {
      sails.log.level = 'verbose';
      sails.config.recordValidation.timeoutMs = 50;
      const dirtyHtml = '<p>private-html-content</p><script>alert(1)</script>';
      const cleanHtml = DomSanitizerService.sanitizeWithProfile(dirtyHtml, 'html');
      const fixture = createRecordValidationFixture({ candidate: { metadata: { description: dirtyHtml } } });
      let now = 100;
      const afterTransformations = stallDuring === 'blocking_validators';
      fixture.dependencies.collectTransformations = async (_form, checkDeadline) => {
        if (!afterTransformations) now += 70;
        checkDeadline?.();
        return [richHtmlTransformation(dirtyHtml, cleanHtml)];
      };
      fixture.dependencies.executeValidators = async () => {
        if (afterTransformations) now += 70;
        return validatorExecution();
      };
      const clock = sinon.stub(performance, 'now').callsFake(() => now);
      const timers = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const result = await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);

        expect(result).to.deep.include({ status: 'unresolved', shouldBlock: !afterTransformations });
        expect(result.transformedCandidate?.metadata.description).to.equal(afterTransformations ? cleanHtml : undefined);
        expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.blockingTimeout);
        expect(resolutionEvents()).to.have.length(1);
        expect(performanceEvents()).to.have.length(0);

        now += 5;
        await timers.tickAsync(50);
        expect(performanceEvents()).to.have.length(1);
        const [event] = performanceEvents();
        expect(event).to.include({
          validation_budget_ms: 50,
          last_completed_step: afterTransformations ? 'group_resolution' : 'transformation_form_clone',
          safe_persistence_candidate: afterTransformations,
          sanitizer_state_at_start: 'warm',
          deadline_overrun_ms: 20,
          event_loop_delay_estimate_ms: 25,
        });
        expect(event.step_durations_ms).to.have.property(stallDuring, 70);
        expect(JSON.stringify(event)).not.to.include('private-html-content');
        expect(JSON.stringify(event)).not.to.include('<script>');
      } finally {
        timers.restore();
        clock.restore();
      }
    });
  }

  it('skips performance collection when the service namespace overrides verbose with info', async function () {
    const lines: Record<string, unknown>[] = [];
    const destination = new Writable({
      write(chunk, _encoding, done) {
        lines.push(JSON.parse(chunk.toString()));
        done();
      },
    });
    sails.config.log = { ...log, customLogger: log.createPinoLogger('verbose', destination) };
    sails.config.lognamespace = { RecordValidationService: 'info' };
    const sanitizerSnapshot = sinon.spy(domSanitizerModule, 'getSanitizerState');
    try {
      const fixture = createRecordValidationFixture();
      requireResolved(await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request));
      expect(lines.filter(line => line.name === 'RecordValidationService').map(line => line.event)).to.deep.equal([
        'record_validation_completed',
      ]);
      expect(sanitizerSnapshot.callCount).to.equal(0);

      sails.config.lognamespace = { RecordValidationService: 'verbose' };
      requireResolved(await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request));
      const [event] = lines.filter(line => line.event === 'record_validation_performance');
      expect(event).to.include({ name: 'RecordValidationService', level: 'verbose' });
      expect(sanitizerSnapshot.callCount).to.equal(1);
    } finally {
      sanitizerSnapshot.restore();
    }
  });

  it('bounds actual OpenTelemetry attributes across hostile unresolved references and diagnostic identities', async function () {
    const hostileValues: string[] = [];
    for (let index = 0; index < 16; index += 1) {
      const recordType = `hostile-record-type-${index}`;
      const formName = `hostile-form-${index}`;
      const operation = `hostileOperation${index}`;
      hostileValues.push(recordType, formName, operation);
      const fixture = createRecordValidationFixture({
        candidate: { metaMetadata: { brandId: 'brand-1', type: recordType, form: formName } },
      });
      await new Services.RecordValidation(fixture.dependencies).resolve({
        ...fixture.request,
        validationOperation: operation,
      });
    }

    const unresolvedRuns = getCapturedOpenTelemetryMeasurements().filter(measurement =>
      measurement.name === 'redbox.record_validation.runs' &&
      measurement.attributes['record_validation.status'] === 'unresolved'
    );
    expect(unresolvedRuns).to.have.length(16);
    for (const measurement of unresolvedRuns) {
      expect(measurement.attributes).to.include({
        'record_validation.record_type': 'unresolved',
        'record_validation.form': 'unresolved',
        'record_validation.operation': 'unresolved',
      });
    }

    for (let index = 0; index < 16; index += 1) {
      const validatorClass = `HostileValidator${index}`;
      const validatorCode = `hostile-validator-code-${index}`;
      const field = `hostileField${index}`;
      const pointerSegment = `hostile-pointer-${index}`;
      hostileValues.push(validatorClass, validatorCode, field, pointerSegment);
      const fixture = createRecordValidationFixture();
      fixture.dependencies.executeValidators = async () => validatorExecution([
        validatorSummary({
          id: field,
          errors: [{
            class: validatorClass,
            message: `@${validatorCode}`,
            params: {},
            targetField: { angularComponents: [pointerSegment, index] },
          }],
          lineagePaths: {
            formConfig: ['componentDefinitions', index],
            dataModel: [pointerSegment, index],
            angularComponents: [pointerSegment, index],
            angularComponentsJsonPointer: `/${pointerSegment}/${index}`,
            layout: [`${pointerSegment}-layout`, index],
            layoutJsonPointer: `/${pointerSegment}-layout/${index}`,
          },
        }),
      ]);
      await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);
    }

    const measurements = getCapturedOpenTelemetryMeasurements();
    const prohibitedAttributeNames = [
      'record_validation.expression_name',
      'record_validation.validator_class',
      'record_validation.validator_code',
      'record_validation.field',
      'record_validation.pointer',
      'record_validation.lineage',
    ];
    for (const measurement of measurements) {
      expect(Object.keys(measurement.attributes)).not.to.include.members(prohibitedAttributeNames);
    }
    const validatorDiagnostics = measurements.filter(measurement =>
      measurement.name === 'redbox.record_validation.diagnostics' &&
      measurement.attributes['record_validation.code'] === 'record-validation-validator-failure'
    );
    expect(validatorDiagnostics).to.have.length(16);
    expect(new Set(validatorDiagnostics.map(measurement => JSON.stringify(measurement.attributes))).size).to.equal(1);
    const serializedMeasurements = JSON.stringify(measurements);
    for (const hostileValue of hostileValues) expect(serializedMeasurements).not.to.include(hostileValue);
  });

  it('keeps diagnostics and logs free of raw values and request parameters', async function () {
    const fixture = createRecordValidationFixture({
      candidate: { metadata: { title: 'raw-secret-title', nested: { token: 'raw-secret-token' } } },
    });
    const service = new Services.RecordValidation(fixture.dependencies);
    await service.resolve({
      ...fixture.request,
      requestParameters: { secret: 'raw-secret-parameter' },
      runtimeContext: { credential: 'raw-secret-runtime' },
      actor: { authenticated: true, roles: ['Researcher', 'raw-secret-role'] },
    });

    const observable = JSON.stringify({
      logs: (global as any).sails.log.info.args,
    });
    expect(observable).not.to.match(/raw-secret-title|raw-secret-token|raw-secret-parameter|raw-secret-runtime|raw-secret-role/);
  });

  it('buckets unknown client operation names before logs and telemetry', async function () {
    const fixture = createRecordValidationFixture();
    const service = new Services.RecordValidation(fixture.dependencies);

    const result = await service.resolve({
      ...fixture.request,
      validationOperation: 'UnknownExternalOperation',
    });

    expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.operationUnknown);
    const observable = JSON.stringify((global as any).sails.log.info.args);
    expect(observable).not.to.include('UnknownExternalOperation');
  });

  it('does not let observability failures change resolver behavior', async function () {
    const fixture = createRecordValidationFixture();
    (global as any).sails.log.info.throws(new Error('private logger failure'));

    const result = await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);

    expect(result.status).to.equal('resolved');
    expect(result.shouldBlock).to.equal(false);
    expect((global as any).sails.log.warn.calledWith('Record validation observability failed.')).to.equal(true);
  });

  it('discovers advisory groups and executes blocking and advisory visitors separately', async function () {
    const form = validationForm({
      validationGroups: {
        ...validationForm().validationGroups,
        advisory: { description: 'advisory', initialMembership: 'none' },
      },
      componentDefinitions: [suggestedSummary(['advisory']) as never],
      validationOperations: { submit: { enabledValidationGroups: ['base'] } },
    });
    const fixture = createRecordValidationFixture({ form });
    fixture.dependencies.executeValidators = async (_form, groups) => {
      fixture.calls.validatorGroups.push([...groups]);
      return validatorExecution(groups.includes('advisory') ? [validatorSummary()] : []);
    };
    const result = requireResolved(
      await new Services.RecordValidation(fixture.dependencies).resolve({
        ...fixture.request,
        validationOperation: 'submit',
      })
    );

    expect(result.advisoryGroups).to.deep.equal(['advisory']);
    expect(fixture.calls.validatorGroups).to.deep.equal([['base'], ['advisory']]);
    expect(result.blockingErrors).to.deep.equal([]);
    expect(result.advisoryErrors).to.have.length(1);
    expect(result.shouldBlock).to.equal(false);
    expect(result).not.to.have.any.keys('problems', 'outcome');
    expect(latestResolutionEvent()).to.deep.include({
      outcome: 'valid',
      blockingErrorCount: 0,
      advisoryErrorCount: 1,
      wouldBlock: false,
    });
  });

  describe('migrated enforce-mode saves', function () {
    const show = { action: 'setVisibility' };
    const change = { formModel_$_valueChanges: [show] };
    const conditional = {
      visibilityCriteria: 'show',
      subscribe: { driver: { ...change, onValueLoaded: [show] } },
    };

    const defaultDriver = { class: 'TextField', definition: { name: 'driver', subscribe: { form: { onFormLoaded: [{ action: 'publishValueLoaded' }] } } } };
    async function save(
      field: any,
      value: unknown,
      driver: unknown = 'hide',
      role = 'Admin',
      shouldBlock = true,
      source: any = defaultDriver,
      metadata = { [source.definition.name]: driver, ...(value !== undefined && { [field.definition.name]: value }) },
      overrides = { version: 1 }
    ) {
      configure('enforce');
      (global as any).sails.config.validators = { definitions: formValidatorsSharedDefinitions };
      const { MigrationV4ToV5FormConfigVisitor, migrationReport } = require('../../src');
      const visitor = new MigrationV4ToV5FormConfigVisitor(require('@researchdatabox/sails-ng-common').consoleLogger);
      visitor.overrides = overrides;
      const migrated = JSON.parse(
        JSON.stringify(
          await visitor.start({
            data: {
              name: 'conservative',
              fields: [structuredClone(source), structuredClone(field)],
            },
          })
        )
      );
      const form = validationForm({
        componentDefinitions: migrated.componentDefinitions,
        validators: migrated.validators,
      });
      const fixture = createRecordValidationFixture({
        mode: 'enforce',
        form,
        candidate: { metadata },
      });
      const { constructForm: _construct, executeValidators: _execute, ...dependencies } = fixture.dependencies;
      const result = requireResolved(
        await new Services.RecordValidation(dependencies).resolve({
          ...fixture.request,
          actor: { authenticated: true, roles: [role] },
        })
      );
      expect(result.mode).to.equal('enforce');
      expect(
        result.shouldBlock,
        JSON.stringify({
          source,
          metadata,
          diagnostics: result.diagnostics,
          rules: migrationReport(visitor.graph).rules,
        })
      ).to.equal(shouldBlock);
      const pointers = result.blockingErrors.map(issue => issue.pointer);
      expect(pointers.length > 0).to.equal(shouldBlock);
      return {
        pointers,
        item: migrated.componentDefinitions[1],
        migrated,
        rules: migrationReport(visitor.graph).rules,
      };
    }

    it('rejects blank v4 text values for static and visible required fields', async function () {
      for (const extra of [{}, conditional]) {
        const field = { class: 'TextField', definition: { name: 'answer', required: true, ...extra } };
        for (const value of [false, 0, {}, true, 1]) {
          const Field = require('../resources/v4-migration/field-base.cjs');
          expect(new Field({ value }).formModel.value).to.equal('');
          await save(field, value, 'show');
        }
        await save(field, '0', 'show', 'Admin', false);
      }
    });

    it('keeps required validation when visibility is overridden', async function () {
      const field = { class: 'TextField', definition: { name: 'answer', required: true, ...conditional } };
      const overrides = { version: 1, expressions: { '/answer': { visibility: 'false' } } };
      await save(field, '', 'show', 'Admin', true, defaultDriver, undefined, overrides);
    });

    it('requires configured checkbox values but accepts stale radio and dropdown values', async function () {
      for (const controlType of ['checkbox', 'radio', 'dropdown']) {
        const field = { class: 'SelectionField', compClass: 'SelectionFieldComponent', definition: {
          name: 'answer', required: true, controlType, options: [{ value: 'ok', label: 'OK' }],
        } };
        if (controlType === 'checkbox') {
          expect((await save(field, [])).pointers).to.have.length(1);
          for (const value of [['stale'], [null]]) await save(field, value);
          await save(field, ['ok'], 'hide', 'Admin', false);
        } else await save(field, 'stale', 'hide', 'Admin', false);
      }
    });

    it('applies outer roles and modes to static fields and repeatable rows', async function () {
      const text = { class: 'TextField', definition: { name: 'answer', required: true } };
      const group = { class: 'Container', definition: { name: 'g', fields: [
        { ...text, definition: { ...text.definition, groupName: 'g' } },
      ] } };
      const rows = { class: 'RepeatableContainer', compClass: 'RepeatableTextfieldComponent',
        definition: { name: 'rows', fields: [text] } };
      for (const field of [text, group, rows]) {
        const restricted = { ...field, roles: ['Admin'] };
        await save(restricted, undefined, 'hide', 'Guest', false);
        await save(restricted, undefined);
        await save({ ...field, viewOnly: true }, undefined, 'hide', 'Admin', false);
      }
      for (const value of [[], [''], [0], false]) await save({ ...rows, roles: ['Admin'] }, value);
      await save({ ...rows, roles: ['Admin'] }, ['ok'], 'hide', 'Admin', false);
      await save({ ...rows, roles: ['Admin'] }, [''], 'hide', 'Guest', false);
    });

    it('drops collection-only required when v4 creates an optional initial row', async function () {
      for (const [compClass, child] of [
        ['RepeatableGroupComponent', { class: 'Container', definition: { name: 'g', fields: [] } }],
        ['RepeatableTextfieldComponent', { class: 'TextField', definition: { cssClasses: 'wide' } }],
        ['RepeatableVocabComponent', { class: 'VocabField', definition: { sourceType: 'query', vocabQueryId: 'lookup-contributor' } }],
      ]) {
        const field = { class: 'RepeatableContainer', compClass, definition: { name: 'rows', required: true, fields: [child] } };
        await save(field, [], 'hide', 'Admin', false);
      }
    });

    it('compares expanded contributor paths and retains names inside row groups', async function () {
      for (const validation of [{ required: true }, { activeValidators: { email: ['required'] } }]) {
        const c = { class: 'ContributorField', definition: { name: 'c', ...validation } };
        const group = { class: 'Container', definition: { name: 'g', fields: [c] } };
        const standalone = { ...c, definition: { ...c.definition, groupName: 'g' } };
        for (const field of [group, standalone]) {
          const { rules } = await save(field, { name: 'Ada' }, 'hide', 'Admin', !!validation.required);
          expect(rules.some((r: any) => r.weakensValidation && r.reason.includes('groupName'))).to.equal(true);
        }
        const rows = { class: 'RepeatableContainer', compClass: 'RepeatableGroupComponent',
          definition: { name: 'rows', fields: [group] } };
        const { pointers, rules, migrated } = await save(rows, [{ c: { name: 'Ada' } }]);
        expect(rules.some((r: any) => r.reason.includes('groupName'))).to.equal(false);
        if (validation.required) expect(pointers).to.include('/rows/0/c/email');
        else expect(migrated.validators[0].targetField.dataModel).to.deep.equal(['rows', 0, 'c', 'email']);
        await save(rows, [{ c: { name: 'Ada', email: 'ada@example.org' } }], 'hide', 'Admin', false);
      }
    });

    it('enforces truthy required strings even on readonly text fields', async function () {
      for (const required of ['false', '0', 'no']) {
        const { item, pointers } = await save(
          {
            class: 'TextField',
            definition: {
              name: 'answer',
              required,
              readOnly: true,
            },
          },
          ''
        );
        expect(item.model.config.validators).to.deep.include({ class: 'required' });
        expect(pointers).to.include('/answer');
      }
    });

    it('keeps required checks when a standalone groupName would read the wrong driver', async function () {
      const source = { ...defaultDriver, definition: { ...defaultDriver.definition, groupName: 'person' } };
      const { rules, item } = await save(
        { class: 'TextField', definition: { name: 'answer', required: true, ...conditional } },
        '',
        'hide',
        'Admin',
        true,
        source,
        { person: { driver: 'show' }, driver: 'hide', answer: '' }
      );
      expect(item.model.config.validators).to.deep.include({ class: 'required' });
      expect(rules.some((r: any) => r.weakensValidation && r.reason.includes('groupName'))).to.equal(true);
    });

    it('blocks mismatched group paths in both directions', async function () {
      const group = (name: string, child: unknown) => ({ class: 'Container', definition: { name, fields: [child] } });
      const a = { class: 'TextField', definition: { name: 'a', required: true } };
      const g = group('g', a);
      const nested = group('o', group('g', { ...a, definition: { ...a.definition, groupName: 'g' } }));
      for (const [field, data, pointer] of [
        [g, { a: '', g: { a: 'ok' } }, undefined],
        [g, { a: 'ok' }, '/g/a'],
        [nested, { g: { a: '' }, o: { g: { a: 'ok' } } }, undefined],
      ] as const) {
        const { pointers, rules } = await save(field, undefined, 'hide', 'Admin', !!pointer, defaultDriver, data);
        expect(pointers).to.deep.equal(pointer ? [pointer] : []);
        expect(rules.some((r: any) => r.pointer === (field === g ? '/g/a' : '/o/g/a') && r.weakensValidation)).to.equal(
          true
        );
      }
    });

    it('ignores outer behaviour and validation keys in enforce mode', async function () {
      const text = { class: 'TextField', definition: { name: 'answer' } };
      const { item, rules } = await save(
        { ...text, required: true, validators: ['required'], disabledExpression: 'true' },
        '',
        'hide',
        'Admin',
        false
      );
      expect(item.expressions ?? []).to.be.empty;
      for (const key of ['required', 'validators', 'disabledExpression'])
        expect(rules.some((r: any) => r.reason.includes(key + ' is not used in v4') && !r.weakensValidation)).to.equal(
          true
        );
      const hidden = await save(
        {
          ...text,
          visibilityCriteria: 'show',
          definition: { name: 'answer', required: true, subscribe: conditional.subscribe },
        },
        ''
      );
      expect(hidden.pointers).to.include('/answer');
      expect(hidden.rules.some((r: any) => r.reason === 'Outer visibilityCriteria is not used in v4' && !r.weakensValidation)).to.equal(true);
      const contributor = await save(
        {
          class: 'ContributorField',
          activeValidators: { email: null },
          definition: { name: 'answer', required: true },
        },
        {}
      );
      expect(contributor.pointers).to.include('/answer/email');
    });

    it('preserves initial row checks across class overrides and accepts optional blank rows', async function () {
      const field = {
        class: 'RepeatableContainer',
        compClass: 'RepeatableTextfieldComponent',
        definition: {
          name: 'rows',
          required: false,
          fields: [{ class: 'TextField', definition: { required: true } }],
        },
      };
      const overrides = { version: 1, classes: { TextField: 'TextField' } };
      const result = await save(field, [], 'hide', 'Admin', true, defaultDriver, undefined, overrides);
      expect(result.pointers).to.deep.equal(['/rows']);
      expect(result.rules.some((r: any) => r.weakensValidation)).to.equal(false);
      for (const value of [false, 0, {}, [false], [0], [['']], ['x', ['x']]]) await save(field, value);
      for (const value of [[true], [1], [['x']], ['x', ['', 'y']]]) await save(field, value, 'hide', 'Admin', false);
      field.definition.required = true;
      field.definition.fields[0].definition.required = false;
      for (const value of [[], [''], undefined]) await save(field, value, 'hide', 'Admin', false);
    });

    it('enforces stock finalKeywords and child-only required text rows', async function () {
      // v4.6.1 form-config/default-1.0-draft.js
      const field = {
        class: 'RepeatableContainer',
        compClass: 'RepeatableTextfieldComponent',
        definition: {
          label: '@dmpt-finalKeywords',
          help: '@dmpt-finalKeywords-help',
          name: 'finalKeywords',
          editOnly: true,
          required: true,
          fields: [
            {
              class: 'TextField',
              definition: {
                required: true,
                type: 'text',
                validationMessages: { required: '@dataRecord-keywords-required' },
              },
            },
          ],
        },
      };
      for (const required of [true, false]) {
        field.definition.required = required;
        for (const [value, pointer] of [
          [[], '/finalKeywords'],
          [null, '/finalKeywords'],
          [undefined, '/finalKeywords'],
          [[''], '/finalKeywords/0'],
          [['x', ''], '/finalKeywords/1'],
          [['x'], undefined],
        ] as const) {
          const { rules, pointers, item } = await save(field, value, 'hide', 'Admin', !!pointer);
          expect(pointers).to.deep.equal(pointer ? [pointer] : []);
          expect(item.model.config.validators).to.deep.include({ class: 'required' });
          expect(rules.some((r: any) => r.weakensValidation)).to.equal(false);
        }
      }
    });

    it('keeps the initial row gate for conditional or custom text validation', async function () {
      for (const extra of [{ visibilityCriteria: 'show' }, { validators: ['custom'] }]) {
        const { rules } = await save(
          {
            class: 'RepeatableContainer',
            compClass: 'RepeatableTextfieldComponent',
            definition: {
              name: 'rows',
              fields: [{ class: 'TextField', definition: { name: 'entry', required: true, ...extra } }],
            },
          },
          [],
          'hide',
          'Admin',
          false
        );
        expect(rules.some((r: any) => r.weakensValidation && r.reason.includes('initial v4 row'))).to.equal(true);
      }
    });

    it('blocks migration when an empty repeatable bypasses required row validation in enforce mode', async function () {
      const { rules } = await save(
        {
          class: 'RepeatableContainer',
          compClass: 'RepeatableTextfieldComponent',
          definition: {
            name: 'rows',
            allowZeroRows: true,
            fields: [{ class: 'TextField', definition: { name: 'entry', required: true } }],
          },
        },
        [],
        'hide',
        'Admin',
        false
      );
      expect(rules.some((r: any) => r.weakensValidation && r.reason.includes('allowZeroRows'))).to.equal(true);
    });

    // Extracted from v4.6.1 form-config/publication/tab-{citation,submit}-1.0.js.
    const publication = require('../resources/v4-migration/publication.json');
    it('keeps required checks for inner mode flags', async function () {
      for (const flag of ['viewOnly', 'editOnly']) {
        const { rules, item } = await save({ class: 'TextField', definition: {
          name: 'answer', required: true, [flag]: true, ...conditional,
        } }, '', 'show');
        expect(item.constraints.allowModes ?? []).to.be.empty;
        expect(rules.some((r: any) => r.status === 'unsupported' && r.reason.includes('definition.' + flag))).to.equal(true);
      }
    });

    it('enforces vocabulary objectRequired with and without a working visibility guard', async function () {
      for (const extra of [{}, conditional, { ...conditional, subscribe: { driver: change } }]) {
        const field = { class: 'VocabField', compClass: 'VocabFieldComponent', definition: {
          name: 'answer', required: true, sourceType: 'query', vocabQueryId: 'lookup-contributor', ...extra,
        } };
        for (const term of [{}, false, 0, [], '', { label: 'term' }, ['term'], 'term'])
          await save(field, term, 'show', 'Admin', require('lodash').isEmpty(term));
      }
    });

    it('checks legacy full names on lookup rows and permits stock creator ORCID text', async function () {
      const creators = structuredClone(publication.creators);
      await save(creators, [{ given_name: 'Jane', email: 'j@example.org', orcid: 'legacy' }], 'hide', 'Admin', false);
      delete creators.definition.fields[0].definition.freeText;
      await save(creators, [{ text_full_name: 'Jane Doe', email: '' }]);
    });

    it('ignores inner roles for Guest and Admin saves', async function () {
      for (const role of ['Guest', 'Admin']) {
        const { item, rules } = await save({ class: 'TextField', definition: {
          name: 'answer', roles: ['Admin'], required: true,
        } }, '', 'show', role);
        expect(item.constraints.authorization.allowRoles).to.deep.equal([]);
        expect(rules.some((r: any) => r.status === 'unsupported' && r.reason.includes('definition.roles'))).to.equal(true);
      }
    });

    it('matches v4 load visibility and required state or retains the static required check', async function () {
      this.timeout(15000);
      const Field = require('../resources/v4-migration/field-base.cjs');
      const { jsonataCompile } = require('@researchdatabox/sails-ng-common');
      for (const type of ['TextField', 'TextArea', 'MarkdownTextArea', 'Toggle']) {
        const toggle = type === 'Toggle';
        const visibilityCriteria = toggle ? false : type === 'MarkdownTextArea' ? '' : 'show';
        const target = { class: 'TextField', definition: { name: 'answer', required: true, ...conditional, visibilityCriteria } };
        for (const options of [{}, { value: '' }, { value: toggle ? true : 'show' }, { value: 0 }, { value: false },
          { defaultValue: 'show' }, { defaultValue: 0 }, { defaultValue: false }]) {
          const definition = { ...defaultDriver.definition, ...options };
          const source = { class: type, ...((toggle || type === 'MarkdownTextArea') && { compClass: type + 'Component' }), definition };
          for (const stored of [undefined, null, '', toggle ? true : 'show']) {
            const metadata = stored === undefined ? {} : { driver: stored };
            const loaded = { ...definition, ...(stored !== undefined && { value: stored }) };
            const bus = { events: new Map(), pending: [] };
            const driver = new Field(loaded, bus);
            if (toggle) driver.value = Field.setToggle(loaded, true);
            if (type === 'MarkdownTextArea') driver.value ??= '';
            const legacy = new Field({ ...target.definition, validators: ['required'] }, bus);
            driver.fire('form', 'onFormLoaded', true);
            const unsupported = toggle ? !!options.value : (!!options.value || options.value === 0 || options.value === false || !!options.defaultValue);
            const { item, rules } = await save(target, undefined, stored, 'Guest',
              unsupported || legacy.formModel.validators.length > 0, source, metadata);
            if (unsupported) {
              expect(rules.some((r: any) => r.status === 'unsupported' && r.reason.includes('on load'))).to.equal(true);
              expect(item.expressions ?? []).to.be.empty;
            } else {
              const visible = jsonataCompile(item.expressions[0].config.template);
              expect(await visible.evaluate({ formData: metadata })).to.equal(legacy.visible);
            }
          }
        }
      }
    });

    it('rejects stored false for required HiddenValue', async function () {
      for (const extra of [{}, conditional])
        await save({ class: 'HiddenValue', definition: { name: 'answer', required: true, ...extra } }, false, 'show');
    });

    it('blocks publication date migration and enforces both actions for text targets', async function () {
      const { jsonataCompile } = require('@researchdatabox/sails-ng-common');
      for (const action of ['setRequired', 'setRequiredAndClearValueOnFalse']) {
        const [driver, date] = structuredClone(publication.embargo);
        for (const event of ['onValueLoaded', 'onValueUpdate']) date.definition.subscribe.embargoByDate[event][0].action = action;
        const result = await save(date, '2025-02-29', true, 'Admin', false, driver);
        expect(result.rules.filter((r: any) => r.weakensValidation && /Moment/.test(r.reason))).to.have.length(2);
        date.class = 'TextField';
        delete date.compClass;
        for (const enabled of [true, false]) {
          const { rules, item } = await save(date, '', enabled, 'Admin', enabled, driver);
          expect(rules.filter((r: any) => r.kind === 'subscribe').every((r: any) => r.status === 'converted')).to.equal(true);
          await save(date, '2030-01-01', enabled, 'Admin', false, driver);
          if (action === 'setRequiredAndClearValueOnFalse') {
            const config = item.expressions.find((e: any) => e.config.target === 'model.value').config;
            expect(config.runOnFormReady).to.equal(true);
            expect(await jsonataCompile(config.template).evaluate({ formData: { embargoByDate: enabled, embargoUntil: '2030-01-01' } }))
              .to.equal(enabled ? '2030-01-01' : null);
          }
        }
      }
    });

    it('activates publication email independently for given and family names', async function () {
      for (const key of ['given_name', 'family_name']) {
        await save(publication.creators, [{}, { [key]: 'Al', email: '' }]);
        await save(publication.creators, [{}, { [key]: 'Al', email: 'a@b.org' }], 'hide', 'Admin', false);
      }
    });

    it('enforces a restricted contributor only for eligible editors', async function () {
      const field = { class: 'ContributorField', roles: ['Admin'], definition: { name: 'answer', required: true } };
      await save(field, undefined, 'hide', 'Guest', false);
      const { pointers, migrated } = await save(field, undefined);
      expect(pointers).to.have.length(3);
      expect(migrated.validators.map((v: any) => v.targetField.dataModel.join('/')))
        .to.include.members(['answer', 'answer/name', 'answer/email']);
    });

    it('enforces optional contributor email only in named rows', async function () {
      const field = {
        class: 'RepeatableContributor', compClass: 'RepeatableContributorComponent',
        definition: { name: 'answer', fields: [
          { class: 'ContributorField', definition: { activeValidators: { email: ['required', 'email'] } } },
        ] },
      };
      await save(field, [{}, { name: 'Alice', email: '' }]);
      for (const name of ['', null]) await save(field, [{ name, text_full_name: 'Alice', email: '' }]);
      Object.assign(field.definition.fields[0].definition.activeValidators, { text_full_name: ['required'] });
      await save(field, [{ text_full_name: 'Al', email: 'a@b.org' }], 'hide', 'Admin', false);
      await save(field, [{}, { name: 'Alice', email: 'alice@example.org' }], 'hide', 'Admin', false);
    });

    for (const [scenario, options, required] of [
      ['plain', {}, ['name', 'email']],
      ['change only', { ...conditional, subscribe: { driver: change } }, ['name', 'email']],
      ['split names', { ...conditional, splitNames: true }, ['family_name', 'given_name', 'email']],
      ['active validators', { ...conditional, activeValidators: { orcid: ['required'] } }, ['name', 'email', 'orcid']],
    ] as const) {
      it('rejects an empty required contributor with ' + scenario + ' configuration', async function () {
        const { pointers } = await save({ class: 'ContributorField', definition: { name: 'answer', required: true, ...options } }, {});
        expect(pointers).to.have.members(required.map(key => '/answer/' + key));
      });
    }

    it('rejects an untouched required Toggle', async function () {
      const { item, pointers } = await save({ class: 'Toggle', compClass: 'ToggleComponent', definition: { name: 'answer', required: true } }, undefined);
      expect(item.model.config.defaultValue).to.equal('');
      expect(pointers).to.deep.equal(['/answer']);
    });

    it('rejects a missing value after rejecting a combined visibility and population subscription', async function () {
      const actions = [{ ...show, returnData: true }, { action: 'utilityService.runTemplate', template: '<%= data %>' }];
      const { item, rules } = await save({ class: 'TextField', definition: {
        name: 'answer', required: true, visibilityCriteria: 'show', subscribe: { driver: { formModel_$_valueChanges: actions } },
      } }, '');
      expect(item.expressions ?? []).to.be.empty;
      expect(item.model.config.validators).to.deep.include({ class: 'required' });
      expect(rules.filter((r: any) => r.pointer === '/answer').every((r: any) => r.status === 'unsupported')).to.equal(true);
    });

    for (const extra of [{ validators: [{ class: 'requiredTrue' }] }, { disabledExpression: '<%= missing %>' }]) {
      it('keeps all static checks after a diagnosis for ' + Object.keys(extra)[0], async function () {
        const { migrated, item } = await save({ class: 'TextField', definition: {
          name: 'answer', required: true, minLength: 2, ...conditional, ...extra,
        } }, '');
        expect(migrated.validators ?? []).to.be.empty;
        expect(item.model.config.validators.map((v: any) => v.class)).to.include.members(['required', 'minLength']);
      });
    }

    it('counts emoji as two code units in role-restricted hoisted checks', async function () {
      const { migrated, item } = await save({ class: 'TextField', roles: ['Admin'], definition: {
        name: 'answer', minLength: 2, maxLength: 1, ...conditional,
      } }, '😀', 'show');
      expect(item.constraints.authorization.allowRoles).to.deep.equal(['Admin']);
      expect(migrated.validators).to.have.length(2);
      for (const validator of migrated.validators) {
        expect(validator.config.roleGroups).to.deep.equal([['Admin']]);
        const expression = require('@researchdatabox/sails-ng-common').jsonataCompile(validator.config.expression);
        expect(await expression.evaluate({ driver: 'show', answer: '😀' })).to.equal(validator.config.description.startsWith('minLength'));
      }
    });
  });

  it('enforces migrated conditional validation on draft saves and the destination operation', async function () {
    (global as any).sails.config.validators = { definitions: formValidatorsSharedDefinitions };
    const { MigrationV4ToV5FormConfigVisitor, linkMigrationWorkflow, migrateFormConfigVerify } = require('../../src');
    const logger = require('@researchdatabox/sails-ng-common').consoleLogger;
    const migrate = async (name: string, fields: unknown[]) => {
      const visitor = new MigrationV4ToV5FormConfigVisitor(logger);
      const form = await visitor.start({ data: { name, type: 'dataset', skipValidationOnSave: false, fields } });
      return { form: JSON.parse(JSON.stringify(form)), graph: visitor.graph };
    };
    const conditional = [
      { class: 'TextField', definition: { name: 'driver',
        subscribe: { form: { onFormLoaded: [{ action: 'publishValueLoaded' }] } } } },
      { class: 'TextField', definition: { name: 'answer', required: true, visibilityCriteria: 'yes',
        subscribe: { driver: { onValueLoaded: [{ action: 'setVisibility' }],
          formModel_$_valueChanges: [{ action: 'setVisibility' }] } } } },
    ];
    const source = await migrate('dataset-2.4-draft', [...conditional,
      { class: 'SaveButton', definition: { name: 'draft', disableValidation: true } },
      { class: 'SaveButton', definition: { name: 'submit', targetStep: 'review' } },
    ]);
    const destination = await migrate('dataset-2.4-review', conditional);
    linkMigrationWorkflow([source, destination], [{ name: 'draft', config: { form: source.form.name } }, { name: 'review', config: { form: destination.form.name } }]);
    const [draft, submit] = source.form.componentDefinitions.slice(2, 4).map((item: any) => item.component.config.operation);
    for (const [operation, driver, count] of [[draft, 'yes', 1], [undefined, 'yes', 1], [undefined, '', 0], [submit, 'yes', 1], [submit, '', 0]]) {
      const transition = operation === submit;
      const form = transition ? destination.form : source.form;
      await migrateFormConfigVerify(form, logger);
      const fixture = createRecordValidationFixture({ mode: 'enforce', form, candidate: { metadata: { driver, answer: '' } } });
      const { constructForm: _construct, executeValidators: _execute, ...dependencies } = fixture.dependencies;
      const result = requireResolved(await new Services.RecordValidation(dependencies).resolve({
        ...fixture.request, validationOperation: operation, ...(transition && { writeKind: 'transition' as const, currentStep: 'draft', targetStep: 'review' }),
      }));
      expect(result.blockingErrors.length).to.equal(count);
    }
  });

  it('enforces required children even when ordinary or unsupported repeatable containers are hidden', async function () {
    (global as any).sails.config.validators = { definitions: formValidatorsSharedDefinitions };
    const { MigrationV4ToV5FormConfigVisitor } = require('../../src');
    const visitor = new MigrationV4ToV5FormConfigVisitor(require('@researchdatabox/sails-ng-common').consoleLogger);
    const rule = {
      visibilityCriteria: 'show',
      subscribe: { driver: { onValueLoaded: [{ action: 'setVisibility' }], formModel_$_valueChanges: [{ action: 'setVisibility' }] } },
    };
    const required = (name: string) => ({ class: 'TextField', definition: { name, required: true } });
    const migrated = await visitor.start({ data: {
      name: 'nested',
      fields: [
        { class: 'TextField', definition: { name: 'driver', subscribe: { form: { onFormLoaded: [{ action: 'publishValueLoaded' }] } } } },
        { class: 'Container', compClass: 'GenericGroupComponent', definition: { name: 'person', ...rule, fields: [required('email')] } },
        { class: 'RepeatableContainer', compClass: 'RepeatableTextfieldComponent', definition: { name: 'rows', ...rule, fields: [required('entry')] } },
      ],
    } });
    const form = validationForm({ componentDefinitions: migrated.componentDefinitions, validators: migrated.validators });
    const fixture = createRecordValidationFixture({ form, candidate: { metadata: { driver: 'hide', person: { email: '' }, rows: [''] } } });
    const { constructForm: _construct, executeValidators: _execute, ...dependencies } = fixture.dependencies;
    const result = requireResolved(await new Services.RecordValidation(dependencies).resolve(fixture.request));
    expect(result.blockingErrors.map(issue => issue.pointer)).to.have.members(['/person/email', '/rows/0']);
  });

  it('runs migrated visibility guards and keeps selector-disabled required fields blocking', async function () {
    (global as any).sails.config.validators = { definitions: formValidatorsSharedDefinitions };
    const { MigrationV4ToV5FormConfigVisitor } = require('../../src');
    const visitor = new MigrationV4ToV5FormConfigVisitor(require('@researchdatabox/sails-ng-common').consoleLogger);
    const migrated = await visitor.start({ data: {
      name: 'gated',
      fields: [
        { class: 'RelatedObjectSelector', definition: { name: 'selector' } },
        { class: 'TextField', definition: { name: 'driver', subscribe: { form: { onFormLoaded: [{ action: 'publishValueLoaded' }] } } } },
        { class: 'TextField', definition: {
          name: 'dependent', required: true, disabledExpression: '<%= _.isEmpty(relatedRecordId) %>',
        } },
        { class: 'TextField', definition: {
          name: 'conditional', required: true, maxLength: 3, visibilityCriteria: 'show',
          subscribe: { driver: { onValueLoaded: [{ action: 'setVisibility' }], formModel_$_valueChanges: [{ action: 'setVisibility' }] } },
        } },
      ],
    } });
    expect(migrated.behaviours[0].actions[0].config.properties[0].fieldPath).to.equal('/dependent');
    for (const [driver, conditional, count] of [['hide', '', 1], ['show', '', 2], ['show', 'long', 2], ['show', 'ok', 1]]) {
      const form = validationForm({ componentDefinitions: migrated.componentDefinitions, validators: migrated.validators });
      const fixture = createRecordValidationFixture({ form, candidate: { metadata: { driver, conditional } } });
      const { constructForm: _construct, executeValidators: _execute, ...dependencies } = fixture.dependencies;
      const result = requireResolved(await new Services.RecordValidation(dependencies).resolve(fixture.request));
      expect(result.blockingErrors.map(issue => issue.field)).to.include('dependent');
      expect(result.blockingErrors.length).to.equal(count);
    }
  });

  it('applies actor roles and edit mode to migrated root validation during saves', async function () {
    (global as any).sails.config.validators = { definitions: formValidatorsSharedDefinitions };
    const { MigrationV4ToV5FormConfigVisitor } = require('../../src');
    const visitor = new MigrationV4ToV5FormConfigVisitor(require('@researchdatabox/sails-ng-common').consoleLogger);
    const rule = {
      required: true, visibilityCriteria: 'show',
      subscribe: { driver: { onValueLoaded: [{ action: 'setVisibility' }], formModel_$_valueChanges: [{ action: 'setVisibility' }] } },
    };
    const migrated = await visitor.start({ data: {
      name: 'restricted',
      fields: [
        { class: 'TextField', definition: { name: 'driver', subscribe: { form: { onFormLoaded: [{ action: 'publishValueLoaded' }] } } } },
        { class: 'TextField', roles: ['Admin'], definition: { ...rule, name: 'privateField' } },
        { class: 'TextField', viewOnly: true, definition: { ...rule, name: 'display' } },
      ],
    } });
    for (const role of ['Guest', 'Admin']) {
      const form = validationForm({ componentDefinitions: migrated.componentDefinitions, validators: migrated.validators });
      const fixture = createRecordValidationFixture({ form, candidate: { metadata: { driver: 'show' } } });
      const { constructForm: _construct, executeValidators: _execute, ...dependencies } = fixture.dependencies;
      const result = requireResolved(await new Services.RecordValidation(dependencies).resolve({
        ...fixture.request, actor: { authenticated: true, roles: [role] },
      }));
      expect(result.blockingErrors.length).to.equal(role === 'Admin' ? 1 : 0);
    }
  });

  it('keeps disabled required controls blocking without a migration validation gate', async function () {
    (global as any).sails.config.validators = { definitions: formValidatorsSharedDefinitions };
    const form = validationForm({
      componentDefinitions: [require('../resources/v4-migration/fixtures.cjs').disabledRequired],
    });
    const fixture = createRecordValidationFixture({ form, candidate: { metadata: {} } });
    const { constructForm: _construct, executeValidators: _execute, ...dependencies } = fixture.dependencies;
    const result = requireResolved(await new Services.RecordValidation(dependencies).resolve(fixture.request));
    expect(result.blockingErrors.map(issue => issue.field)).to.deep.equal(['dependent']);
  });

  it('uses the existing constructor and ValidatorFormConfigVisitor for both production passes', async function () {
    (global as unknown as { sails: { config: Record<string, unknown> } }).sails.config.validators = {
      definitions: formValidatorsSharedDefinitions,
    };
    const form = validationForm({
      validationGroups: {
        all: { description: 'all', initialMembership: 'all' },
        none: { description: 'none', initialMembership: 'none' },
        base: { description: 'base', initialMembership: 'none' },
        advisory: { description: 'advisory', initialMembership: 'none' },
      },
      componentDefinitions: [
        {
          name: 'blockingTitle',
          component: { class: 'SimpleInputComponent' },
          model: {
            class: 'SimpleInputModel',
            config: { validators: [{ class: 'required', groups: { include: ['base'] } }] },
          },
        } as never,
        {
          name: 'advisoryDescription',
          component: { class: 'SimpleInputComponent' },
          model: {
            class: 'SimpleInputModel',
            config: { validators: [{ class: 'required', groups: { include: ['advisory'] } }] },
          },
        } as never,
        {
          name: 'formats',
          component: {
            class: 'CheckboxWithDetailsComponent',
            config: {
              options: [{ value: 'image', label: 'Images' }],
              detailFields: [{
                name: 'volume',
                component: { class: 'SimpleInputComponent' },
                model: {
                  class: 'SimpleInputModel',
                  config: { validators: [{ class: 'required', groups: { include: ['advisory'] } }] },
                },
              }],
            },
          },
        },
        suggestedSummary(['advisory']) as never,
      ],
      validationOperations: { submit: { enabledValidationGroups: ['base'] } },
    });
    const fixture = createRecordValidationFixture({
      form,
      candidate: { metadata: { formats: [{ value: 'image', details: {} }] } },
    });
    const { constructForm: _construct, executeValidators: _execute, ...productionDependencies } = fixture.dependencies;
    const result = requireResolved(
      await new Services.RecordValidation(productionDependencies).resolve({
        ...fixture.request,
        validationOperation: 'submit',
      })
    );

    expect(result.blockingErrors.map(issue => issue.field)).to.deep.equal(['blockingTitle']);
    expect(result.advisoryErrors[0].field).to.equal('advisoryDescription');
    expect(result.advisoryErrors.map(issue => issue.pointer)).to.deep.equal([
      '/advisoryDescription', '/formats/option:image/volume',
    ]);
    expect(result.blockingErrors[0].pointer).to.equal('/blockingTitle');
  });

  it('returns an immutable sanitized candidate and treats htmlSanitized as nonblocking in every rollout mode', async function () {
    const dirtyHtml = '<p>Safe</p><script>alert(1)</script><img src="x" onerror="alert(2)">';
    const form = validationForm({
      componentDefinitions: [{
        name: 'description',
        component: { class: 'RichTextEditorComponent' },
        model: { class: 'RichTextEditorModel' },
      } as never],
    });

    for (const mode of ['shadow', 'enforce'] as const) {
      configure(mode);
      (global as any).sails.config.record = { form: { htmlSanitizationMode: 'sanitize' } };
      (global as any).sails.config.validators = { definitions: formValidatorsSharedDefinitions };
      const metadata = { description: dirtyHtml, untouched: { retained: true } };
      const fixture = createRecordValidationFixture({ form, candidate: { metadata } });
      const { constructForm: _construct, executeValidators: _execute, ...productionDependencies } =
        fixture.dependencies;

      const result = requireResolved(
        await new Services.RecordValidation(productionDependencies).resolve(fixture.request)
      );

      expect(result.shouldBlock, mode).to.equal(false);
      expect(result.blockingErrors, mode).to.deep.equal([]);
      expect(result.advisoryErrors.map(issue => issue.class), mode).to.deep.equal(['htmlSanitized']);
      expect(result.transformedCandidate.metadata.description, mode).to.equal('<p>Safe</p><img src="x">');
      expect(result.transformedCandidate.metadata.untouched, mode).to.deep.equal({ retained: true });
      expect(fixture.request.candidate.metadata, mode).to.deep.equal(metadata);
      expect(latestResolutionEvent(), mode).to.deep.include({
        blockingErrorCount: 0,
        advisoryErrorCount: 1,
        shouldBlock: false,
      });
    }
  });

  it('sanitizes repeatable rich text before required validation and returns indexed transformations', async function () {
    configure('enforce');
    (global as any).sails.config.record = { form: { htmlSanitizationMode: 'sanitize' } };
    (global as any).sails.config.validators = { definitions: formValidatorsSharedDefinitions };
    const form = validationForm({
      componentDefinitions: [{
        name: 'contributors',
        component: {
          class: 'RepeatableComponent',
          config: {
            elementTemplate: {
              name: '',
              component: {
                class: 'GroupComponent',
                config: {
                  componentDefinitions: [{
                    name: 'biography',
                    component: { class: 'RichTextEditorComponent' },
                    model: {
                      class: 'RichTextEditorModel',
                      config: { validators: [{ class: 'required' }] },
                    },
                  }],
                },
              },
            },
          },
        },
        model: { class: 'RepeatableModel' },
      } as never],
    });
    const metadata = { contributors: [{ biography: '<script>alert(1)</script>' }] };
    const fixture = createRecordValidationFixture({ form, candidate: { metadata } });
    const { constructForm: _construct, executeValidators: _execute, ...productionDependencies } =
      fixture.dependencies;

    const result = requireResolved(
      await new Services.RecordValidation(productionDependencies).resolve(fixture.request)
    );

    expect(result.shouldBlock).to.equal(true);
    expect(result.blockingErrors.map(issue => issue.class)).to.deep.equal(['required']);
    expect(result.blockingErrors[0].pointer).to.equal('/contributors/0/biography');
    expect(result.advisoryErrors.map(issue => issue.class)).to.deep.equal(['htmlSanitized']);
    expect((result.transformedCandidate.metadata.contributors as Array<{ biography: string }>)[0].biography)
      .to.equal('');
    expect(fixture.request.candidate.metadata).to.deep.equal(metadata);
  });

  it('keeps an ordinary validator classed htmlSanitized blocking', async function () {
    configure('enforce');
    const fixture = createRecordValidationFixture();
    fixture.dependencies.executeValidators = async () => validatorExecution([
      validatorSummary({
        errors: [{ class: 'htmlSanitized', message: '@validator-warning-html-sanitized', params: {} }],
      }),
    ]);

    const result = requireResolved(
      await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request)
    );

    expect(result.shouldBlock).to.equal(true);
    expect(result.blockingErrors.map(issue => issue.class)).to.deep.equal(['htmlSanitized']);
    expect(result.advisoryErrors).to.deep.equal([]);
  });

  it('returns a detached candidate when the transformation list is empty', async function () {
    const fixture = createRecordValidationFixture({
      candidate: { metadata: { title: 'unchanged', nested: { retained: true } } },
    });
    fixture.dependencies.collectTransformations = async () => [];

    const result = requireResolved(
      await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request)
    );

    expect(result.transformedCandidate).not.to.equal(fixture.request.candidate);
    expect(result.transformedCandidate.metadata).not.to.equal(fixture.request.candidate.metadata);
    expect(result.transformedCandidate.metadata).to.deep.equal(fixture.request.candidate.metadata);
  });

  it('applies transformations returned by both blocking and advisory validator passes', async function () {
    const dirtyDescription = '<p>Description</p><script>alert(1)</script>';
    const dirtyNotes = '<p>Notes</p><img src="x" onerror="alert(2)">';
    const form = validationForm({
      validationGroups: {
        ...validationForm().validationGroups,
        advisory: { description: 'advisory', initialMembership: 'none' },
      },
      componentDefinitions: [suggestedSummary(['advisory']) as never],
    });
    const fixture = createRecordValidationFixture({
      form,
      candidate: { metadata: { description: dirtyDescription, notes: dirtyNotes } },
    });
    fixture.dependencies.collectTransformations = async () => [];
    fixture.dependencies.executeValidators = async (_form, groups) => ({
      summaries: [],
      transformations: groups.includes('advisory')
        ? [richHtmlTransformation(dirtyNotes, '<p>Notes</p><img src="x">', ['notes'])]
        : [richHtmlTransformation(dirtyDescription, '<p>Description</p>')],
    });

    const result = requireResolved(
      await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request)
    );

    expect(result.shouldBlock).to.equal(false);
    expect(result.transformedCandidate.metadata).to.deep.equal({
      description: '<p>Description</p>',
      notes: '<p>Notes</p><img src="x">',
    });
    expect(result.advisoryErrors.map(issue => issue.class)).to.deep.equal(['htmlSanitized', 'htmlSanitized']);
    expect(fixture.request.candidate.metadata).to.deep.equal({
      description: dirtyDescription,
      notes: dirtyNotes,
    });
  });

  it('fails closed when a validator supplies an unsafe rich-html replacement for the matching source', async function () {
    const dirtyHtml = '<p>Safe</p><img src="x" onerror="alert(1)">';
    const form = validationForm({
      validationGroups: {
        ...validationForm().validationGroups,
        advisory: { description: 'advisory', initialMembership: 'none' },
      },
      componentDefinitions: [suggestedSummary(['advisory']) as never],
    });

    for (const mode of ['shadow', 'enforce'] as const) {
      for (const pass of ['blocking', 'advisory'] as const) {
        configure(mode);
        const fixture = createRecordValidationFixture({
          form,
          candidate: { metadata: { description: dirtyHtml } },
        });
        fixture.dependencies.collectTransformations = async () => [];
        fixture.dependencies.executeValidators = async (_form, groups) => ({
          summaries: [],
          transformations: pass === 'blocking' || groups.includes('advisory')
            ? [richHtmlTransformation(dirtyHtml, dirtyHtml)]
            : [],
        });

        const result = await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);

        expect(result, `${mode}/${pass}`).to.deep.include({ status: 'unresolved', shouldBlock: true });
        expect(result.transformedCandidate?.metadata.description, `${mode}/${pass}`).to.equal(dirtyHtml);
        expect(codes(result), `${mode}/${pass}`)
          .to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.transformationInapplicable);
      }
    }
  });

  it('retains validator-pass sanitation when a synchronous overrun becomes a shadow timeout', async function () {
    configure('shadow');
    sails.config.recordValidation.timeoutMs = 5;
    const dirtyHtml = '<p>Safe</p><script>alert(1)</script>';
    const fixture = createRecordValidationFixture({ candidate: { metadata: { description: dirtyHtml } } });
    fixture.dependencies.collectTransformations = async () => [];
    let now = 100;
    const clock = sinon.stub(performance, 'now').callsFake(() => now);
    fixture.dependencies.executeValidators = async () => {
      now += 20;
      return {
        summaries: [],
        transformations: [richHtmlTransformation(dirtyHtml, '<p>Safe</p>')],
      };
    };

    const result = await new Services.RecordValidation(fixture.dependencies)
      .resolve(fixture.request)
      .finally(() => clock.restore());

    expect(result).to.deep.include({ status: 'unresolved', shouldBlock: false });
    expect(result.transformedCandidate?.metadata.description).to.equal('<p>Safe</p>');
    expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.blockingTimeout);
  });

  it('fails closed when a validator pass returns a stale transformation for an already-sanitized path', async function () {
    const dirtyHtml = '<p>Safe</p><script>alert(1)</script>';
    for (const mode of ['shadow', 'enforce'] as const) {
      configure(mode);
      const fixture = createRecordValidationFixture({ candidate: { metadata: { description: dirtyHtml } } });
      fixture.dependencies.collectTransformations = async () => [
        richHtmlTransformation(dirtyHtml, '<p>Safe</p>'),
      ];
      fixture.dependencies.executeValidators = async () => ({
        summaries: [],
        transformations: [richHtmlTransformation(dirtyHtml, '<p>Stale replacement</p>')],
      });

      const result = await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);

      expect(result, mode).to.deep.include({ status: 'unresolved', shouldBlock: true });
      expect(result.transformedCandidate?.metadata.description, mode).to.equal('<p>Safe</p>');
      expect(codes(result), mode).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.transformationInapplicable);
    }
  });

  it('fails closed on stale or malformed transformation results in every rollout mode', async function () {
    for (const mode of ['shadow', 'enforce'] as const) {
      configure(mode);
      const originalMetadata = { title: 'unchanged', structured: { unsafe: '<script>alert(1)</script>' } };
      const fixture = createRecordValidationFixture({ candidate: { metadata: originalMetadata } });
      fixture.dependencies.collectTransformations = async () => [
        {
          kind: 'rich-html-sanitized',
          dataModelPath: ['removedField'],
          sourceValue: 'removed unsafe value',
          value: 'safe',
          advisorySummary: validatorSummary({
            errors: [{ class: 'htmlSanitized', message: '@validator-warning-html-sanitized', params: {} }],
          }),
        },
        richHtmlTransformation('<script>alert(1)</script>', '', ['structured']),
        { kind: 'future-transformation' } as never,
      ];

      const result = await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);

      expect(result, mode).to.deep.include({ status: 'unresolved', shouldBlock: true });
      expect(result.transformedCandidate?.metadata, mode).to.deep.equal(originalMetadata);
      expect(codes(result).filter(code =>
        code === RECORD_VALIDATION_DIAGNOSTIC_CODES.transformationInapplicable
      ), mode).to.have.length(3);
      expect(result.diagnostics.filter(diagnostic =>
        diagnostic.code === RECORD_VALIDATION_DIAGNOSTIC_CODES.transformationInapplicable
      ).every(diagnostic => diagnostic.severity === 'error'), mode).to.equal(true);
      expect(codes(result), mode).not.to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.blockingExecutionFailed);
    }
  });

  it('keeps htmlUnsafe blocking and leaves the candidate unchanged in reject mode', async function () {
    configure('enforce');
    (global as any).sails.config.record = { form: { htmlSanitizationMode: 'reject' } };
    (global as any).sails.config.validators = { definitions: formValidatorsSharedDefinitions };
    const dirtyHtml = '<p>Unsafe</p><script>alert(1)</script>';
    const form = validationForm({
      componentDefinitions: [{
        name: 'description',
        component: { class: 'RichTextEditorComponent' },
        model: { class: 'RichTextEditorModel' },
      } as never],
    });
    const fixture = createRecordValidationFixture({ form, candidate: { metadata: { description: dirtyHtml } } });
    const { constructForm: _construct, executeValidators: _execute, ...productionDependencies } = fixture.dependencies;

    const result = requireResolved(
      await new Services.RecordValidation(productionDependencies).resolve(fixture.request)
    );

    expect(result.shouldBlock).to.equal(true);
    expect(result.blockingErrors.map(issue => issue.class)).to.deep.equal(['htmlUnsafe']);
    expect(result.advisoryErrors).to.deep.equal([]);
    expect(result.transformedCandidate.metadata.description).to.equal(dirtyHtml);
    expect(fixture.request.candidate.metadata.description).to.equal(dirtyHtml);
  });

  it('keeps advisory-only validators out of omitted and empty-operation strict-all blocking passes', async function () {
    (global as any).sails.config.validators = { definitions: formValidatorsSharedDefinitions };
    const form = validationForm({
      validationGroups: {
        all: { description: 'all', initialMembership: 'none' },
        none: { description: 'none', initialMembership: 'none' },
        base: { description: 'base', initialMembership: 'none' },
        advisory: { description: 'advisory', initialMembership: 'none' },
      },
      validationOperations: { submit: { enabledValidationGroups: [] } },
      componentDefinitions: [
        {
          name: 'blockingTitle',
          component: { class: 'SimpleInputComponent' },
          model: {
            class: 'SimpleInputModel',
            config: { validators: [{ class: 'required', groups: { include: ['base'] } }] },
          },
        } as never,
        {
          name: 'advisoryDescription',
          component: { class: 'SimpleInputComponent' },
          model: {
            class: 'SimpleInputModel',
            config: { validators: [{ class: 'required', groups: { include: ['advisory'] } }] },
          },
        } as never,
        suggestedSummary(['advisory']) as never,
      ],
    });
    const fixture = createRecordValidationFixture({ form, candidate: { metadata: {} } });
    const { constructForm: _construct, executeValidators: _execute, ...productionDependencies } = fixture.dependencies;
    const service = new Services.RecordValidation(productionDependencies);

    for (const validationOperation of [undefined, 'submit']) {
      const result = requireResolved(await service.resolve({ ...fixture.request, validationOperation }));
      expect(result.effectiveGroups).to.deep.equal([]);
      expect(result.blockingErrors.map(issue => issue.field)).to.deep.equal(['blockingTitle']);
      expect(result.advisoryErrors.map(issue => issue.field)).to.deep.equal(['advisoryDescription']);
      expect(codes(result)).not.to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.validationGroupOverlap);
    }
  });

  it('rejects initial-all advisory configuration without suppressing strict-all blocking validators', async function () {
    configure('enforce');
    (global as any).sails.config.validators = { definitions: formValidatorsSharedDefinitions };
    const form = validationForm({
      validationGroups: {
        all: { description: 'all', initialMembership: 'all' },
        none: { description: 'none', initialMembership: 'none' },
        base: { description: 'base', initialMembership: 'none' },
        advisory: { description: 'malformed advisory', initialMembership: 'all' },
      },
      componentDefinitions: [
        {
          name: 'title',
          component: { class: 'SimpleInputComponent' },
          model: { class: 'SimpleInputModel', config: { validators: [{ class: 'required' }] } },
        } as never,
        suggestedSummary(['advisory']) as never,
      ],
    });
    const fixture = createRecordValidationFixture({ form, candidate: { metadata: { title: '' } } });
    fixture.dependencies.executeValidators = async (_form, groups, _mapping, _factory, excludedGroups) => {
      expect(groups).to.deep.equal([]);
      expect(excludedGroups).to.deep.equal([]);
      return validatorExecution([validatorSummary({
        id: 'title',
        errors: [{ class: 'required', message: '@validator-error-required', params: {} }],
      })]);
    };

    const result = requireResolved(
      await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request)
    );

    expect(result.blockingErrors.map(issue => issue.class)).to.deep.equal(['required']);
    expect(result.advisoryGroups).to.deep.equal([]);
    expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.advisoryConfigurationMalformed);
    expect(result.shouldBlock).to.equal(true);
  });

  it('maps summaries to bounded safe issues while preserving nested lineage and targets', async function () {
    configure('enforce');
    const fixture = createRecordValidationFixture();
    fixture.dependencies.executeValidators = async () => validatorExecution([
      validatorSummary({
        errors: [
          {
            class: 'required',
            message: 'unsafe raw validator output: secret-record-value',
            params: { safe: 'yes', nested: { secret: 'raw-value' } as never },
            targetField: { angularComponents: ['contributors', 0, 'name'] },
          },
        ],
      }),
    ]);
    const result = requireResolved(await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request));

    expect(result.shouldBlock).to.equal(true);
    expect(result.blockingErrors).to.deep.equal([
      {
        message: '@validator-error-record-validation',
        field: 'contributors',
        pointer: '/contributors/0/name',
        class: 'required',
        targetField: { angularComponents: ['contributors', 0, 'name'] },
        lineagePaths: validatorSummary().lineagePaths,
      },
    ]);
    expect(JSON.stringify(result)).not.to.match(/secret-record-value|raw-value/);
  });

  it('aggregates bounded validator failure identity without submitted values', async function () {
    const fixture = createRecordValidationFixture({
      candidate: { metadata: { contributors: [{ name: 'private submitted value' }] } },
    });
    fixture.dependencies.executeValidators = async () => validatorExecution([validatorSummary()]);
    const service = new Services.RecordValidation(fixture.dependencies);

    await service.resolve(fixture.request);

    expect(latestResolutionEvent().diagnosticIdentities).to.deep.include({
      code: 'record-validation-validator-failure',
      scope: 'blocking-validator',
      validatorClass: 'required',
      validatorCode: 'validator-error-required',
      field: 'contributors',
      pointer: '/contributors/*/name',
      lineage: 'formConfig=/componentDefinitions/*/component/config/elementTemplate|dataModel=/contributors/*/name|angularComponents=/contributors/*/name|layout=/contributors-layout/*/name-layout',
    });
    expect(JSON.stringify(latestResolutionEvent())).not.to.include('private submitted value');
  });

  it('diagnoses overlap safely and fails closed only in enforce mode', async function () {
    const form = validationForm({
      validationGroups: {
        ...validationForm().validationGroups,
        base: { description: 'base', initialMembership: 'none' },
      },
      componentDefinitions: [suggestedSummary(['base']) as never],
      validationOperations: { submit: { enabledValidationGroups: ['base'] } },
    });
    const shadow = createRecordValidationFixture({ form });
    const shadowResult = requireResolved(
      await new Services.RecordValidation(shadow.dependencies).resolve({
        ...shadow.request,
        validationOperation: 'submit',
      })
    );
    expect(codes(shadowResult)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.validationGroupOverlap);
    expect(shadowResult.shouldBlock).to.equal(false);

    configure('enforce');
    const enforce = createRecordValidationFixture({ form });
    const enforceResult = requireResolved(
      await new Services.RecordValidation(enforce.dependencies).resolve({
        ...enforce.request,
        validationOperation: 'submit',
      })
    );
    expect(enforceResult.shouldBlock).to.equal(true);
  });

  it('fails closed on malformed and unknown advisory configuration only in enforce mode', async function () {
    const form = validationForm({
      componentDefinitions: [
        suggestedSummary('private-malformed-value') as never,
        suggestedSummary(['missing']) as never,
      ],
    });
    for (const mode of ['shadow', 'enforce'] as const) {
      configure(mode);
      const fixture = createRecordValidationFixture({ form });
      const result = requireResolved(await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request));

      expect(result.shouldBlock, mode).to.equal(mode === 'enforce');
      expect(result.advisoryGroups, mode).to.deep.equal([]);
      expect(codes(result), mode).to.include.members([
        RECORD_VALIDATION_DIAGNOSTIC_CODES.advisoryConfigurationMalformed,
        RECORD_VALIDATION_DIAGNOSTIC_CODES.advisoryGroupUnknown,
      ]);
      expect(result.diagnostics.filter(diagnostic =>
        diagnostic.code === RECORD_VALIDATION_DIAGNOSTIC_CODES.advisoryConfigurationMalformed ||
        diagnostic.code === RECORD_VALIDATION_DIAGNOSTIC_CODES.advisoryGroupUnknown
      ).every(diagnostic => diagnostic.severity === 'error'), mode).to.equal(true);
      expect(JSON.stringify(result.diagnostics), mode).not.to.contain('private-malformed-value');
    }
  });

  it('keeps advisory exceptions diagnostic-only and never returns advisory issues as blockers', async function () {
    configure('enforce');
    const form = validationForm({
      validationGroups: {
        ...validationForm().validationGroups,
        advisory: { description: 'advisory', initialMembership: 'none' },
      },
      componentDefinitions: [suggestedSummary(['advisory']) as never],
      validationOperations: { submit: { enabledValidationGroups: ['base'] } },
    });
    const fixture = createRecordValidationFixture({ form });
    fixture.dependencies.executeValidators = async (_form, groups) => {
      if (groups.includes('advisory')) throw new Error('private downstream request and record value');
      return validatorExecution();
    };
    const result = requireResolved(await new Services.RecordValidation(fixture.dependencies).resolve({
      ...fixture.request,
      validationOperation: 'submit',
    }));
    expect(result.shouldBlock).to.equal(false);
    expect(result.advisoryErrors).to.deep.equal([]);
    expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.advisoryExecutionFailed);
    expect(result.diagnostics.find(diagnostic =>
      diagnostic.code === RECORD_VALIDATION_DIAGNOSTIC_CODES.advisoryExecutionFailed
    )?.severity).to.equal('warning');
    expect(JSON.stringify(result)).not.to.match(/private downstream|record value/);
  });

  it('classifies malformed advisory-only JSONata as a nonblocking advisory execution warning', async function () {
    configure('enforce');
    (global as any).sails.config.validators = { definitions: formValidatorsSharedDefinitions };
    const form = validationForm({
      validationGroups: {
        all: { description: 'all', initialMembership: 'none' },
        none: { description: 'none', initialMembership: 'none' },
        base: { description: 'base', initialMembership: 'none' },
        advisory: { description: 'advisory', initialMembership: 'none' },
      },
      componentDefinitions: [
        {
          name: 'advisoryExpression',
          component: { class: 'SimpleInputComponent' },
          model: {
            class: 'SimpleInputModel',
            config: {
              validators: [{
                class: 'jsonata-expression',
                groups: { include: ['advisory'] },
                config: { expression: ')' },
              }],
            },
          },
        } as never,
        suggestedSummary(['advisory']) as never,
      ],
      validationOperations: { submit: { enabledValidationGroups: ['base'] } },
    });
    const fixture = createRecordValidationFixture({
      form,
      candidate: { metadata: { advisoryExpression: 'private value' } },
    });
    const { constructForm: _construct, executeValidators: _execute, ...productionDependencies } =
      fixture.dependencies;

    const result = requireResolved(
      await new Services.RecordValidation(productionDependencies).resolve({
        ...fixture.request,
        validationOperation: 'submit',
      })
    );

    expect(result.shouldBlock).to.equal(false);
    expect(result.blockingErrors).to.deep.equal([]);
    expect(result.advisoryErrors).to.deep.equal([]);
    expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.advisoryExecutionFailed);
    expect(codes(result)).not.to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.blockingExecutionFailed);
    expect(result.diagnostics.find(diagnostic =>
      diagnostic.code === RECORD_VALIDATION_DIAGNOSTIC_CODES.advisoryExecutionFailed
    )?.severity).to.equal('warning');
    expect(latestResolutionEvent()).to.deep.include({
      outcome: 'valid',
      timeoutKind: 'none',
      wouldBlock: false,
    });
    expect(JSON.stringify(result.diagnostics)).not.to.include('private value');
  });

  it('applies one configured timeout to blocking execution and classifies it by mode', async function () {
    configure('enforce');
    (
      global as unknown as { sails: { config: { recordValidation: { timeoutMs: number } } } }
    ).sails.config.recordValidation.timeoutMs = 10;
    const fixture = createRecordValidationFixture();
    fixture.dependencies.executeValidators = async () => await new Promise(() => undefined);
    const enforce = await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);
    expect(enforce).to.deep.include({ status: 'unresolved', shouldBlock: true });
    expect(codes(enforce)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.blockingTimeout);
    expect(latestResolutionEvent()).to.deep.include({
      outcome: 'timed-out',
      timeoutKind: 'blocking',
      wouldBlock: true,
      configurationDiagnosticCount: 0,
    });

    configure('shadow');
    (
      global as unknown as { sails: { config: { recordValidation: { timeoutMs: number } } } }
    ).sails.config.recordValidation.timeoutMs = 10;
    const shadowFixture = createRecordValidationFixture();
    shadowFixture.dependencies.executeValidators = fixture.dependencies.executeValidators;
    const shadow = await new Services.RecordValidation(shadowFixture.dependencies).resolve(
      shadowFixture.request
    );
    expect(shadow).to.deep.include({ status: 'unresolved', shouldBlock: false });
    expect(latestResolutionEvent()).to.deep.include({
      outcome: 'timed-out',
      timeoutKind: 'blocking',
      wouldBlock: true,
    });
  });

  it('keeps an unnecessary checkbox lookup outside the blocking deadline', async function () {
    configure('enforce');
    (global as any).sails.config.recordValidation.timeoutMs = 120;
    (global as any).sails.config.validators = { definitions: formValidatorsSharedDefinitions };
    const base = validationForm();
    const form = validationForm({
      validationGroups: {
        ...base.validationGroups,
        draft: { description: 'draft', initialMembership: 'none' },
        active: { description: 'active', initialMembership: 'none' },
      },
      validationOperations: {
        draft: { enabledValidationGroups: ['draft'] },
        activate: { enabledValidationGroups: ['active'] },
      },
      componentDefinitions: [
        {
          name: 'title', component: { class: 'SimpleInputComponent' },
          model: { class: 'SimpleInputModel', config: { validators: [{ class: 'required', groups: { include: ['draft'] } }] } },
        },
        {
          name: 'formats', component: { class: 'CheckboxWithDetailsComponent', config: {
            vocabRef: 'formats', detailFields: [{
              name: 'volume', component: { class: 'SimpleInputComponent' },
              model: { class: 'SimpleInputModel', config: { validators: [{ class: 'required', groups: { include: ['active'] } }] } },
            }],
          } },
          model: { class: 'CheckboxWithDetailsModel', config: { validators: [{ class: 'required', groups: { include: ['active'] } }] } },
        },
      ],
    });
    const fixture = createRecordValidationFixture({ form });
    const { constructForm: _construct, executeValidators: _execute, ...productionDependencies } = fixture.dependencies;
    const service = new Services.RecordValidation(productionDependencies);
    const resolve = (
      metadata: Record<string, unknown>,
      previousMetadata?: Record<string, unknown>,
      validationOperation = 'draft'
    ) => service.resolve({
      ...fixture.request,
      candidate: { ...fixture.request.candidate, metadata },
      previousMetadata,
      validationOperation,
      writeKind: previousMetadata ? 'update' : 'create',
    });
    const formats = [{ value: 'image', details: {} }];
    const prior = Object.getOwnPropertyDescriptor(globalThis, 'VocabularyService');
    let lookups = 0;
    let available = false;
    try {
      Object.defineProperty(globalThis, 'VocabularyService', { configurable: true, value: {
        getEntries: () => {
          lookups++;
          return available
            ? Promise.resolve({ entries: [{ value: 'image', label: 'Images' }] })
            : new Promise(() => undefined);
        },
      } });
      for (const [metadata, previous] of [
        [{ title: 'Omitted' }, undefined],
        [{ title: 'Empty', formats: [] }, undefined],
        [{ title: 'Preserved', formats }, { formats }],
        [{ title: 'Removed', formats: [] }, { formats }],
      ] as const) {
        const result = requireResolved(await resolve(metadata, previous));
        expect(result.shouldBlock).to.equal(false);
        expect(result.diagnostics).to.deep.include({
          code: RECORD_VALIDATION_DIAGNOSTIC_CODES.checkboxVocabularyUnavailable,
          severity: 'warning',
          message: 'The checkbox vocabulary could not be read. Retained answers must match the stored record.',
        });
      }
      const otherField = requireResolved(await resolve({ title: '' }));
      expect(otherField.blockingErrors.map(issue => issue.field)).to.deep.equal(['title']);
      expect(otherField.shouldBlock).to.equal(true);
      for (const result of [
        await resolve({ title: 'New selection', formats }),
        await resolve({ title: 'Changed details', formats: [{ value: 'image', details: { volume: '2 TB' } }] }, { formats }),
        await resolve({ title: 'Active group', formats }, { formats }, 'activate'),
      ]) {
        expect(result.shouldBlock).to.equal(true);
        expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.blockingTimeout);
      }
      expect(lookups).to.equal(8);
      available = true;
      const missingDetail = requireResolved(await resolve({ title: 'Active group', formats }, { formats }, 'activate'));
      expect(missingDetail.shouldBlock).to.equal(true);
      expect(missingDetail.blockingErrors.map(issue => issue.field)).to.deep.equal(['volume']);
      const completed = requireResolved(await resolve({
        title: 'Active group', formats: [{ value: 'image', details: { volume: '2 TB' } }],
      }, { formats }, 'activate'));
      expect(completed.shouldBlock).to.equal(false);
    } finally {
      if (prior) Object.defineProperty(globalThis, 'VocabularyService', prior);
      else Reflect.deleteProperty(globalThis, 'VocabularyService');
    }
  });

  it('classifies synchronous event-loop overruns against the shared wall-clock deadline', async function () {
    configure('enforce');
    (global as any).sails.config.recordValidation.timeoutMs = 5;
    const fixture = createRecordValidationFixture();
    fixture.dependencies.executeValidators = async () => {
      const stopAt = performance.now() + 20;
      while (performance.now() < stopAt) {
        // Deliberately occupy the event loop so a timer callback cannot win.
      }
      return validatorExecution();
    };

    const result = await new Services.RecordValidation(fixture.dependencies).resolve(fixture.request);

    expect(result).to.deep.include({ status: 'unresolved', shouldBlock: true });
    expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.blockingTimeout);
    expect(latestResolutionEvent()).to.deep.include({ outcome: 'timed-out', timeoutKind: 'blocking' });
  });

  it('keeps advisory timeout diagnostic-only and absorbs a late rejection', async function () {
    configure('enforce');
    sails.log.level = 'verbose';
    (
      global as unknown as { sails: { config: { recordValidation: { timeoutMs: number } } } }
    ).sails.config.recordValidation.timeoutMs = 10;
    const form = validationForm({
      validationGroups: {
        ...validationForm().validationGroups,
        advisory: { description: 'advisory', initialMembership: 'none' },
      },
      componentDefinitions: [suggestedSummary(['advisory']) as never],
      validationOperations: { submit: { enabledValidationGroups: ['base'] } },
    });
    const fixture = createRecordValidationFixture({ form });
    let now = 100;
    const clock = sinon.stub(performance, 'now').callsFake(() => now);
    const timers = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let markAdvisoryStarted: () => void;
    const advisoryStarted = new Promise<void>(resolve => { markAdvisoryStarted = resolve; });
    fixture.dependencies.executeValidators = async (_form, groups) => {
      if (!groups.includes('advisory')) {
        now += 4;
        return validatorExecution();
      }
      markAdvisoryStarted();
      return await new Promise<ReturnType<typeof validatorExecution>>((_resolve, reject) =>
        setTimeout(() => reject(new Error('late private advisory failure')), 25)
      );
    };
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', listener);
    try {
      const validation = new Services.RecordValidation(fixture.dependencies).resolve({
        ...fixture.request,
        validationOperation: 'submit',
      });
      await advisoryStarted;
      now += 8;
      await timers.tickAsync(6);
      const result = requireResolved(await validation);
      expect(result.shouldBlock).to.equal(false);
      expect(codes(result)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.advisoryTimeout);
      expect(result.diagnostics.find(diagnostic =>
        diagnostic.code === RECORD_VALIDATION_DIAGNOSTIC_CODES.advisoryTimeout
      )?.severity).to.equal('warning');
      expect(latestResolutionEvent()).to.deep.include({
        outcome: 'valid',
        timeoutKind: 'advisory',
        wouldBlock: false,
      });
      expect(performanceEvents()).to.have.length(1);
      const [event] = performanceEvents();
      expect(event).to.include({
        validation_budget_ms: 10,
        last_completed_step: 'blocking_issue_mapping',
        safe_persistence_candidate: true,
        deadline_overrun_ms: 2,
        event_loop_delay_estimate_ms: 2,
      });
      expect(event.step_durations_ms).to.have.property('advisory_validators', 8);
      await timers.tickAsync(35);
      expect(unhandled).to.deep.equal([]);
    } finally {
      process.off('unhandledRejection', listener);
      timers.restore();
      clock.restore();
    }
  });

  it('loads and constructs the current form for every resolution', async function () {
    const expression = {
      name: 'conditional',
      config: {
        target: 'form.enabledValidationGroups',
        conditionKind: 'jsonata',
        condition: 'formData.activate',
        template: '{"initial":"current"}',
      },
    };
    const form = validationForm({ componentDefinitions: [{ name: 'field', expressions: [expression] } as never] });
    const fixture = createRecordValidationFixture({ form });
    const service = new Services.RecordValidation(fixture.dependencies);
    const first = requireResolved(await service.resolve(fixture.request));
    const second = requireResolved(
      await service.resolve({
        ...fixture.request,
        candidate: { ...fixture.request.candidate, metadata: { title: 'different request data', activate: true } },
      })
    );
    expect(first.resolved.conditionalGroups).to.deep.equal(['base']);
    expect(second.resolved.conditionalGroups).to.deep.equal(['base']);
    expect(fixture.calls.forms).to.have.length(2);
    expect(fixture.calls.constructions).to.equal(2);

    expression.config.template = '{"groups":{"include":["conditional"]}}';
    const changed = requireResolved(await service.resolve(fixture.request));
    expect(changed.resolved.conditionalGroups).to.deep.equal(['base', 'conditional']);
    expect(fixture.calls.forms).to.have.length(3);
    expect(fixture.calls.constructions).to.equal(3);
  });

  it('does not let an older concurrent form load replace a newer exact form snapshot', async function () {
    const oldForm = validationForm({ componentDefinitions: [{ name: 'old-version' } as never] });
    const newForm = validationForm({ componentDefinitions: [{ name: 'new-version' } as never] });
    const fixture = createRecordValidationFixture({ form: newForm });
    let releaseOld: (() => void) | undefined;
    const oldGate = new Promise<void>(resolve => { releaseOld = resolve; });
    let loadCount = 0;
    fixture.dependencies.loadForm = async (formName, brand) => {
      fixture.calls.forms.push({ formName, brand });
      loadCount += 1;
      const selected = loadCount === 1 ? oldForm : newForm;
      if (loadCount === 1) await oldGate;
      return {
        id: `form-${formName}`,
        name: formName,
        branding: brand,
        configuration: selected,
      } as never;
    };
    const service = new Services.RecordValidation(fixture.dependencies);

    const older = service.resolve(fixture.request);
    await Promise.resolve();
    const newer = await service.resolve(fixture.request);
    releaseOld?.();
    const oldResult = requireResolved(await older);
    const newest = requireResolved(await service.resolve(fixture.request));

    expect(requireResolved(newer).resolved.constructedForm.componentDefinitions?.[0].name).to.equal('new-version');
    expect(oldResult.resolved.constructedForm.componentDefinitions?.[0].name).to.equal('old-version');
    expect(newest.resolved.constructedForm.componentDefinitions?.[0].name).to.equal('new-version');
    expect(fixture.calls.constructions).to.equal(3);
  });

  it('uses current reusable definitions and candidate data for each construction', async function () {
    (global as any).sails.config.reusableFormDefinitions = { shared: { name: 'first' } };
    const reusableFixture = createRecordValidationFixture();
    const reusableService = new Services.RecordValidation(reusableFixture.dependencies);
    await reusableService.resolve(reusableFixture.request);
    await reusableService.resolve(reusableFixture.request);
    expect(reusableFixture.calls.constructions).to.equal(2);

    (global as any).sails.config.reusableFormDefinitions = { shared: { name: 'second' } };
    await reusableService.resolve(reusableFixture.request);
    expect(reusableFixture.calls.constructions).to.equal(3);

    const questionTreeFixture = createRecordValidationFixture({
      form: validationForm({
        componentDefinitions: [
          { name: 'candidate-sensitive', component: { class: 'QuestionTreeComponent' } } as never,
        ],
      }),
    });
    const questionTreeService = new Services.RecordValidation(questionTreeFixture.dependencies);
    await questionTreeService.resolve(questionTreeFixture.request);
    await questionTreeService.resolve({
      ...questionTreeFixture.request,
      candidate: {
        ...questionTreeFixture.request.candidate,
        metadata: { question: 'different candidate content' },
      },
    });
    expect(questionTreeFixture.calls.constructions).to.equal(2);
  });

  it('passes candidate data through reusable expansion on every resolution', async function () {
    const rawForm = validationForm({
      componentDefinitions: [{ name: 'shared-questions', component: { class: 'ReusableComponent' } } as never],
    });
    const fixture = createRecordValidationFixture({ form: rawForm });
    const constructionCandidates: Array<Record<string, unknown>> = [];
    fixture.dependencies.constructForm = async (form, metadata) => {
      fixture.calls.constructions += 1;
      constructionCandidates.push(structuredClone(metadata));
      return {
        ...form,
        componentDefinitions: [
          { name: 'expanded-questions', component: { class: 'QuestionTreeComponent' } },
        ],
      } as never;
    };
    const service = new Services.RecordValidation(fixture.dependencies);

    await service.resolve(fixture.request);
    await service.resolve({
      ...fixture.request,
      candidate: {
        ...fixture.request.candidate,
        metadata: { question: 'second candidate' },
      },
    });

    expect(fixture.calls.constructions).to.equal(2);
    expect(constructionCandidates[0]).to.deep.equal(fixture.request.candidate.metadata);
    expect(constructionCandidates[1]).to.deep.equal({ question: 'second candidate' });
  });

  it('reads current validator definitions for every resolution', async function () {
    (global as unknown as { sails: { config: Record<string, unknown> } }).sails.config.validators = {
      definitions: formValidatorsSharedDefinitions,
    };
    const expression = {
      name: 'conditional',
      config: {
        target: 'form.enabledValidationGroups',
        conditionKind: 'jsonata',
        condition: 'formData.activate',
        template: '{"initial":"current"}',
      },
    };
    const form = validationForm({ componentDefinitions: [
      { name: 'field', expressions: [expression] } as never,
      { name: 'candidate-sensitive', component: { class: 'QuestionTreeComponent' } } as never,
    ] });
    const fixture = createRecordValidationFixture({ form });
    const service = new Services.RecordValidation(fixture.dependencies);
    expect((await service.resolve(fixture.request)).status).to.equal('resolved');

    const firstDefinition = formValidatorsSharedDefinitions[0];
    (global as unknown as { sails: { config: Record<string, unknown> } }).sails.config.validators = {
      definitions: [firstDefinition, firstDefinition],
    };
    const invalidated = await service.resolve(fixture.request);
    expect(invalidated.status).to.equal('unresolved');
    expect(codes(invalidated)).to.include(RECORD_VALIDATION_DIAGNOSTIC_CODES.blockingExecutionFailed);

    (global as unknown as { sails: { config: Record<string, unknown> } }).sails.config.validators = {
      definitions: formValidatorsSharedDefinitions,
    };
    expect((await service.resolve(fixture.request)).status).to.equal('resolved');
  });

  it('never caches validation results or request/user data', async function () {
    let runs = 0;
    const fixture = createRecordValidationFixture();
    fixture.dependencies.executeValidators = async () => {
      runs += 1;
      return validatorExecution(runs === 1 ? [validatorSummary()] : []);
    };
    const service = new Services.RecordValidation(fixture.dependencies);
    const first = requireResolved(await service.resolve(fixture.request));
    const second = requireResolved(
      await service.resolve({
        ...fixture.request,
        actor: { authenticated: true, roles: ['DifferentRole'] },
        candidate: { ...fixture.request.candidate, metadata: { title: 'private second value' } },
      })
    );
    expect(runs).to.equal(2);
    expect(first.blockingErrors).to.have.length(1);
    expect(second.blockingErrors).to.deep.equal([]);
  });
});
