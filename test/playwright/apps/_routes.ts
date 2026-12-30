import type { Page } from '@playwright/test';
import { PortalApi, type ResourceLedger } from '../fixtures/resources';
import { captureSetting, restoreSetting, verifySetting } from '../fixtures/settings';
import { createRecord } from '../helpers/records';

export async function routeForEntry(
  route: string,
  id: string,
  page: Page,
  csrfToken: string,
  resources: ResourceLedger
): Promise<string> {
  if (id === 'A26') {
    const original = await captureSetting(page.request, '/default/rdmp/api/appconfig/figsharePublishing');
    resources.track({
      kind: 'figshare-administration-settings',
      id: original.path,
      cleanup: async () => {
        await restoreSetting(page.request, original, csrfToken);
        await verifySetting(page.request, original);
      },
    });
    const config = structuredClone(original.value) as Record<string, unknown>;
    config.administrationEnabled = true;
    const response = await new PortalApi(page.request, csrfToken).mutate('post', original.path, config);
    if (!response.ok())
      throw new Error(`Cannot enable Figshare administration for browser coverage (${response.status()}).`);
    return route;
  }
  if (!['A03', 'A04', 'A07'].includes(id)) return route;
  const record = await createRecord(page, csrfToken, resources, 'rdmp', {
    title: resources.name(id, 'audit-record'),
    description: 'Playwright audit coverage record',
  });
  return id === 'A07' ? route.replace('e2e-playwright-audit', record.oid) : route;
}
