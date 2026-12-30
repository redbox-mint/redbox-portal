import type { PortalApplicationContext } from './application.js';
import { FieldDescriptions } from '../../recordSchema/FieldDescriptions.js';
export function portalFieldDescriptions({ config, data }: PortalApplicationContext) {
  const ref = data.reference;
  return new FieldDescriptions({
    types: ref.types.get(),
    workflows: ref.workflows.get(),
    forms: ref.forms.get(),
    records: data.records.get(),
    schema: config.recordSchema.enabled === false ? undefined : ref.schema.get(),
    translate: (key, brand) =>
      String(ref.translation.get().t(key, { nsSeparator: false, keySeparator: false }, 'en', brand)),
    reusableFormDefinitions: config.reusableFormDefinitions,
  });
}
