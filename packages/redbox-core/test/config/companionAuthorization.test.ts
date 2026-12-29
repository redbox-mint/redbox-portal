import assert from 'node:assert/strict';
import express from 'express';
import { PathRules } from '../../src/authorization/PathRules';
import { createHttpPolicies } from '../../src/http/express/policies';
import { mountCompanionRoutes } from '../../src/http/express/companion';

const supertest = require('supertest');
const drive = '/companion/drive/list/root';

async function exercise(path: string, options: { authenticated?: boolean; branding?: string; grant?: boolean }) {
  const app = express();
  const brand = { name: 'default', id: 'brand-default' };
  const actor = { id: 'user', username: 'researcher', roles: [{ id: 'researcher', brandId: brand.id, name: 'Researcher' }] };
  const rules = new PathRules(async () => options.grant === undefined ? [] : [
    { path: '/companion/*', role: 'researcher', branding: brand, can_read: options.grant },
  ]);
  await rules.loadRules();
  const calls: string[] = [];
  const policies = createHttpPolicies({
    branding: { getBrand: async () => brand },
    portals: ['rdmp'],
    authenticate: async () => {
      calls.push('authenticate');
      return options.authenticated ? actor : false;
    },
    pathRules: {
      getRulesFromPath(url, selected) {
        const matched = rules.getRulesFromPath(url, selected);
        calls.push(matched ? 'matched' : 'unmatched');
        return matched;
      },
      canRead(matches, roles, name) {
        calls.push('authorize');
        return rules.canRead(matches, roles, name);
      },
    },
    defaultUnauthenticatedRole: () => undefined,
    emitRequestFailure: async () => { calls.push('denied'); },
  });
  mountCompanionRoutes(app, {
    path: '/companion',
    context: () => {
      calls.push('context');
      const branding = options.branding ?? brand.name;
      return branding ? { branding, portal: 'rdmp' } : undefined;
    },
    uploads: { handle: (_req, res) => { calls.push('upload'); res.json({ delivered: true }); } },
    policies, policyConfiguration: { '*': true },
    csrf: { apiProtect: (_req, _res, next) => next() },
    audit: async () => {},
  });
  app.get('/record/view/123', (_req, res) => res.json({ publicPage: true }));
  const response = await supertest(app).get(path);
  return { response, calls };
}

describe('Companion authorization with configured path rules', () => {
  it('should allow non-companion requests without applying auth checks', async () => {
    const { response, calls } = await exercise('/record/view/123', {});
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { publicPage: true });
    assert.deepEqual(calls, []);
  });

  it('should reject unauthenticated companion requests with 401', async () => {
    const { response, calls } = await exercise(drive, {});
    assert.equal(response.status, 401);
    assert.deepEqual(response.body, { message: 'Authentication required', details: '' });
    assert.equal(response.headers['www-authenticate'], 'Bearer');
    assert.deepEqual(calls, ['context', 'authenticate']);
  });

  it('should reject authenticated companion requests with missing branding context', async () => {
    const { response, calls } = await exercise(drive, { authenticated: true, branding: '' });
    assert.equal(response.status, 403);
    assert.equal(response.text, '');
    assert.deepEqual(calls, ['context']);
  });

  it('should allow authenticated companion requests when no companion path rules match', async () => {
    const { response, calls } = await exercise(drive, { authenticated: true });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { delivered: true });
    assert.deepEqual(calls, ['context', 'authenticate', 'unmatched', 'upload']);
  });

  it('should reject authenticated companion requests when matching companion path rule denies access', async () => {
    const { response, calls } = await exercise(drive, { authenticated: true, grant: false });
    assert.equal(response.status, 403);
    assert.equal(response.text, '');
    assert.deepEqual(calls, ['context', 'authenticate', 'matched', 'authorize', 'denied']);
  });

  it('should allow authenticated companion requests when matching companion path rule grants access', async () => {
    const { response, calls } = await exercise(drive, { authenticated: true, grant: true });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { delivered: true });
    assert.deepEqual(calls, ['context', 'authenticate', 'matched', 'authorize', 'upload']);
  });
});
