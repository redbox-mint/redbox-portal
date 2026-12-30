import { firstValueFrom } from 'rxjs';
import { getIdentityRepositories } from '../../persistence/runtime.js';
import { reportingProvider } from '../../persistence/storage/reporting.js';
import {
  createReportingRuntime,
  resolveReportingIdentity,
  type ReportingIdentitySource,
} from '../../reporting/runtime.js';
import { Services } from '../../services/ReportingService.js';
import type { PortalApplicationContext } from './application.js';

function identities(portal: PortalApplicationContext): ReportingIdentitySource {
  return {
    brand: name => portal.data.reference.branding.get().getBrand(name),
    find: criteria => getIdentityRepositories(portal.owner).one('user', criteria, { populate: ['roles'] }),
    effective: user => firstValueFrom(portal.data.users.get().getEffectiveUser(user)),
  };
}

export function resolveReportingPrincipal(
  portal: PortalApplicationContext,
  brandName: string,
  authenticatedUserId: string
) {
  return resolveReportingIdentity(identities(portal), brandName, { id: authenticatedUserId });
}

export function resolveReportingUsername(portal: PortalApplicationContext, username: string, brandName: string) {
  return resolveReportingIdentity(identities(portal), brandName, { username, type: 'oidc' });
}

const services = new WeakMap<PortalApplicationContext, Services.Reporting>();

/** Binding is offline. Resolve owned domains and datastore handles only while serving requests. */
export function portalReporting(portal: PortalApplicationContext): Services.Reporting {
  const existing = services.get(portal);
  if (existing) return existing;
  const { data, config, log } = portal;
  const ref = data.reference;
  const runtime = createReportingRuntime({
    config,
    log,
    registry: ref.registry,
    sources: {
      get forms() {
        return ref.forms.get();
      },
      get types() {
        return ref.types.get();
      },
      get workflows() {
        return ref.workflows.get();
      },
    },
  });
  const provider = reportingProvider(portal.owner, runtime.registry);
  const service = new Services.Reporting({
    ...runtime,
    log,
    provider: () => provider,
    get records() {
      return data.records.get();
    },
    search: (...args) => data.search.get().searchReportingText(...args),
  });
  services.set(portal, service);
  return service;
}
