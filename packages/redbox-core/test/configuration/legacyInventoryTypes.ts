// Sanitized retained examples in historical ledger order. See legacyInventory.test.ts for fixture 109.
import type { PortalConfiguration } from '../../src/configuration/portal';
type PartialData<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer U)[]
    ? PartialData<U>[]
    : T extends object
      ? { [K in keyof T]?: PartialData<T[K]> }
      : T;
export const baselineConfigurationFixtures = [
  { redboxSession: { cookie: { secure: false } } },
  {
    brandingConfigurationDefaults: {
      auth: {
        active: ['aaf', 'local'],
        aaf: {
          loginUrl: 'https://rapid.test.aaf.edu.au/jwt/authnrequest/research/HRPmRAGB6vO44YkivF4yZA',
          opts: {
            secretOrKey: 'synthetic-configuration-example-for-offline-tests',
            jsonWebTokenOptions: {
              issuer: 'https://rapid.test.aaf.edu.au',
              audience: 'http://dlcfportal:1500/default/rdmp/',
              ignoreNotBefore: true,
            },
          },
        },
      },
    },
  },
  { redbox: { apiKey: 'synthetic-configuration-example-for-offline-tests' } },
  { redboxSession: { cookie: { secure: false } } },
  { record: { baseUrl: { redbox: 'http://redbox:9000/redbox', mint: 'https://demo.redboxresearchdata.com.au/mint' } } },
  { figshareDev: { enabled: false, mode: 'live' } },
  {
    brandingConfigurationDefaults: {
      auth: {
        active: ['aaf', 'local'],
        aaf: {
          loginUrl: 'https://rapid.test.aaf.edu.au/jwt/authnrequest/research/OTG8tPdB2H_aT0yZ4s63zQ',
          opts: {
            secretOrKey: 'synthetic-configuration-example-for-offline-tests',
            jsonWebTokenOptions: {
              issuer: 'https://rapid.test.aaf.edu.au',
              audience: 'http://localhost:1500/default/rdmp/',
              ignoreNotBefore: true,
            },
          },
        },
      },
    },
  },
  { redbox: { apiKey: 'synthetic-configuration-example-for-offline-tests' } },
  {
    mint: {
      apiKey: 'synthetic-configuration-example-for-offline-tests',
      api: { search: { method: 'get', url: '/api/v1/search' } },
    },
  },
  { csp: { extras: [] } },
  { redboxSession: { cookie: { secure: false } } },
  { record: { baseUrl: { redbox: 'http://redbox:9000/redbox', mint: 'https://demo.redboxresearchdata.com.au/mint' } } },
  { redbox: { apiKey: 'synthetic-configuration-example-for-offline-tests' } },
  {
    mint: {
      apiKey: 'synthetic-configuration-example-for-offline-tests',
      api: { search: { method: 'get', url: '/api/v1/search' } },
    },
  },
  { figshareDev: { enabled: false, mode: 'live' } },
  {
    brandingConfigurationDefaults: {
      auth: {
        active: ['aaf', 'local'],
        aaf: {
          loginUrl: 'https://rapid.test.aaf.edu.au/jwt/authnrequest/research/OTG8tPdB2H_aT0yZ4s63zQ',
          opts: {
            secretOrKey: 'synthetic-configuration-example-for-offline-tests',
            jsonWebTokenOptions: {
              issuer: 'https://rapid.test.aaf.edu.au',
              audience: 'http://localhost:1500/default/rdmp/',
              ignoreNotBefore: true,
            },
          },
        },
      },
    },
  },
  { datastores: { mongodb: { url: 'mongodb://mongodb:27017/redbox-portal' } } },
  { csp: { extras: [] } },
  { redboxSession: { cookie: { secure: false } } },
  {
    record: {
      baseUrl: { redbox: 'http://redbox:9000/redbox', mint: 'https://demo.redboxresearchdata.com.au/mint' },
      attachments: { stageDir: '/opt/redbox-portal/attachments' },
    },
  },
  { redbox: { apiKey: 'synthetic-configuration-example-for-offline-tests' } },
  {
    mint: {
      apiKey: 'synthetic-configuration-example-for-offline-tests',
      api: { search: { method: 'get', url: '/api/v1/search' } },
    },
  },
  { figshareDev: { enabled: false, mode: 'live' } },
  {
    brandingConfigurationDefaults: {
      auth: {
        active: ['aaf', 'local', 'oidc'],
        aaf: {
          loginUrl: 'https://rapid.test.aaf.edu.au/jwt/authnrequest/research/OTG8tPdB2H_aT0yZ4s63zQ',
          opts: {
            secretOrKey: 'synthetic-configuration-example-for-offline-tests',
            jsonWebTokenOptions: {
              issuer: 'https://rapid.test.aaf.edu.au',
              audience: 'http://redboxportal:1500/default/rdmp/',
              ignoreNotBefore: true,
            },
          },
        },
        oidc: {
          discoverAttemptsMax: 5,
          discoverFailureSleep: 5000,
          defaultRole: 'Researcher',
          postLoginRedir: 'researcher/home',
          claimMappings: {
            username: 'sub',
            name: 'name',
            email: 'email',
            givenname: 'given_name',
            surname: 'family_name',
            cn: 'name',
            displayName: 'name',
          },
          claimMappingOptions: { usernameToLowercase: true },
          userInfoSource: 'tokenset_claims',
          opts: {
            issuer: 'http://keycloak:8080/realms/redbox/',
            client: {
              client_id: 'synthetic-configuration-example-for-offline-tests',
              client_secret: 'synthetic-configuration-example-for-offline-tests',
              redirect_uris: ['http://redboxportal:1500/user/login_oidc'],
              post_logout_redirect_uris: ['http://redboxportal:1500/default/rdmp/user/logout'],
            },
            params: {
              scope: 'openid email profile',
              claims: {
                userinfo: {
                  given_name: { essential: true },
                  family_name: { essential: true },
                  email: { essential: true },
                },
                id_token: {
                  given_name: { essential: true },
                  family_name: { essential: true },
                  email: { essential: true },
                },
              },
            },
          },
          templatePath: 'openidconnect.ejs',
        },
      },
    },
  },
  { datastores: { mongodb: { url: 'mongodb://mongodb:27017/redbox-portal' } } },
  { companion: { route: '/companion', server: {}, providerOptions: { dropbox: {}, drive: {}, onedrive: {} } } },
  {
    brandingConfigurationDefaults: {
      auth: {
        active: ['aaf', 'local'],
        aaf: {
          loginUrl: 'https://rapid.test.aaf.edu.au/jwt/authnrequest/research/OTG8tPdB2H_aT0yZ4s63zQ',
          opts: {
            secretOrKey: 'synthetic-configuration-example-for-offline-tests',
            jsonWebTokenOptions: {
              issuer: 'https://rapid.test.aaf.edu.au',
              audience: 'http://localhost:1500/default/rdmp/',
              ignoreNotBefore: true,
            },
          },
        },
      },
    },
  },
  { redbox: { apiKey: 'synthetic-configuration-example-for-offline-tests' } },
  { datastores: { mongodb: { url: 'mongodb://mongodb:27017/redbox-portal' } } },
  { action: {} },
  {
    agendaQueue: {
      options: {},
      jobs: {
        'SolrSearchService-CreateOrUpdateIndex': {
          fnName: 'solrsearchservice.solrAddOrUpdate',
          options: { lockLifetime: 3000, lockLimit: 1, concurrency: 1 },
        },
        'SolrSearchService-DeleteFromIndex': {
          fnName: 'solrsearchservice.solrDelete',
          options: { lockLifetime: 3000, lockLimit: 1, concurrency: 1 },
        },
        'RecordsService-StoreRecordAudit': {
          fnName: 'recordsservice.storeRecordAudit',
          options: { lockLifetime: 30000, lockLimit: 1, concurrency: 1 },
        },
        'RecordsService-ReconcilePostCommitSave': {
          fnName: 'recordsservice.reconcilePostCommitSave',
          options: { lockLifetime: 30000, lockLimit: 1, concurrency: 1 },
        },
        'IntegrationAuditService-StoreIntegrationAudit': {
          fnName: 'integrationauditservice.storeIntegrationAudit',
          options: { lockLifetime: 30000, lockLimit: 1, concurrency: 1 },
        },
        'IntegrationNotificationService-Dispatch': {
          fnName: 'integrationnotificationservice.dispatch',
          options: { lockLifetime: 30000, lockLimit: 1, concurrency: 1 },
        },
        'SecurityEventService-StoreSecurityEvent': {
          fnName: 'securityeventservice.storeSecurityEvent',
          options: { lockLifetime: 30000, lockLimit: 1, concurrency: 1 },
        },
        'SiemForwardingService-ForwardSecurityEvents': {
          fnName: 'siemforwardingservice.forwardSecurityEvents',
          options: { lockLifetime: 120000, lockLimit: 1, concurrency: 1 },
        },
        'SiemForwardingService-RetryFailedDeliveries': {
          fnName: 'siemforwardingservice.retryFailedDeliveries',
          options: { lockLifetime: 120000, lockLimit: 1, concurrency: 1 },
          schedule: { method: 'every', intervalOrSchedule: '1 minute' },
        },
        RaidMintRetryJob: { fnName: 'raidservice.mintRetryJob' },
        MoveCompletedJobsToHistory: {
          fnName: 'agendaqueueservice.moveCompletedJobsToHistory',
          schedule: { method: 'every', intervalOrSchedule: '5 minutes' },
        },
        'Figshare-SyncRecord': {
          fnName: 'figshareservice.syncRecordJob',
          options: { concurrency: 4, lockLimit: 4, lockLifetime: 120000 },
        },
        'Figshare-Dispatch': {
          fnName: 'figshareservice.dispatchSyncJob',
          backend: 'mongodb',
          schedule: { method: 'every', intervalOrSchedule: '30 seconds' },
          options: { concurrency: 1, lockLimit: 1, lockLifetime: 120000 },
        },
        'Figshare-PublishAfterUpload-Service': {
          fnName: 'figshareservice.publishAfterUploadFilesJob',
          options: { lockLifetime: 120000, lockLimit: 1, concurrency: 1 },
        },
        'Figshare-UploadedFilesCleanup-Service': {
          fnName: 'figshareservice.deleteFilesFromRedbox',
          options: { lockLifetime: 120000, lockLimit: 1, concurrency: 1 },
        },
        'BrandingTypefaceService-ReconcileAssets': {
          fnName: 'brandingtypefaceservice.reconcileAssets',
          backend: 'mongodb',
          options: { lockLifetime: 600000, lockLimit: 1, concurrency: 1 },
          schedule: { method: 'every', intervalOrSchedule: '1 day', opts: { skipImmediate: true } },
        },
      },
    },
  },
  { api: { max_requests: 20 } },
  { appConfigSecrets: { provider: 'database', namePrefix: 'redbox/appconfig' } },
  { appmode: { bootstrapAlways: true, hidePlaceholderPages: true } },
  {
    auth: {
      roles: [{ name: 'Admin' }, { name: 'Librarians' }, { name: 'Researcher' }, { name: 'Guest' }],
      rules: [
        { path: '/:branding/:portal/workspaces(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/workspaces(/*)', role: 'Librarians', can_update: true },
        { path: '/:branding/:portal/workspaces(/*)', role: 'Researcher', can_update: true },
        { path: '/:branding/:portal/record/delete(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/record/destroy(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/listDeletedRecords(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/admin', role: 'Librarians', can_update: true },
        { path: '/:branding/:portal/admin/translation', role: 'Librarians', can_update: true },
        { path: '/:branding/:portal/admin/api-docs', role: 'Admin', can_read: true },
        { path: '/:branding/:portal/admin/api-docs(/*)', role: 'Admin', can_read: true },
        { path: '/:branding/:portal/admin/siem', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/admin/harvest-runs', role: 'Admin', can_read: true },
        { path: '/:branding/:portal/app/i18n(/*)', role: 'Librarians', can_update: true },
        { path: '/:branding/:portal/admin/reports', role: 'Librarians', can_update: true },
        { path: '/:branding/:portal/admin/report-config(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/admin/getReport', role: 'Librarians', can_update: true },
        { path: '/:branding/:portal/admin/getReportResults', role: 'Librarians', can_update: true },
        { path: '/:branding/:portal/admin/downloadReportCSV', role: 'Librarians', can_update: true },
        { path: '/:branding/:portal/admin/report(/*)', role: 'Librarians', can_update: true },
        { path: '/:branding/:portal/admin/vocabulary(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/admin/integrations/figshare(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/admin/dashboard-config(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/admin/named-query(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/admin/export', role: 'Librarians', can_update: true },
        { path: '/:branding/:portal/admin(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/record(/*)', role: 'Researcher', can_update: true },
        { path: '/:branding/:portal/record(/*)', role: 'Librarians', can_update: true },
        { path: '/:branding/:portal/recordmeta(/*)', role: 'Researcher', can_update: true },
        { path: '/:branding/:portal/vocab(/*)', role: 'Researcher', can_read: true },
        { path: '/:branding/:portal/vocab(/*)', role: 'Librarians', can_read: true },
        { path: '/:branding/:portal/vocab(/*)', role: 'Admin', can_read: true },
        { path: '/:branding/:portal/query/vocab(/*)', role: 'Researcher', can_read: true },
        { path: '/:branding/:portal/query/vocab(/*)', role: 'Librarians', can_read: true },
        { path: '/:branding/:portal/query/vocab(/*)', role: 'Admin', can_read: true },
        { path: '/:branding/:portal/service/vocab(/*)', role: 'Researcher', can_read: true },
        { path: '/:branding/:portal/service/vocab(/*)', role: 'Librarians', can_read: true },
        { path: '/:branding/:portal/service/vocab(/*)', role: 'Admin', can_read: true },
        { path: '/:branding/:portal/external(/*)', role: 'Researcher', can_update: true },
        { path: '/:branding/:portal/collection(/*)', role: 'Researcher', can_read: true },
        { path: '/:branding/:portal/mint(/*)', role: 'Researcher', can_read: true },
        { path: '/:branding/:portal/user/find(/*)', role: 'Researcher', can_read: true },
        { path: '/:branding/:portal/user/profile', role: 'Researcher', can_read: true },
        { path: '/:branding/:portal/dashboard(/*)', role: 'Researcher', can_update: true },
        { path: '/:branding/:portal/dashboard-view(/*)', role: 'Researcher', can_read: true },
        { path: '/:branding/:portal/researcher/home', role: 'Researcher', can_update: true },
        { path: '/:branding/:portal/researcher/home', role: 'Librarians', can_update: true },
        { path: '/:branding/:portal/export(/*)', role: 'Librarians', can_update: true },
        { path: '/:branding/:portal/export(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/appconfig(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/asynch(/*)', role: 'Researcher', can_update: true },
        { path: '/:branding/:portal/asynch(/*)', role: 'Librarians', can_update: true },
        { path: '/:branding/:portal/api/users/link/candidates', role: 'Admin', can_read: true },
        { path: '/:branding/:portal/api/users/:id/links', role: 'Admin', can_read: true },
        { path: '/:branding/:portal/api/users/:id/audit', role: 'Admin', can_read: true },
        { path: '/:branding/:portal/api/integration-audit(/*)', role: 'Admin', can_read: true },
        { path: '/:branding/:portal/api/report-config(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/api/harvest-runs', role: 'Admin', can_read: true },
        { path: '/:branding/:portal/api/harvest-runs(/*)', role: 'Admin', can_read: true },
        { path: '/:branding/:portal/api/users/link', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/api/users/:id/disable', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/api/users/:id/enable', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/api/figshare-vocabularies(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/api/figshare-crosswalks(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/api/dashboard-config(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/api/named-query(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/api/siem(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/api(/*)', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/home', role: 'Guest', can_read: true },
        { path: '/:branding/:portal/app/branding(/*)', role: 'Admin', can_update: true },
        {
          path: '/:branding/:portal/dynamicAsset/adminReportTemplates/:reportName',
          role: 'Librarians',
          can_read: true,
        },
        { path: '/:branding/:portal/dynamicAsset/adminReportTemplates/:reportName', role: 'Admin', can_read: true },
        { path: '/:branding/:portal/listRecords', role: 'Researcher', can_read: true },
        { path: '/:branding/:portal/listRecords', role: 'Librarians', can_read: true },
        { path: '/:branding/:portal/listRecords', role: 'Admin', can_read: true },
        { path: '/:branding/:portal/user/genKey', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/user/revokeKey', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/user/update', role: 'Admin', can_update: true },
        { path: '/:branding/:portal/action/:action', role: 'Researcher', can_update: true },
        { path: '/:branding/:portal/action/:action', role: 'Librarians', can_update: true },
        { path: '/:branding/:portal/action/:action', role: 'Admin', can_update: true },
      ],
      defaultBrand: 'default',
      defaultPortal: 'rdmp',
      loginPath: 'user/login',
      hiddenRoles: [],
      hiddenUsers: [],
      postLogoutRedir: '/default/rdmp/home',
    },
  },
  {
    branding: {
      logoMaxBytes: 524288,
      logoCacheTtlMs: 86400000,
      typefaceFaceMaxBytes: 2097152,
      typefaceFamilyMaxBytes: 8388608,
      historyMaxVersions: 3,
      typefaceOrphanGraceMs: 86400000,
    },
  },
  {
    brandingConfigurationDefaults: {
      auth: {
        defaultRole: 'Guest',
        active: [],
        local: {
          usernameField: 'username',
          passwordField: 'password',
          default: {
            adminUser: 'admin',
            adminPw: 'synthetic-configuration-example-for-offline-tests',
            email: 'admin@redboxresearchdata.com.au',
          },
          templatePath: 'local.ejs',
          postLoginRedir: 'researcher/home',
          hooks: { onCreate: { pre: [], post: [] }, onUpdate: { pre: [], post: [] } },
        },
        aaf: {
          defaultRole: 'Researcher',
          attributesField: 'https://aaf.edu.au/attributes',
          usernameField: 'sub',
          postLoginRedir: 'researcher/home',
          opts: {
            jsonWebTokenOptions: { issuer: 'https://rapid.aaf.edu.au', ignoreNotBefore: true, clockTolerance: 120 },
            passReqToCallback: true,
          },
          templatePath: 'aaf.ejs',
        },
        oidc: {
          debugMode: false,
          discoverAttemptsMax: 5,
          discoverFailureSleep: 5000,
          defaultRole: 'Researcher',
          postLoginRedir: 'researcher/home',
          claimMappings: {
            username: 'sub',
            name: 'name',
            email: 'email',
            givenname: 'given_name',
            surname: 'family_name',
            cn: 'name',
            displayName: 'name',
          },
          opts: {
            issuer: '',
            client: { client_id: '', client_secret: '', redirect_uris: [''], post_logout_redirect_uris: [''] },
            params: { scope: 'openid email profile' },
          },
          templatePath: 'openidconnect.ejs',
        },
      },
      menu: {
        items: [
          { id: 'home-auth', labelKey: 'menu-home', href: '/researcher/home', requiresAuth: true },
          {
            id: 'admin',
            labelKey: 'menu-admin',
            href: '/admin',
            requiresAuth: true,
            requiredRoles: ['Admin', 'Librarians'],
          },
          { id: 'home-anon', labelKey: 'menu-home', href: '/home', requiresAuth: false, hideWhenAuth: true },
        ],
        showSearch: true,
      },
      homePanels: { panels: [] },
      adminSidebar: {
        header: { titleKey: 'menu-admin', iconClass: 'fa fa-cog' },
        sections: [
          {
            id: 'analyze',
            titleKey: 'menu-analyze',
            defaultExpanded: true,
            items: [
              { id: 'reports', labelKey: 'reports-heading', href: '/admin/reports' },
              { id: 'harvest-runs', labelKey: 'menu-harvest-runs', href: '/admin/harvest-runs' },
              { id: 'export', labelKey: 'menu-export', href: '/admin/export' },
              { id: 'deleted', labelKey: 'deleted-records-heading', href: '/admin/deletedRecords' },
            ],
          },
          {
            id: 'system',
            titleKey: 'menu-syssettings',
            defaultExpanded: true,
            requiredRoles: ['Admin'],
            items: [
              { id: 'roles', labelKey: 'menu-rolemgmt', href: '/admin/roles' },
              { id: 'users', labelKey: 'menu-usermgmt', href: '/admin/users' },
              { id: 'system-msg', labelKey: 'menu-systemmessages', href: '/admin/appconfig/edit/systemMessage' },
              { id: 'web-analytics', labelKey: 'menu-webanalytics', href: '/admin/appconfig/edit/webAnalytics' },
              {
                id: 'domains',
                labelKey: 'menu-authorizeddomainsemails',
                href: '/admin/appconfig/edit/authorizedDomainsEmails',
              },
              { id: 'dashboard-config', labelKey: 'menu-dashboard-config', href: '/admin/dashboard-config' },
              { id: 'named-query', labelKey: 'menu-named-query', href: '/admin/named-query' },
            ],
          },
          {
            id: 'navigation',
            titleKey: 'menu-navigation',
            defaultExpanded: true,
            requiredRoles: ['Admin'],
            items: [
              { id: 'menu', labelKey: 'menu-menuconfiguration', href: '/admin/appconfig/edit/menu' },
              { id: 'homepanels', labelKey: 'menu-homepanelsconfiguration', href: '/admin/appconfig/edit/homePanels' },
              {
                id: 'adminsidebar',
                labelKey: 'menu-adminsidebarconfiguration',
                href: '/admin/appconfig/edit/adminSidebar',
              },
              { id: 'siem', labelKey: 'menu-siemconfiguration', href: '/admin/siem' },
              {
                id: 'figsharepublishing',
                labelKey: 'menu-figsharepublishingconfiguration',
                href: '/admin/appconfig/edit/figsharePublishing',
              },
              {
                id: 'onipublishing',
                labelKey: 'menu-onipublishingconfiguration',
                href: '/admin/appconfig/edit/oniPublishing',
              },
            ],
          },
          {
            id: 'lookup',
            titleKey: 'system-lookup-records',
            defaultExpanded: true,
            requiredRoles: ['Admin'],
            items: [
              { id: 'party', labelKey: 'system-lookup-record-item1', href: '/dashboard/party' },
              { id: 'vocabulary', labelKey: 'menu-vocabulary-management', href: '/admin/vocabulary/manager' },
            ],
          },
          {
            id: 'integrations',
            titleKey: 'menu-integrations',
            defaultExpanded: true,
            requiredRoles: ['Admin'],
            items: [
              {
                id: 'figshare-vocabularies',
                labelKey: 'menu-figshare-vocabularies',
                href: '/admin/integrations/figshare/vocabularies',
              },
            ],
          },
        ],
        footerLinks: [
          { id: 'branding', labelKey: 'admin-configure-branding', href: '/admin/branding' },
          { id: 'translation', labelKey: 'admin-configure-translation', href: '/admin/translation' },
        ],
      },
      doiPublishing: {
        enabled: true,
        defaultProfile: '',
        connection: {
          baseUrl: 'https://api.test.datacite.org',
          username: '',
          password: '',
          timeoutMs: 30000,
          retry: {
            maxAttempts: 3,
            baseDelayMs: 500,
            maxDelayMs: 4000,
            retryOnStatusCodes: [408, 429, 500, 502, 503, 504],
            retryOnMethods: ['get', 'put', 'patch', 'delete'],
          },
        },
        operations: { createEvent: 'publish', updateEvent: 'publish', allowDeleteDraft: true, allowStateChange: true },
        profiles: {},
      },
      raidPublishing: {
        enabled: true,
        connection: {
          baseUrl: 'https://api.stage.raid.org.au',
          token: '',
          timeoutMs: 30000,
          oauth: { url: '', clientId: '', username: '', password: '', timeoutMs: 10000, expirySkewMs: 30000 },
          retry: {
            maxAttempts: 3,
            baseDelayMs: 500,
            maxDelayMs: 10000,
            jitter: true,
            retryOnStatusCodes: [408, 425, 429, 500, 502, 503, 504],
          },
        },
        durableRetry: { jobName: 'RaidMintRetryJob', schedule: 'in 5 minutes', maxAttempts: 5 },
        saveBodyInMeta: true,
        raidFieldName: 'raidUrl',
        orcidBaseUrl: 'https://orcid.org/',
        types: {
          title: {
            Primary: {
              id: 'https://vocabulary.raid.org/title.type.schema/5',
              schemaUri: 'https://vocabulary.raid.org/title.type.schema/376',
            },
            Alternative: {
              id: 'https://vocabulary.raid.org/title.type.schema/4',
              schemaUri: 'https://vocabulary.raid.org/title.type.schema/376',
            },
          },
          description: {
            Primary: {
              id: 'https://vocabulary.raid.org/description.type.schema/318',
              schemaUri: 'https://vocabulary.raid.org/description.type.schema/320',
            },
            Alternative: {
              id: 'https://vocabulary.raid.org/description.type.schema/319',
              schemaUri: 'https://vocabulary.raid.org/description.type.schema/320',
            },
          },
          language: { eng: { id: 'eng', schemaUri: 'https://www.iso.org/standard/74575.html' } },
          access: {
            open: {
              id: 'https://vocabularies.coar-repositories.org/access_rights/c_abf2/',
              schemaUri: 'https://vocabularies.coar-repositories.org/access_rights/',
            },
            closed: {
              id: 'https://vocabularies.coar-repositories.org/access_rights/c_16ec/',
              schemaUri: 'https://vocabularies.coar-repositories.org/access_rights/',
            },
            embargoed: {
              id: 'https://vocabularies.coar-repositories.org/access_rights/c_f1cf/',
              schemaUri: 'https://vocabularies.coar-repositories.org/access_rights/',
            },
          },
          contributor: {
            position: {
              PrincipalInvestigator: {
                schemaUri: 'https://vocabulary.raid.org/contributor.position.schema/305',
                id: 'https://vocabulary.raid.org/contributor.position.schema/307',
              },
              CoInvestigator: {
                schemaUri: 'https://vocabulary.raid.org/contributor.position.schema/305',
                id: 'https://vocabulary.raid.org/contributor.position.schema/308',
              },
              PartnerInvestigator: {
                schemaUri: 'https://vocabulary.raid.org/contributor.position.schema/305',
                id: 'https://vocabulary.raid.org/contributor.position.schema/309',
              },
              Consultant: {
                schemaUri: 'https://vocabulary.raid.org/contributor.position.schema/305',
                id: 'https://vocabulary.raid.org/contributor.position.schema/310',
              },
              OtherParticipant: {
                schemaUri: 'https://vocabulary.raid.org/contributor.position.schema/305',
                id: 'https://vocabulary.raid.org/contributor.position.schema/311',
              },
              OtherParticipantDataManager: {
                schemaUri: 'https://vocabulary.raid.org/contributor.position.schema/305',
                id: 'https://vocabulary.raid.org/contributor.position.schema/311',
              },
            },
            flags: { leader: ['PrincipalInvestigator'], contact: ['OtherParticipantDataManager'] },
            hiearchy: {
              position: [
                'PrincipalInvestigator',
                'CoInvestigator',
                'PartnerInvestigator',
                'Consultant',
                'OtherParticipant',
              ],
            },
            roles: {
              schemaUri: 'https://credit.niso.org/',
              types: {
                Conceptualization: 'conceptualization',
                DataCuration: 'data-curation',
                FormalAnalysis: 'formal-analysis',
                FundingAcquisition: 'funding-acquisition',
                Investigation: 'investigation',
                Methodology: 'methodology',
                ProjectAdministration: 'project-administration',
                Resources: 'resources',
                Software: 'software',
                Supervision: 'supervision',
                Validation: 'validation',
                Visualization: 'visualization',
                WritingOriginalDraft: 'writing-original-draft',
                WritingReviewEditing: 'writing-review-editing',
              },
            },
          },
          organisation: {
            role: {
              Lead: {
                schemaUri: 'https://vocabulary.raid.org/organisation.role.schema/359',
                id: 'https://vocabulary.raid.org/organisation.role.schema/182',
              },
            },
          },
          subject: {
            for: {
              id: 'https://linked.data.gov.au/def/anzsrc-for/2020/',
              schemaUri: 'https://vocabs.ardc.edu.au/viewById/316',
            },
            seo: {
              id: 'https://vocabs.ardc.edu.au/repository/api/lda/anzsrc-2020-seo/resource?https://linked.data.gov.au/def/anzsrc-seo/2020/',
              schemaUri: 'https://vocabs.ardc.edu.au/viewById/316',
            },
          },
        },
        mapping: {
          dmp: {
            title_text: { dest: 'title[0].text', engine: 'jsonata', expression: 'record.metadata.title' },
            title_type: { dest: 'title[0].type', engine: 'jsonata', expression: 'types.title.Primary' },
            title_lang: { dest: 'title[0].language', engine: 'jsonata', expression: 'types.language.eng' },
            title_startDate: {
              dest: 'title[0].startDate',
              engine: 'jsonata',
              expression: 'record.metadata."dc:coverage_vivo:DateTimeInterval_vivo:start"',
            },
            title_endDate: {
              dest: 'title[0].endDate',
              engine: 'jsonata',
              expression: 'record.metadata."dc:coverage_vivo:DateTimeInterval_vivo:end"',
            },
            date_start: {
              dest: 'date.startDate',
              engine: 'jsonata',
              expression: 'record.metadata."dc:coverage_vivo:DateTimeInterval_vivo:start"',
            },
            date_end: {
              dest: 'date.endDate',
              engine: 'jsonata',
              expression: 'record.metadata."dc:coverage_vivo:DateTimeInterval_vivo:end"',
            },
            description_main: {
              dest: 'description[0].text',
              engine: 'jsonata',
              expression: 'record.metadata.description',
            },
            description_type: {
              dest: 'description[0].type',
              engine: 'jsonata',
              expression: 'types.description.Primary',
            },
            description_lang: { dest: 'description[0].language', engine: 'jsonata', expression: 'types.language.eng' },
            access_type: { dest: 'access.type', engine: 'jsonata', expression: 'types.access.open' },
            access_statement_text: {
              dest: 'access.accessStatement.text',
              engine: 'jsonata',
              expression: 'record.metadata."dc:accessRights"',
            },
            access_statement_lang: {
              dest: 'access.accessStatement.language',
              engine: 'jsonata',
              expression: 'types.language.eng',
            },
            contributors: {
              dest: 'contributor',
              engine: 'jsonata',
              expression: '$contributors()',
              contributorMap: {
                contributor_ci: {
                  fieldMap: { id: 'orcid' },
                  position: 'PrincipalInvestigator',
                  role: 'ProjectAdministration',
                  requireOrcid: true,
                },
                contributor_data_manager: {
                  fieldMap: { id: 'orcid' },
                  position: 'OtherParticipantDataManager',
                  role: 'ProjectAdministration',
                },
                contributors: { fieldMap: { id: 'orcid' }, position: 'CoInvestigator', role: 'Investigation' },
                contributor_supervisor: {
                  fieldMap: { id: 'orcid' },
                  position: 'PartnerInvestigator',
                  role: 'Supervision',
                },
              },
            },
            organisations_id: {
              dest: 'organisation[0].id',
              engine: 'jsonata',
              expression: '"https://ror.org/03sd43014"',
            },
            organisations_identifierSchemaUri: {
              engine: 'jsonata',
              expression: '"https://ror.org/"',
              dest: 'organisation[0].schemaUri',
            },
            organisations_roles: {
              dest: 'organisation[0].role',
              engine: 'jsonata',
              expression:
                '[{"schemaUri": types.organisation.role.Lead.schemaUri, "id": types.organisation.role.Lead.id, "startDate": mappedData.date.startDate, "endDate": mappedData.date.endDate}]',
            },
            subject_for: {
              dest: 'subject',
              engine: 'jsonata',
              expression: '$subjects(record.metadata."dc:subject_anzsrc:for", "for")',
            },
          },
        },
      },
    },
  },
  { companion: { route: '/companion', server: {}, providerOptions: { drive: {}, onedrive: {} } } },
  {
    csp: {
      enabled: true,
      reportOnly: false,
      addNonceTo: ['script-src', 'style-src'],
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'worker-src': ["'self'"],
        'img-src': ["'self'", 'data:', 'https://*.tile.openstreetmap.org'],
        'connect-src': ["'self'"],
        'media-src': ["'self'"],
        'frame-src': ["'self'"],
        'object-src': ["'none'"],
        'manifest-src': ["'self'"],
        'style-src': ["'self'", 'https://fonts.googleapis.com', 'https://fonts.gstatic.com'],
        'style-src-attr': ["'unsafe-hashes'", "'sha256-tZ+MxWbF/shMQXOC/5LWmt82DgjkScmCpZf+WyFumHA='"],
        'font-src': ["'self'", 'https://fonts.googleapis.com', 'https://fonts.gstatic.com'],
        'frame-ancestors': ["'none'"],
        'form-action': ["'self'"],
        'base-uri': ["'self'"],
      },
      extras: ['upgrade-insecure-requests'],
    },
  },
  {
    custom: {
      cacheControl: {
        noCache: ['csrfToken', 'dynamic/apiClientConfig', 'login', 'begin_oidc', 'login_oidc', 'logout'],
      },
      bodyParser: {
        skipPaths: {
          attachmentUpload: '/:branding/:portal/record/:oid/attach',
          attachmentUploadById: '/:branding/:portal/record/:oid/attach/:attachId',
          companionAttachmentUpload: '/:branding/:portal/companion/record/:oid/attach',
          companionAttachmentUploadById: '/:branding/:portal/companion/record/:oid/attach/:attachId',
          openIdConnectLogin: '/user/login_oidc',
        },
      },
    },
  },
  { custom_cache: { cacheExpiry: 31536000 } },
  { dashboardtype: {} },
  { dashboardview: {} },
  {
    datastores: {
      mongodb: { url: 'mongodb://localhost:27017/redbox-portal' },
      redboxStorage: { url: 'mongodb://mongodb:27017/redbox-storage' },
    },
  },
  {
    dompurify: {
      profiles: {
        svg: {
          USE_PROFILES: { svg: true, svgFilters: true },
          ALLOWED_TAGS: [
            'svg',
            'g',
            'path',
            'circle',
            'ellipse',
            'line',
            'rect',
            'polygon',
            'polyline',
            'text',
            'tspan',
            'textPath',
            'defs',
            'clipPath',
            'mask',
            'pattern',
            'image',
            'linearGradient',
            'radialGradient',
            'stop',
            'symbol',
            'marker',
            'title',
            'desc',
            'use',
          ],
          ALLOWED_ATTR: [
            'class',
            'id',
            'style',
            'fill',
            'stroke',
            'stroke-width',
            'stroke-dasharray',
            'stroke-dashoffset',
            'stroke-linecap',
            'stroke-linejoin',
            'stroke-miterlimit',
            'fill-opacity',
            'stroke-opacity',
            'opacity',
            'transform',
            'clip-path',
            'mask',
            'x',
            'y',
            'x1',
            'y1',
            'x2',
            'y2',
            'cx',
            'cy',
            'r',
            'rx',
            'ry',
            'width',
            'height',
            'd',
            'points',
            'viewBox',
            'preserveAspectRatio',
            'font-family',
            'font-size',
            'font-weight',
            'font-style',
            'text-anchor',
            'dominant-baseline',
            'alignment-baseline',
            'dx',
            'dy',
            'rotate',
            'gradientUnits',
            'gradientTransform',
            'spreadMethod',
            'offset',
            'stop-color',
            'stop-opacity',
            'x1',
            'y1',
            'x2',
            'y2',
            'cx',
            'cy',
            'r',
            'fx',
            'fy',
            'patternUnits',
            'patternContentUnits',
            'patternTransform',
            'dur',
            'begin',
            'end',
            'repeatCount',
            'values',
            'keyTimes',
            'keySplines',
            'calcMode',
            'attributeName',
            'attributeType',
            'from',
            'to',
            'by',
            'href',
            'xlink:href',
          ],
          FORBID_TAGS: ['script', 'iframe', 'embed', 'object', 'applet', 'meta', 'link', 'style', 'foreignObject'],
          FORBID_ATTR: [
            'onload',
            'onerror',
            'onclick',
            'onmouseover',
            'onmouseout',
            'onfocus',
            'onblur',
            'onchange',
            'onsubmit',
            'onreset',
            'onselect',
            'onkeydown',
            'onkeypress',
            'onkeyup',
            'onmousedown',
            'onmouseup',
            'onmousemove',
            'onmouseenter',
            'onmouseleave',
            'ondblclick',
            'oncontextmenu',
            'onwheel',
            'ondrag',
            'ondrop',
            'ondragover',
            'ondragstart',
            'ondragend',
            'ondragenter',
            'ondragleave',
            'onscroll',
            'onresize',
            'onunload',
            'onbeforeunload',
            'onhashchange',
            'onpopstate',
            'onstorage',
            'onanimationstart',
            'onanimationend',
            'onanimationiteration',
            'ontransitionend',
            'onplay',
            'onpause',
            'onended',
            'ontimeupdate',
            'onvolumechange',
            'onwaiting',
            'onbegin',
            'onend',
            'onrepeat',
          ],
          ALLOW_DATA_ATTR: false,
          ALLOW_UNKNOWN_PROTOCOLS: false,
          SANITIZE_DOM: true,
          KEEP_CONTENT: false,
          IN_PLACE: false,
        },
        html: {
          ALLOWED_TAGS: [
            'a',
            'p',
            'br',
            'strong',
            'em',
            'u',
            'i',
            'b',
            'span',
            'div',
            'ul',
            'ol',
            'li',
            'h1',
            'h2',
            'h3',
            'h4',
            'h5',
            'h6',
          ],
          ALLOWED_ATTR: ['class', 'id', 'title', 'href', 'target', 'rel'],
          FORBID_TAGS: ['script', 'iframe', 'embed', 'object', 'applet'],
          FORBID_ATTR: [
            'onload',
            'onerror',
            'onclick',
            'onmouseover',
            'onmouseout',
            'onfocus',
            'onblur',
            'onchange',
            'onsubmit',
            'onreset',
            'onselect',
            'onkeydown',
            'onkeypress',
            'onkeyup',
            'onmousedown',
            'onmouseup',
            'onmousemove',
            'onmouseenter',
            'onmouseleave',
            'ondblclick',
            'oncontextmenu',
            'onwheel',
            'ondrag',
            'ondrop',
            'ondragover',
          ],
          ALLOW_DATA_ATTR: false,
          ALLOW_UNKNOWN_PROTOCOLS: false,
          SANITIZE_DOM: true,
          KEEP_CONTENT: true,
          IN_PLACE: false,
        },
        minimal: {
          FORBID_TAGS: ['script', 'iframe', 'embed', 'object', 'applet'],
          FORBID_ATTR: [
            'onload',
            'onerror',
            'onclick',
            'onmouseover',
            'onmouseout',
            'onfocus',
            'onblur',
            'onchange',
            'onsubmit',
            'onreset',
            'onselect',
            'onkeydown',
            'onkeypress',
            'onkeyup',
            'onmousedown',
            'onmouseup',
            'onmousemove',
            'onmouseenter',
            'onmouseleave',
            'ondblclick',
            'oncontextmenu',
            'onwheel',
            'ondrag',
            'ondrop',
            'ondragover',
          ],
          ALLOW_DATA_ATTR: true,
          ALLOW_UNKNOWN_PROTOCOLS: false,
          SANITIZE_DOM: true,
          KEEP_CONTENT: true,
          IN_PLACE: false,
        },
      },
      defaultProfile: 'html',
      hooks: {},
      globalSettings: { FORCE_BODY: false, RETURN_DOM: false, RETURN_DOM_FRAGMENT: false, RETURN_TRUSTED_TYPE: false },
    },
  },
  {
    emailnotification: {
      api: { send: { method: 'post', url: '/api/v1/messaging/emailnotification' } },
      settings: {
        enabled: true,
        from: 'noreply@redbox',
        templateDir: 'views/emailTemplates/',
        serverOptions: {
          host: 'integration-testing-email-1',
          port: 1025,
          secure: false,
          tls: { rejectUnauthorized: false },
        },
      },
      defaults: { from: 'redbox@dev', subject: 'ReDBox Notification', format: 'html' },
      templates: {
        transferOwnerTo: {
          subject: 'Ownership of DMP record/s has been transferred to you',
          template: 'transferOwnerTo',
        },
        test: { subject: 'Test Email Message', template: 'test' },
      },
    },
  },
  { figshareDev: { enabled: false, mode: 'live' } },
  {
    harvestRuns: {
      maxRecordsPerChunk: 250,
      maxChunkBytes: 5000000,
      processingChunkTimeoutMinutes: 30,
      eventCreateBatchSize: 250,
      failedSnapshotMaxBytes: 32768,
    },
  },
  {
    i18n: {
      next: {
        init: {
          supportedLngs: ['en'],
          preload: ['en'],
          debug: true,
          fallbackLng: 'en',
          lowerCaseLng: true,
          initImmediate: false,
          skipOnVariables: false,
          returnEmptyString: true,
          ns: ['translation'],
          detection: {
            order: ['cookie'],
            lookupCookie: 'lng',
            caches: ['cookie'],
            cookieMinutes: 10080,
            lookupSession: 'lang',
          },
        },
      },
    },
  },
  { jsonld: { addJsonLdContext: true, contexts: {} } },
  { mint: { mintRootUri: 'mint', apiKey: '', api: { search: { method: 'get', url: '/api/v1/search' } } } },
  { namedQuery: { supportedCollections: ['record', 'user'] } },
  { ng2: { force_bundle: false, apps: {} } },
  { orcid: { url: 'https://pub.orcid.org' } },
  {
    peopleSearch: { orcid: 'sails.services.orcidservice.searchOrcid', nla: 'sails.services.orcidservice.searchOrcid' },
  },
  {
    record: {
      auditing: { enabled: true, recordAuditJobName: 'RecordsService-StoreRecordAudit' },
      baseUrl: { redbox: 'http://localhost:9000/redbox', mint: '' },
      maxUploadSize: 1073741824,
      mongodbDisk: '/attachments',
      diskSpaceThreshold: 10737418240,
      datastreamService: 'standarddatastreamservice',
      form: { htmlSanitizationMode: 'sanitize', returnMetadataOnSave: true },
      api: {
        create: { method: 'post', url: '/api/v1/object/$packageType' },
        search: { method: 'get', url: '/api/v1/search' },
        query: { method: 'post', url: '/api/v2/query' },
        getMeta: { method: 'get', url: '/api/v1/recordmetadata/$oid' },
        info: { method: 'get', url: '/api/v1/info' },
        updateMeta: { method: 'post', url: '/api/v1/recordmetadata/$oid' },
        harvest: { method: 'post', url: '/api/v1.1/harvest/$packageType' },
        getDatastream: { method: 'get', url: '/api/v1/datastream/$oid', readTimeout: 120000 },
        addDatastream: { method: 'post', url: '/api/v1/datastream/$oid' },
        removeDatastream: { method: 'delete', url: '/api/v1/datastream/$oid' },
        addDatastreams: { method: 'put', url: '/api/v1/datastream/$oid' },
        addAndRemoveDatastreams: { method: 'patch', url: '/api/v1/datastream/$oid' },
        listDatastreams: { method: 'get', url: '/api/v2/datastream/$oid/list' },
        getRecordRelationships: { method: 'post', url: '/api/v2/recordmetadata/$oid/relationships' },
        delete: { method: 'delete', url: '/api/v1/object/$oid/delete' },
      },
      contextVariables: {
        '@branding': { source: 'request', type: 'session', field: 'branding' },
        '@portal': { source: 'request', type: 'session', field: 'portal' },
        '@oid': { source: 'request', type: 'param', field: 'oid' },
        '@user_name': { source: 'request', type: 'user', field: 'name' },
        '@user_email': { source: 'request', type: 'user', field: 'email' },
        '@user_username': { source: 'request', type: 'user', field: 'username' },
        '@metadata': { source: 'metadata' },
        '@record': { source: 'record' },
      },
      export: { maxRecords: 20 },
      transfer: { maxRecordsPerPage: 1000000 },
      search: { returnFields: ['title', 'description', 'storage_id'], maxRecordsPerPage: 1000000 },
      attachments: {
        path: '/attach',
        store: 'file',
        file: { directory: '/attachments/staging' },
        stagingExpiryMs: 604800000,
      },
      helpEmail: 'support@redboxresearchdata.com.au',
    },
  },
  {
    recordSchema: {
      enabled: false,
      unknownProperties: 'allow',
      cacheMaxEntries: 128,
      limits: {
        maxDepth: 64,
        maxProperties: 10000,
        maxDocumentBytes: 1048576,
        maxDiagnostics: 1000,
        contributorTimeoutMs: 1000,
      },
      retention: { minimumAgeDays: 365 },
    },
  },
  { recordValidation: { mode: 'shadow', timeoutMs: 5000 } },
  { recordtype: {} },
  { redboxSession: { name: 'redbox.sid' } },
  {
    reusableFormDefinitions: {
      'view-template-leaf-plain': [
        {
          name: 'view_template_leaf_plain',
          component: { class: 'ContentComponent', config: { template: '<span>{{{plaintextToHtml content}}}</span>' } },
        },
      ],
      'view-template-leaf-date': [
        {
          name: 'view_template_leaf_date',
          component: {
            class: 'ContentComponent',
            config: { template: '<span data-value="{{content}}">{{formatDate content}}</span>' },
          },
        },
      ],
      'view-template-leaf-option-empty': [
        {
          name: 'view_template_leaf_option_empty',
          component: { class: 'ContentComponent', config: { template: '<span></span>' } },
        },
      ],
      'view-template-leaf-option-single': [
        {
          name: 'view_template_leaf_option_single',
          component: {
            class: 'ContentComponent',
            config: {
              template: '<span data-value="{{content.value}}">{{#with @root}}{{t content.label}}{{/with}}</span>',
            },
          },
        },
      ],
      'view-template-leaf-option-multi': [
        {
          name: 'view_template_leaf_option_multi',
          component: {
            class: 'ContentComponent',
            config: {
              template:
                '<ul>{{#each content}}<li data-value="{{this.value}}">{{#with @root}}{{t ../label}}{{/with}}</li>{{/each}}</ul>',
            },
          },
        },
      ],
      'view-template-leaf-rich-text': [
        {
          name: 'view_template_leaf_rich_text',
          component: { class: 'ContentComponent', config: { template: '{{{markdownToHtml content outputFormat}}}' } },
        },
      ],
      'view-template-leaf-file-upload': [
        {
          name: 'view_template_leaf_file_upload',
          component: {
            class: 'ContentComponent',
            config: {
              template:
                '<ul class="rb-view-file-upload">{{#each [[valueExpr]]}}<li>{{#if (attachmentDownloadUrl this oid branding portal)}}<a href="{{attachmentDownloadUrl this oid branding portal}}" target="_blank" rel="noopener noreferrer">{{default this.name this.fileId}}</a>{{else}}{{default this.name this.fileId}}{{/if}}{{#if this.notes}}<div class="text-muted"><small>{{this.notes}}</small></div>{{/if}}</li>{{/each}}</ul>',
            },
          },
        },
      ],
      'view-template-leaf-data-location': [
        {
          name: 'view_template_leaf_data_location',
          component: {
            class: 'ContentComponent',
            config: {
              template:
                '{{#if [[valueExpr]]}}<div class="table-responsive mt-2"><table class="table table-bordered table-striped table-hover mb-0 rb-view-data-location"><thead><tr><th width="15%">[[typeHeaderHtml]]</th><th width="40%">[[locationHeaderHtml]]</th>[[notesHeaderCellHtml]][[iscHeaderCellHtml]]</tr></thead><tbody>{{#each [[valueExpr]]}}<tr><td>{{default this.typeLabel this.type}}</td><td>{{#if (or (eq this.type "url") (eq this.type "attachment"))}}{{#if (attachmentDownloadUrl this @root.oid @root.branding @root.portal)}}<a href="{{attachmentDownloadUrl this @root.oid @root.branding @root.portal}}" target="_blank" rel="noopener noreferrer">{{default this.name this.location}}</a>{{else}}{{default this.name this.location}}{{/if}}{{else}}<span>{{default this.name this.location}}</span>{{/if}}</td>[[notesCellHtml]][[iscCellHtml]]</tr>{{/each}}</tbody></table></div>{{/if}}',
            },
          },
        },
      ],
      'view-template-leaf-link': [
        {
          name: 'view_template_leaf_link',
          component: {
            class: 'ContentComponent',
            config: {
              template:
                '{{#if [[valueExpr]]}}<a href="{{default [[valueExpr]] ""}}" target="_blank" rel="noopener noreferrer">{{default [[valueExpr]] ""}}</a>{{/if}}',
            },
          },
        },
      ],
      'view-template-group-container': [
        {
          name: 'view_template_group_container',
          component: {
            class: 'ContentComponent',
            config: { template: '<div class="rb-view-group">[[rowsHtml]]</div>' },
          },
        },
      ],
      'view-template-group-row-with-label': [
        {
          name: 'view_template_group_row_with_label',
          component: {
            class: 'ContentComponent',
            config: {
              template:
                '<div class="rb-view-row"><div class="rb-view-label">[[labelHtml]]</div><div class="rb-view-value">[[valueHtml]]</div></div>',
            },
          },
        },
      ],
      'view-template-group-row-no-label': [
        {
          name: 'view_template_group_row_no_label',
          component: {
            class: 'ContentComponent',
            config: { template: '<div class="rb-view-row"><div class="rb-view-value">[[valueHtml]]</div></div>' },
          },
        },
      ],
      'view-template-repeatable-table': [
        {
          name: 'view_template_repeatable_table',
          component: {
            class: 'ContentComponent',
            config: {
              template:
                '{{#if [[rootExpr]]}}<div class="rb-view-repeatable rb-view-repeatable-table-wrapper"><table class="table table-striped table-sm rb-view-repeatable-table"><thead><tr>[[headersHtml]]</tr></thead><tbody>{{#each [[rootExpr]]}}<tr>[[cellsHtml]]</tr>{{/each}}</tbody></table></div>{{/if}}',
            },
          },
        },
      ],
      'view-template-repeatable-list': [
        {
          name: 'view_template_repeatable_list',
          component: {
            class: 'ContentComponent',
            config: {
              template:
                '{{#if [[rootExpr]]}}<div class="rb-view-repeatable rb-view-repeatable-list">{{#each [[rootExpr]]}}<div class="[[itemClass]]">[[itemBodyHtml]]</div>{{/each}}</div>{{/if}}',
            },
          },
        },
      ],
      'generated-view-only-metadata-display': [
        {
          name: 'generated_view_only_metadata_display',
          component: {
            class: 'ContentComponent',
            config: {
              template:
                '<dl class="rb-view-metadata">\n{{#each content}}\n  <dt class="rb-view-metadata__key">{{@key}}</dt>\n  <dd class="rb-view-metadata__value">\n    {{{renderMetadataValue this}}}\n  </dd>\n{{/each}}\n</dl>',
            },
          },
        },
      ],
      'standard-contributor-field-title': [
        {
          name: 'title',
          component: {
            class: 'SimpleInputComponent',
            config: {
              type: 'text',
              hostCssClasses: 'd-block',
              wrapperCssClasses:
                'rb-form-inline-fields__field rb-form-contributor-inline__field rb-form-contributor-inline__field--title',
              onItemSelect: { rawPath: 'metadata.title' },
            },
          },
          model: { class: 'SimpleInputModel', config: {} },
          layout: {
            class: 'InlineLayout',
            config: { label: 'Title', hostCssClasses: 'd-flex align-items-center gap-2' },
          },
        },
      ],
      'standard-contributor-field-name': [
        {
          name: 'name',
          component: {
            class: 'TypeaheadInputComponent',
            config: {
              hostCssClasses: 'flex-grow-1 d-block',
              wrapperCssClasses: 'rb-form-inline-fields__field rb-form-contributor-inline__field',
              sourceType: 'namedQuery',
              queryId: 'party',
              labelField: 'metadata.fullName',
              valueField: 'metadata.fullName',
              placeholder: '@lookup-placeholder-party',
              minChars: 1,
              debounceMs: 250,
              maxResults: 25,
              valueMode: 'value',
            },
          },
          model: { class: 'TypeaheadInputModel', config: {} },
          layout: {
            class: 'InlineLayout',
            config: { label: 'Name', hostCssClasses: 'd-flex align-items-center gap-2' },
          },
        },
      ],
      'standard-contributor-field-email': [
        {
          name: 'email',
          component: {
            class: 'SimpleInputComponent',
            config: {
              type: 'text',
              hostCssClasses: 'flex-grow-1 d-block',
              wrapperCssClasses: 'rb-form-inline-fields__field rb-form-contributor-inline__field',
              onItemSelect: { rawPath: 'metadata.email' },
            },
          },
          model: { class: 'SimpleInputModel', config: { validators: [{ class: 'email' }] } },
          layout: {
            class: 'InlineLayout',
            config: { label: 'Email', hostCssClasses: 'd-flex align-items-center gap-2' },
          },
        },
      ],
      'standard-contributor-field-orcid': [
        {
          name: 'orcid',
          component: {
            class: 'SimpleInputComponent',
            config: {
              type: 'text',
              hostCssClasses: 'flex-grow-1 d-block',
              wrapperCssClasses: 'rb-form-inline-fields__field rb-form-contributor-inline__field',
              onItemSelect: { rawPath: 'metadata.orcid' },
            },
          },
          model: { class: 'SimpleInputModel', config: { validators: [{ class: 'orcid' }] } },
          layout: {
            class: 'InlineLayout',
            config: { label: 'ORCID', hostCssClasses: 'd-flex align-items-center gap-2' },
          },
        },
      ],
      'standard-contributor-fields': [
        {
          overrides: { reusableFormName: 'standard-contributor-field-name' },
          name: 'standard_contributor_field_name',
          component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
        },
        {
          overrides: { reusableFormName: 'standard-contributor-field-email' },
          name: 'standard_contributor_field_email',
          component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
        },
        {
          overrides: { reusableFormName: 'standard-contributor-field-orcid' },
          name: 'standard_contributor_field_orcid',
          component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
        },
      ],
      'standard-contributor-fields-lookup-only': [
        {
          overrides: { reusableFormName: 'standard-contributor-field-name' },
          name: 'standard_contributor_field_name',
          component: {
            class: 'ReusableComponent',
            config: {
              componentDefinitions: [
                { name: 'name', component: { class: 'TypeaheadInputComponent', config: { requireSelection: true } } },
              ],
            },
          },
        },
        {
          overrides: { reusableFormName: 'standard-contributor-field-email' },
          name: 'standard_contributor_field_email',
          component: {
            class: 'ReusableComponent',
            config: {
              componentDefinitions: [
                { name: 'email', component: { class: 'SimpleInputComponent', config: { readonly: true } } },
              ],
            },
          },
        },
        {
          overrides: { reusableFormName: 'standard-contributor-field-orcid' },
          name: 'standard_contributor_field_orcid',
          component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
        },
      ],
      'standard-contributor-fields-lookup-only-name-email': [
        {
          overrides: { reusableFormName: 'standard-contributor-field-name' },
          name: 'standard_contributor_field_name',
          component: {
            class: 'ReusableComponent',
            config: {
              componentDefinitions: [
                { name: 'name', component: { class: 'TypeaheadInputComponent', config: { requireSelection: true } } },
              ],
            },
          },
        },
        {
          overrides: { reusableFormName: 'standard-contributor-field-email' },
          name: 'standard_contributor_field_email',
          component: {
            class: 'ReusableComponent',
            config: {
              componentDefinitions: [
                { name: 'email', component: { class: 'SimpleInputComponent', config: { readonly: true } } },
              ],
            },
          },
        },
        {
          overrides: { reusableFormName: 'standard-contributor-field-orcid' },
          name: 'standard_contributor_field_orcid',
          component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
        },
      ],
      'standard-contributor-fields-with-title': [
        {
          overrides: { reusableFormName: 'standard-contributor-field-title' },
          name: 'standard_contributor_field_title',
          component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
        },
        {
          overrides: { reusableFormName: 'standard-contributor-fields' },
          name: 'standard_contributor_fields_reusable_with_title',
          component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
        },
      ],
      'standard-contributor-fields-with-title-lookup-only': [
        {
          overrides: { reusableFormName: 'standard-contributor-field-title' },
          name: 'standard_contributor_field_title',
          component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
        },
        {
          overrides: { reusableFormName: 'standard-contributor-fields-lookup-only' },
          name: 'standard_contributor_fields_lookup_only_reusable_with_title',
          component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
        },
      ],
      'standard-contributor-fields-group': [
        {
          name: 'standard_contributor_fields_group',
          layout: { class: 'DefaultLayout', config: { label: 'Standard Contributor' } },
          model: { class: 'GroupModel', config: {} },
          component: {
            class: 'GroupComponent',
            config: {
              hostCssClasses: 'rb-form-inline-fields rb-form-contributor-inline rb-form-grid-cols-3',
              componentDefinitions: [
                {
                  overrides: { reusableFormName: 'standard-contributor-fields' },
                  name: 'standard_contributor_fields_reusable',
                  component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
                },
              ],
            },
          },
        },
      ],
      'standard-contributor-fields-lookup-only-group': [
        {
          name: 'standard_contributor_fields_lookup_only_group',
          layout: { class: 'DefaultLayout', config: { label: 'Standard Contributor' } },
          model: { class: 'GroupModel', config: {} },
          component: {
            class: 'GroupComponent',
            config: {
              hostCssClasses: 'rb-form-inline-fields rb-form-contributor-inline rb-form-grid-cols-3',
              componentDefinitions: [
                {
                  overrides: { reusableFormName: 'standard-contributor-fields-lookup-only' },
                  name: 'standard_contributor_fields_lookup_only_reusable',
                  component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
                },
              ],
            },
          },
        },
      ],
      'standard-contributor-fields-lookup-only-name-email-group': [
        {
          name: 'standard_contributor_fields_lookup_only_name_email_group',
          layout: { class: 'DefaultLayout', config: { label: 'Standard Contributor' } },
          model: { class: 'GroupModel', config: {} },
          component: {
            class: 'GroupComponent',
            config: {
              hostCssClasses: 'rb-form-inline-fields rb-form-contributor-inline rb-form-grid-cols-3',
              componentDefinitions: [
                {
                  overrides: { reusableFormName: 'standard-contributor-fields-lookup-only-name-email' },
                  name: 'standard_contributor_fields_lookup_only_name_email_reusable',
                  component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
                },
              ],
            },
          },
        },
      ],
      'standard-contributor-fields-with-title-group': [
        {
          name: 'standard_contributor_fields_with_title_group',
          layout: { class: 'DefaultLayout', config: { label: 'Standard Contributor' } },
          model: { class: 'GroupModel', config: {} },
          component: {
            class: 'GroupComponent',
            config: {
              hostCssClasses:
                'rb-form-inline-fields rb-form-contributor-inline rb-form-grid-cols-4 rb-form-contributor-inline--with-title',
              componentDefinitions: [
                {
                  overrides: { reusableFormName: 'standard-contributor-fields-with-title' },
                  name: 'standard_contributor_fields_with_title_reusable',
                  component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
                },
              ],
            },
          },
        },
      ],
      'standard-contributor-fields-with-title-lookup-only-group': [
        {
          name: 'standard_contributor_fields_with_title_lookup_only_group',
          layout: { class: 'DefaultLayout', config: { label: 'Standard Contributor' } },
          model: { class: 'GroupModel', config: {} },
          component: {
            class: 'GroupComponent',
            config: {
              hostCssClasses:
                'rb-form-inline-fields rb-form-contributor-inline rb-form-grid-cols-4 rb-form-contributor-inline--with-title',
              componentDefinitions: [
                {
                  overrides: { reusableFormName: 'standard-contributor-fields-with-title-lookup-only' },
                  name: 'standard_contributor_fields_with_title_lookup_only_reusable',
                  component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
                },
              ],
            },
          },
        },
      ],
      'citation-contributor-fields-with-title-family-given-group': [
        {
          name: 'citation_contributor_fields_with_title_family_given_group',
          layout: { class: 'DefaultLayout', config: { label: 'Citation Contributor' } },
          model: { class: 'GroupModel', config: {} },
          component: {
            class: 'GroupComponent',
            config: {
              hostCssClasses:
                'rb-form-inline-fields rb-form-contributor-inline rb-form-grid-cols-5 rb-form-contributor-inline--with-title',
              componentDefinitions: [
                {
                  overrides: { reusableFormName: 'standard-contributor-field-title' },
                  name: 'citation_contributor_field_title',
                  component: {
                    class: 'ReusableComponent',
                    config: {
                      componentDefinitions: [
                        {
                          name: 'title',
                          overrides: { replaceName: 'honorific' },
                          component: {
                            class: 'SimpleInputComponent',
                            config: { onItemSelect: { rawPath: 'metadata.title' } },
                          },
                        },
                      ],
                    },
                  },
                },
                {
                  overrides: { reusableFormName: 'standard-contributor-field-name' },
                  name: 'citation_contributor_field_family_name',
                  component: {
                    class: 'ReusableComponent',
                    config: {
                      componentDefinitions: [
                        {
                          name: 'name',
                          overrides: { replaceName: 'family_name' },
                          component: {
                            class: 'TypeaheadInputComponent',
                            config: {
                              labelField: 'metadata.familyName',
                              valueField: 'metadata.familyName',
                              onItemSelect: { rawPath: 'metadata.familyName' },
                            },
                          },
                          layout: {
                            class: 'InlineLayout',
                            config: {
                              label: '@dmpt-people-family-hdr',
                              hostCssClasses: 'd-flex align-items-center gap-2',
                            },
                          },
                        },
                      ],
                    },
                  },
                },
                {
                  name: 'given_name',
                  component: {
                    class: 'SimpleInputComponent',
                    config: {
                      type: 'text',
                      hostCssClasses: 'flex-grow-1 d-block',
                      wrapperCssClasses: 'rb-form-inline-fields__field rb-form-contributor-inline__field',
                      onItemSelect: { rawPath: 'metadata.givenName' },
                    },
                  },
                  model: { class: 'SimpleInputModel', config: {} },
                  layout: {
                    class: 'InlineLayout',
                    config: { label: '@dmpt-people-given-hdr', hostCssClasses: 'd-flex align-items-center gap-2' },
                  },
                },
                {
                  overrides: { reusableFormName: 'standard-contributor-field-email' },
                  name: 'citation_contributor_field_email',
                  component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
                },
                {
                  overrides: { reusableFormName: 'standard-contributor-field-orcid' },
                  name: 'citation_contributor_field_orcid',
                  component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
                },
              ],
            },
          },
        },
      ],
      'contributor-permissions': [
        {
          name: 'contributor_permissions_repeatable',
          component: {
            class: 'RepeatableComponent',
            config: {
              addButtonShow: true,
              allowZeroRows: true,
              hideWhenZeroRows: false,
              syncSources: [
                {
                  fieldName: '',
                  blankCheckFields: ['name', 'email', 'username'],
                  defaultTemplate: { username: null, role: 'View&Edit' },
                },
                {
                  fieldName: '',
                  blankCheckFields: ['name', 'email', 'username'],
                  defaultTemplate: { username: null, role: 'View&Edit' },
                },
              ],
              elementTemplate: {
                name: '',
                overrides: { reusableFormName: 'standard-contributor-fields-lookup-only-name-email-group' },
                component: {
                  class: 'ReusableComponent',
                  config: {
                    label: '@dmpt-user-permissions-tab-dmp-permissions',
                    componentDefinitions: [
                      {
                        name: 'standard_contributor_fields_lookup_only_name_email_group',
                        overrides: { replaceName: '' },
                        component: {
                          class: 'GroupComponent',
                          config: {
                            hostCssClasses: 'rb-form-inline-fields rb-form-contributor-inline rb-form-grid-cols-3',
                            componentDefinitions: [
                              {
                                overrides: { reusableFormName: 'standard-contributor-fields-lookup-only-name-email' },
                                name: 'standard_contributor_fields_lookup_only_name_email_reusable',
                                component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
                              },
                              {
                                name: 'role',
                                component: {
                                  class: 'DropdownInputComponent',
                                  config: {
                                    hostCssClasses:
                                      'rb-form-inline-fields__field rb-form-inline-fields__field--fixed rb-form-contributor-inline__field rb-form-contributor-inline__field--role',
                                    options: [
                                      { label: 'View', value: 'View' },
                                      { label: 'Edit', value: 'View&Edit' },
                                    ],
                                  },
                                },
                                model: { class: 'DropdownInputModel', config: { validators: [{ class: 'required' }] } },
                                layout: {
                                  class: 'InlineLayout',
                                  config: {
                                    label: '@dmpt-user-permissions-tab-role-hdr',
                                    hostCssClasses: 'd-flex align-items-center gap-2',
                                  },
                                },
                              },
                            ],
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
          model: {
            class: 'RepeatableModel',
            config: {
              defaultValue: [{ role: 'View' }],
              validators: [{ class: 'required', config: { anyOfFields: ['name', 'email', 'username', 'orcid'] } }],
            },
          },
          layout: {
            class: 'DefaultLayout',
            config: {
              label: '@dmpt-user-permissions-tab-dmp-permissions',
              helpText: '@dmpt-user-permissions-tab-dmp-permission-help',
            },
          },
        },
      ],
      'related-objects-field-title': [
        {
          name: 'related_title',
          component: {
            class: 'SimpleInputComponent',
            config: { wrapperCssClasses: 'rb-form-related-link-inline__field', type: 'text' },
          },
          model: { class: 'SimpleInputModel' },
          layout: { class: 'InlineLayout' },
        },
      ],
      'related-objects-field-url': [
        {
          name: 'related_url',
          constraints: { allowModes: ['edit'] },
          component: {
            class: 'SimpleInputComponent',
            config: { wrapperCssClasses: 'rb-form-related-link-inline__field', type: 'text' },
          },
          model: { class: 'SimpleInputModel' },
          layout: { class: 'InlineLayout' },
        },
        {
          name: 'related_url-link-value',
          constraints: { allowModes: ['view'] },
          overrides: { formModeClasses: { view: { component: 'ContentComponent' } } },
          component: {
            class: 'ContentComponent',
            config: {
              wrapperCssClasses: 'rb-form-related-link-inline__field',
              template:
                '{{#if (get formData content.valuePath "")}}<li class="key-value-pair padding-bottom-10">{{#if content.label}}<span class="key">{{t content.label}}</span>{{/if}}<span class="value"><a href="{{get formData content.valuePath ""}}" target="{{content.target}}" rel="noopener noreferrer">{{get formData content.valuePath ""}}</a></span></li>{{/if}}',
              content: { label: '@dmpt-related-publication-url', valuePath: 'related_url', target: '_blank' },
            },
          },
          layout: { class: 'InlineLayout' },
        },
        {
          name: 'related_url',
          constraints: { allowModes: ['view'] },
          overrides: { formModeClasses: { view: { component: 'SimpleInputComponent' } } },
          component: {
            class: 'SimpleInputComponent',
            config: {
              label: '@dmpt-related-publication-url',
              wrapperCssClasses: 'rb-form-related-link-inline__field',
              type: 'hidden',
            },
          },
          model: { class: 'SimpleInputModel' },
          layout: { class: 'InlineLayout', config: { visible: false } },
        },
      ],
      'related-objects-field-notes': [
        {
          name: 'related_notes',
          component: {
            class: 'TextAreaComponent',
            config: { wrapperCssClasses: 'rb-form-related-link-inline__field', rows: 1, cols: 20 },
          },
          model: { class: 'TextAreaModel' },
          layout: { class: 'InlineLayout' },
        },
      ],
      'related-objects-fields-group': [
        {
          name: 'related_objects_fields_group',
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                overrides: { formModeClasses: { view: { component: 'GroupComponent' } } },
                component: {
                  class: 'GroupComponent',
                  config: { hostCssClasses: 'rb-form-related-link-inline', componentDefinitions: [] },
                },
                model: { class: 'GroupModel' },
                layout: {
                  class: 'RepeatableElementLayout',
                  config: {
                    hostCssClasses: 'rb-form-action-row-layout',
                    labelRequiredStr: '*',
                    containerCssClass: 'rb-form-action-row rb-form-action-row--legacy-inline',
                    alignment: 'start',
                    wrap: true,
                    slotCssClass: 'rb-form-action-slot',
                    compact: true,
                  },
                },
              },
              addButtonShow: true,
              allowZeroRows: false,
              hideWhenZeroRows: false,
            },
          },
          model: { class: 'RepeatableModel' },
          layout: { class: 'DefaultLayout', config: { labelRequiredStr: '*' } },
        },
      ],
      'related-objects-fields-url-first-group': [
        {
          overrides: { reusableFormName: 'related-objects-fields-group' },
          name: 'related_objects_fields_url_first_group',
          component: {
            class: 'ReusableComponent',
            config: {
              componentDefinitions: [
                {
                  name: 'related_objects_fields_group',
                  component: {
                    class: 'RepeatableComponent',
                    config: {
                      elementTemplate: {
                        name: '',
                        component: {
                          class: 'GroupComponent',
                          config: {
                            componentDefinitions: [
                              {
                                overrides: { reusableFormName: 'related-objects-field-url' },
                                name: 'related_objects_field_url',
                                component: { class: 'ReusableComponent' },
                              },
                              {
                                overrides: { reusableFormName: 'related-objects-field-title' },
                                name: 'related_objects_field_title',
                                component: { class: 'ReusableComponent' },
                              },
                              {
                                overrides: { reusableFormName: 'related-objects-field-notes' },
                                name: 'related_objects_field_notes',
                                component: { class: 'ReusableComponent' },
                              },
                            ],
                          },
                        },
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      ],
      'related-objects-fields-title-first-group': [
        {
          overrides: { reusableFormName: 'related-objects-fields-group' },
          name: 'related_objects_fields_title_first_group',
          component: {
            class: 'ReusableComponent',
            config: {
              componentDefinitions: [
                {
                  name: 'related_objects_fields_group',
                  component: {
                    class: 'RepeatableComponent',
                    config: {
                      elementTemplate: {
                        name: '',
                        component: {
                          class: 'GroupComponent',
                          config: {
                            componentDefinitions: [
                              {
                                overrides: { reusableFormName: 'related-objects-field-title' },
                                name: 'related_objects_field_title',
                                component: { class: 'ReusableComponent' },
                              },
                              {
                                overrides: { reusableFormName: 'related-objects-field-url' },
                                name: 'related_objects_field_url',
                                component: { class: 'ReusableComponent' },
                              },
                              {
                                overrides: { reusableFormName: 'related-objects-field-notes' },
                                name: 'related_objects_field_notes',
                                component: { class: 'ReusableComponent' },
                              },
                            ],
                          },
                        },
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      ],
      'questiontree-answer-one': [
        { name: 'questiontree_answer_one', component: { class: 'RadioInputComponent', config: { options: [] } } },
      ],
      'questiontree-answer-one-more': [
        {
          name: 'questiontree_answer_one_more',
          component: { class: 'CheckboxInputComponent', config: { options: [] } },
        },
      ],
    },
  },
  { search: { serviceName: 'solrsearchservice' } },
  {
    solr: {
      createOrUpdateJobName: 'SolrSearchService-CreateOrUpdateIndex',
      deleteJobName: 'SolrSearchService-DeleteFromIndex',
      maxWaitTries: 12,
      waitTime: 5000,
      cores: {
        default: {
          options: { host: 'solr', port: '8983', core: 'redbox' },
          schema: {
            'add-field': [
              { name: 'full_text', type: 'text_general', indexed: true, stored: false, multiValued: true },
              { name: 'title', type: 'text_general', indexed: true, stored: true, multiValued: false },
              { name: 'description', type: 'text_general', indexed: true, stored: true, multiValued: false },
              { name: 'grant_number_name', type: 'text_general', indexed: true, stored: true, multiValued: true },
              { name: 'finalKeywords', type: 'text_general', indexed: true, stored: true, multiValued: true },
              { name: 'text_title', type: 'text_general', indexed: true, stored: true, multiValued: true },
              { name: 'text_description', type: 'text_general', indexed: true, stored: true, multiValued: true },
              { name: 'authorization_view', type: 'text_general', indexed: true, stored: true, multiValued: true },
              { name: 'authorization_edit', type: 'text_general', indexed: true, stored: true, multiValued: true },
              {
                name: 'authorization_viewPending',
                type: 'text_general',
                indexed: true,
                stored: true,
                multiValued: true,
              },
              {
                name: 'authorization_editPending',
                type: 'text_general',
                indexed: true,
                stored: true,
                multiValued: true,
              },
              { name: 'redboxOid', type: 'text_general', indexed: true, stored: true, multiValued: false },
              { name: 'authorization_viewRoles', type: 'text_general', indexed: true, stored: true, multiValued: true },
              { name: 'authorization_editRoles', type: 'text_general', indexed: true, stored: true, multiValued: true },
              { name: 'metaMetadata_brandId', type: 'text_general', indexed: true, stored: true, multiValued: false },
              { name: 'metaMetadata_type', type: 'text_general', indexed: true, stored: true, multiValued: false },
              { name: 'workflow_stageLabel', type: 'text_general', indexed: true, stored: true, multiValued: false },
              { name: 'workflow_step', type: 'text_general', indexed: true, stored: true, multiValued: false },
            ],
            'add-dynamic-field': [
              { name: 'date_*', type: 'pdate', indexed: true, stored: true },
              { name: '*', type: 'string', indexed: true, stored: true, multiValued: true },
            ],
            'add-copy-field': [
              { source: '*', dest: 'full_text' },
              { source: 'title', dest: 'text_title' },
              { source: 'description', dest: 'text_description' },
            ],
          },
          preIndex: {
            move: [{ source: 'metadata', dest: '' }],
            copy: [
              { source: 'metaMetadata.createdOn', dest: 'date_object_created' },
              { source: 'lastSaveDate', dest: 'date_object_modified' },
            ],
            flatten: {
              special: [
                { source: 'workflow', options: { safe: false, delimiter: '_' } },
                { source: 'authorization', options: { safe: true, delimiter: '_' } },
                { source: 'metaMetadata', options: { safe: false, delimiter: '_' } },
                { source: 'metadata.finalKeywords', dest: 'finalKeywords', options: { safe: true } },
              ],
            },
          },
          initSchemaFlag: {
            name: 'schema_initialised',
            type: 'text_general',
            stored: false,
            required: false,
            indexed: false,
          },
        },
      },
    },
  },
  {
    static_assets: {
      logoName: 'logo.png',
      imageType: 'image/png',
      faviconName: 'favicon-32x32.png',
      faviconType: 'image/png',
    },
  },
  {
    storage: {
      serviceName: 'mongostorageservice',
      defaultDisk: 'primary',
      stagingDisk: 'staging',
      primaryDisk: 'primary',
      keyPrefix: 'attachments/',
      disks: {
        staging: { driver: 'fs', config: { root: '/attachments/staging' } },
        primary: { driver: 'fs', config: { root: '/attachments/primary' } },
        'figshare-staging': { driver: 'fs', config: { root: '/attachments/figshare-staging' } },
      },
    },
  },
  {
    vocab: {
      clientUri: 'vocab',
      collectionUri: 'collection',
      userRootUri: 'user/find',
      clientCacheExpiry: 86400,
      bootStrapVocabs: [],
      rootUrl: 'http://vocabs.ardc.edu.au/repository/api/lda/',
      conceptUri: 'concept.json?_view=all',
      cacheExpiry: 31536000,
      external: {
        geonames: {
          method: 'get',
          url: 'https://geonames.redboxresearchdata.com.au/select?q=basic_name%3A${query}*&timeAllowed=1000&rows=7&fq=((feature_class:P AND -population:0) OR feature_class:H OR feature_class:T OR feature_class:A)&defType=edismax&bq=feature_code:COUNTRY^1.5 feature_class:A^2.0 feature_class:P^2.0',
          options: {},
        },
        geonamesCountries: {
          method: 'get',
          url: 'https://geonames.redboxresearchdata.com.au/select?q=basic_name%3A${query}*&timeAllowed=1000&rows=7&fq=feature_class:A AND feature_code:COUNTRY',
          options: {},
        },
      },
      queries: {
        party: {
          querySource: 'database',
          databaseQuery: { queryName: 'listParties' },
          queryField: { property: 'search', type: 'text' },
        },
        rdmp: {
          querySource: 'database',
          databaseQuery: { queryName: 'listRDMPRecords' },
          queryField: { property: 'title', type: 'text' },
        },
      },
      services: {
        dataciteDois: {
          serviceName: 'DoiService',
          methodName: 'lookupDataciteDois',
          options: {
            baseUrl: 'https://api.datacite.org',
            timeoutMs: 10000,
            maxRows: 25,
            defaultParams: { 'disable-facets': true, state: 'findable', sort: 'relevance' },
            fields: ['doi', 'titles', 'publisher', 'publicationYear', 'types', 'url'],
            valueField: 'doi',
            includeRaw: true,
            allowEmptySearch: false,
          },
        },
      },
      nonAnds: {},
      collection: {},
    },
  },
  { workflow: {} },
  { workspacetype: {} },
  { auth: { defaultPortal: 'rdmp', postLogoutRedir: '/default/rdmp/home' } },
  {
    brandingConfigurationDefaults: {
      menu: {
        items: [
          { id: 'home-auth', labelKey: 'menu-home', href: '/researcher/home', requiresAuth: true },
          {
            id: 'plan',
            labelKey: 'menu-plan-nav',
            href: '#',
            requiresAuth: true,
            children: [
              { id: 'plan-create', labelKey: 'create-rdmp', href: '/record/rdmp/edit' },
              { id: 'plan-dashboard', labelKey: 'edit-dashboard-rdmp', href: '/dashboard/rdmp' },
              { id: 'plan-advice', labelKey: 'get-advice', href: '/getAdvice', visibleWhenTranslationExists: true },
            ],
          },
          {
            id: 'org',
            labelKey: 'menu-organisation-nav',
            href: '#',
            requiresAuth: true,
            children: [
              { id: 'org-workspaces', labelKey: 'workspaces-dashboard', href: '/workspaces/list' },
              {
                id: 'org-services',
                labelKey: 'workspace-services-list',
                href: '/availableServicesList',
                visibleWhenTranslationExists: true,
              },
            ],
          },
          {
            id: 'manage',
            labelKey: 'menu-manage-nav',
            href: '#',
            requiresAuth: true,
            children: [
              { id: 'manage-create', labelKey: 'create-datarecord', href: '/record/dataRecord/edit' },
              { id: 'manage-dashboard', labelKey: 'edit-dashboard-datarecord', href: '/dashboard/dataRecord' },
            ],
          },
          {
            id: 'publish',
            labelKey: 'menu-publish-nav',
            href: '#',
            requiresAuth: true,
            children: [
              { id: 'publish-create', labelKey: 'create-data-publication', href: '/record/dataPublication/edit' },
              { id: 'publish-dashboard', labelKey: 'edit-dashboard-publication', href: '/dashboard/dataPublication' },
            ],
          },
          {
            id: 'admin',
            labelKey: 'menu-admin',
            href: '/admin',
            requiresAuth: true,
            requiredRoles: ['Admin', 'Librarians'],
          },
          { id: 'home-anon', labelKey: 'menu-home', href: '/home', requiresAuth: false, hideWhenAuth: true },
        ],
        showSearch: true,
      },
      homePanels: {
        panels: [
          {
            id: 'plan',
            titleKey: 'menu-plan',
            iconClass: 'icon-checklist icon-3x',
            columnClass: 'col-md-3 homepanel',
            items: [
              { id: 'plan-create', labelKey: 'create-rdmp', href: '/record/rdmp/edit' },
              { id: 'plan-dashboard', labelKey: 'edit-dashboard-rdmp', href: '/dashboard/rdmp' },
              { id: 'plan-advice', labelKey: 'get-advice', href: '/getAdvice' },
            ],
          },
          {
            id: 'organise',
            titleKey: 'menu-organise-worspace',
            iconClass: 'fa fa-sitemap fa-3x',
            columnClass: 'col-md-3 homepanel',
            items: [
              { id: 'org-workspaces', labelKey: 'workspaces-dashboard', href: '/workspaces/list' },
              { id: 'org-services', labelKey: 'workspace-services-list', href: '/availableServicesList' },
            ],
          },
          {
            id: 'manage',
            titleKey: 'menu-manage',
            iconClass: 'fa fa-laptop fa-3x',
            columnClass: 'col-md-3 homepanel',
            items: [
              { id: 'manage-create', labelKey: 'create-datarecord', href: '/record/dataRecord/edit' },
              { id: 'manage-dashboard', labelKey: 'edit-dashboard-datarecord', href: '/dashboard/dataRecord' },
            ],
          },
          {
            id: 'publish',
            titleKey: 'menu-publish',
            iconClass: 'fa fa-rocket fa-3x',
            columnClass: 'col-md-3 homepanel',
            items: [
              { id: 'publish-create', labelKey: 'create-data-publication', href: '/record/dataPublication/edit' },
              { id: 'publish-dashboard', labelKey: 'edit-dashboard-publication', href: '/dashboard/dataPublication' },
            ],
          },
        ],
      },
      doiPublishing: {
        defaultProfile: 'dataPublication',
        profiles: {
          dataPublication: {
            enabled: true,
            label: 'Data Publication',
            metadata: {
              url: { kind: 'jsonata', expression: "'https://redboxresearchdata.com.au/published/' & oid" },
              publicationYear: {
                kind: 'jsonata',
                expression:
                  'record.metadata.citation_publication_date ? $substring(record.metadata.citation_publication_date, 0, 4) : $substring(now, 0, 4)',
              },
              creators: [
                {
                  sourcePath: 'metadata.creators',
                  itemMode: 'array',
                  name: {
                    kind: 'jsonata',
                    expression: "item.text_full_name ? item.text_full_name : item.family_name & ', ' & item.given_name",
                  },
                  nameIdentifiers: [
                    {
                      nameIdentifier: {
                        kind: 'jsonata',
                        expression: "item.orcid ? 'http://orcid.org/' & item.orcid : ''",
                      },
                    },
                  ],
                },
              ],
              titles: [{}],
              subjects: [],
              contributors: [],
              dates: [{}, {}, {}, {}, {}],
              alternateIdentifiers: [],
              relatedIdentifiers: [],
              rightsList: [{}],
              descriptions: [{}],
              geoLocations: [],
              fundingReferences: [],
              relatedItems: [],
              types: {},
            },
            writeBack: {
              citationUrlPath: 'metadata.citation_url',
              citationDoiPath: 'metadata.citation_doi',
              generatedCitationPath: 'metadata.citation_generated',
              citationString: {
                kind: 'jsonata',
                expression:
                  '(record.metadata.creators ? $join(record.metadata.creators[$exists(family_name) or $exists(given_name)].((family_name ? family_name : "") & ", " & (given_name ? given_name : "")), "; ") : "") & " (" & $substring(record.metadata.citation_publication_date ? record.metadata.citation_publication_date : now, 0, 4) & "): " & record.metadata.citation_title & ". " & record.metadata.citation_publisher & ". " & (record.metadata.citation_doi = null ? "{ID_WILL_BE_HERE}" : "https://doi.org/" & record.metadata.citation_doi)',
              },
              extraFields: [],
            },
            validation: {
              requireUrl: true,
              requirePublisher: true,
              requirePublicationYear: true,
              requireCreators: true,
              requireTitles: true,
            },
          },
        },
      },
    },
  },
  {
    dashboardtype: {
      standard: {
        formatRules: {
          filterBy: {},
          filterWorkflowStepsBy: [],
          queryFilters: {
            party: [
              {
                filterType: 'text',
                filterFields: [
                  { name: 'Title', path: 'metadata.title' },
                  { name: 'Contributor', path: 'metadata.contributor_ci.text_full_name' },
                ],
              },
            ],
            rdmp: [
              {
                filterType: 'text',
                filterFields: [
                  { name: 'Title', path: 'metadata.title' },
                  { name: 'Contributor', path: 'metadata.contributor_ci.text_full_name' },
                ],
              },
            ],
            dataRecord: [
              {
                filterType: 'text',
                filterFields: [
                  { name: 'Title', path: 'metadata.title' },
                  { name: 'Contributor', path: 'metadata.contributor_ci.text_full_name' },
                ],
              },
            ],
            dataPublication: [
              {
                filterType: 'text',
                filterFields: [
                  { name: 'Title', path: 'metadata.title' },
                  { name: 'Contributor', path: 'metadata.contributor_ci.text_full_name' },
                ],
              },
            ],
          },
          groupBy: '',
          sortGroupBy: [],
          hideWorkflowStepTitleForRecordType: ['party'],
        },
      },
      workspace: {
        formatRules: {
          filterBy: {},
          recordTypeFilterBy: 'existing-locations',
          filterWorkflowStepsBy: ['existing-locations-draft'],
          queryFilters: {
            workspace: [{ filterType: 'text', filterFields: [{ name: 'Title', path: 'metadata.title' }] }],
          },
          groupBy: '',
          sortGroupBy: [],
          hideWorkflowStepTitleForRecordType: [],
        },
      },
      consolidated: {
        formatRules: {
          filterBy: {
            filterBase: 'record',
            filterBaseFieldOrValue: 'rdmp',
            filterField: 'metaMetadata.type',
            filterMode: 'equal',
          },
          filterWorkflowStepsBy: ['consolidated'],
          sortBy: '',
          groupBy: 'groupedByRelationships',
          sortGroupBy: [
            { rowLevel: 0, compareFieldValue: 'rdmp', compareField: 'metadata.metaMetadata.type', relatedTo: '' },
            {
              rowLevel: 1,
              compareFieldValue: 'dataRecord',
              compareField: 'metadata.metaMetadata.type',
              relatedTo: 'metadata.metadata.rdmp.oid',
            },
            {
              rowLevel: 2,
              compareFieldValue: 'dataPublication',
              compareField: 'metadata.metaMetadata.type',
              relatedTo: 'metadata.metadata.dataRecord.oid',
            },
          ],
          hideWorkflowStepTitleForRecordType: [],
        },
      },
    },
  },
  {
    dashboardview: {
      consolidated: {
        name: 'consolidated',
        titleLabelKey: 'consolidated',
        showAdminSideBar: true,
        dashboardType: 'consolidated',
        sourceRecordType: 'rdmp',
        steps: [
          {
            name: 'consolidated',
            sourceRecordType: 'rdmp',
            fetchMode: 'allForRecordType',
            baseRecordType: 'rdmp',
            dashboardTable: {
              rowConfig: [
                { title: 'header-record-type', variable: 'metaMetadata.type', template: '{{metaMetadata.type}}' },
                {
                  title: 'Record Title',
                  variable: 'metadata.title',
                  template:
                    '<a href=\'{{urlEncode rootContext}}/{{urlEncode branding}}/{{urlEncode portal}}/record/view/{{urlEncode oid}}\'>{{metadata.title}}</a>\n                              <span class="dashboard-controls">\n                                {{#if hasEditAccess}}\n                                                                    <a href=\'{{urlEncode rootContext}}/{{urlEncode branding}}/{{urlEncode portal}}/record/edit/{{urlEncode oid}}\' aria-label=\'{{t "edit-link-label"}} {{metadata.title}}\'><i class="fa fa-pencil" aria-hidden="true"></i></a>\n                                {{/if}}\n                              </span>\n                            ',
                },
                {
                  title: 'header-ci',
                  variable: 'metadata.contributor_ci.text_full_name',
                  template: '{{#if metadata.contributor_ci}}{{metadata.contributor_ci.text_full_name}}{{/if}}',
                },
                { title: 'header-created', variable: 'metaMetadata.createdOn', template: '{{dateCreated}}' },
                { title: 'header-modified', variable: 'metaMetadata.lastSaveDate', template: '{{dateModified}}' },
                {
                  title: 'Actions',
                  variable: '',
                  template:
                    '{{evaluateRowLevelRules rulesConfig metadata metaMetadata workflow oid "dashboardActionsPerRow"}}',
                },
              ],
              formatRules: {
                filterBy: {
                  filterBase: 'user',
                  filterBaseFieldOrValue: 'user.email',
                  filterField: 'metadata.contributor_ci.email',
                  filterMode: 'equal',
                },
                sortBy: '',
                groupBy: 'groupedByRecordType',
                sortGroupBy: [
                  { rowLevel: 0, compareFieldValue: 'rdmp' },
                  { rowLevel: 1, compareFieldValue: 'dataRecord' },
                  { rowLevel: 2, compareFieldValue: 'dataPublication' },
                ],
              },
              rowRulesConfig: [
                {
                  ruleSetName: 'dashboardActionsPerRow',
                  applyRuleSet: true,
                  type: 'multi-item-rendering',
                  separator: ' | ',
                  rules: [
                    {
                      name: 'Edit',
                      action: 'show',
                      renderItemTemplate:
                        "<a href='{{urlEncode rootContext}}/{{urlEncode branding}}/{{urlEncode portal}}/record/edit/{{urlEncode oid}}'>{{name}}</a>",
                      evaluateRulesTemplate: '{{eq (get workflow "stage") "draft"}}',
                    },
                    {
                      name: 'Create dataset from this plan',
                      action: 'show',
                      renderItemTemplate: "<span class='dashboard-action-label'>{{name}}</span>",
                      evaluateRulesTemplate:
                        '{{and (eq (get workflow "stage") "draft") (eq (get metaMetadata "type") "rdmp")}}',
                    },
                    {
                      name: 'Close data plan',
                      action: 'show',
                      renderItemTemplate: "<span class='dashboard-action-label'>{{name}}</span>",
                      evaluateRulesTemplate:
                        '{{and (eq (get workflow "stage") "draft") (eq (get metaMetadata "type") "rdmp")}}',
                    },
                    {
                      name: 'Create a publication record from this dataset',
                      action: 'show',
                      renderItemTemplate: "<span class='dashboard-action-label'>{{name}}</span>",
                      evaluateRulesTemplate:
                        '{{and (eq (get workflow "stage") "draft") (eq (get metaMetadata "type") "dataRecord")}}',
                    },
                    {
                      name: 'Close dataset info',
                      action: 'show',
                      renderItemTemplate: "<span class='dashboard-action-label'>{{name}}</span>",
                      evaluateRulesTemplate:
                        '{{and (eq (get workflow "stage") "draft") (eq (get metaMetadata "type") "dataRecord")}}',
                    },
                    {
                      name: 'Submit for library review',
                      action: 'show',
                      renderItemTemplate: "<span class='dashboard-action-label'>{{name}}</span>",
                      evaluateRulesTemplate:
                        '{{and (eq (get workflow "stage") "draft") (eq (get metaMetadata "type") "dataPublication")}}',
                    },
                  ],
                },
              ],
              groupRowConfig: [
                {
                  title: 'Actions',
                  variable: '',
                  template: '{{evaluateGroupRowRules groupRulesConfig groupedItems "dashboardActionsPerGroupRow"}}',
                },
              ],
              groupRowRulesConfig: [
                {
                  ruleSetName: 'dashboardActionsPerGroupRow',
                  applyRuleSet: true,
                  rules: [
                    {
                      name: 'Send for Conferral',
                      action: 'show',
                      mode: 'alo',
                      renderItemTemplate: "<span class='dashboard-action-label'>{{name}}</span>",
                      evaluateRulesTemplate: '{{eq (get workflow "stage") "draft"}}',
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
    },
  },
  {
    jsonld: {
      contexts: {
        'default-1.0-draft': {
          title: 'http://purl.org/dc/elements/1.1/title',
          description: 'http://purl.org/dc/elements/1.1/description',
          startDate: 'http://schema.org/Date',
          endDate: 'http://schema.org/Date',
        },
        'default-1.0-active': {
          title: 'http://purl.org/dc/elements/1.1/title',
          description: 'http://purl.org/dc/elements/1.1/description',
          startDate: 'http://schema.org/Date',
          endDate: 'http://schema.org/Date',
        },
        'default-1.0-retired': {
          title: 'http://purl.org/dc/elements/1.1/title',
          description: 'http://purl.org/dc/elements/1.1/description',
          startDate: 'http://schema.org/Date',
          endDate: 'http://schema.org/Date',
        },
      },
    },
  },
  {
    record: {
      baseUrl: { redbox: 'http://redbox:9000/redbox', mint: 'https://demo.redboxresearchdata.com.au/mint' },
      contextVariables: {
        '@referrer_rdmp': { source: 'request', type: 'header', field: 'referer', parseUrl: true, searchParams: 'rdmp' },
      },
    },
  },
  {
    recordtype: {
      'pw-12-conflict-resolution': {
        packageType: 'pw-12-conflict-resolution',
        searchable: true,
        labels: { name: 'PW-12 conflict resolution', namePlural: 'PW-12 conflict resolution records' },
        concurrentModification: { mode: 'strict' },
      },
      'pw-11-transport-validation': {
        packageType: 'pw-11-transport-validation',
        searchable: true,
        labels: { name: 'PW-11 transport validation', namePlural: 'PW-11 transport validation records' },
      },
      'pw-10-save-completions': {
        packageType: 'pw-10-save-completions',
        searchable: true,
        labels: { name: 'PW-10 save completions', namePlural: 'PW-10 save completion records' },
      },
      'pw-09-rapid-save-retry': {
        packageType: 'pw-09-rapid-save-retry',
        searchable: true,
        labels: { name: 'PW-09 rapid save retry', namePlural: 'PW-09 rapid save retry records' },
      },
      'pw-08-save-busy': {
        packageType: 'pw-08-save-busy',
        searchable: true,
        labels: { name: 'PW-08 save busy state', namePlural: 'PW-08 save busy state records' },
        concurrentModification: { mode: 'strict' },
      },
      'pw-07-date-control': {
        packageType: 'pw-07-date-control',
        searchable: true,
        labels: { name: 'PW-07 date control', namePlural: 'PW-07 date control records' },
      },
      'pw-07-date-writeback': {
        packageType: 'pw-07-date-writeback',
        searchable: true,
        labels: { name: 'PW-07 date writeback', namePlural: 'PW-07 date writeback records' },
        hooks: {
          onUpdate: {
            pre: [
              {
                function: 'sails.services.rdmpservice.runTemplates',
                options: {
                  parseObject: false,
                  templates: [
                    {
                      field: 'metadata.date',
                      template:
                        "<%= record.metadata.date ? new Date(record.metadata.date).toISOString().replace('Z', '+00:00') : '' %>",
                    },
                  ],
                },
              },
            ],
          },
        },
      },
      'pw-06-accordion': {
        packageType: 'pw-06-accordion',
        searchable: true,
        labels: { name: 'PW-06 accordion', namePlural: 'PW-06 accordion records' },
      },
      'pw-05-validation-focus': {
        packageType: 'pw-05-validation-focus',
        searchable: true,
        labels: { name: 'PW-05 validation focus', namePlural: 'PW-05 validation focus records' },
      },
      'pw-05-nested-focus': {
        packageType: 'pw-05-nested-focus',
        searchable: true,
        labels: { name: 'PW-05 nested focus', namePlural: 'PW-05 nested focus records' },
      },
      'pw-04-early-lookup': {
        packageType: 'pw-04-early-lookup',
        searchable: true,
        labels: { name: 'PW-04 early lookup', namePlural: 'PW-04 early lookup records' },
      },
      'pw-03-source': {
        packageType: 'pw-03-source',
        searchable: true,
        labels: { name: 'PW-03 metadata source', namePlural: 'PW-03 metadata sources' },
      },
      'pw-03-logical-row': {
        packageType: 'pw-03-logical-row',
        searchable: true,
        labels: { name: 'PW-03 logical row', namePlural: 'PW-03 logical row records' },
      },
      'pw-02-calculations': {
        packageType: 'pw-02-calculations',
        searchable: true,
        labels: { name: 'PW-02 repeatable calculations', namePlural: 'PW-02 repeatable calculation records' },
      },
      'pw-02-validation': {
        packageType: 'pw-02-validation',
        searchable: true,
        labels: { name: 'PW-02 repeatable validation', namePlural: 'PW-02 repeatable validation records' },
      },
      'pw-02-nested': {
        packageType: 'pw-02-nested',
        searchable: true,
        labels: { name: 'PW-02 nested repeatables', namePlural: 'PW-02 nested repeatable records' },
      },
      'pw-01-expression-chaining': {
        packageType: 'pw-01-expression-chaining',
        searchable: true,
        labels: { name: 'PW-01 chained calculated fields', namePlural: 'PW-01 chained calculated field records' },
      },
      rdmp: {
        packageType: 'rdmp',
        hooks: {
          onCreate: {
            pre: [
              {
                function: 'sails.services.rdmpservice.runTemplates',
                options: {
                  parseObject: false,
                  templates: [
                    { field: 'metadata.server_sync_test_value', template: 'test-<%= _.random(100000, 999999) %>' },
                  ],
                },
              },
              {
                function: 'sails.services.rdmpservice.assignPermissions',
                options: {
                  emailProperty: 'email',
                  editContributorProperties: [
                    'metadata.contributor_ci',
                    'metadata.contributor_data_manager',
                    'metadata.dataowner_email',
                  ],
                  viewContributorProperties: [
                    'metadata.contributor_ci',
                    'metadata.contributor_data_manager',
                    'metadata.contributor_supervisor',
                    'metadata.contributors',
                  ],
                  recordCreatorPermissions: 'view&edit',
                },
              },
            ],
            post: [],
          },
          onUpdate: {
            pre: [
              {
                function: 'sails.services.rdmpservice.runTemplates',
                options: {
                  parseObject: false,
                  templates: [
                    { field: 'metadata.server_sync_test_value', template: 'test-<%= _.random(100000, 999999) %>' },
                  ],
                },
              },
              {
                function: 'sails.services.rdmpservice.assignPermissions',
                options: {
                  emailProperty: 'email',
                  editContributorProperties: [
                    'metadata.contributor_ci',
                    'metadata.contributor_data_manager',
                    'metadata.dataowner_email',
                  ],
                  viewContributorProperties: [
                    'metadata.contributor_ci',
                    'metadata.contributor_data_manager',
                    'metadata.contributor_supervisor',
                    'metadata.contributors',
                  ],
                  recordCreatorPermissions: 'view&edit',
                },
              },
              {
                function: 'sails.services.rdmpservice.checkTotalSizeOfFilesInRecord',
                options: {
                  triggerCondition:
                    '<%= _.isEqual(record.workflow.stage, "draft") || _.isEqual(record.workflow.stage, "queued") || _.isEqual(record.workflow.stage, "published") %>',
                  maxUploadSizeMessageCode: 'max-total-files-upload-size-alternative-validation-error',
                  replaceOrAppend: 'append',
                },
              },
            ],
          },
        },
        relatedTo: [{ recordType: 'dataRecord', foreignField: 'metadata.rdmp.oid' }],
        transferResponsibility: {
          fields: {
            chiefInvestigator: {
              label: '@dmpt-people-tab-ci',
              updateField: 'contributor_ci',
              updateAlso: ['dataOwner'],
            },
            dataManager: { label: '@dmpt-people-tab-data-manager', updateField: 'contributor_data_manager' },
            dataOwner: {
              label: '@dmpt-people-tab-data-owner',
              fieldNames: { email: 'dataowner_email', text_full_name: 'dataowner_name' },
            },
          },
          canEdit: {
            dataManager: ['dataManager', 'chiefInvestigator', 'dataOwner'],
            dataOwner: ['chiefInvestigator', 'dataOwner'],
            chiefInvestigator: ['chiefInvestigator'],
          },
        },
        searchFilters: [
          { name: 'text_title', title: 'search-refine-title', type: 'exact', typeLabel: 'search-refine-contains' },
          {
            name: 'text_description',
            title: 'search-refine-description',
            type: 'exact',
            typeLabel: 'search-refine-contains',
          },
          {
            name: 'grant_number_name',
            title: 'search-refine-grant_number_name',
            type: 'facet',
            typeLabel: null,
            alwaysActive: true,
          },
          {
            name: 'finalKeywords',
            title: 'search-refine-keywords',
            type: 'facet',
            typeLabel: null,
            alwaysActive: true,
          },
          {
            name: 'workflow_stageLabel',
            title: 'search-refine-workflow_stageLabel',
            type: 'facet',
            typeLabel: null,
            alwaysActive: true,
          },
        ],
      },
      dataRecord: {
        packageType: 'dataRecord',
        labels: { name: 'Record', namePlural: 'Records' },
        searchFilters: [
          { name: 'text_title', title: 'search-refine-title', type: 'exact', typeLabel: 'search-refine-contains' },
          {
            name: 'text_description',
            title: 'search-refine-description',
            type: 'exact',
            typeLabel: 'search-refine-contains',
          },
          {
            name: 'grant_number_name',
            title: 'search-refine-grant_number_name',
            type: 'facet',
            typeLabel: null,
            alwaysActive: true,
          },
          {
            name: 'finalKeywords',
            title: 'search-refine-keywords',
            type: 'facet',
            typeLabel: null,
            alwaysActive: true,
          },
          {
            name: 'workflow_stageLabel',
            title: 'search-refine-workflow_stageLabel',
            type: 'facet',
            typeLabel: null,
            alwaysActive: true,
          },
        ],
        relatedTo: [
          { recordType: 'rdmp', localField: 'metadata.rdmp.oid', foreignField: 'redboxOid' },
          { recordType: 'dataPublication', foreignField: 'metadata.dataRecord.oid' },
        ],
        transferResponsibility: {
          fields: {
            chiefInvestigator: {
              label: '@dmpt-people-tab-ci',
              updateField: 'contributor_ci',
              updateAlso: ['dataOwner'],
            },
            dataManager: { label: '@dmpt-people-tab-data-manager', updateField: 'contributor_data_manager' },
            dataOwner: {
              label: '@dmpt-people-tab-data-owner',
              fieldNames: { email: 'dataowner_email', text_full_name: 'dataowner_name' },
            },
          },
          canEdit: {
            dataManager: ['dataManager', 'chiefInvestigator', 'dataOwner'],
            dataOwner: ['chiefInvestigator', 'dataOwner'],
            chiefInvestigator: ['chiefInvestigator'],
          },
        },
        hooks: {
          onCreate: {
            pre: [
              {
                function: 'sails.services.rdmpservice.assignPermissions',
                options: {
                  emailProperty: 'email',
                  editContributorProperties: [
                    'metadata.contributor_ci',
                    'metadata.contributor_data_manager',
                    'metadata.dataowner_email',
                  ],
                  viewContributorProperties: [
                    'metadata.contributor_ci',
                    'metadata.contributor_data_manager',
                    'metadata.contributor_supervisor',
                    'metadata.contributors',
                  ],
                  recordCreatorPermissions: 'view&edit',
                },
              },
            ],
          },
          onUpdate: {
            pre: [
              {
                function: 'sails.services.rdmpservice.assignPermissions',
                options: {
                  emailProperty: 'email',
                  editContributorProperties: [
                    'metadata.contributor_ci',
                    'metadata.contributor_data_manager',
                    'metadata.dataowner_email',
                  ],
                  viewContributorProperties: [
                    'metadata.contributor_ci',
                    'metadata.contributor_data_manager',
                    'metadata.contributor_supervisor',
                    'metadata.contributors',
                  ],
                  recordCreatorPermissions: 'view&edit',
                },
              },
            ],
          },
        },
      },
      dataPublication: {
        packageType: 'dataPublication',
        labels: { name: 'Data Publication', namePlural: 'Data Publications' },
        searchFilters: [
          { name: 'text_title', title: 'search-refine-title', type: 'exact', typeLabel: 'search-refine-contains' },
          {
            name: 'text_description',
            title: 'search-refine-description',
            type: 'exact',
            typeLabel: 'search-refine-contains',
          },
          {
            name: 'grant_number_name',
            title: 'search-refine-grant_number_name',
            type: 'facet',
            typeLabel: null,
            alwaysActive: true,
          },
          {
            name: 'finalKeywords',
            title: 'search-refine-keywords',
            type: 'facet',
            typeLabel: null,
            alwaysActive: true,
          },
          {
            name: 'workflow_stageLabel',
            title: 'search-refine-workflow_stageLabel',
            type: 'facet',
            typeLabel: null,
            alwaysActive: true,
          },
        ],
        hooks: {
          onCreate: {
            pre: [
              {
                function: 'sails.services.triggerservice.transitionWorkflow',
                options: {
                  triggerCondition:
                    "<%= _.isEqual(workflow.stage, 'queued') && metadata.embargoByDate?.toString() === 'true' %>",
                  targetWorkflowStageName: 'embargoed',
                  targetWorkflowStageLabel: 'Embargoed',
                  targetForm: 'dataPublication-1.0-embargoed',
                },
              },
              {
                function: 'sails.services.recordsservice.updateNotificationLog',
                options: {
                  name: 'Set Notification to Draft',
                  triggerCondition: "<%= typeof record.notification == 'undefined'%>",
                  flagName: 'notification.state',
                  flagVal: 'draft',
                  saveRecord: false,
                },
              },
              {
                function: 'sails.services.rdmpservice.assignPermissions',
                options: {
                  emailProperty: 'email',
                  editContributorProperties: ['metadata.creators'],
                  viewContributorProperties: ['metadata.creators'],
                  recordCreatorPermissions: 'view&edit',
                },
              },
              {
                function: 'sails.services.rdmpservice.stripUserBasedPermissions',
                options: {
                  triggerCondition:
                    "<%= record.workflow.stage=='published' ||  record.workflow.stage=='queued' || record.workflow.stage=='embargoed' %>",
                },
              },
              {
                function: 'sails.services.rdmpservice.restoreUserBasedPermissions',
                options: { triggerCondition: "<%= record.workflow.stage=='draft' %>" },
              },
            ],
            post: [
              {
                function: 'sails.services.emailservice.sendRecordNotification',
                options: {
                  triggerCondition:
                    "<%= record.notification != null && record.notification.state == 'draft' && record.workflow.stage == 'queued' %>",
                  to: '{{record.metadata.contributor_ci.email}},{{record.metadata.contributor_data_manager.email}},{{record.metadata.contributor_supervisor.email}}',
                  subject: 'A publication has been staged for publishing.',
                  template: 'publicationStaged',
                  onNotifySuccess: [
                    {
                      function: 'sails.services.emailservice.sendRecordNotification',
                      options: {
                        forceRun: true,
                        to: 'notifications-reviewer@dev.local',
                        subject: 'Data publication ready for review',
                        template: 'publicationReview',
                      },
                    },
                    {
                      function: 'sails.services.recordsservice.updateNotificationLog',
                      options: {
                        name: 'Set Notification to Emailed-Reviewing',
                        forceRun: true,
                        flagName: 'notification.state',
                        flagVal: 'emailed-reviewing',
                        logName: 'notification.log.reviewing',
                        saveRecord: true,
                      },
                    },
                  ],
                },
              },
              {
                function: 'sails.services.emailservice.sendRecordNotification',
                options: {
                  triggerCondition:
                    "<%= record.notification != null && record.notification.state == 'emailed-reviewing' && record.workflow.stage == 'published' %>",
                  to: '{{record.metadata.contributor_ci.email}},{{record.metadata.contributor_data_manager.email}},{{record.metadata.contributor_supervisor.email}},notifications-reviewer@dev.local,{{join (pluck record.metadata.creators "email") ","}}',
                  subject: 'A publication has been successfully published',
                  template: 'publicationPublished',
                  onNotifySuccess: [
                    {
                      function: 'sails.services.recordsservice.updateNotificationLog',
                      options: {
                        name: 'Set Notification to Emailed-Published',
                        forceRun: true,
                        flagName: 'notification.state',
                        flagVal: 'emailed-published',
                        logName: 'notification.log.published',
                        saveRecord: true,
                      },
                    },
                  ],
                },
              },
              {
                function: 'sails.services.doiservice.publishDoiTrigger',
                options: { forceRun: true, triggerCondition: "<%= record.workflow.stage=='draft' %>", event: 'draft' },
              },
            ],
          },
          onUpdate: {
            pre: [
              {
                function: 'sails.services.triggerservice.transitionWorkflow',
                options: {
                  triggerCondition:
                    "<%= _.isEqual(workflow.stage, 'published') && metadata.embargoByDate?.toString() === 'true' %>",
                  targetWorkflowStageName: 'embargoed',
                  targetWorkflowStageLabel: 'Embargoed',
                  targetForm: 'dataPublication-1.0-embargoed',
                },
              },
              {
                function: 'sails.services.recordsservice.updateNotificationLog',
                options: {
                  name: 'Set Notification to Draft',
                  triggerCondition: "<%= typeof record.notification == 'undefined'%>",
                  flagName: 'notification.state',
                  flagVal: 'draft',
                  saveRecord: false,
                },
              },
              {
                function: 'sails.services.rdmpservice.assignPermissions',
                options: {
                  emailProperty: 'email',
                  editContributorProperties: ['metadata.creators'],
                  viewContributorProperties: ['metadata.creators'],
                  recordCreatorPermissions: 'view&edit',
                },
              },
              {
                function: 'sails.services.rdmpservice.stripUserBasedPermissions',
                options: {
                  triggerCondition:
                    "<%= record.workflow.stage=='published' ||  record.workflow.stage=='queued' || record.workflow.stage=='embargoed' %>",
                },
              },
              {
                function: 'sails.services.rdmpservice.restoreUserBasedPermissions',
                options: { triggerCondition: "<%= record.workflow.stage=='draft' %>" },
              },
            ],
            post: [
              {
                function: 'sails.services.emailservice.sendRecordNotification',
                options: {
                  triggerCondition:
                    "<%= record.notification != null && record.notification.state == 'draft' && record.workflow.stage == 'queued' %>",
                  to: '{{record.metadata.contributor_ci.email}},{{record.metadata.contributor_data_manager.email}},{{record.metadata.contributor_supervisor.email}}',
                  subject: 'A publication has been staged for review.',
                  template: 'publicationStaged',
                  onNotifySuccess: [
                    {
                      function: 'sails.services.emailservice.sendRecordNotification',
                      options: {
                        forceRun: true,
                        to: 'notifications-reviewer@dev.local',
                        subject: 'Data publication ready for review',
                        template: 'publicationReview',
                      },
                    },
                    {
                      function: 'sails.services.recordsservice.updateNotificationLog',
                      options: {
                        name: 'Set Notification to Emailed-Reviewing',
                        forceRun: true,
                        flagName: 'notification.state',
                        flagVal: 'emailed-reviewing',
                        logName: 'notification.log.reviewing',
                        saveRecord: true,
                      },
                    },
                  ],
                },
              },
              {
                function: 'sails.services.emailservice.sendRecordNotification',
                options: {
                  triggerCondition:
                    "<%= record.notification != null && record.notification.state == 'emailed-reviewing' && record.workflow.stage == 'published' %>",
                  to: '{{record.metadata.contributor_ci.email}},{{record.metadata.contributor_data_manager.email}},{{record.metadata.contributor_supervisor.email}},notifications-reviewer@dev.local,{{join (pluck record.metadata.creators "email") ","}}',
                  subject: 'A publication has been successfully published',
                  template: 'publicationPublished',
                  onNotifySuccess: [
                    {
                      function: 'sails.services.recordsservice.updateNotificationLog',
                      options: {
                        name: 'Set Notification to Emailed-Published',
                        forceRun: true,
                        flagName: 'notification.state',
                        flagVal: 'emailed-published',
                        logName: 'notification.log.published',
                        saveRecord: true,
                      },
                    },
                  ],
                },
              },
              {
                function: 'sails.services.doiservice.updateDoiTriggerSync',
                options: { forceRun: true, triggerCondition: "<%= record.workflow.stage=='draft' %>", event: 'draft' },
              },
            ],
          },
        },
      },
      'existing-locations': {
        searchable: false,
        packageType: 'workspace',
        packageName: 'existing-locations',
        searchFilters: [
          { name: 'text_title', title: 'search-refine-title', type: 'exact', typeLabel: 'search-refine-contains' },
          {
            name: 'text_description',
            title: 'search-refine-description',
            type: 'exact',
            typeLabel: 'search-refine-contains',
          },
        ],
        hooks: {
          onCreate: {
            pre: [],
            postSync: [{ function: 'sails.services.rdmpservice.addWorkspaceToRecord', options: {} }],
          },
        },
      },
      concurrencyTest: {
        packageType: 'concurrencyTest',
        searchable: false,
        concurrentModification: { mode: 'strict' },
      },
      party: {
        packageType: 'party',
        dashboard: { showAdminSideBar: true },
        hooks: {
          onCreate: {
            pre: [
              {
                function: 'sails.services.rdmpservice.runTemplates',
                options: {
                  parseObject: false,
                  templates: [
                    {
                      field: 'metadata.fullName',
                      template:
                        "<%= _.get(record, 'metadata.givenName', '') + ' ' + _.get(record, 'metadata.surname', '') %>",
                    },
                    {
                      field: 'metadata.l_fullName',
                      template: "<%= _.toLower(_.get(record, 'metadata.fullName', '')) %>",
                    },
                  ],
                },
              },
            ],
          },
          onUpdate: {
            pre: [
              {
                function: 'sails.services.rdmpservice.runTemplates',
                options: {
                  parseObject: false,
                  templates: [
                    {
                      field: 'metadata.fullName',
                      template:
                        "<%= _.get(record, 'metadata.givenName', '') + ' ' + _.get(record, 'metadata.surname', '') %>",
                    },
                    {
                      field: 'metadata.l_fullName',
                      template: "<%= _.toLower(_.get(record, 'metadata.fullName', '')) %>",
                    },
                  ],
                },
              },
            ],
          },
        },
      },
    },
  },
  {
    workflow: {
      'pw-12-conflict-resolution': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-12-conflict-resolution-1.0-draft',
          },
          starting: true,
        },
      },
      'pw-11-transport-validation': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-11-transport-validation-1.0-draft',
          },
          starting: true,
        },
      },
      'pw-10-save-completions': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-10-save-completions-1.0-draft',
          },
          starting: true,
        },
      },
      'pw-09-rapid-save-retry': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-09-rapid-save-retry-1.0-draft',
          },
          starting: true,
        },
      },
      'pw-08-save-busy': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-08-save-busy-1.0-draft',
          },
          starting: true,
        },
      },
      'pw-07-date-control': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-07-date-control-1.0-draft',
          },
          starting: true,
        },
      },
      'pw-07-date-writeback': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-07-date-writeback-1.0-draft',
          },
          starting: true,
        },
      },
      'pw-06-accordion': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-06-accordion-1.0-draft',
          },
          starting: true,
        },
      },
      'pw-05-validation-focus': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-05-validation-focus-1.0-draft',
          },
          starting: true,
        },
      },
      'pw-05-nested-focus': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-05-nested-focus-1.0-draft',
          },
          starting: true,
        },
      },
      'pw-04-early-lookup': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-04-early-lookup-1.0-draft',
          },
          starting: true,
        },
      },
      'pw-03-source': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-03-source-1.0-draft',
          },
          starting: true,
        },
      },
      'pw-03-logical-row': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-03-logical-row-1.0-draft',
          },
          starting: true,
        },
      },
      'pw-02-calculations': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-02-calculations-1.0-draft',
          },
          starting: true,
        },
      },
      'pw-02-validation': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-02-validation-1.0-draft',
          },
          starting: true,
        },
      },
      'pw-02-nested': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-02-nested-1.0-draft',
          },
          starting: true,
        },
      },
      'pw-01-expression-chaining': {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'pw-01-expression-chaining-1.0-draft',
          },
          starting: true,
        },
      },
      rdmp: {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin', 'Librarians'], editRoles: ['Admin', 'Librarians'] },
            form: 'default-1.0-draft',
          },
          starting: true,
        },
      },
      dataRecord: {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin', 'Librarians'], editRoles: ['Admin', 'Librarians'] },
            form: 'dataRecord-1.0-draft',
          },
          starting: true,
        },
      },
      dataPublication: {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin', 'Librarians'], editRoles: ['Admin', 'Librarians'] },
            form: 'dataPublication-1.0-draft',
            displayIndex: 1,
          },
          starting: true,
        },
        queued: {
          config: {
            workflow: { stage: 'queued', stageLabel: 'Queued For Review' },
            authorization: { viewRoles: ['Admin', 'Librarians'], editRoles: ['Admin', 'Librarians'] },
            form: 'dataPublication-1.0-queued',
            displayIndex: 2,
          },
        },
        embargoed: {
          config: {
            workflow: { stage: 'embargoed', stageLabel: 'Embargoed' },
            authorization: { viewRoles: ['Admin', 'Librarians'], editRoles: ['Admin', 'Librarians'] },
            form: 'dataPublication-1.0-embargoed',
            displayIndex: 3,
          },
        },
        published: {
          config: {
            workflow: { stage: 'published', stageLabel: 'Published' },
            authorization: { viewRoles: ['Admin', 'Librarians'], editRoles: ['Admin'] },
            form: 'dataPublication-1.0-published',
            displayIndex: 6,
          },
        },
        retired: {
          config: {
            workflow: { stage: 'retired', stageLabel: 'Retired' },
            authorization: { viewRoles: ['Admin', 'Librarians'], editRoles: ['Admin'] },
            form: 'dataPublication-1.0-retired',
            displayIndex: 7,
          },
        },
      },
      'existing-locations': {
        'existing-locations-draft': {
          config: {
            workflow: { stage: 'existing-locations-draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin', 'Librarians'], editRoles: ['Admin', 'Librarians'] },
            form: 'existing-locations-1.0-draft',
            dashboard: {
              table: {
                rowConfig: [
                  {
                    title: '@workspace-name',
                    variable: 'metadata.title',
                    template: '{{metadata.title}}',
                    initialSort: 'desc',
                  },
                  {
                    title: '@workspace-type',
                    variable: 'metadata.storage_type',
                    template: '{{metadata.storage_type}}',
                  },
                  {
                    title: '@related-rdmp-title',
                    variable: 'metadata.rdmpOid',
                    template:
                      "<a href='{{rootContext}}/{{branding}}/{{portal}}/record/view/{{metadata.rdmpOid}}'>{{metadata.rdmpTitle}}</a>",
                  },
                ],
              },
            },
          },
          starting: true,
        },
      },
      concurrencyTest: {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] },
            form: 'generated-view-only',
          },
          starting: true,
        },
      },
      party: {
        draft: {
          config: {
            workflow: { stage: 'draft', stageLabel: 'Draft' },
            authorization: { viewRoles: ['Admin', 'Librarians'], editRoles: ['Admin', 'Librarians'] },
            form: 'generated-view-only',
            dashboard: {
              table: {
                rowConfig: [
                  {
                    title: 'Party Name',
                    variable: 'metadata.fullName',
                    template:
                      "<a href='{{rootContext}}/{{branding}}/{{portal}}/record/view/{{oid}}'>{{metadata.fullName}}</a>",
                    initialSort: 'desc',
                  },
                  {
                    title: 'Party Email',
                    variable: 'metadata.email',
                    template: '{{metadata.email}}',
                    initialSort: 'desc',
                  },
                  {
                    title: 'header-created',
                    variable: 'metaMetadata.createdOn',
                    template: '{{formatDateLocale dateCreated "DATETIME_MED"}}',
                    initialSort: 'desc',
                  },
                  {
                    title: 'header-modified',
                    variable: 'metaMetadata.lastSaveDate',
                    template: '{{formatDateLocale dateModified "DATETIME_MED"}}',
                    initialSort: 'desc',
                  },
                ],
              },
            },
          },
          starting: true,
        },
      },
    },
  },
  {
    workspacetype: {
      'existing-locations': {
        name: 'existing-locations',
        label: '@existing-locations-label',
        subtitle: '@existing-locations-label',
        description: '@existing-locations-description',
        logo: '/images/blank.png',
      },
    },
  },
  {
    agendaQueue: {
      jobs: {
        'PDFService-CreatePDF': {
          fnName: 'rdmpservice.queuedTriggerSubscriptionHandler',
          options: { lockLifetime: 120000, lockLimit: 1, concurrency: 1 },
        },
      },
    },
  },
  {
    pdfgen: {
      token: '',
      appUrlOverride: '',
      pdfPrefix: 'pdf',
      readinessStrategy: 'networkIdle',
      readinessTimeout: 60000,
      networkIdleTime: 2000,
      waitForSelector: '',
      waitForFunction: '',
      enableChromeLogging: false,
      maxRetries: 2,
      retryDelayMs: 5000,
      retryBackoffMultiplier: 2,
      PDFOptions: {},
    },
  },
  { record: { datastreamService: 'standarddatastreamservice' } },
  {
    storage: {
      serviceName: 'mongostorageservice',
      mongodb: {
        indices: [
          { key: { harvestId: 1 } },
          { key: { harvestId: 1, 'metaMetadata.brandId': 1, 'metaMetadata.type': 1 } },
          { key: { dateCreated: 1 } },
          { key: { dateCreated: -1 } },
          { key: { lastSaveDate: 1 } },
          { key: { lastSaveDate: -1 } },
          { key: { 'metaMetadata.brandId': 1 } },
          { key: { 'metaMetadata.type': 1 } },
          { key: { 'metaMetadata.createdOn': 1 } },
          { key: { 'metaMetadata.createdOn': -1 } },
          { key: { 'metaMetadata.lastSaveDate': 1 } },
          { key: { 'metaMetadata.lastSaveDate': -1 } },
          { key: { redboxOid: 1 }, unique: true },
        ],
        deletedRecordIndices: [
          { key: { redboxOid: 1 }, unique: true },
          { key: { lifecycleState: 1, 'lifecycleOperation.requestId': 1 } },
          { key: { 'deletedRecordMetadata.metaMetadata.brandId': 1, redboxOid: 1 } },
          { key: { brandId: 1, redboxOid: 1 } },
        ],
        recordIdentityIndices: [{ key: { redboxOid: 1 }, unique: true }],
      },
    },
  },
  { ng2: { force_bundle: false, use_bundled: false } },
  { appmode: { bootstrapAlways: false } },
  { auth: { hiddenUsers: [], hiddenRoles: [] } },
  { branding: {} },
  { branding: {} },
  { ng2: { use_bundled: false, apps: {} } },
  { auth: { defaultBrand: 'default' } },
  {
    record: {
      attachments: { store: 'file', path: '/uploads/attachments', file: { directory: '/tmp/redbox-test-attachments' } },
      diskSpaceThreshold: 100,
      mongodbDisk: '/legacy/mongodb-disk',
    },
  },
  { auth: { loginPath: 'login', postLogoutRedir: '/logout-success' } },
  { auth: { loginPath: '/login', postLogoutRedir: '/logout-success' } },
  { record: { attachments: { file: { directory: '/tmp' } } } },
  { recordSchema: { enabled: true } },
  { search: { serviceName: 'solrsearchservice' } },
  { record: { search: { returnFields: ['id', 'title'] } } },
  { datastores: { mongodb: { maxPoolSize: 3 }, redboxStorage: { maxPoolSize: 3 } } },
  { datastores: { mongodb: {}, redboxStorage: {} } },
  { branding: { historyMaxVersions: 3 } },
  { branding: { typefaceFaceMaxBytes: -5 } },
  { auth: { defaultBrand: 'default', defaultPortal: 'portal' } },
  { auth: { defaultBrand: 'default', defaultPortal: 'portal' } },
  { auth: { defaultBrand: 'default', defaultPortal: 'portal' } },
  { auth: { defaultBrand: 'default', defaultPortal: 'portal' } },
  {
    companion: {
      secret: 'synthetic-configuration-example-for-offline-tests',
      attachmentSecret: 'synthetic-configuration-example-for-offline-tests',
      attachmentSecretHeader: 'x-companion-secret',
      attachmentLocalOnly: true,
    },
  },
  { i18n: { next: { init: { supportedLngs: ['en', 'de'] } } } },
  { i18n: { next: { init: { supportedLngs: ['en', 'de'] } } } },
  {
    agendaQueue: {
      options: { backend: 'sqs', sqs: { queueUrl: 'http://localstack:4566/queue/jobs', region: 'ap-southeast-2' } },
      jobs: {
        'default-job': { fnName: 'testservice.defaultJob' },
        'override-job': { fnName: 'testservice.overrideJob', backend: 'mongodb' },
      },
    },
  },
  {
    agendaQueue: {
      options: { backend: 'sqs', sqs: { queueUrl: 'http://localstack:4566/queue/jobs', region: 'ap-southeast-2' } },
      jobs: { 'sqs-job': { fnName: 'testservice.process' } },
    },
  },
  {
    agendaQueue: {
      options: { backend: 'mongodb', collection: 'agendaJobs' },
      jobs: {
        'history-job': {
          fnName: 'testservice.process',
          backend: 'mongodb',
          schedule: { method: 'every', intervalOrSchedule: '5 minutes' },
        },
      },
    },
  },
  {
    agendaQueue: {
      options: { backend: 'sqs', sqs: { queueUrl: 'http://localstack:4566/queue/jobs', region: 'ap-southeast-2' } },
      jobs: {
        'sqs-recurring-job': {
          fnName: 'testservice.process',
          schedule: { method: 'every', intervalOrSchedule: '5 minutes' },
        },
      },
    },
  },
  { branding: {} },
  { auth: { defaultBrand: 'default', defaultPortal: 'portal' } },
  { branding: { variableAllowList: ['primary', 'secondary'], previewTtlSeconds: 300 } },
  { auth: { defaultBrand: 'default', defaultPortal: 'portal' } },
  { branding: {} },
  { branding: {} },
  { custom_cache: { cacheExpiry: 3600, checkPeriod: 600 } },
  { custom_cache: { cacheExpiry: 60 } },
  { auth: { defaultBrand: 'default' } },
  { brandingConfigurationDefaults: { feature: { enabled: true } } },
  {
    auth: {
      defaultBrand: 'default',
      defaultPortal: 'portal',
      roles: [{ name: 'Admin' }, { name: 'Maintainer' }, { name: 'Researcher' }, { name: 'Guest' }],
    },
  },
  {
    brandingConfigurationDefaults: {
      doiPublishing: {
        connection: { username: 'user', password: 'synthetic-configuration-example-for-offline-tests' },
      },
    },
  },
  { record: { form: { svgMaxBytes: 1048576 } } },
  {
    dompurify: {
      defaultProfile: 'svg',
      globalSettings: {},
      profiles: {
        svg: {
          USE_PROFILES: { svg: true, svgFilters: true },
          ALLOWED_TAGS: [
            'svg',
            'path',
            'circle',
            'rect',
            'line',
            'polygon',
            'polyline',
            'ellipse',
            'g',
            'defs',
            'use',
            'text',
            'tspan',
          ],
          ALLOWED_ATTR: [
            'viewBox',
            'd',
            'fill',
            'stroke',
            'cx',
            'cy',
            'r',
            'x',
            'y',
            'width',
            'height',
            'transform',
            'id',
            'class',
          ],
        },
        html: { USE_PROFILES: { html: true } },
        minimal: { ALLOWED_TAGS: ['b', 'i', 'em', 'strong', 'p'] },
      },
    },
  },
  {
    emailnotification: {
      defaults: {
        subject: 'Default Subject',
        from: 'default@example.com',
        format: 'text',
        cc: '',
        bcc: '',
        otherSendOptions: {},
      },
      settings: { enabled: true, templateDir: '/app/templates/', serverOptions: { jsonTransport: true } },
      templates: { 'test-template': { subject: 'Template Subject' } },
    },
  },
  { form: { prehydrate: { enabled: true, maxVocabSelections: 50 } } },
  {
    vocab: {
      external: { testProvider: { url: 'https://external.example.com/search?q=${query}', method: 'get', options: {} } },
      services: {
        testLookup: {
          serviceName: 'LookupTestService',
          methodName: 'lookupPeople',
          options: { includeInactive: true },
        },
        dataciteDois: {
          serviceName: 'DoiService',
          methodName: 'lookupDataciteDois',
          options: {
            baseUrl: 'https://api.datacite.org',
            timeoutMs: 10000,
            maxRows: 25,
            defaultParams: { 'disable-facets': true, state: 'findable', sort: 'relevance' },
            fields: ['doi', 'titles', 'publisher', 'publicationYear', 'types', 'url'],
            valueField: 'doi',
            includeRaw: true,
            allowEmptySearch: false,
          },
        },
      },
      queries: {
        'db-source': {
          querySource: 'database',
          databaseQuery: { queryName: 'test-query' },
          queryField: { type: 'text', property: 'text_field' },
          userQueryFields: [{ property: 'user_field', userValueProperty: 'username' }],
        },
        'solr-source': {
          querySource: 'solr',
          searchQuery: { baseQuery: 'q=*:*', searchCore: 'core1' },
          queryField: { type: 'text', property: 'text_field' },
          userQueryFields: [{ property: 'user_field', userValueProperty: 'username' }],
        },
      },
    },
  },
  { search: { serviceName: 'solrsearchservice' } },
  { appmode: { bootstrapAlways: false } },
  { i18n: { next: { init: { supportedLngs: ['en', 'fr'], ns: ['translation'] } } } },
  { storage: { serviceName: 'mongostorageservice' } },
  { storage: { serviceName: 'mongostorageservice' } },
  {
    emailnotification: {
      settings: { enabled: true, templateDir: 'views/emailTemplates/' },
      defaults: { subject: 'Test', from: 'test@example.com', format: 'html' },
    },
  },
  { namedQuery: { supportedCollections: ['record', 'user'] } },
  { appmode: { bootstrapAlways: false } },
  { auth: { defaultBrand: 'default', defaultPortal: 'portal' } },
  { appmode: { workspaces: true, dataPublication: true } },
  { orcid: { url: 'https://pub.orcid.org' } },
  { record: { api: { search: { method: 'GET' } } } },
  { record: { processRecordCountersLogLevel: 'verbose', maxUploadSize: 100 } },
  {
    record: {
      processRecordCountersLogLevel: 'verbose',
      checkTotalSizeOfFilesInRecordLogLevel: 'verbose',
      maxUploadSize: 1073741824,
    },
  },
  {
    record: {
      baseUrl: { redbox: 'http://localhost:9000' },
      api: { info: { url: '/info', method: 'GET' }, search: { url: '/search', method: 'GET' } },
      auditing: { enabled: true, recordAuditJobName: 'RecordAudit' },
      datastreamService: 'datastreamservice',
    },
  },
  { storage: { serviceName: 'mongostorageservice' } },
  { search: { serviceName: 'solrsearchservice' } },
  { redbox: { apiKey: 'synthetic-configuration-example-for-offline-tests' } },
  { jsonld: { addJsonLdContext: false, contexts: {} } },
  { workflow: {} },
  { search: { serviceName: 'solrsearchservice' } },
  { emailnotification: { settings: { templateDir: '/missing-service-test/' } } },
  { emailnotification: { defaults: {}, templates: {} } },
  { solr: { cores: { default: { options: { core: 'redbox', host: 'localhost', port: 8983 } } } } },
  { auth: { roles: [{ name: 'Admin' }, { name: 'Maintainer' }, { name: 'Researcher' }, { name: 'Guest' }] } },
  { vocab: { rva: { baseUrl: 'https://example.org/rva' } } },
  { auth: { defaultBrand: 'default' } },
  { record: { auditing: { enabled: true, recordAuditJobName: 'audit' } } },
  { auth: {} },
  { auth: { postLogoutRedir: '/home' } },
  { datastores: { mongodb: {} } },
  {
    solr: {
      cores: {
        default: {
          options: { host: 'localhost', port: 8983, core: 'redbox', https: false },
          schema: {},
          initSchemaFlag: { name: '_schema_init_flag', type: 'string' },
          preIndex: {
            move: [{ source: 'metadata', dest: '' }],
            copy: [{ source: 'redboxOid', dest: 'storage_id' }],
            jsonString: [],
            template: [],
            flatten: { options: { delimiter: '_', safe: true }, special: [] },
          },
        },
      },
      maxWaitTries: 3,
      waitTime: 1000,
      createOrUpdateJobName: 'SolrAddOrUpdate',
      deleteJobName: 'SolrDelete',
      clientSleepTimeMillis: 100,
    },
  },
  {
    solr: {
      cores: {
        default: {
          options: { host: 'localhost', port: 8983, core: 'redbox', https: false },
          initSchemaFlag: { name: 'flag' },
          preIndex: { move: [], copy: [], jsonString: [], template: [], flatten: { options: {}, special: [] } },
        },
      },
    },
  },
  {
    storage: {
      serviceName: 'standarddatastreamservice',
      defaultDisk: 'primary',
      stagingDisk: 'staging',
      primaryDisk: 'primary',
      disks: {},
    },
  },
  { record: { attachments: { file: { directory: '/tmp/staging' } } } },
  {
    storage: {
      serviceName: 'standarddatastreamservice',
      defaultDisk: 'primary',
      stagingDisk: 'staging',
      primaryDisk: 'primary',
      disks: {
        staging: { driver: 'fs', config: { root: '/tmp/test-staging' } },
        primary: { driver: 'fs', config: { root: '/tmp/test-primary' } },
      },
    },
  },
  {
    i18n: {
      next: {
        init: { fallbackLng: ['en'], supportedLngs: ['en', 'de', 'fr'], ns: ['translation'], defaultNS: 'translation' },
      },
    },
  },
  {
    auth: {
      roles: [{ name: 'Admin' }, { name: 'Maintainer' }, { name: 'Researcher' }, { name: 'Guest' }],
      postLogoutRedir: '/logout',
    },
  },
  { auth: { defaultBrand: 'default' } },
  {
    workspacetype: {
      gitlab: {
        name: 'gitlab',
        label: 'GitLab',
        subtitle: 'Git Repository',
        description: 'GitLab workspace for code repositories',
        logo: '/assets/images/gitlab.png',
        externallyProvisioned: true,
      },
      omero: {
        name: 'omero',
        label: 'OMERO',
        subtitle: 'Image Repository',
        description: 'OMERO workspace for microscopy images',
        logo: '/assets/images/omero.png',
        externallyProvisioned: false,
      },
    },
  },
  { datastores: { mongodb: {} } },
  { custom_cache: { cacheExpiry: 3600, checkPeriod: 600 } },
  {
    auth: {
      defaultBrand: 'default',
      defaultPortal: 'portal',
      roles: [{ name: 'Admin' }, { name: 'Maintainer' }, { name: 'Researcher' }, { name: 'Guest' }],
    },
  },
  { figshareDev: { enabled: false, mode: 'live' } },
  { custom_cache: { cacheExpiry: 3600, checkPeriod: 600 } },
  {
    auth: {
      defaultBrand: 'default',
      defaultPortal: 'portal',
      roles: [{ name: 'Admin' }, { name: 'Maintainer' }, { name: 'Researcher' }, { name: 'Guest' }],
    },
  },
  { brandingConfigurationDefaults: {} },
  {
    auth: {
      rules: [
        { path: '/:branding/:portal/api/custom', role: 'Readers', can_read: true },
        { path: '/:branding/:portal/api/custom', role: 'Editors', can_update: true },
      ],
    },
  },
  { auth: { rules: [{ path: '/:branding/:portal/api/users', role: 'DocsRole', can_read: true }] } },
  { auth: { defaultBrand: 'default' } },
  { datastores: { mongodb: {}, redboxStorage: {} } },
  { datastores: { mongodb: { url: 'mongodb://fixture/recovery' } } },
  { datastores: { mongodb: { url: 'mongodb://fixture/core' }, redboxStorage: { url: 'mongodb://fixture/storage' } } },
  { datastores: { mongodb: { url: 'mongodb://fixture/core' } } },
  { datastores: { mongodb: { url: 'mongodb://fixture/unit' } } },
  { record: { form: {} } },
  {
    dompurify: {
      profiles: { html: { USE_PROFILES: { html: true } }, svg: { USE_PROFILES: { svg: true } } },
      defaultProfile: 'html',
    },
  },
  {
    record: {
      contextVariables: {
        '@user_name': { source: 'request', type: 'user', field: 'name' },
        '@branding': { source: 'request', type: 'session', field: 'branding' },
        '@oid': { source: 'request', type: 'param', field: 'oid' },
        '@referrer_rdmp': { source: 'request', type: 'header', field: 'referer', parseUrl: true, searchParams: 'rdmp' },
        '@record': { source: 'record' },
      },
    },
  },
  { auth: { defaultBrand: 'default' } },
  { record: { datastreamService: 'standarddatastreamservice', attachments: { stageDir: '/tmp' } } },
  {
    agendaQueue: {
      options: { backend: 'mongodb' },
      jobs: { 'SolrSearchService-CreateOrUpdateIndex': { fnName: 'solrsearchservice.createOrUpdateIndex' } },
    },
  },
  { datastores: { redboxStorage: {} } },
  {
    storage: {
      mongodb: {
        indices: [{ key: { redboxOid: 1 } }],
        deletedRecordIndices: [{ key: { lifecycleState: 1, 'lifecycleOperation.requestId': 1 } }],
      },
    },
  },
  { record: { export: { maxRecords: 2 } } },
  { storage: { mongodb: { indices: [] } } },
  { record: { export: { maxRecords: 10 } } },
  { auth: { defaultBrand: 'default' } },
  { brandingConfigurationDefaults: {} },
] satisfies readonly PartialData<PortalConfiguration>[];

// Persisted queue and record-type conversion cases, separate from the ordered
// configuration ledger. Unknown names and opaque values are intentional inputs.
export const historicalRecordHooks = Object.freeze({
  opaqueTemplate: 'sails.services.opaque.template',
  createPdf: 'sails.services.pdfservice.createPDF',
  unsupportedPrivate: 'sails.services.private.unsupported',
  unknown: 'sails.services.unknown',
  notify: 'sails.services.emailservice.sendRecordNotification',
  updateLog: 'sails.services.recordsservice.updateNotificationLog',
  assignPermissions: 'sails.services.rdmpservice.assignPermissions',
  runHooksSync: 'sails.services.triggerservice.runHooksSync',
  opaqueLiteral: 'sails.services.opaque.template.literal',
  unknownPrivate: 'sails.services.private.unknown',
  queueTrigger: 'sails.services.rdmpservice.queueTriggerCall',
  unknownNested: 'sails.services.unknown.private',
  triggerPrefix: 'sails.services.triggerservice',
  inheritedTrigger: 'sails.services.triggerservice.toString',
} as const);

// Persisted action identity and inherited-name rejection inputs. Never invoke these names.
export const historicalActionNames = Object.freeze({
  persistedAction: 'sails.services.example.run',
  inheritedEmail: 'sails.services.emailservice.toString',
} as const);
