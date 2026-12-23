import type { FormConfigOutline } from '@researchdatabox/sails-ng-common';

// A hoisted validator no longer inherits pruning from its component tree.
export function filterHoistedValidators(form: FormConfigOutline, mode: string, roles: readonly string[]) {
  if (!form.validators) return;
  form.validators = form.validators.filter(({ config }) => {
    if (config?.['rawFormValue'] !== true) return true;
    return eligible(config, mode, roles);
  });
}

export function filterSelectorGates(form: FormConfigOutline, mode: string, roles: readonly string[]) {
  if (!form.behaviours) return;
  form.behaviours = form.behaviours.filter(behaviour => {
    if ('targetModes' in behaviour && !eligible(behaviour, mode, roles)) return false;
    if (!behaviour.name?.startsWith('disable-until-selector-')) return true;
    const config = behaviour.actions?.[0]?.config;
    if (!config || !('properties' in config)) return true;
    config.properties = config.properties.filter(p => !('targetModes' in p) || eligible(p, mode, roles));
    return config.properties.length > 0;
  });
}

function eligible(config: object, mode: string, roles: readonly string[]) {
  const { roleGroups, targetModes } = config as { roleGroups?: string[][]; targetModes?: string[] };
  return (
    (!targetModes || targetModes.includes(mode)) &&
    (!roleGroups || roleGroups.every(group => group.some(role => roles.includes(role))))
  );
}
