import { SystemMessage, SYSTEM_MESSAGE_SCHEMA } from '../configmodels/SystemMessage.js';
import { AuthorizedDomainsEmails, AUTHORIZED_DOMAINS_EMAILS_SCHEMA } from '../configmodels/AuthorizedDomainsEmails.js';
import { MenuConfig, MENU_CONFIG_SCHEMA } from '../configmodels/MenuConfig.js';
import { HomePanelConfig, HOME_PANEL_CONFIG_SCHEMA } from '../configmodels/HomePanelConfig.js';
import { AdminSidebarConfig, ADMIN_SIDEBAR_CONFIG_SCHEMA } from '../configmodels/AdminSidebarConfig.js';
import { FigsharePublishing, FIGSHARE_PUBLISHING_SCHEMA } from '../configmodels/FigsharePublishing.js';
import { OniPublishing, ONI_PUBLISHING_SCHEMA } from '../configmodels/OniPublishing.js';
import {
  DoiPublishing,
  DOI_PUBLISHING_SCHEMA,
  fromDoiPublishingFormModel,
  toDoiPublishingFormModel,
} from '../configmodels/DoiPublishing.js';
import {
  SIEM_CONFIGURATION_SCHEMA,
  SiemConfiguration,
  normalizeSiemConfiguration,
} from '../configmodels/SiemConfiguration.js';
import {
  IntegrationNotificationConfig,
  INTEGRATION_NOTIFICATION_SCHEMA,
} from '../configmodels/IntegrationNotificationConfig.js';
import { RaidPublishing, RAID_PUBLISHING_SCHEMA } from '../configmodels/RaidPublishing.js';
import { WebAnalytics, WEB_ANALYTICS_SCHEMA } from '../configmodels/WebAnalytics.js';

export interface ConfigModelFormAdapter {
  toForm?: (model: unknown) => unknown;
  fromForm?: (model: unknown) => unknown;
}

export interface ConfigModelInfo {
  modelName: string;
  title?: string;
  /** Presentation metadata for the administration form, independent of the saved model. */
  descriptionKey?: string;
  sections?: { titleKey: string; fields: string[] }[];
  requiresSetup?: boolean;
  class: { new (...args: never[]): object; getFieldOrder?: () => string[] };
  /** Static JSON Schema object used by the branding administration form. */
  schema: object;
  secretFields?: string[];
  formAdapter?: ConfigModelFormAdapter;
}

export type ConfigModelKey =
  | 'systemMessage'
  | 'authorizedDomainsEmails'
  | 'menu'
  | 'homePanels'
  | 'adminSidebar'
  | 'figsharePublishing'
  | 'oniPublishing'
  | 'doiPublishing'
  | 'integrationNotification'
  | 'raidPublishing'
  | 'webAnalytics'
  | 'siem';

