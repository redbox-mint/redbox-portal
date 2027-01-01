import { type Observable, firstValueFrom, from } from 'rxjs';
import _ from 'lodash';
import { defer } from 'rxjs';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { ReferenceRepositories } from '../persistence/reference/ReferenceRepositories.js';
import type { BrandingModel } from '../model/storage/BrandingModel.js';
import type { DashboardTypeModel } from '../model/storage/DashboardTypeModel.js';
import type { TemplateCompileInput } from '@researchdatabox/sails-ng-common';
import type { DashboardViewDefinition, DashboardViewStepDefinition } from '../config/dashboardview.config.js';
import type {
  DashboardTableConfig as WorkflowDashboardTableConfig,
  DashboardTableSeedConfig,
} from '../config/workflow.config.js';
import type {
  DashboardTypeConfigData,
  WorkflowStateDashboardConfig,
  RecordTypeOverride,
  ViewOverride,
} from '../configmodels/DashboardTableOverrideConfig.js';
import type { DashboardSettings, DashboardTarget } from '../configmodels/DashboardSettings.js';

type DashboardTypeDefinition = {
  name: string;
  description?: string;
  formatRules: Record<string, unknown>;
  tableConfig?: DashboardTableSeedConfig;
  searchable?: boolean;
  system?: boolean;
};

type DashboardTypeInput = {
  name?: string;
  description?: string;
  formatRules?: Record<string, unknown>;
  tableConfig?: DashboardTableSeedConfig;
  searchable?: boolean;
  system?: boolean;
};

type DashboardTypeCreateInput = DashboardTypeInput & { name: string };

type DashboardTypeUpdateInput = DashboardTypeInput;

import {
  adminDashboard,
  adminDashboardImportComponents,
  type AdminDashboardConfig,
  type RecordTypeDashboardOptions,
} from '../config/adminDashboard.config.js';

export interface DashboardTypesInput {
  readonly references: Pick<ReferenceRepositories, 'dashboardTypes'>;
  readonly configuration: Pick<
    import('../persistence/configuration/ConfigurationRepositories.js').ConfigurationRepositories,
    'appConfigs'
  >;
  readonly config: {
    appmode: { bootstrapAlways?: boolean };
    dashboardtype: import('../config/dashboardtype.config.js').DashboardTypeConfig;
    adminDashboard?: AdminDashboardConfig;
    dashboardview?: import('../config/dashboardview.config.js').DashboardViewConfig;
    recordtype: unknown;
    workflow: unknown;
  };
  readonly log: ILogger;
  readonly recordTypes: Pick<import('../recordTypes/RecordTypes.js').RecordTypes, 'get'>;
  readonly dashboardConfig: Pick<import('./DashboardConfig.js').Services.DashboardConfig, 'getRuntimeTargetSettings'>;
}

export namespace Services {
  export interface DashboardRowConfig {
    title: string;
    variable: string;
    template: string;
    initialSort?: 'asc' | 'desc';
    defaultSort?: boolean;
    secondarySort?: string;
  }

  export type DashboardTableConfig = WorkflowDashboardTableConfig;

  export type RecordTypeDashboardConfig = RecordTypeDashboardOptions;

  export interface DashboardRule {
    renderItemTemplate?: string;
    evaluateRulesTemplate?: string;
    name?: string;
    action?: string;
    mode?: string;
  }

  export interface DashboardRuleSet {
    ruleSetName: string;
    applyRuleSet?: boolean;
    rules?: DashboardRule[];
    type?: string;
    separator?: string;
    mode?: string;
  }

  export type DashboardViewConfig = DashboardViewDefinition;
  export type DashboardViewStepConfig = DashboardViewStepDefinition;

  export type DashboardTypeConfig = Omit<DashboardTypeDefinition, 'name'> & DashboardTypeConfigData;

  export class DashboardTypes {
    public async close(): Promise<void> {
      this.dashboardTypes = [];
    }

    public constructor(protected readonly input: DashboardTypesInput) {}

    protected dashboardTypes: DashboardTypeModel[] = [];

