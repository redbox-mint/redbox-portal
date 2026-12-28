import { firstValueFrom } from 'rxjs';
import { getIdentityRepositories } from '../../persistence/runtime';
import type { RecordTypeConfig } from '../../config/recordtype.config';
import type { PortalApplicationContext } from './application';
import type { McpNativeHost } from './mcpContract';

function snapshot(value: unknown): unknown {
  const copy = structuredClone(value);
  function freeze(item: unknown) {
    if (item && typeof item === 'object' && !Object.isFrozen(item)) {
      Object.freeze(item);
      for (const child of Object.values(item)) freeze(child);
    }
  }
  freeze(copy);
  return copy;
}

const brandPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export function mcpAudit(log: { info(message: string): unknown }, event: Record<string, unknown>) {
  try {
    const { event: name, success, durationMs } = event;
    if (name !== 'reporting' && name !== 'mcp-request' && name !== 'mcp-auth') return;
    log.info(JSON.stringify({ event: name, channel: 'mcp', success: success === true,
      durationMs: typeof durationMs === 'number' && Number.isSafeInteger(durationMs) && durationMs >= 0 ? durationMs : undefined }));
  } catch { /* Audit availability must not affect protocol responses. */ }
}

export function mcpData(portal: PortalApplicationContext, enabled: boolean, signal: AbortSignal): McpNativeHost {
  const { data, config, owner } = portal;
  const ref = data.reference;
  const labels = Object.fromEntries(Object.entries<RecordTypeConfig[string]>(config.recordtype)
    .filter(([, type]) => type.reporting?.enabled === true)
    .map(([name, type]) => [name, type.labels?.namePlural || type.labels?.name || name]));
  return Object.freeze<McpNativeHost>({
    signal, enabled, reportingEnabled: config.reporting.enabled,
    labels: Object.freeze(labels), reporting: data.reporting.service,
    resolvePrincipal: (name, id) => data.reporting.resolvePrincipal(name, id),
    brand(name) {
      if (!brandPattern.test(name)) return;
      const brand = ref.branding.get().getBrand(name);
      const cache = ref.appConfigs.get().brandingAppConfigMap;
      if (brand?.name !== name || !brand.id || !Object.hasOwn(cache, name)) return;
      const settings = cache[name]!;
      return Object.freeze({ id: brand.id, name, mcp: snapshot(Reflect.get(settings, 'mcp')),
        mcpSetup: snapshot(Reflect.get(settings, 'mcpSetup')) });
    },
    async oidcIds(username) {
      const users = await getIdentityRepositories(owner).list('user', { username, type: 'oidc' }, { limit: 2 });
      return users.map(user => {
        if (user.username !== username || user.type !== 'oidc' || typeof user.id !== 'string' || !user.id)
          throw new Error('Invalid persisted MCP identity.');
        return user.id;
      });
    },
    async linkedAccounts(id) {
      const accounts = await firstValueFrom(data.users.get().getLinkedAccounts(id));
      return accounts.linkedAccounts.map(({ type, username }) => ({ type, username }));
    },
    audit: event => mcpAudit(portal.log, event),
  });
}
