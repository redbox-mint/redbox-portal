import { formEditorOverride, type ReferenceRepositories } from '../persistence/reference/ReferenceRepositories.js';
import type { BrandingRepository } from '../persistence/branding/BrandingRepository.js';
import type { Forms } from './Forms.js';

const draft = 'party-1.0-draft';

/** Move only the built-in read-only starting stage. Keep institution bindings and edited forms intact. */
export async function migratePartyForm(
  brands: Pick<BrandingRepository, 'listBrands'>,
  refs: Pick<ReferenceRepositories, 'recordTypes' | 'forms' | 'workflows'>,
  forms: Pick<Forms, 'registeredFormDefault'>
): Promise<void> {
  for (const brand of await brands.listBrands()) {
    const type = await refs.recordTypes.findByName(brand.id, 'party');
    if (!type) continue;
    for (const step of await refs.workflows.listForRecordType(type.id)) {
      if (!step.starting || step.config.form !== 'generated-view-only') continue;
      if (step.form) {
        const [current] = await refs.forms.findByIds([step.form]);
        if (current && (current.name !== 'generated-view-only' || current[formEditorOverride])) continue;
      }
      let form = await refs.forms.findByName(draft, brand.id);
      if (!form) {
        const configuration = forms.registeredFormDefault(draft);
        if (!configuration) throw new Error('Missing registered party form');
        form = await refs.forms.createDefinition({ name: draft, branding: brand.id, configuration });
      }
      await refs.workflows.attachForm(step.id, form.id, { ...step.config, form: draft });
    }
  }
}