    private defaultTableConfig(): DashboardTableConfig {
      return {
        rowConfig: [
          {
            title: 'Record Title',
            variable: 'metadata.title',
            template: `<a href='{{rootContext}}/{{branding}}/{{portal}}/record/view/{{oid}}'>{{metadata.title}}</a>
            <span class="dashboard-controls">
              {{#if hasEditAccess}}
                <a href='{{rootContext}}/{{branding}}/{{portal}}/record/edit/{{oid}}' aria-label='{{t "edit-link-label"}}'><i class="fa fa-pencil" aria-hidden="true"></i></a>
              {{/if}}
            </span>
          `,
            initialSort: 'desc',
          },
          {
            title: 'header-ci',
            variable: 'metadata.contributor_ci.text_full_name',
            template: '{{#if metadata.contributor_ci}}{{metadata.contributor_ci.text_full_name}}{{/if}}',
            initialSort: 'desc',
          },
          {
            title: 'header-data-manager',
            variable: 'metadata.contributor_data_manager.text_full_name',
            template:
              '{{#if metadata.contributor_data_manager}}{{metadata.contributor_data_manager.text_full_name}}{{/if}}',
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
            defaultSort: true,
          },
        ],
      };
    }

    private normalizeTableConfig(config: DashboardTableSeedConfig | null | undefined): DashboardTableConfig {
      const supplied = _.cloneDeep(config ?? {});
      return { ...supplied, rowConfig: supplied.rowConfig ?? this.defaultTableConfig().rowConfig };
    }

    private isConfiguredSystemDashboardType(name: string | null | undefined): boolean {
      return name != null && Object.prototype.hasOwnProperty.call(this.input.config.dashboardtype ?? {}, name);
    }

    private normalizeDashboardTypeRecord(type: DashboardTypeModel | null | undefined): DashboardTypeModel | null {
      if (!type) {
        return null;
      }
      return {
        ...type,
        description: type.description,
        formatRules: _.cloneDeep(type.formatRules ?? {}),
        tableConfig: this.normalizeTableConfig(type.tableConfig),
        searchable: type.searchable ?? true,
        system: type.system ?? this.isConfiguredSystemDashboardType(type.name),
      };
    }

    private normalizeDashboardTypeInput(input: DashboardTypeInput): DashboardTypeInput {
      return {
        ...input,
        formatRules: _.cloneDeep(input.formatRules ?? {}) as Record<string, unknown>,
        tableConfig: this.normalizeTableConfig(input.tableConfig),
        searchable: input.searchable ?? true,
        system: input.system ?? false,
      };
    }

    private async findDashboardTypeRecord(brand: BrandingModel, name: string): Promise<DashboardTypeModel | null> {
      const record = await firstValueFrom(this.get(brand, name));
      return this.normalizeDashboardTypeRecord(record);
    }

    private addAssignedDashboardTypesFromConfig(value: unknown, assigned: Set<string>): void {
      if (_.isArray(value)) {
        for (const item of value) {
          this.addAssignedDashboardTypesFromConfig(item, assigned);
        }
        return;
      }
      if (_.isObject(value)) {
        const record = value as Record<string, unknown>;
        if (typeof record.dashboardType === 'string' && record.dashboardType.trim()) {
          assigned.add(record.dashboardType);
        }
        for (const child of Object.values(record)) {
          this.addAssignedDashboardTypesFromConfig(child, assigned);
        }
      }
    }

    private async listAssignedDashboardTypeNames(brand: BrandingModel): Promise<Set<string>> {
      // Retired overrides may still reference profiles; read the latest legacy row directly.
      const legacyRows = (await this.input.configuration.appConfigs.listForBrand(
        String(brand.id),
        'dashboardTableConfig'
      )) as unknown as Array<{
        configData?: unknown;
        updatedAt?: unknown;
        createdAt?: unknown;
      }>;
      const timestamp = (row: (typeof legacyRows)[number]) => {
        const updatedAt = Date.parse(String(row.updatedAt ?? ''));
        if (!Number.isNaN(updatedAt)) {
          return updatedAt;
        }
        const createdAt = Date.parse(String(row.createdAt ?? ''));
        return Number.isNaN(createdAt) ? 0 : createdAt;
      };
      const latestLegacyRow = legacyRows.reduce<(typeof legacyRows)[number] | undefined>(
        (latest, row) => (!latest || timestamp(row) >= timestamp(latest) ? row : latest),
        undefined
      );
      const overrides = (latestLegacyRow?.configData ?? {}) as Partial<{
        recordTypes: Record<string, RecordTypeOverride>;
        views: Record<string, ViewOverride>;
      }>;
      const assigned = new Set<string>();
      for (const recordType of Object.values(overrides.recordTypes ?? {}) as Array<RecordTypeOverride>) {
        if (recordType.default?.dashboardType) {
          assigned.add(recordType.default.dashboardType);
        }
        for (const step of Object.values(recordType.steps ?? {}) as Array<WorkflowStateDashboardConfig>) {
          if (step.dashboardType) {
            assigned.add(step.dashboardType);
          }
        }
      }
      for (const view of Object.values(overrides.views ?? {}) as Array<ViewOverride>) {
        if (view.default?.dashboardType) {
          assigned.add(view.default.dashboardType);
        }
        for (const step of Object.values(view.steps ?? {}) as Array<WorkflowStateDashboardConfig>) {
          if (step.dashboardType) {
            assigned.add(step.dashboardType);
          }
        }
      }
      if (this.input.config.dashboardview) {
        for (const viewDef of Object.values(this.input.config.dashboardview) as DashboardViewDefinition[]) {
          if (viewDef.dashboardType) {
            assigned.add(viewDef.dashboardType);
          }
        }
      }
      this.addAssignedDashboardTypesFromConfig(this.input.config.recordtype, assigned);
      this.addAssignedDashboardTypesFromConfig(this.input.config.workflow, assigned);
      return assigned;
    }

