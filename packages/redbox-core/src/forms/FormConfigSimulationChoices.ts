import { formObject } from './FormConfigLint';
import { CORE_RECORD_CONTRACT_COMPONENT_INVENTORY } from '../record-contract/core-contributors';

interface SimulationChoiceField {
  name: string;
  componentClass: string;
  writesValue: boolean;
  children: SimulationChoiceField[];
  item?: SimulationChoiceField;
}

function allowed(definition: Record<string, unknown>, roles: ReadonlySet<string>): boolean {
  const constraints = formObject(definition.constraints) ? definition.constraints : {};
  const auth = formObject(constraints.authorization) ? constraints.authorization : {};
  return (
    !(
      Array.isArray(constraints.allowModes) &&
      constraints.allowModes.length &&
      !constraints.allowModes.includes('edit')
    ) &&
    !(Array.isArray(constraints.denyModes) && constraints.denyModes.includes('edit')) &&
    !(Array.isArray(auth.denyRoles) && auth.denyRoles.some((role) => roles.has(role))) &&
    !(Array.isArray(auth.allowRoles) && auth.allowRoles.length && !auth.allowRoles.some((role) => roles.has(role)))
  );
}

function writesValue(componentClass: string): boolean {
  const classification = Object.getOwnPropertyDescriptor(
    CORE_RECORD_CONTRACT_COMPONENT_INVENTORY,
    componentClass,
  )?.value;
  return classification !== 'container' && classification !== 'non-persisting';
}

/** Describe dropdowns at their data paths for the validation simulator. */
export function simulationChoiceFields(items: unknown, roles: ReadonlySet<string>): SimulationChoiceField[] {
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => {
    if (
      !formObject(item) ||
      !formObject(item.component) ||
      typeof item.component.class !== 'string' ||
      !allowed(item, roles)
    )
      return [];
    const componentClass = item.component.class;
    const config = formObject(item.component.config) ? item.component.config : {};
    return [
      {
        name: typeof item.name === 'string' ? item.name : '',
        componentClass,
        writesValue: writesValue(componentClass),
        children: simulationChoiceFields(config.tabs ?? config.panels ?? config.componentDefinitions, roles),
        item: simulationChoiceFields([config.elementTemplate], roles)[0],
      },
    ];
  });
}
