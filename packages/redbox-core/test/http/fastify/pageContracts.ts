import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sourcePath } from '../../support/source-paths.js';
import { golden } from './goldenContracts.js';
import { normalizeFooterYear } from './inventoryExpectations.js';
import { assertProductionContract } from './productionContracts.js';

type PageWire = { status: number; headers: Record<string, unknown>; text: string };

// Keep the original FM-029 and FM-030 documents intact. For changed templates,
// record the response length and the digest of the entire normalized HTML rather
// than duplicating the shell per scenario. HEAD expectations only have length.
// A profile-specific entry takes precedence over the shared scenario entry.
const markup: Record<string, string> = JSON.parse(
  readFileSync(sourcePath(import.meta.dirname, 'fixtures/page-markup.json'), 'utf8')
);
const newAdminPages =
  /\/admin\/(?:ai-models|ai-profiles|mcp|parties|data-grids|form-config(?:\/preview)?|api-docs\/reference|email-templates) /;

export function assertPageContract(kind: 'page' | 'browser', profile: string, scenario: string, actual: PageWire) {
  const key = profile + ':' + scenario;
  // The fixture brand has Figshare administration disabled. Its policy hides
  // the page before authentication, including for session and bearer requests.
  if (kind === 'browser' && scenario.startsWith('/:branding/:portal/admin/integrations/figshare/sync ')) {
    const headers: PageWire['headers'] = {
      'cache-control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      expires: '0',
      pragma: 'no-cache',
      'surrogate-control': 'no-store',
    };
    if (scenario.endsWith(' session')) headers['transfer-encoding'] = 'chunked';
    else if (!scenario.endsWith('HEAD')) headers['content-length'] = '0';
    return assert.deepEqual(actual, { status: 404, headers, text: '' }, key);
  }
  // The new admin pages have the same access rules, redirects and cookies as
  // the existing branding page. Only successful documents have unique markup.
  // The contract fixture has MCP disabled, so an authorized request should
  // have the same status and header policy as a missing admin page.
  const source =
    kind === 'browser' && scenario.includes('/admin/mcp ') && !/(?:anonymous|reader|foreign)$/.test(scenario)
      ? profile + ':not found ' + (scenario.endsWith('HEAD') ? 'HEAD' : 'GET') + '/admin/appconfig/edit/absent'
      : kind === 'browser'
        ? key.replace(newAdminPages, '/admin/branding ')
        : key;
  const entry = markup[kind + ':' + key] ?? markup[kind + ':' + scenario];
  if (!entry) return assertProductionContract(kind, source, actual);
  const expected = golden(kind, source) as PageWire;
  const [length, digest = ''] = entry.split(' ');
  const headers: PageWire['headers'] = { ...expected.headers, 'content-length': length };
  const csp = 'content-security-policy';
  // Unlike the bearer 404 witness, this request already has a login session.
  if (scenario.endsWith('/admin/mcp session')) delete headers['set-cookie'];
  if (scenario.includes('/admin/api-docs ')) {
    const parent = golden(kind, key.replace('/admin/api-docs ', '/admin/branding ')) as PageWire;
    headers[csp] = parent.headers[csp];
  }
  if (scenario.includes('/admin/api-docs/reference ')) {
    const reference = golden(kind, key.replace('/admin/api-docs/reference ', '/admin/api-docs ')) as PageWire;
    headers[csp] = String(reference.headers[csp]).replace("frame-ancestors 'none'", "frame-ancestors 'self'");
  }
  if (scenario.includes('/admin/form-config/preview ')) {
    headers['referrer-policy'] = 'same-origin';
    headers[csp] = String(expected.headers[csp])
      .replace("frame-ancestors 'none'", "frame-ancestors 'self'")
      .replace("form-action 'self'", "form-action 'none'")
      .replace(' https://*.tile.openstreetmap.org', '')
      .replace("media-src 'self'", "media-src 'none'")
      .replace("frame-src 'self'", "frame-src 'none'");
  }
  assert.deepEqual(actual.headers, headers, key);
  assert.equal(actual.status, expected.status, key);
  // The API reference and form preview omit the portal footer. Their full
  // markup, like a missing footer on any other page, is still checked below.
  const text = actual.text.includes('&copy;') ? normalizeFooterYear(actual.text) : actual.text;
  assert.equal(text ? createHash('sha256').update(text).digest('hex') : '', digest, key);
}