    public async bootstrap(defBrand: BrandingModel): Promise<DashboardTypeModel[]> {
      let dashboardTypes = (await this.input.references.dashboardTypes.listForBrand(
        defBrand.id
      )) as unknown as DashboardTypeModel[];
      if (this.input.config.appmode.bootstrapAlways) {
        await this.input.references.dashboardTypes.removeForBrand(defBrand.id);
        dashboardTypes = [];
      }

      this.input.log.verbose(
        `DashboardTypes found: ${dashboardTypes.length} and bootstrapAlways set to: ${this.input.config.appmode.bootstrapAlways}`
      );
      if (_.isEmpty(dashboardTypes)) {
        const dashTypes: DashboardTypeModel[] = [];
        for (const dashboardTypeName in this.input.config.dashboardtype) {
          const config = this.input.config.dashboardtype[dashboardTypeName] as DashboardTypeConfig;
          const created = await firstValueFrom(
            this.create(defBrand, dashboardTypeName, {
              formatRules: config.formatRules,
              description: config.description,
              searchable: config.searchable,
              system: true,
              tableConfig: config.tableConfig ?? this.defaultTableConfig(),
            })
          );
          dashTypes.push(created);
        }
        this.dashboardTypes = dashTypes.map(type => this.normalizeDashboardTypeRecord(type) as DashboardTypeModel);
        return this.dashboardTypes;
      }

      this.dashboardTypes = dashboardTypes
        .map(type => this.normalizeDashboardTypeRecord(type))
        .filter((type): type is DashboardTypeModel => type !== null);
      return this.dashboardTypes;
    }

    public create(brand: BrandingModel, name: string, config: DashboardTypeConfig): Observable<DashboardTypeModel> {
      return this.createDashboardType(brand, { name, ...config });
    }

    public createDashboardType(brand: BrandingModel, input: DashboardTypeCreateInput): Observable<DashboardTypeModel> {
      return from(
        (async () => {
          const normalized = this.normalizeDashboardTypeInput(input);
          if (!normalized.name) {
            throw new Error('Dashboard type name is required');
          }
          const existing = await this.findDashboardTypeRecord(brand, normalized.name);
          if (existing) {
            throw new Error(`Dashboard type '${normalized.name}' already exists for brand '${brand.name}'`);
          }
          const created = await this.input.references.dashboardTypes.createDefinition({
            name: normalized.name,
            branding: brand.id,
            description: normalized.description,
            formatRules: normalized.formatRules,
            tableConfig: normalized.tableConfig,
            searchable: normalized.searchable,
            system: normalized.system,
          });
          return this.normalizeDashboardTypeRecord(created as unknown as DashboardTypeModel) as DashboardTypeModel;
        })()
      );
    }

    public get(brand: BrandingModel, name: string): Observable<DashboardTypeModel | null> {
      return defer(
        async () => (await this.input.references.dashboardTypes.findByName(brand.id, name)) as DashboardTypeModel | null
      );
    }

    public getAll(brand: BrandingModel): Observable<DashboardTypeModel[]> {
      return defer(
        async () =>
          (await this.input.references.dashboardTypes.listForBrand(brand.id)) as unknown as DashboardTypeModel[]
      );
    }

    public async getAllDashboardTypeDefinitions(brand: BrandingModel): Promise<DashboardTypeModel[]> {
      const types = await firstValueFrom(this.getAll(brand));
      return types.map(type => this.normalizeDashboardTypeRecord(type) as DashboardTypeModel);
    }

