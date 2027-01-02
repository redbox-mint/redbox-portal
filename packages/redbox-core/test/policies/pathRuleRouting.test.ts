import assert from 'node:assert/strict';
import { firstValueFrom } from 'rxjs';
import {
  Services,
  canonicalizeStoredPathRule,
  normalizePathRuleRequestPath,
} from '../../src/services/PathRulesService';
import { checkAuth, checkRecordSchemaAuth } from '../../src/policies/checkAuth';
import { checkBrandingValid } from '../../src/policies/checkBrandingValid';
import { brandingAndPortal } from '../../src/policies/brandingAndPortal';
import { checkRecordGraphqlAuth } from '../../src/policies/checkRecordGraphqlAuth';
import { resolveApiRouteForRequest, resetResolvedApiRouteCache } from '../../src/api-routes/route-resolution';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { auth } from '../../src/config/auth.config';

describe('Path-rule routing authorization', () => {
  const brand = Object.assign(new BrandingModel(), { id: 'brand-1', name: 'default' });
  const otherBrand = Object.assign(new BrandingModel(), { id: 'brand-2', name: 'other' });
  const admin = { id: 'admin-1' };
  const researcher = { id: 'researcher-1' };
  const librarian = { id: 'librarian-1' };
  const guest = { id: 'guest-1' };
  const otherAdmin = { id: 'other-admin-1' };
  const otherGuest = { id: 'other-guest-1' };
  const recordRoles = { Researcher: researcher, Librarians: librarian };
  const rules = [
    { path: '/:branding/:portal/admin(/*)', role: admin, branding: brand, can_update: true },
    { path: '/:branding/:portal/user/genKey', role: admin, branding: brand, can_update: true },
    { path: '/:branding/:portal/user/revokeKey', role: admin, branding: brand, can_update: true },
    { path: '/:branding/:portal/api(/*)', role: admin, branding: brand, can_update: true },
    { path: '/:branding/:portal/api/users/:id/disable', role: admin, branding: brand, can_update: true },
    { path: '/:branding/:portal/action/:action', role: researcher, branding: brand, can_update: true },
    { path: '/:branding/:portal/action/:action', role: admin, branding: brand, can_update: true },
    { path: '/:branding/:portal/home/', role: guest, branding: brand, can_read: true },
    // Custom stored rule with a hardcoded portal segment (must apply uniformly across portals in brand)
    { path: '/default/rdmp/hook/custom-protected(/*)', role: librarian, branding: brand, can_read: true },
    // Custom stored non-branded rule (legacy compatibility)
    { path: '/custom-global/:slug', role: admin, branding: brand, can_read: true },
    // Second branding rules to verify strict tenant isolation
    { path: '/:branding/:portal/admin(/*)', role: otherAdmin, branding: otherBrand, can_update: true },
    { path: '/:branding/:portal/api(/*)', role: otherAdmin, branding: otherBrand, can_update: true },
    { path: '/:branding/:portal/home', role: otherGuest, branding: otherBrand, can_read: true },
    ...auth.rules
      .filter(rule => ['/:branding/:portal/record(/*)', '/:branding/:portal/recordmeta(/*)'].includes(rule.path))
      .map(rule => ({ ...rule, branding: brand, role: recordRoles[rule.role as keyof typeof recordRoles] })),
  ];
  let service: Services.PathRules;
  let savedGlobals: Record<string, unknown>;

  beforeEach(async () => {
    savedGlobals = {
      PathRule: Reflect.get(globalThis, 'PathRule'),
      PathRulesService: Reflect.get(globalThis, 'PathRulesService'),
      BrandingService: Reflect.get(globalThis, 'BrandingService'),
      RolesService: Reflect.get(globalThis, 'RolesService'),
      sails: Reflect.get(globalThis, 'sails'),
    };
    const query = {
      populate: (_association: string) => query,
      exec: (callback: (error: null, result: typeof rules) => void) => callback(null, rules),
    };
    service = new Services.PathRules();
    const brandsByName: Record<string, BrandingModel> = {
      [brand.name]: brand,
      [otherBrand.name]: otherBrand,
    };
    Object.assign(globalThis, {
      PathRule: { find: () => query },
      PathRulesService: service,
      BrandingService: {
        getBrand: (name: string) => brandsByName[name] ?? null,
        getAvailable: () => Object.keys(brandsByName),
      },
      RolesService: {
        getDefUnathenticatedRole: (targetBrand: BrandingModel) =>
          targetBrand.id === otherBrand.id ? otherGuest : guest,
      },
      sails: {
        config: {
          auth: {
            defaultBrand: 'default',
            defaultPortal: 'rdmp',
          },
        },
        log: { verbose: () => undefined, debug: () => undefined, warn: () => undefined, error: () => undefined },
        getActions: () => ({
          'user/redirlogin': (_req: Sails.Req, res: Sails.Res & { _redirectedToLogin?: boolean }) => {
            res._redirectedToLogin = true;
          },
        }),
      },
    });
    await firstValueFrom(service.loadRules());
  });

  afterEach(() => {
    resetResolvedApiRouteCache();
    Object.assign(globalThis, savedGlobals);
  });

  function invokeCheckAuth(options: {
    path: unknown;
    branding?: string;
    paramBranding?: string;
    authenticated?: boolean;
    roles?: Array<{ id: string }>;
    contentType?: string;
    policy?: 'checkAuth' | 'checkRecordSchemaAuth';
  }) {
    let nextCalled = false;
    let status: number | undefined;
    let jsonBody: unknown;
    let sentBody: unknown;
    const headers: Record<string, string> = {};
    const req = {
      path: options.path,
      params: options.paramBranding !== undefined ? { branding: options.paramBranding } : {},
      headers: { 'content-type': options.contentType ?? 'application/json' },
      session: { branding: options.branding ?? brand.name },
      isAuthenticated: () => options.authenticated ?? false,
      user: options.authenticated ? { roles: options.roles ?? [] } : undefined,
    } as unknown as Sails.Req;
    const response = {
      _redirectedToLogin: false,
      status: (value: number) => {
        status = value;
        return response;
      },
      set: (hdrs: Record<string, string>) => {
        Object.assign(headers, hdrs);
        return response;
      },
      json: (body?: unknown) => {
        jsonBody = body;
        return response;
      },
      send: (body?: unknown) => {
        sentBody = body;
        return response;
      },
    };
    const policyFn = options.policy === 'checkRecordSchemaAuth' ? checkRecordSchemaAuth : checkAuth;
    policyFn(req, response as unknown as Sails.Res, () => {
      nextCalled = true;
    });
    return {
      nextCalled,
      status,
      jsonBody,
      sentBody,
      headers,
      redirectedToLogin: response._redirectedToLogin,
    };
  }

  const protectedPaths = [
    '/default/rdmp/admin/users/get',
    '/default/rdmp/AdMiN/users/get',
    '/default/rdmp/ADMIN/users/generateKey',
    '/default/rdmp/user/genKey',
    '/default/rdmp/USER/GENKEY',
    '/default/rdmp/user/genKey/',
    '/default/rdmp/USER/REVOKEKEY/',
  ];

  for (const path of protectedPaths) {
    for (const authenticated of [false, true]) {
      it(`denies ${authenticated ? 'researcher' : 'anonymous'} access to ${path}`, () => {
        const result = invokeCheckAuth({
          path,
          authenticated,
          roles: authenticated ? [researcher] : undefined,
        });
        assert.equal(result.status, 403);
        assert.equal(result.nextCalled, false);
      });
    }

    it(`retains administrator access to ${path}`, () => {
      const matches = service.getRulesFromPath(path, brand);
      assert.ok(matches);
      assert.equal(service.canRead(matches, [admin], brand.name), true);
    });
  }

  describe('portal identifier representation and character handling', () => {
    const portalVariants = [
      'rdmp',
      'other-portal',
      'rdmp.v2',
      'portal.with.dots',
      'portal+plus',
      'portal@org',
      'portal;v=1',
      'portal,1',
      'portal!1',
      'portal:1',
      'portal%2e1',
      'portal%2f1',
      'portäl',
      '.',
      '..',
    ];

    for (const portal of portalVariants) {
      it(`enforces identical permissions for portal "${portal}" on protected admin, user-key, and API paths`, () => {
        const targets = [
          `/default/${portal}/admin/users/get`,
          `/default/${portal}/ADMIN/users/get///`,
          `/default/${portal}/user/genKey`,
          `/default/${portal}/api/records/list`,
          `/default/${portal}/api/users/user.123/disable`,
        ];

        for (const path of targets) {
          // Anonymous user denied (no next() called, no protected data)
          const anon = invokeCheckAuth({ path, authenticated: false });
          assert.equal(anon.nextCalled, false, `anonymous should be denied for ${path}`);
          assert.equal(anon.status, 403, `anonymous should receive 403 for ${path}`);

          // Authenticated user without required role denied
          const unpriv = invokeCheckAuth({ path, authenticated: true, roles: [researcher] });
          assert.equal(unpriv.nextCalled, false, `researcher should be denied for ${path}`);
          assert.equal(unpriv.status, 403, `researcher should receive 403 for ${path}`);

          // Administrator allowed
          const priv = invokeCheckAuth({ path, authenticated: true, roles: [admin] });
          assert.equal(priv.nextCalled, true, `admin should be allowed for ${path}`);
          assert.equal(priv.status, undefined);
        }
      });

      it(`preserves public access for portal "${portal}" on /home and public hook routes`, () => {
        const home = invokeCheckAuth({
          path: `/default/${portal}/home`,
          authenticated: false,
          contentType: 'text/html',
        });
        assert.equal(home.nextCalled, true);

        const publicHook = invokeCheckAuth({
          path: `/default/${portal}/hook/public-info`,
          authenticated: false,
          contentType: 'text/html',
        });
        assert.equal(publicHook.nextCalled, true);
      });
    }

    it('matches named-parameter rules even when parameter values contain dots or special characters', () => {
      const actionPath = '/default/rdmp.v2/action/export.v1+csv';
      assert.equal(invokeCheckAuth({ path: actionPath, authenticated: false }).nextCalled, false);
      assert.equal(invokeCheckAuth({ path: actionPath, authenticated: true, roles: [librarian] }).nextCalled, false);
      assert.equal(invokeCheckAuth({ path: actionPath, authenticated: true, roles: [researcher] }).nextCalled, true);
      assert.equal(invokeCheckAuth({ path: actionPath, authenticated: true, roles: [admin] }).nextCalled, true);
    });
  });

  describe('browser-facing and REST API authorization contracts', () => {
    it('redirects unauthenticated HTML browser requests on protected non-API paths regardless of portal chars', () => {
      for (const path of ['/default/rdmp.v2/admin/users', '/default/api/admin/users']) {
        const result = invokeCheckAuth({
          path,
          authenticated: false,
          contentType: 'text/html',
        });
        assert.equal(result.nextCalled, false);
        assert.equal(result.redirectedToLogin, true);
      }
    });

    it('denies unauthenticated REST API requests with 403 JSON without redirecting regardless of portal chars', () => {
      const result = invokeCheckAuth({
        path: '/default/rdmp.v2/api/records/list',
        authenticated: false,
        contentType: 'text/html',
      });
      assert.equal(result.nextCalled, false);
      assert.equal(result.redirectedToLogin, false);
      assert.equal(result.status, 403);
      assert.deepEqual(result.jsonBody, { message: 'Access Denied' });
    });

    it('returns Problem Details 403 for record schema API routes with special-char portals', () => {
      const result = invokeCheckAuth({
        path: '/default/rdmp.v2/api/records/schemas/create/dataset',
        authenticated: false,
        contentType: 'text/html',
        policy: 'checkRecordSchemaAuth',
      });
      assert.equal(result.nextCalled, false);
      assert.equal(result.status, 403);
      assert.equal((result.jsonBody as { code?: string })?.code, 'record-schema.forbidden');
    });

    it('enforces checkRecordGraphqlAuth consistently across portal variants', () => {
      for (const portal of ['rdmp', 'rdmp.v2', 'portal+1']) {
        let nextCalled = false;
        let status: number | undefined;
        const req = {
          path: `/default/${portal}/api/graphql`,
          session: { branding: brand.name },
          user: { username: 'researcher', roles: [researcher] },
        } as unknown as Sails.Req;
        const res = {
          set: () => res,
          status: (code: number) => {
            status = code;
            return res;
          },
          json: () => res,
        };
        checkRecordGraphqlAuth(req, res as unknown as Sails.Res, () => {
          nextCalled = true;
        });
        assert.equal(nextCalled, false);
        assert.equal(status, 403);
      }
    });

    it('resolves contract-first API routes consistently when portal contains dots or special chars', () => {
      resetResolvedApiRouteCache();
      const route = resolveApiRouteForRequest({
        method: 'GET',
        path: '/default/rdmp.v2/api/harvest-runs',
      } as unknown as Sails.Req);
      assert.ok(route, 'Expected contract API route to resolve for portal containing dot');
      assert.equal(route.path, '/:branding/:portal/api/harvest-runs');
    });
  });

  describe('branding isolation, unknown branding, and custom rules', () => {
    it('keeps rules scoped to the stored brand ID', () => {
      const unseededBrand = Object.assign(new BrandingModel(), { id: 'brand-3', name: 'unseeded' });
      assert.equal(service.getRulesFromPath('/unseeded/rdmp/ADMIN/users/get', unseededBrand), null);
    });

    it('denies a user from branding A accessing protected resources in branding B', () => {
      const result = invokeCheckAuth({
        path: '/other/rdmp.v2/admin/users/get',
        branding: otherBrand.name,
        paramBranding: otherBrand.name,
        authenticated: true,
        roles: [admin], // brand-1 admin, NOT brand-2 admin
      });
      assert.equal(result.nextCalled, false);
      assert.equal(result.status, 403);

      const allowed = invokeCheckAuth({
        path: '/other/rdmp.v2/admin/users/get',
        branding: otherBrand.name,
        paramBranding: otherBrand.name,
        authenticated: true,
        roles: [otherAdmin],
      });
      assert.equal(allowed.nextCalled, true);
    });

    it('prefers route :branding over stale session branding in checkAuth', () => {
      const result = invokeCheckAuth({
        path: '/other/rdmp/admin/users/get',
        branding: brand.name, // stale session branding from brand-1
        paramBranding: otherBrand.name,
        authenticated: true,
        roles: [admin],
      });
      assert.equal(result.nextCalled, false);
      assert.equal(result.status, 403);
    });

    it('rejects unknown branding in checkBrandingValid and checkAuth', () => {
      let notFoundCalled = false;
      let nextCalled = false;
      const req = {
        url: '/unknown/rdmp.v2/admin/users/get',
        isSocket: false,
        options: {},
      } as unknown as Sails.Req;
      const res = {
        notFound: () => {
          notFoundCalled = true;
        },
      } as unknown as Sails.Res;
      checkBrandingValid(req, res, () => {
        nextCalled = true;
      });
      assert.equal(notFoundCalled, true);
      assert.equal(nextCalled, false);

      const authRes = invokeCheckAuth({
        path: '/unknown/rdmp.v2/admin/users/get',
        branding: 'unknown',
        paramBranding: 'unknown',
        authenticated: true,
        roles: [admin],
      });
      assert.equal(authRes.nextCalled, false);
      assert.equal(authRes.status, 404);
    });

    it('enforces custom stored rules with hardcoded portals uniformly across all portals in the branding', () => {
      for (const portal of ['rdmp', 'other-portal', 'rdmp.v2']) {
        const path = `/default/${portal}/hook/custom-protected/item`;
        assert.equal(invokeCheckAuth({ path, authenticated: false }).nextCalled, false);
        assert.equal(invokeCheckAuth({ path, authenticated: true, roles: [researcher] }).nextCalled, false);
        assert.equal(invokeCheckAuth({ path, authenticated: true, roles: [librarian] }).nextCalled, true);
      }
    });

    it('preserves custom non-branded stored rules', () => {
      assert.equal(invokeCheckAuth({ path: '/custom-global/item.v1', authenticated: false }).nextCalled, false);
      assert.equal(
        invokeCheckAuth({ path: '/custom-global/item.v1', authenticated: true, roles: [admin] }).nextCalled,
        true
      );
    });

    it('passes brandingAndPortal -> checkBrandingValid -> checkAuth consistently with special-char portals', () => {
      const req = {
        url: '/default/rdmp.v2/admin/users/get',
        path: '/default/rdmp.v2/admin/users/get',
        params: { branding: 'default', portal: 'rdmp.v2' },
        param: (key: string) => (key === 'branding' ? 'default' : key === 'portal' ? 'rdmp.v2' : undefined),
        headers: { 'content-type': 'application/json' },
        session: {},
        options: {},
        isSocket: false,
        isAuthenticated: () => false,
      } as unknown as Sails.Req;
      let status: number | undefined;
      let controllerReached = false;
      const res = {
        status: (code: number) => {
          status = code;
          return res;
        },
        json: () => res,
        send: () => res,
        notFound: () => {
          status = 404;
          return res;
        },
      } as unknown as Sails.Res;

      brandingAndPortal(req, res, () => {
        checkBrandingValid(req, res, () => {
          checkAuth(req, res, () => {
            controllerReached = true;
          });
        });
      });

      assert.equal(controllerReached, false);
      assert.equal(status, 403);
    });
  });

  describe('invalid resource identity handling (fail closed)', () => {
    const invalidPaths: unknown[] = ['', '   ', 'default/rdmp/admin/users/get', '/default/rdmp/admin\0/users', undefined, null];

    for (const invalidPath of invalidPaths) {
      it(`rejects invalid request path ${JSON.stringify(invalidPath)} safely with 403`, () => {
        assert.equal(normalizePathRuleRequestPath(invalidPath), null);
        const result = invokeCheckAuth({
          path: invalidPath,
          authenticated: true,
          roles: [admin],
        });
        assert.equal(result.nextCalled, false);
        assert.equal(result.status, 403);
      });
    }

    it('canonicalizes hardcoded-portal rules without altering non-branded rules', () => {
      assert.equal(
        canonicalizeStoredPathRule('/default/rdmp/custom/path/', 'default'),
        '/default/:portal/custom/path'
      );
      assert.equal(
        canonicalizeStoredPathRule('/:branding/rdmp/custom/path', 'default'),
        '/:branding/:portal/custom/path'
      );
      assert.equal(canonicalizeStoredPathRule('/admin/*', 'default'), '/admin/*');
    });
  });

  for (const [roleName, role, expected] of [
    ['Librarians', librarian, true],
    ['Researcher', researcher, true],
    ['Guest', guest, false],
  ] as const) {
    it(`uses the configured ${roleName} permission for metadata PUT before record-specific checks`, () => {
      const result = invokeCheckAuth({
        path: '/default/rdmp/recordmeta/record-1',
        authenticated: true,
        roles: [role],
      });
      assert.equal(result.nextCalled, expected);
      assert.equal(result.status, expected ? undefined : 403);
    });
  }

  it('matches configured trailing slashes and preserves public access', () => {
    for (const path of ['/default/rdmp/home', '/default/rdmp/HOME/', '/default/rdmp.v2/HOME///']) {
      const matches = service.getRulesFromPath(path, brand);
      assert.ok(matches);
      assert.equal(service.canRead(matches, [guest], brand.name), true);
    }
  });
});
