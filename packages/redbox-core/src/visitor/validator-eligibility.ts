import type { FormConfigOutline } from '@researchdatabox/sails-ng-common';

// A hoisted validator no longer inherits pruning from its component tree.
export function filterHoistedValidators(form: FormConfigOutline, mode: string, roles: readonly string[]) {
  if (!form.validators) return;
  form.validators = form.validators.filter(({ config }) => {
    if (config?.['rawFormValue'] !== true) return true;
    const groups = config['roleGroups'] as string[][] | undefined;
    const modes = config['targetModes'] as string[] | undefined;
    return (
      (!modes || modes.includes(mode)) && (!groups || groups.every(group => group.some(role => roles.includes(role))))
    );
  });
}
