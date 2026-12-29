import assert from 'node:assert/strict';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { PageArtifacts } from '../../../src/pages/Artifacts';
import { PathRules } from '../../../src/authorization/PathRules';
import type { ResolvedPortalInstallation } from '../../../src/application/portal/installation';
import { browserPage, type BrowserPageInput } from '../../../src/pages/browser';
import { pageRoutes } from '../../../src/http/pageRoutes';
import type { ResolvedHttpRoute } from '../../../src/http/fastify/routes';
import { HttpFailure } from '../../../src/http/fastify/errorBoundary';
const audit = require('../../../../../support/specs/fastify-migration/evidence/reconcile-FM-030.cjs') as {
  offlineApplication(): Promise<{ portal: { installation: ResolvedPortalInstallation }; close(): Promise<void> }>;
  reconcile(
    installation: ResolvedPortalInstallation,
    runtime?: unknown
  ): { counts: { browserAndIntegration: number; migrated: number; intentionalOverrides: number; expressOnly: number; later: number } };
};
describe('FM-030 complete browser declaration and production binding reconciliation', function () {
  this.timeout(120000);
  let fixture: Awaited<ReturnType<typeof audit.offlineApplication>>;
  before(async () => {
    fixture = await audit.offlineApplication();
  });
  after(async () => {
    await fixture?.close();
  });
  it('accounts for every non-API FM-002 declaration and its production owner', () => {
    assert.deepEqual(audit.reconcile(fixture.portal.installation).counts, {
      browserAndIntegration: 220,
      migrated: 220,
      intentionalOverrides: 0,
      expressOnly: 0,
      later: 0,
    });
  });
  it('rejects a missing TUS HEAD or an extra attachment GET binding on ALL', () => {
    const installation = fixture.portal.installation;
    const { routePlan } = installation;
    const head = routePlan.bindings.find(binding => binding.method === 'HEAD' &&
      binding.route.declaration.method === 'all' && binding.route.declaration.path.endsWith('/attach/:attachId'));
    assert(head);
    for (const bindings of [
      routePlan.bindings.filter(binding => binding !== head),
      [...routePlan.bindings, { ...head, method: 'GET' as const }],
    ]) assert.throws(() => audit.reconcile({ ...installation, routePlan: { ...routePlan, bindings } }),
      /Browser method drift/);
  });
  it('requires one exact email factory for the page and all 17 editor operations', () => {
    const installation = fixture.portal.installation;
    const selected = installation.bindings.filter(item => item.factory.name === 'EmailTemplateAdminController');
    assert.equal(selected.length, 1);
    const [binding] = selected;
    assert(binding);
    const routes = installation.routePlan.routes.filter(route => route.declaration.controller === binding.factory.name);
    assert.equal(routes.length, 18);
    assert(routes.some(route => route.declaration.action === 'page'));
    assert.deepEqual(routes.map(route => route.declaration.action).sort(), [...binding.factory.actions].sort());
    const bindings = installation.bindings.map(item => item === binding
      ? Object.assign(() => item(), { factory: { ...item.factory } }) : item);
    assert.throws(() => audit.reconcile({ ...installation, bindings }), /Editor binding identity/);
    assert.throws(() => audit.reconcile({ ...installation, bindings: [...installation.bindings, binding] }),
      /Editor binding count/);
  });

  for (const [controller, action, guard, csrf] of [
    ['SavedGridController', 'update', 'gridadmin', 'none'],
    ['EmailTemplateAdminController', 'saveDraft', 'emailtemplateadmin', 'protect'],
  ] as const) {
    it('rejects missing ' + guard + ' and incorrect CSRF placement for ' + action, () => {
      const installation = fixture.portal.installation;
      const { routePlan } = installation;
      const target = routePlan.routes.find(route =>
        route.declaration.controller === controller && route.declaration.action === action);
      assert(target && target.effectivePolicies.includes(guard));
      assert.equal(target.effectiveCsrf, csrf);
      const policies = target.effectivePolicies;
      const replace = (replacement: ResolvedHttpRoute) => audit.reconcile({
        ...installation,
        routePlan: { ...routePlan, routes: routePlan.routes.map(route => route === target ? replacement : route) },
      });
      assert.throws(() => replace({ ...target, effectivePolicies: policies.filter(name => name !== guard) }),
        /Editor policy order/);
      assert.throws(() => replace({ ...target, effectiveCsrf: csrf === 'none' ? 'protect' : 'none' }),
        /Editor CSRF adapter/);
      if (controller === 'SavedGridController') {
        const withoutToken = policies.filter(name => name !== 'namedquerymutationcsrf');
        assert.throws(() => replace({ ...target, effectivePolicies: withoutToken }), /Editor policy order/);
        assert.throws(() => replace({ ...target, effectivePolicies: [...withoutToken, 'namedquerymutationcsrf'] }),
          /Editor policy order/);
      }
      assert.throws(() => audit.reconcile({
        ...installation,
        routePlan: { ...routePlan, routes: routePlan.routes.filter(route => route !== target) },
      }), /Missing browser binding/);
    });
  }

  for (const method of ['GET', 'HEAD'] as const)
    it('preserves the exact case-insensitive edit exclusion for record form ' + method, () => {
      const installation = fixture.portal.installation;
      const { routePlan } = installation;
      const target = routePlan.bindings.find(binding => binding.method === method &&
        binding.route.declaration.path === '/:branding/:portal/record/form/:name');
      assert(target);
      const token = '(?!(?:[eE][dD][iI][tT])$)';
      assert(target.path.url.endsWith(':name(' + token + '[\\s\\S]+)'));
      for (const replacement of ['', '(?!(?:edit)$)', '(?!(?:[eE][dD][iI][tT]|other)$)']) {
        const bindings = routePlan.bindings.map(binding => binding === target
          ? { ...binding, path: { ...binding.path, url: binding.path.url.replace(token, replacement) } } : binding);
        assert.throws(() => audit.reconcile({ ...installation, routePlan: { ...routePlan, bindings } }),
          /Browser path alias drift/);
      }
    });
  it('keeps all search exclusions and does not reserve edit for non-GET view actions', () => {
    const installation = fixture.portal.installation;
    const { routePlan } = installation;
    const search = routePlan.bindings.find(binding => binding.method === 'GET' &&
      binding.route.declaration.path === '/:branding/:portal/record/search/:type');
    const views = routePlan.bindings.filter(binding =>
      binding.route.declaration.path === '/:branding/:portal/record/view/:oid');
    const get = views.find(binding => binding.method === 'GET');
    const post = views.find(binding => binding.method === 'POST');
    assert(search && get && post);
    assert.notEqual(get.path.url, post.path.url);
    for (const [target, url] of [[search, search.path.url.replace('[pP][eE][rR]', '[pP][eE]')], [post, get.path.url]] as const) {
      assert.notEqual(target.path.url, url);
      const bindings = routePlan.bindings.map(binding => binding === target
        ? { ...binding, path: { ...binding.path, url } } : binding);
      assert.throws(() => audit.reconcile({ ...installation, routePlan: { ...routePlan, bindings } }),
        /Browser path alias drift/);
    }
  });

  it('rejects a missing browser route instead of deferring it', () => {
    const installation = fixture.portal.installation;
    assert.throws(
      () =>
        audit.reconcile({
          ...installation,
          routePlan: {
            ...installation.routePlan,
            routes: installation.routePlan.routes.filter(
              route => route.declaration.path !== '/:branding/:portal/record/view/:oid'
            ),
          },
        }),
      /Missing browser binding/
    );
  });
  for (const field of ['action', 'policy', 'csrf'] as const)
    it('rejects ' + field + ' drift from the browser declaration', () => {
      const installation = fixture.portal.installation;
      const routes = installation.routePlan.routes.map(route =>
        route.declaration.path === '/:branding/:portal/record/view/:oid'
          ? {
              ...route,
              ...(field === 'action'
                ? { declaration: { ...route.declaration, action: 'edit' } }
                : field === 'policy'
                  ? { effectivePolicies: ['nocache'] }
                  : { effectiveCsrf: 'none' }),
            }
          : route
      );
      assert.throws(() => audit.reconcile({ ...installation, routePlan: { ...installation.routePlan, routes } }));
    });
  for (const [path, guard] of [
    ['/admin/integrations/figshare/sync', 'figshareadminsession'],
    ['/admin/email-templates', 'emailtemplateadmin'],
  ] as const)
    it('rejects loss of the fixed ' + guard + ' guard', () => {
      const installation = fixture.portal.installation;
      const target = installation.routePlan.routes.find(route => route.declaration.path === '/:branding/:portal' + path);
      assert(target?.effectivePolicies.includes(guard));
      const routes = installation.routePlan.routes.map(route => route === target
        ? { ...route, effectivePolicies: route.effectivePolicies.filter(policy => policy !== guard) }
        : route);
      assert.throws(() => audit.reconcile({ ...installation, routePlan: { ...installation.routePlan, routes } }));
    });
  it('rejects missing executable registrations even when declarations are intact', () => {
    const installation = fixture.portal.installation;
    assert.throws(
      () =>
        audit.reconcile({
          ...installation,
          routePlan: {
            ...installation.routePlan,
            bindings: installation.routePlan.bindings.filter(
              binding => binding.route.declaration.path !== '/:branding/:portal/record/view/:oid'
            ),
          },
        }),
      /No resolved runtime binding/
    );
  });
  it('rejects an empty live registry even when all declarations and bindings resolve', () => {
    assert.throws(() => audit.reconcile(fixture.portal.installation, []), /Missing actual registration/);
  });
});

