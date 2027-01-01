import type { RouteFormInputs } from '../../RecordRouteForm.js';
import type { PortalApplicationContext } from './application.js';

/** Resolve these at request time, after the reference domains are initialized. */
export function portalRouteFormInputs(portal: PortalApplicationContext): RouteFormInputs {
  const {
    data: { reference },
    config,
    log,
  } = portal;
  return {
    config,
    log,
    branding: reference.branding.get(),
    recordTypes: reference.types.get(),
    workflows: reference.workflows.get(),
    forms: reference.forms.get(),
  };
}
