import type { Db } from 'mongodb';
import type { Forms } from '../../forms/Forms';
import type { FormDefinition, ReferenceRepositories } from '../../persistence/reference/ReferenceRepositories';

export const PARTY_RECORD_FORM = '20261106T120000-party-record-form';
export const LOOKUP_CLAIMS = '20261106T130000-lookup-claims';

// Upgrade only stock starting workflows. Custom selections must survive retries.
export async function migratePartyRecordForm(
  { forms, recordTypes, workflows }: ReferenceRepositories,
  definitions: Pick<Forms, 'bootstrap'>
): Promise<void> {
  for (const type of await recordTypes.listPartyTypes()) {
    for (const step of await workflows.listForRecordType(type.id)) {
      if (!step.starting || step.config.form !== 'generated-view-only') continue;
      const branding = String(type.branding);
      const name = 'party-1.0-draft';
      let draft: FormDefinition | null | undefined;
      if (step.form) {
        const [linked] = await forms.findByIds([step.form]);
        if (!linked || linked.branding !== branding) continue;
        // An interrupted older bootstrap may already have attached the draft.
        if (linked.name === name) draft = linked;
        else if (linked.name !== step.config.form) continue;
      }
      draft ??= await forms.findByName(name, branding);
      if (!draft) {
        // Create only the definition. A retry can reuse it if the guarded link write fails.
        await definitions.bootstrap({
          id: step.id, config: { ...step.config, form: name }, definitionOnly: true,
        }, branding);
        draft = await forms.findByName(name, branding);
      }
      if (!draft || draft.branding !== branding) throw new Error(`Missing ${name} for Party workflow ${step.id}`);
      if (!await workflows.setStartingConfig(step, draft)) throw new Error('Party workflow changed during migration');
    }
  }
}

export async function migrateLookupClaims(db: Db): Promise<void> {
  // Production uses migrate:safe, which does not install model unique flags.
  // Limit this constraint to our namespaces; preserve all existing cache data.
  // Fail closed if claims already conflict, rather than discarding a live lock.
  await db.collection('cacheentry').createIndex(
    { name: 1 },
    {
      name: 'lookup_claim_name_unique',
      unique: true,
      partialFilterExpression: {
        $or: [
          { name: { $gte: 'figshare-vocabulary-sync:', $lt: 'figshare-vocabulary-sync;' } },
          { name: { $gte: 'party-import:', $lt: 'party-import;' } },
        ],
      },
    }
  );
}
