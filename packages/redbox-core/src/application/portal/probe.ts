import type { IntegrationKey } from '../../api-routes/groups/appconfig';
import {
  APP_CONFIG_SECRET_CLEAR,
  APP_CONFIG_SECRET_MASK,
  APP_CONFIG_SECRET_RETAIN_PREFIX,
} from '../../configuration/AppConfigs';

type Fields = Record<string, unknown>;

function fields(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {};
}

function usable(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 16384 || /[\r\n]/.test(value)) return false;
  const text = value.trim();
  return !!text && text !== APP_CONFIG_SECRET_MASK && text !== APP_CONFIG_SECRET_CLEAR &&
    !text.startsWith(APP_CONFIG_SECRET_RETAIN_PREFIX);
}

// A draft may retain a configured reference, but may never choose an environment variable.
// Only a distinct explicit literal can authorize a new destination.
function secretAllowed(saved: unknown, draft: unknown, effective: unknown, same: boolean): boolean {
  if (!usable(effective)) return false;
  if (draft === undefined || draft === '' || draft === APP_CONFIG_SECRET_MASK)
    return same && effective === saved;
  return usable(draft) && !draft.trim().startsWith('$') && draft === effective &&
    (same || typeof saved !== 'string' || draft.trim() !== saved.trim());
}

function site(config: Fields, name: string): Fields {
  const sites = fields(config.sites);
  return Object.hasOwn(sites, name) ? fields(sites[name]) : {};
}

/** Portal-only policy. Compare complete configured strings, including protocol, port and path. */
export function allowIntegrationProbe(key: IntegrationKey, saved: unknown, draft: Fields, merged: Fields): boolean {
  const prior = fields(saved);
  if (key === 'oniPublishing') {
    const name = merged.defaultSite;
    if (typeof name !== 'string' || !name) return false;
    const selected = site(merged, name);
    if (selected.enabled !== true) return false;
    const next = fields(selected.ingestion);
    // The public reachability probe carries no authentication.
    if (next.enabled !== true) return true;
    const previous = fields(site(prior, name).ingestion);
    const supplied = fields(site(draft, name).ingestion);
    return secretAllowed(previous.adminToken, supplied.adminToken, next.adminToken,
      name === prior.defaultSite && next.apiUrl === previous.apiUrl);
  }

  const before = fields(prior.connection);
  const input = fields(draft.connection);
  const after = fields(merged.connection);
  const sameBase = typeof after.baseUrl === 'string' && after.baseUrl === before.baseUrl;
  if (key === 'figsharePublishing') return secretAllowed(before.token, input.token, after.token, sameBase);
  if (key === 'doiPublishing') {
    // The account is part of both the Basic credentials and the /clients/{username} path.
    const same = sameBase && after.username === before.username;
    return usable(after.username) && (same || input.username === after.username) &&
      secretAllowed(before.password, input.password, after.password, same);
  }
  if (key !== 'raidPublishing') return false;
  if (after.token !== undefined && after.token !== '')
    return secretAllowed(before.token, input.token, after.token, sameBase);

  // The grant sends a password to one URL and its resulting bearer to another.
  const oldGrant = fields(before.oauth);
  const grant = fields(after.oauth);
  const supplied = fields(input.oauth);
  const same = sameBase && grant.url === oldGrant.url &&
    grant.username === oldGrant.username && grant.clientId === oldGrant.clientId;
  return usable(grant.username) && usable(grant.clientId) &&
    (same || (supplied.username === grant.username && supplied.clientId === grant.clientId)) &&
    secretAllowed(oldGrant.password, supplied.password, grant.password, same);
}
