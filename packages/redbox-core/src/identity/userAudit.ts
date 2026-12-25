import type { Values } from '../persistence/identity/IdentityRepositories';
import { sanitizeChroniclePath } from '../utilities/RequestChronicle';

const sensitive =
  /password|passwd|token|secret|salt|cookie|authorization|^x-forwarded-|api[-_]?key|credential|sessionid|privatekey/i;
const invalid = '[REDACTED_UNPARSEABLE_AUDIT_CONTEXT]';

function object(value: unknown): value is Values {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Legacy JSON can also occur inside arbitrary profile and request fields.
function clean(value: unknown, key = ''): unknown {
  if (value instanceof Date) return value.toJSON();
  if (Array.isArray(value)) {
    if (/^(raw)?headers$/i.test(key)) {
      const pairs: unknown[] = [];
      for (let i = 0; i + 1 < value.length; i += 2) {
        const name: unknown = value[i];
        if (typeof name === 'string' && !sensitive.test(name)) pairs.push(name, clean(value[i + 1]));
      }
      return pairs;
    }
    return value.map(item => clean(item));
  }
  if (object(value))
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([name, item]) =>
            !sensitive.test(name) &&
            !(/^query$/i.test(key) && /^(code|key)$/i.test(name)) &&
            !['undefined', 'function', 'symbol'].includes(typeof item)
        )
        .map(([name, item]) => [name, clean(item, name)])
    );
  if (typeof value === 'string' && /^\s*[[{"]/.test(value)) {
    try {
      return JSON.stringify(clean(JSON.parse(value), key));
    } catch {
      return invalid;
    }
  }
  // Matching must never collapse two distinct subject or brand identifiers.
  if (typeof value === 'string' && !/^(brandId|userId|primaryUserId|secondaryUserId|id)$/.test(key)) {
    return sanitizeChroniclePath(value);
  }
  return value;
}

function structured(value: unknown): unknown {
  return clean(typeof value === 'string' ? JSON.parse(value) : value);
}

function parse(value: unknown) {
  try {
    const parsed: unknown = value == null ? null : structured(value);
    return {
      parsedAdditionalContext: parsed,
      rawAdditionalContext: parsed == null ? null : JSON.stringify(parsed),
      parseError: false,
    };
  } catch {
    return { parsedAdditionalContext: null, rawAdditionalContext: invalid, parseError: true };
  }
}

export function auditSnapshot(user: Values, additionalContext: unknown) {
  const profile = clean(user);
  if (!object(profile)) throw new Error('Invalid audit actor');
  const { id, username, email } = profile;
  const additionalAttributes = profile.additionalAttributes;
  const actor = {
    id,
    username,
    email,
    additionalAttributes:
      typeof additionalAttributes === 'string'
        ? parse(additionalAttributes).parsedAdditionalContext
        : additionalAttributes,
  };
  const context = parse(additionalContext);
  const fields = context.parsedAdditionalContext;
  const event: Values = {};
  if (object(fields))
    for (const key of [
      'brandId',
      'portalId',
      'branding',
      'method',
      'path',
      'ip',
      'userAgent',
      'userId',
      'primaryUserId',
      'primaryUsername',
      'secondaryUserId',
      'secondaryUsername',
      'rolesMerged',
      'recordsRewritten',
    ]) {
      const value = fields[key];
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') event[key] = value;
    }
  return {
    actor,
    event,
    user: { ...profile, additionalAttributes: JSON.stringify(actor.additionalAttributes) },
    additionalContext: context.rawAdditionalContext,
  };
}

function timestamp(value: unknown) {
  return value instanceof Date ? value.toJSON() : typeof value === 'string' ? new Date(value).toJSON() : null;
}

function details(action: string, id: string, context: Values, direct: boolean) {
  if (direct) {
    if (action === 'login') return 'User logged in';
    if (action === 'logout') return 'User logged out';
  } else {
    if (action === 'disable-user' && context.userId === id) return 'Admin disabled this account';
    if (action === 'enable-user' && context.userId === id) return 'Admin enabled this account';
    if (action === 'link-accounts') {
      if (context.primaryUserId === id) return 'This account was chosen as the primary account during account linking';
      if (context.secondaryUserId === id) return 'This account was linked as a secondary alias to another account';
    }
  }
  return null;
}

// The repository declares an object context, but older rows store JSON text.
interface AuditRow {
  id: string;
  action: string;
  additionalContext?: unknown;
  user: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

function record(row: AuditRow, direct: boolean, id: string, username: string, brandId?: string) {
  const user = object(row.user) ? row.user : {};
  const name = typeof user.username === 'string' ? user.username : '';
  if (direct) {
    const legacy = user.id == null || user.id === '';
    if (legacy ? !username.trim() || name.toLowerCase() !== username.toLowerCase() : user.id !== id) return null;
  }
  const parsed = parse(row.additionalContext);
  const context = object(parsed.parsedAdditionalContext) ? parsed.parsedAdditionalContext : {};
  if (brandId !== undefined && context.brandId !== brandId) return null;
  const description = details(row.action, id, context, direct);
  if (!description) return null;
  return {
    id: row.id,
    action: row.action,
    timestamp: timestamp(row.createdAt) ?? timestamp(row.updatedAt),
    actor: {
      username: name,
      ...(typeof user.name === 'string' && user.name ? { name: user.name } : {}),
      ...(typeof user.email === 'string' && user.email ? { email: user.email } : {}),
    },
    details: description,
    ...parsed,
  };
}

export function auditHistory(direct: AuditRow[], admin: AuditRow[], id: string, username: string, brandId?: string) {
  const unique = new Map<string, NonNullable<ReturnType<typeof record>>>();
  for (const rows of [direct, admin]) {
    for (const row of rows) {
      const item = record(row, rows === direct, id, username, brandId);
      if (item) unique.set(item.id, item);
    }
  }
  const records = [...unique.values()]
    .sort((a, b) => (b.timestamp ?? '').localeCompare(a.timestamp ?? ''))
    .slice(0, 100);
  return { records, summary: { returnedCount: records.length, truncated: unique.size > 100 } };
}
