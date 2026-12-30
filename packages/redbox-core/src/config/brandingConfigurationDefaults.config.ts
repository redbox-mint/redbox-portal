/**
 * Branding Configuration Defaults Interface
 * (configuration.brandingConfigurationDefaults and configuration.auth)
 *
 * Default configuration for per-brand settings including auth, menus, panels.
 */

import { DEFAULT_ADMIN_SIDEBAR_CONFIG, type AdminSidebarConfigData } from '../configmodels/AdminSidebarConfig.js';
import type { DoiPublishingConfigData } from '../configmodels/DoiPublishing.js';
import type { RaidPublishingConfigData } from '../configmodels/RaidPublishing.js';
import { raid } from './raid.config.js';
import { OniPublishing, type OniPublishingConfigData } from '../configmodels/OniPublishing.js';

export interface UserPostHookConfig {
  /** Deadline in milliseconds for each regular post hook. Defaults to 30000. */
  postHookTimeoutMs?: number;
}

export interface BrandAuthLocalConfig extends UserPostHookConfig {
  usernameField: string;
  passwordField: string;
  default?: {
    adminUser: string;
    adminPw: string;
    email: string;
  };
  templatePath: string;
  postLoginRedir: string;
  hooks?: Record<string, unknown>;
}

export interface BrandAuthAafConfig extends UserPostHookConfig {
  /** AAF authentication request URL rendered by the login page. */
  loginUrl?: string;
  defaultRole: string;
  attributesField: string;
  usernameField: string;
  postLoginRedir: string;
  opts: Record<string, unknown>;
  templatePath: string;
}

export interface BrandOidcClaimRequest {
  essential?: boolean;
  value?: string | number | boolean;
  values?: (string | number | boolean)[];
}

export interface BrandAuthOidcConfig extends UserPostHookConfig {
  identifier?: string;
  debugMode?: boolean;
  discoverAttemptsMax?: number;
  discoverFailureSleep?: number;
  defaultRole?: string;
  postLoginRedir?: string;
  claimMappings?: Record<string, string>;
  /** Use tokenset_claims to read identity claims directly from the token set. */
  userInfoSource?: string;
  claimMappingOptions?: {
    /** Lowercase the mapped username before looking up or creating the user. */
    usernameToLowercase?: boolean;
  };
  opts: {
    issuer: string | { issuer: string; [key: string]: unknown };
    client: {
      client_id: string;
      client_secret?: string;
      redirect_uris?: string[];
      post_logout_redirect_uris?: string[];
    };
    params?: {
      claims?: {
        userinfo?: Record<string, BrandOidcClaimRequest | null>;
        id_token?: Record<string, BrandOidcClaimRequest | null>;
      };
      scope?: string;
    };
  };
  templatePath?: string;
}

export interface BrandAuthConfig {
  defaultRole: string;
  active: string[];
  local: BrandAuthLocalConfig;
  aaf: BrandAuthAafConfig;
  oidc: BrandAuthOidcConfig | BrandAuthOidcConfig[];
}

export interface MenuItemConfig {
  id?: string;
  labelKey: string;
  href: string;
  requiresAuth?: boolean;
  hideWhenAuth?: boolean;
  requiredRoles?: string[];
  visibleWhenTranslationExists?: boolean;
  children?: MenuItemConfig[];
}

export interface BrandingMenuConfig {
  items: MenuItemConfig[];
  showSearch: boolean;
}

export interface HomePanelItemConfig {
  id?: string;
  labelKey: string;
  href: string;
}

export interface BrandingHomePanelConfig {
  id?: string;
  titleKey: string;
  iconClass: string;
  columnClass?: string;
  items: HomePanelItemConfig[];
}

export interface BrandingHomePanelsConfig {
  panels: BrandingHomePanelConfig[];
}

export interface AdminSidebarItemConfig {
  id?: string;
  labelKey: string;
  href: string;
}

export interface AdminSidebarSectionConfig {
  id: string;
  titleKey: string;
  defaultExpanded?: boolean;
  requiredRoles?: string[];
  items: AdminSidebarItemConfig[];
}

export type BrandingAdminSidebarConfig = AdminSidebarConfigData;

export interface PathRuleConfig {
  path: string;
  role: string;
  can_update?: boolean;
  can_read?: boolean;
}

export interface AuthRoleConfig {
  name: string;
}

export interface AuthBootstrapConfig {
  roles: AuthRoleConfig[];
  rules: PathRuleConfig[];
  defaultBrand: string;
  defaultPortal: string;
  loginPath: string;
  hiddenRoles: string[];
  hiddenUsers: string[];
  postLogoutRedir: string;
  /** Explicit trusted origins for identity-provider logout redirects. */
  logoutOrigins?: string[];
}

export interface BrandingConfigurationDefaultsConfig {
  auth: BrandAuthConfig;
  menu: BrandingMenuConfig;
  homePanels: BrandingHomePanelsConfig;
  adminSidebar: BrandingAdminSidebarConfig;
  /** Validated by the adapter so incomplete OAuth configuration can be diagnosed on the setup page. */
  mcp?: Record<string, unknown>;
  mcpSetup?: Record<string, unknown>;
  doiPublishing?: DoiPublishingConfigData;
  figsharePublishing?: import('../configmodels/FigsharePublishing.js').FigsharePublishingConfigOverrides;
  raidPublishing?: RaidPublishingConfigData;
  oniPublishing?: OniPublishingConfigData;
}

