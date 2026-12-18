import _ from 'lodash';
import { Services as services } from '../CoreService';
import { PopulateExportedMethods } from '../decorator/PopulateExportedMethods.decorator';
import { RBValidationError } from '../model/RBValidationError';
import { Services as Workflow } from '../records/WorkflowTriggers';
import { resolveHostRecordHook } from './record-hooks/hostBuiltins';

function isLinkAuditService(value: unknown): value is Pick<typeof IntegrationAuditService, 'startAudit' | 'failAudit'> {
  return typeof _.get(value, 'startAudit') === 'function' && typeof _.get(value, 'failAudit') === 'function';
}

// Only the Sails adapter tolerates legacy declarations without a function.
function compatibleHooks(options: Record<string, unknown>) {
  const property = Object.getOwnPropertyDescriptor(options, 'hooks');
  if (!property || !('value' in property)) return;
  if (property.value === null) return { hooks: [], count: 0 };
  if (!Array.isArray(property.value)) return;

  const hooks: unknown[] = [];
  for (let index = 0; index < property.value.length; index++) {
    const slot = Object.getOwnPropertyDescriptor(property.value, index);
    // Leave holes, accessors and inherited declarations for strict validation.
    if (!slot || !('value' in slot)) return;
    const hook = slot.value;
    if (hook == null) continue;
    if (hook && typeof hook === 'object' && !Array.isArray(hook)) {
      const field = Object.getOwnPropertyDescriptor(hook, 'function');
      if (!field && !('function' in hook)) continue;
      if (field && 'value' in field && (field.value == null || field.value === '')) continue;
    }
    hooks.push(hook);
  }
  if (hooks.length !== property.value.length) return { hooks, count: property.value.length };
  return undefined;
}

export namespace Services {
  @PopulateExportedMethods
  export class Trigger extends services.Core.Service {
    private readonly workflow: Workflow.Trigger = new Workflow.Trigger({
      chronicle: (info, errors, level) => this.updateChronicle(info, errors, level),
      get log() { return sails.log; },
      get records() { return RecordsService; },
      get defaultPortal() { return sails.config.auth?.defaultPortal; },
      get calendarTimeZone() { return sails.config.record?.calendarTimeZone; },
      get integrationAudit() {
        const audit = sails.services?.integrationauditservice ??
          (typeof IntegrationAuditService === 'undefined' ? undefined : IntegrationAuditService);
        return isLinkAuditService(audit) ? audit : undefined;
      },
      translation: {
        t: (...args) => typeof TranslationService === 'undefined' ? args[0] : TranslationService.t(...args),
        tInter: (...args) => TranslationService.tInter(...args),
      },
      brand: id => BrandingService.getBrandById(id),
      resolveHook: name => resolveHostRecordHook(name, this),
      dateError: (code, path) => this.fieldGuardError(code, path),
    });

    public transitionWorkflow(...args: Parameters<Workflow.Trigger['transitionWorkflow']>) {
      return this.workflow.transitionWorkflow(...args);
    }

    public runHooksSync(...args: Parameters<Workflow.Trigger['runHooksSync']>) {
      const [oid, record, options, user, response, context] = args;
      const compatible = compatibleHooks(options);
      if (!compatible) return this.workflow.runHooksSync(...args);
      const result = this.workflow.runHooksSync(oid, record, { hooks: compatible.hooks }, user, response, context);
      // Record the declared size after the owned planner reports its smaller executable plan.
      this.updateChronicle({ triggerHookCount: compatible.count });
      for (let i = compatible.hooks.length; i < compatible.count; i++) {
        this.updateChronicle({ triggerHookOutcome: 'missing-function' }, [new Error('Missing synchronous record hook name.')]);
      }
      return result;
    }

    public applyFieldLevelPermissions(...args: Parameters<Workflow.Trigger['applyFieldLevelPermissions']>) {
      return this.workflow.applyFieldLevelPermissions(...args);
    }

    public validateFieldUsingRegex(...args: Parameters<Workflow.Trigger['validateFieldUsingRegex']>) {
      return this.workflow.validateFieldUsingRegex(...args);
    }

    public validateFieldsUsingTemplate(...args: Parameters<Workflow.Trigger['validateFieldsUsingTemplate']>) {
      return this.workflow.validateFieldsUsingTemplate(...args);
    }

    public validateFieldMapUsingRegex(...args: Parameters<Workflow.Trigger['validateFieldMapUsingRegex']>) {
      return this.workflow.validateFieldMapUsingRegex(...args);
    }

    public runTemplatesOnRelatedRecord(...args: Parameters<Workflow.Trigger['runTemplatesOnRelatedRecord']>) {
      return this.workflow.runTemplatesOnRelatedRecord(...args);
    }

    public requireRelatedRecordEditAccess(...args: Parameters<Workflow.Trigger['requireRelatedRecordEditAccess']>) {
      return this.workflow.requireRelatedRecordEditAccess(...args);
    }

    public linkChildToParentRecord(...args: Parameters<Workflow.Trigger['linkChildToParentRecord']>) {
      return this.workflow.linkChildToParentRecord(...args);
    }

    public preserveSavedFields(...args: Parameters<Workflow.Trigger['preserveSavedFields']>) {
      return this.workflow.preserveSavedFields(...args);
    }

    public hydrateFromRelatedRecord(...args: Parameters<Workflow.Trigger['hydrateFromRelatedRecord']>) {
      return this.workflow.hydrateFromRelatedRecord(...args);
    }

    public patchRecordFields(...args: Parameters<Workflow.Trigger['patchRecordFields']>) {
      return this.workflow.patchRecordFields(...args);
    }

    public rejectOperation(...args: Parameters<Workflow.Trigger['rejectOperation']>) {
      return this.workflow.rejectOperation(...args);
    }

    public normalizeDateOnlyFields(...args: Parameters<Workflow.Trigger['normalizeDateOnlyFields']>) {
      return this.workflow.normalizeDateOnlyFields(...args);
    }

    public validateRelatedRecordAccess(...args: Parameters<Workflow.Trigger['validateRelatedRecordAccess']>) {
      return this.workflow.validateRelatedRecordAccess(...args);
    }

    private fieldGuardError(code: string, path: string, problemKind: 'validation' | 'authorization' = 'validation') {
      const pointer = '/' + _.toPath(path).map(part => part.replace(/~/g, '~0').replace(/\//g, '~1')).join('/');
      return new RBValidationError({
        problemKind,
        displayErrors: [{ detail: code, code: code.replace(/^@/, ''), source: { pointer } }],
      });
    }

  }
}

declare global {
  let TriggerService: Services.Trigger;
}
