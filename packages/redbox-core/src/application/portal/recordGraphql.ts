import { GraphQLError } from 'graphql';
import { firstValueFrom } from 'rxjs';
import { configuredReadContracts } from '../../record-catalogue/candidates.js';
import { isObject } from '../../record-graphql/renderer.js';
import { Services } from '../../record-graphql/RecordGraphql.js';
import type { PortalApplicationContext } from './application.js';

const services = new WeakMap<PortalApplicationContext, Services.RecordGraphql>();

/** Share schema compilation across callers within one portal. Domain handles are lazy until a request. */
export function portalRecordGraphql(portal: PortalApplicationContext): Services.RecordGraphql {
  const existing = services.get(portal);
  if (existing) return existing;
  const { data, config } = portal;
  const ref = data.reference;
  const service = new Services.RecordGraphql({
    getConfig: () => config.recordGraphql,
    getCandidates: caller =>
      configuredReadContracts(
        { forms: ref.forms.get(), types: ref.types.get(), workflows: ref.workflows.get() },
        caller.brand
      ),
    getReusableDefinitions: () => config.reusableFormDefinitions,
    getContributorRegistry: () => ref.registry,
    getContributorRegistrationIssues: () => [],
    getGridEnvironment: async (caller, recordType) => {
      const type = await firstValueFrom(ref.types.get().get(caller.brand, recordType));
      if (!type) throw new GraphQLError('Record type is unavailable.', { extensions: { code: 'UNKNOWN_RECORD_TYPE' } });
      const storage = data.storage();
      const execute = storage.executeRecordCollection?.bind(storage);
      if (!execute)
        throw new GraphQLError('Configured storage provider does not support record collections.', {
          extensions: { code: 'COLLECTION_UNAVAILABLE' },
        });
      const steps = await firstValueFrom(ref.workflows.get().getAllForRecordTypeIncludingHidden(type));
      return {
        recordTypeLabel: config.recordtype[recordType]?.labels?.name || recordType,
        workflowLabels: steps.flatMap(step => {
          const workflow = isObject(step.config) && isObject(step.config.workflow) ? step.config.workflow : {};
          return typeof workflow.stage === 'string' && typeof workflow.stageLabel === 'string'
            ? [{ value: workflow.stage, label: workflow.stageLabel }]
            : [];
        }),
        execute,
        cursorSecret: config.recordGraphql.cursorSecret,
      };
    },
    getChoiceLabels: async (caller, reference, deadline) => {
      if (Date.now() > deadline) throw new Error('Field vocabulary lookup timed out.');
      const page = await ref.vocabulary.get().getEntries(caller.brand.id, reference, {
        limit: 1000,
        includeHistoricalValues: true,
      });
      if (Date.now() > deadline) throw new Error('Field vocabulary lookup timed out.');
      return page && page.meta.total <= 1000
        ? page.entries.map(entry => ({ label: entry.label, value: entry.value }))
        : [];
    },
    getRecord: oid => data.records.get().getMeta(oid),
    hasViewAccess: (caller, record) =>
      data.records.get().hasViewAccess(caller.brand, caller.user, caller.roles, record),
  });
  services.set(portal, service);
  return service;
}
