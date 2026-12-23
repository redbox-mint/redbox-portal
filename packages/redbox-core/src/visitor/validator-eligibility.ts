import type { FormConfigOutline } from '@researchdatabox/sails-ng-common';

interface Eligibility {
  targetModes?: string[];
  roleGroups?: string[][];
}

declare module '@researchdatabox/sails-ng-common' {
  // FormValidatorCreateConfig intersects FormValidatorTargetField.
  interface FormValidatorTargetField extends Eligibility {
    rawFormValue?: boolean;
  }
  interface FormBehaviourConfigFrame extends Eligibility {}
  interface FormBehaviourSetUIPropertyEntry extends Eligibility {}
}

// A hoisted validator no longer inherits pruning from its component tree.
export function filterHoistedValidators(form: FormConfigOutline, mode: string, roles: readonly string[]) {
  if (!form.validators) return;
  form.validators = form.validators.filter(({ config }) => {
    return config?.rawFormValue !== true || eligible(config, mode, roles);
  });
}

export function filterSelectorGates(form: FormConfigOutline, mode: string, roles: readonly string[]) {
  if (!form.behaviours) return;
  form.behaviours = form.behaviours.filter(behaviour => {
    if (!eligible(behaviour, mode, roles)) return false;
    if (!behaviour.actions?.length) return true;
    behaviour.actions = behaviour.actions.filter(({ config }) => {
      if (!config || !('properties' in config) || !config.properties?.length) return true;
      config.properties = config.properties.filter(p => eligible(p, mode, roles));
      return config.properties.length > 0;
    });
    return behaviour.actions.length > 0;
  });
}

function eligible({ roleGroups, targetModes }: Eligibility, mode: string, roles: readonly string[]) {
  return (
    (!targetModes || targetModes.includes(mode)) &&
    (!roleGroups || roleGroups.every(group => group.some(role => roles.includes(role))))
  );
}
