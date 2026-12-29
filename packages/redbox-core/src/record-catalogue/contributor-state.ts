import { RecordContractContributorRegistry, type RecordContractContributorDiscoveryState } from '../record-contract';

const UNBOUND_RECORD_SCHEMA_CONTRIBUTOR_STATE: RecordContractContributorDiscoveryState = Object.freeze({
  registrations: Object.freeze([]),
  registrationIssues: Object.freeze([]),
  componentTypes: Object.freeze([]),
});

const registries = new WeakMap<RecordContractContributorDiscoveryState, RecordContractContributorRegistry>();

export function configuredRecordSchemaContributorState(
  state: RecordContractContributorDiscoveryState | undefined
): RecordContractContributorDiscoveryState {
  return state ?? UNBOUND_RECORD_SCHEMA_CONTRIBUTOR_STATE;
}

export function configuredRecordSchemaContributorRegistry(
  configured: RecordContractContributorDiscoveryState | undefined
): RecordContractContributorRegistry | undefined {
  const state = configuredRecordSchemaContributorState(configured);
  if (state.registrationIssues.length || !state.registrations.length) return undefined;
  let registry = registries.get(state);
  if (!registry) {
    registry = new RecordContractContributorRegistry(state.registrations);
    registries.set(state, registry);
  }
  return registry;
}