export class ConfigModelRegistry {
  private modelsMap: Map<string, ConfigModelInfo> = new Map([
    [
      'systemMessage',
      {
        modelName: 'SystemMessage',
        title: 'admin-nav-system-msg',
        descriptionKey: 'admin-config-description-systemMessage',
        class: SystemMessage,
        schema: SYSTEM_MESSAGE_SCHEMA,
      },
    ],
    [
      'authorizedDomainsEmails',
      {
        modelName: 'AuthorizedDomainsEmails',
        title: 'admin-nav-domains',
        descriptionKey: 'admin-config-description-authorizedDomainsEmails',
        sections: [
          { titleKey: 'admin-config-aaf', fields: ['domainsAaf', 'emailsAaf'] },
          { titleKey: 'admin-config-oidc', fields: ['domainsOidc', 'emailsOidc'] },
        ],
        class: AuthorizedDomainsEmails,
        schema: AUTHORIZED_DOMAINS_EMAILS_SCHEMA,
      },
    ],
    [
      'menu',
      {
        modelName: 'MenuConfig',
        title: 'admin-nav-menu',
        descriptionKey: 'admin-config-description-menu',
        class: MenuConfig,
        schema: MENU_CONFIG_SCHEMA,
      },
    ],
    [
      'homePanels',
      {
        modelName: 'HomePanelConfig',
        title: 'admin-nav-homepanels',
        descriptionKey: 'admin-config-description-homePanels',
        class: HomePanelConfig,
        schema: HOME_PANEL_CONFIG_SCHEMA,
      },
    ],
    [
      'adminSidebar',
      {
        modelName: 'AdminSidebarConfig',
        title: 'admin-nav-adminsidebar',
        descriptionKey: 'admin-config-description-adminSidebar',
        class: AdminSidebarConfig,
        schema: ADMIN_SIDEBAR_CONFIG_SCHEMA,
      },
    ],
    [
      'figsharePublishing',
      {
        modelName: 'FigsharePublishing',
        title: 'admin-nav-figsharepublishing',
        descriptionKey: 'admin-config-description-figsharePublishing',
        sections: [
          { titleKey: 'admin-config-connection', fields: ['connection'] },
          { titleKey: 'admin-config-ownership', fields: ['impersonation'] },
          { titleKey: 'admin-config-processing', fields: ['processing'] },
          { titleKey: 'admin-config-article-record', fields: ['article', 'record'] },
          { titleKey: 'admin-config-authors', fields: ['authors'] },
          { titleKey: 'admin-config-metadata', fields: ['metadata'] },
          { titleKey: 'admin-config-categories', fields: ['categories'] },
          { titleKey: 'admin-config-files', fields: ['selection', 'assets'] },
          { titleKey: 'admin-config-embargo', fields: ['embargo'] },
          { titleKey: 'admin-config-queue', fields: ['queue'] },
          { titleKey: 'admin-config-workflow', fields: ['workflow'] },
          { titleKey: 'admin-config-writeback', fields: ['writeBack'] },
        ],
        class: FigsharePublishing,
        schema: FIGSHARE_PUBLISHING_SCHEMA,
        secretFields: ['connection.token'],
      },
    ],
    [
      'oniPublishing',
      {
        modelName: 'OniPublishing',
        title: 'admin-nav-onipublishing',
        descriptionKey: 'admin-config-description-oniPublishing',
        class: OniPublishing,
        schema: ONI_PUBLISHING_SCHEMA,
        secretFields: ['sites.*.ingestion.adminToken'],
      },
    ],
    [
      'doiPublishing',
      {
        modelName: 'DoiPublishing',
        title: 'admin-nav-doipublishing',
        descriptionKey: 'admin-config-description-doiPublishing',
        class: DoiPublishing,
        schema: DOI_PUBLISHING_SCHEMA,
        secretFields: ['connection.password'],
        formAdapter: {
          toForm: toDoiPublishingFormModel,
          fromForm: fromDoiPublishingFormModel,
        },
      },
    ],
    [
      'siem',
      {
        modelName: 'SiemConfiguration',
        title: 'SIEM Configuration',
        class: SiemConfiguration,
        schema: SIEM_CONFIGURATION_SCHEMA,
        formAdapter: {
          fromForm: (model: unknown) => {
            const config = normalizeSiemConfiguration(model);
            // Preserve Waterline's physical omission of absent optional credentials.
            // The repository boundary continues to require plain JSON.
            for (const destination of config.destinations) {
              if (destination.token === undefined) delete destination.token;
              if (destination.username === undefined) delete destination.username;
              if (destination.password === undefined) delete destination.password;
            }
            return config;
          },
        },
        secretFields: ['destinations[].token', 'destinations[].password'],
      },
    ],
    [
      'integrationNotification',
      {
        modelName: 'IntegrationNotificationConfig',
        title: 'admin-nav-notifications',
        descriptionKey: 'admin-config-description-integrationNotification',
        class: IntegrationNotificationConfig,
        schema: INTEGRATION_NOTIFICATION_SCHEMA,
      },
    ],
    [
      'raidPublishing',
      {
        modelName: 'RaidPublishing',
        title: 'admin-nav-raidpublishing',
        descriptionKey: 'admin-config-description-raidPublishing',
        class: RaidPublishing,
        schema: RAID_PUBLISHING_SCHEMA,
        secretFields: ['connection.token', 'connection.oauth.password'],
      },
    ],
    [
      'webAnalytics',
      {
        modelName: 'WebAnalytics',
        title: 'admin-nav-web-analytics',
        descriptionKey: 'admin-config-description-webAnalytics',
        class: WebAnalytics,
        schema: WEB_ANALYTICS_SCHEMA,
      },
    ],
  ]);

  public getModelInfo(key: ConfigModelKey): ConfigModelInfo;
  public getModelInfo(key: string): ConfigModelInfo | undefined;
  public getModelInfo(key: string): ConfigModelInfo | undefined {
    return this.modelsMap.get(key);
  }

  public getConfigKeys(): ConfigModelKey[] {
    return Array.from(this.modelsMap.keys()) as ConfigModelKey[];
  }

  /**
   * Allow extensions/hooks to register additional config models at runtime.
   * If a key already exists, it will be overwritten unless preventOverride is true.
   */
  public register(key: string, modelInfo: ConfigModelInfo, options?: { preventOverride?: boolean }): void {
    if ('tsGlob' in modelInfo) {
      throw new TypeError(
        `Config model "${key}" uses tsGlob, which was removed in ReDBox v6. Generate a JSON Schema at build time and register it as schema.`
      );
    }
    if (modelInfo.schema === null || typeof modelInfo.schema !== 'object' || Array.isArray(modelInfo.schema)) {
      throw new TypeError(`Config model "${key}" requires a static JSON Schema object in schema.`);
    }
    const preventOverride = options?.preventOverride === true;
    if (preventOverride && this.modelsMap.has(key)) {
      return;
    }
    this.modelsMap.set(key, modelInfo);
  }
}