describe('FM-030 browser action error boundary', () => {
  for (const status of [400, 403, 404])
    it('preserves typed ' + status + ' from the browser operation', async () => {
      const failure = new HttpFailure(status);
      const unexpected = (): never => { throw new Error('Unexpected browser service call'); };
      const input: BrowserPageInput = {
        artifacts: new PageArtifacts([__dirname], [__dirname]),
        pathRules: new PathRules(async () => []),
        rootContext: '/portal',
        origin: 'https://canonical.invalid',
        environment: 'test',
        csp: { enabled: false },
        log: nothingLogger,
        settings: async () => ({}),
        languages: async () => [{ code: 'en', displayName: 'English' }],
        translate: (_brand, _language, key) => key,
        typeface: () => null,
        templateConfig: {},
        dashboardContext: unexpected,
        forms: { getFormByStartingWorkflowStep: unexpected, getFormByName: unexpected },
        dashboards: { getDashboardView: unexpected, getRecordTypeDashboardConfig: unexpected },
        reports: { findAllReportsForBrand: unexpected },
        loadRecord: unexpected,
        canCreate: unexpected,
        configModel: unexpected,
      };
      const home = pageRoutes.find(route => route.path === '/:branding/:portal/home');
      assert(home);
      await assert.rejects(
        () =>
          browserPage(
            {
              context: { brand: { id: 'brand', name: 'default' }, portal: 'rdmp' },
              params: {},
              query: {},
              session: {},
              url: '/default/rdmp/home',
              originalUrl: '/portal/default/rdmp/home',
              path: '/default/rdmp/home',
              csrfToken: () => '',
              acceptsHtml: () => true,
            },
            input,
            home,
            async () => {
              throw failure;
            },
            () => {}
          ),
        error => error === failure
      );
    });
});