    public async getDashboardTypeDefinition(brand: BrandingModel, name: string): Promise<DashboardTypeModel | null> {
      const type = await this.findDashboardTypeRecord(brand, name);
      return type;
    }

    public updateDashboardType(
      brand: BrandingModel,
      name: string,
      input: DashboardTypeUpdateInput
    ): Observable<DashboardTypeModel> {
      return from(
        (async () => {
          const current = await this.findDashboardTypeRecord(brand, name);
          if (!current) {
            throw new Error(`Dashboard type '${name}' was not found for brand '${brand.name}'`);
          }
          if (input.name != null && input.name !== name) {
            throw new Error('Dashboard type name is immutable once created');
          }
          if (current.system && input.system === false) {
            throw new Error('System dashboard types cannot be converted to non-system types');
          }

          const updateData: Partial<DashboardTypeModel> = {
            description: input.description ?? current.description,
            formatRules: this.normalizeDashboardTypeInput({ ...current, ...input }).formatRules,
            tableConfig: this.normalizeTableConfig(input.tableConfig ?? current.tableConfig),
            searchable: input.searchable ?? current.searchable,
            system: input.system ?? current.system,
          };

          const updated = await this.input.references.dashboardTypes.reviseDefinition(brand.id, name, updateData);
          if (!updated) {
            throw new Error(`Dashboard type '${name}' was not updated`);
          }
          return this.normalizeDashboardTypeRecord(updated as unknown as DashboardTypeModel) as DashboardTypeModel;
        })()
      );
    }

    public deleteDashboardType(brand: BrandingModel, name: string): Observable<{ deleted: boolean }> {
      return from(
        (async () => {
          const current = await this.findDashboardTypeRecord(brand, name);
          if (!current) {
            throw new Error(`Dashboard type '${name}' was not found for brand '${brand.name}'`);
          }
          if (current.system) {
            throw new Error(`System dashboard type '${name}' cannot be deleted`);
          }

          const assigned = await this.listAssignedDashboardTypeNames(brand);
          if (assigned.has(name)) {
            throw new Error(`Dashboard type '${name}' is assigned to one or more workflow states or dashboard views`);
          }

          await this.input.references.dashboardTypes.removeForBrand(brand.id, name);
          return { deleted: true };
        })()
      );
    }

    /**
     * The independent table settings for a workflow stage. There is no profile,
     * override or built-in fallback: missing settings return null.
     */
    public async getDashboardTableConfig(
      brand: BrandingModel,
      recordType: string,
      workflowStage: string
    ): Promise<DashboardTableConfig | null> {
      const runtime = await this.input.dashboardConfig.getRuntimeTargetSettings(brand, {
        kind: 'workflow',
        recordType,
        stage: workflowStage,
      });
      return runtime ? (runtime.settings.tableConfig as unknown as DashboardTableConfig) : null;
    }

    public async getRecordTypeDashboardConfig(
      brand: BrandingModel,
      recordType: string
    ): Promise<RecordTypeDashboardConfig | null> {
      try {
        const recType = await firstValueFrom(this.input.recordTypes.get(brand, recordType));
        if (!recType) {
          this.input.log.warn(`Record type not found: ${recordType}`);
          return null;
        }

        const dashboardConfig: RecordTypeDashboardConfig = _.mergeWith(
          {},
          adminDashboard[recordType],
          this.input.config.adminDashboard?.[recordType],
          _.get(recType, 'dashboard', {}),
          (_current: unknown, value: unknown) => (Array.isArray(value) ? value : undefined)
        );
        const importAction = dashboardConfig.importAction;
        if (importAction && !adminDashboardImportComponents[importAction.component]?.includes(recordType)) {
          this.input.log.warn(`Import component is not supported for dashboard ${recordType}; hiding the action.`);
          delete dashboardConfig.importAction;
        }
        return dashboardConfig;
      } catch (_error) {
        this.input.log.error(`Error getting record type dashboard config for ${recordType}:`);
        return null;
      }
    }

    public getDashboardView(name: string): DashboardViewConfig | null {
      const dashboardView = _.get(this.input.config.dashboardview, name) as DashboardViewConfig | undefined;
      if (dashboardView == null) {
        this.input.log.warn(`Dashboard view not found: ${name}`);
        return null;
      }
      return dashboardView;
    }