/**
 * Default brand auth config - used when brand-specific config is not set
 */
const defaultBrandAuthConfig: BrandAuthConfig = {
  defaultRole: 'Guest',
  active: [],
  local: {
    usernameField: 'username',
    passwordField: 'password',
    default: {
      adminUser: 'admin',
      adminPw: 'rbadmin',
      email: 'admin@redboxresearchdata.com.au',
    },
    templatePath: 'local.ejs',
    postLoginRedir: 'researcher/home',
    hooks: {
      onCreate: { pre: [], post: [] },
      onUpdate: { pre: [], post: [] },
    },
  },
  aaf: {
    defaultRole: 'Researcher',
    attributesField: 'https://aaf.edu.au/attributes',
    usernameField: 'sub',
    postLoginRedir: 'researcher/home',
    opts: {
      jsonWebTokenOptions: {
        issuer: 'https://rapid.aaf.edu.au',
        ignoreNotBefore: true,
        clockTolerance: 120,
      },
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
      client: {
        client_id: '',
        client_secret: '',
        redirect_uris: [''],
        post_logout_redirect_uris: [''],
      },
      params: {
        scope: 'openid email profile',
      },
    },
    templatePath: 'openidconnect.ejs',
  },
};

/**
 * Minimal default menu configuration. Demo and portal-specific navigation is
 * supplied by hooks or per-brand configuration.
 */
const defaultMenuConfig: BrandingMenuConfig = {
  items: [
    {
      id: 'home-auth',
      labelKey: 'menu-home',
      href: '/researcher/home',
      requiresAuth: true,
    },
    {
      id: 'admin',
      labelKey: 'menu-admin',
      href: '/admin',
      requiresAuth: true,
      requiredRoles: ['Admin', 'Librarians'],
    },
    {
      id: 'home-anon',
      labelKey: 'menu-home',
      href: '/home',
      requiresAuth: false,
      hideWhenAuth: true,
    },
  ],
  showSearch: true,
};

/**
 * Core has no default home panels. Demo and portal-specific home panels are
 * supplied by hooks or per-brand configuration.
 */
const defaultHomePanelsConfig: BrandingHomePanelsConfig = {
  panels: [],
};

const DEFAULT_DOI_BASE_URL = 'https://api.test.datacite.org';
const DEFAULT_DOI_USERNAME = '';
const DEFAULT_DOI_PASSWORD = '';

/**
 * Default DOI publishing configuration.
 * This is the canonical runtime baseline for brands that have not saved a DOI override.
 * Demo-specific profiles (dataPublication) are provided by redbox-hook-dev.
 */
const defaultDoiPublishingConfig: DoiPublishingConfigData = {
  enabled: true,
  defaultProfile: '',
  connection: {
    baseUrl: DEFAULT_DOI_BASE_URL,
    username: DEFAULT_DOI_USERNAME,
    password: DEFAULT_DOI_PASSWORD,
    timeoutMs: 30000,
    retry: {
      maxAttempts: 3,
      baseDelayMs: 500,
      maxDelayMs: 4000,
      retryOnStatusCodes: [408, 429, 500, 502, 503, 504],
      retryOnMethods: ['get', 'put', 'patch', 'delete'],
    },
  },
  operations: {
    createEvent: 'publish',
    updateEvent: 'publish',
    allowDeleteDraft: true,
    allowStateChange: true,
  },
  profiles: {},
};

const defaultRaidPublishingConfig: RaidPublishingConfigData = {
  enabled: true,
  connection: {
    baseUrl: raid.basePath,
    token: raid.token,
    timeoutMs: 30000,
    oauth: {
      url: raid.oauth.url,
      clientId: raid.oauth.client_id,
      username: raid.oauth.username,
      password: raid.oauth.password,
      timeoutMs: 10000,
      expirySkewMs: 30000,
    },
    retry: {
      maxAttempts: 3,
      baseDelayMs: 500,
      maxDelayMs: 10000,
      jitter: true,
      retryOnStatusCodes: [408, 425, 429, 500, 502, 503, 504],
    },
  },
  durableRetry: {
    jobName: raid.retryJobName,
    schedule: raid.retryJobSchedule,
    maxAttempts: raid.retryJobMaxAttempts,
  },
  saveBodyInMeta: raid.saveBodyInMeta,
  raidFieldName: raid.raidFieldName,
  orcidBaseUrl: raid.orcidBaseUrl,
  types: raid.types,
  mapping: raid.mapping,
};

/**
 * Default branding configuration defaults
 * Provides fallback values when brand-specific config is not set
 */
export const brandingConfigurationDefaults: Partial<BrandingConfigurationDefaultsConfig> = {
  auth: defaultBrandAuthConfig,
  menu: defaultMenuConfig,
  homePanels: defaultHomePanelsConfig,
  adminSidebar: DEFAULT_ADMIN_SIDEBAR_CONFIG,
  mcp: { enabled: false },
  mcpSetup: { clients: {} },
  doiPublishing: defaultDoiPublishingConfig,
  raidPublishing: defaultRaidPublishingConfig,
  oniPublishing: Object.assign({}, new OniPublishing()),
};
