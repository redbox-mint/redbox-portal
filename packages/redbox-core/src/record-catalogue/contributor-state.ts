import { RecordContractContributorRegistry, type RecordContractContributorDiscoveryState } from '../record-contract';

const UNBOUND_RECORD_SCHEMA_CONTRIBUTOR_STATE: RecordContractContributorDiscoveryState = Object.freeze({
  registrations: Object.freeze([]),
  registrationIssues: Object.freeze([]),
  componentTypes: Object.freeze([]),
});
let resolvedRecordSchemaContributorState: RecordContractContributorDiscoveryState | undefined;
let resolvedRecordSchemaContributorRegistry: RecordContractContributorRegistry | undefined;

export function configuredRecordSchemaContributorState(): RecordContractContributorDiscoveryState {
  return sails.config.recordContractContributorState ?? UNBOUND_RECORD_SCHEMA_CONTRIBUTOR_STATE;
}

export function configuredRecordSchemaContributorRegistry(): RecordContractContributorRegistry | undefined {
  const state = configuredRecordSchemaContributorState();
  if (state !== resolvedRecordSchemaContributorState) {
    resolvedRecordSchemaContributorRegistry =
      state.registrationIssues.length === 0 && state.registrations.length > 0
        ? new RecordContractContributorRegistry(state.registrations)
        : undefined;
    resolvedRecordSchemaContributorState = state;
  }
  return resolvedRecordSchemaContributorRegistry;
}