    public getDashboardViewStep(name: string, stepName: string): DashboardViewStepConfig | null {
      const dashboardView = this.getDashboardView(name);
      if (!dashboardView) {
        return null;
      }

      const dashboardStep = (dashboardView.steps || []).find(step => step.name === stepName) ?? null;
      if (!dashboardStep) {
        this.input.log.warn(`Dashboard view step not found: ${name}/${stepName}`);
      }
      return dashboardStep;
    }

    /**
     * Template key prefix shared with the dashboard client. It identifies the
     * brand, target and exact settings version, so a page never mixes templates
     * from different saves.
     */
    public buildDashboardTemplateKeyPrefix(
      brandName: string,
      target: DashboardTarget,
      settingsFingerprint: string
    ): string[] {
      return target.kind === 'workflow'
        ? [brandName, 'workflow', target.recordType, target.stage, settingsFingerprint.slice(0, 16)]
        : [brandName, 'view', target.view, target.step, settingsFingerprint.slice(0, 16)];
    }

    private extractSettingsTemplates(prefix: string[], settings: DashboardSettings): TemplateCompileInput[] {
      const entries: TemplateCompileInput[] = [];
      const table = settings.tableConfig;
      // Empty column lists stay empty; no built-in columns are substituted.
      table.rowConfig.forEach((row, i) => {
        if (row.template) {
          entries.push({
            key: [...prefix, 'rowConfig', i.toString(), row.variable],
            kind: 'handlebars',
            value: row.template,
          });
        }
      });
      table.groupRowConfig.forEach((row, i) => {
        if (row.template) {
          entries.push({
            key: [...prefix, 'groupRowConfig', i.toString(), row.variable],
            kind: 'handlebars',
            value: row.template,
          });
        }
      });
      const addRules = (
        sets: DashboardSettings['tableConfig']['rowRulesConfig'],
        kind: 'rowRules' | 'groupRowRules'
      ) => {
        for (const ruleSet of sets) {
          (ruleSet.rules || []).forEach((rule, ruleIdx) => {
            if (rule.renderItemTemplate) {
              entries.push({
                key: [...prefix, kind, ruleSet.ruleSetName, ruleIdx.toString(), 'render'],
                kind: 'handlebars',
                value: rule.renderItemTemplate,
              });
            }
            if (rule.evaluateRulesTemplate) {
              entries.push({
                key: [...prefix, kind, ruleSet.ruleSetName, ruleIdx.toString(), 'evaluate'],
                kind: 'handlebars',
                value: rule.evaluateRulesTemplate,
              });
            }
          });
        }
      };
      addRules(table.rowRulesConfig, 'rowRules');
      addRules(table.groupRowRulesConfig, 'groupRowRules');
      for (const [recordTypeKey, queryFilters] of Object.entries(table.formatRules.queryFilters ?? {})) {
        (queryFilters || []).forEach((queryFilter, i) => {
          (queryFilter.filterFields || []).forEach((filterField, j) => {
            if (filterField.template) {
              entries.push({
                key: [...prefix, 'filters', recordTypeKey, i.toString(), 'fields', j.toString(), 'template'],
                kind: 'handlebars',
                value: filterField.template,
              });
            }
          });
        });
      }
      return entries;
    }

    private async extractTargetTemplates(
      brand: BrandingModel,
      target: DashboardTarget,
      settingsFingerprint?: string
    ): Promise<TemplateCompileInput[]> {
      const runtime = await this.input.dashboardConfig.getRuntimeTargetSettings(brand, target, settingsFingerprint);
      if (!runtime) {
        return [];
      }
      return this.extractSettingsTemplates(
        this.buildDashboardTemplateKeyPrefix(brand.name, target, runtime.fingerprint),
        runtime.settings
      );
    }

    public async extractDashboardTemplates(
      brand: BrandingModel,
      recordType: string,
      workflowStage: string,
      settingsFingerprint?: string
    ): Promise<TemplateCompileInput[]> {
      return this.extractTargetTemplates(
        brand,
        { kind: 'workflow', recordType, stage: workflowStage },
        settingsFingerprint
      );
    }

    public async extractDashboardViewTemplates(
      brand: BrandingModel,
      dashboardView: string,
      stepName: string,
      settingsFingerprint?: string
    ): Promise<TemplateCompileInput[]> {
      if (!this.getDashboardViewStep(dashboardView, stepName)) {
        return [];
      }
      return this.extractTargetTemplates(
        brand,
        { kind: 'view', view: dashboardView, step: stepName },
        settingsFingerprint
      );
    }
  }
}
