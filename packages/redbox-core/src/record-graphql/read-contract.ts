import { readPresentationHints } from '../record-catalogue/catalogue.js';

export { configuredReadContracts } from '../record-catalogue/candidates.js';
export type { ReadContractCandidate } from '../record-catalogue/types.js';

/** Only unanimous hints from the selected variants may choose a default identity/column. */
export function applyReadPresentationHints(
  catalogue: import('./grid-types.js').GridCatalogue,
  contracts: readonly import('../record-contract/index.js').RecordContract[]
): void {
  const variants = contracts.filter(
    contract =>
      contract.context.recordType === catalogue.recordType &&
      catalogue.variants.some(
        variant => variant.form === contract.context.form && variant.workflowStage === contract.context.workflowStep
      )
  );
  for (const field of catalogue.fields) {
    if (!field.selectable || !field.availableInAllVariants || !field.id.startsWith('metadata:') || field.nested)
      continue;
    const name = field.path.slice(1).replace(/~1/g, '/').replace(/~0/g, '~');
    Object.assign(field, readPresentationHints(name, variants));
  }
}
