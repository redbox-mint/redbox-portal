import type {
  FormAnswerKind,
  FormAnswerRepair,
  LookupProviders,
  RequiredConditionResult,
  RequiredWhen,
} from '@researchdatabox/sails-ng-common';
import type { SharedField } from '@researchdatabox/sails-ng-common';
import type {
  ArrangementPreflight,
  ComponentCreation,
  FormEditorSettings,
  FormEditorLayout,
  RuleProjectionPreflight,
} from '@researchdatabox/sails-ng-common';
import { APP_BASE_HREF } from '@angular/common';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Inject, Injectable } from '@angular/core';
import { ConfigService, HttpClientService, UtilityService } from '@researchdatabox/portal-ng-common';
import { firstValueFrom } from 'rxjs';

export interface Stage {
  recordType: string;
  name: string;
  label: string;
}

export interface FormSummary {
  name: string;
  recordTypes: string[];
  stages: Array<Stage & { hidden: boolean; starting: boolean }>;
  source: 'database' | 'registered';
  overridden: boolean;
}

export type ComponentSlot = 'root' | 'componentDefinitions' | 'tabs' | 'panels' | 'elementTemplate';

export interface ComponentCatalogItem {
  componentClass: string;
  displayName: string;
  category: string;
  description: string;
  modelClass?: string;
  layoutClass?: string;
  allowedModels: string[];
  editableInput?: boolean;
  settings?: FormEditorSettings;
  allowedInSlots: ComponentSlot[];
  defaultConfig: Record<string, unknown>;
  configKeys: string[];
  palette?: ComponentCreation;
}

export interface ValidatorParameter {
  type: 'number' | 'integer' | 'string' | 'boolean' | 'string[]' | 'validator[]' | 'date' | 'pattern';
  required?: boolean;
  default?: string | boolean | number | string[];
  minimum?: number;
  label?: string;
  help?: string;
  advanced?: boolean;
}

export interface ValidatorCatalogItem {
  class: string;
  label: string;
  defaultMessageKey: string;
  itemsDefaultMessageKey?: string;
  synchronous?: boolean;
  description?: string;
  params: Record<string, ValidatorParameter>;
}

export interface FormCatalog {
  forms: FormSummary[];
  components: ComponentCatalogItem[];
  models: string[];
  modelConfigKeys: Record<string, string[]>;
  reusableNames: string[];
  reusableFields?: Record<string, SharedField[]>;
  lookupProviders?: LookupProviders;
  roles: Array<{ name: string }>;
  expressionOperations: string[];
  validators: ValidatorCatalogItem[];
  vocabularies: Array<{ id: string; name: string; slug: string; count?: number }>;
  layouts: string[];
  layoutSettings?: readonly FormEditorLayout[];
}

export interface Finding {
  severity: 'error' | 'warning';
  code: string;
  pointer: string;
  message: string;
  mode?: 'edit' | 'view';
  fix?: 'enable-form-ready' | 'make-read-only' | 'make-required-conditional' | 'label-string-choices';
  help?: 'shared-reference-modes';
  requiredCondition?: RequiredWhen;
  brokenVisibility?: { field: string; editOnly?: boolean };
  related?: string;
  owner?: string;
  location?: string;
  checkLabel?: string;
  repair?: FormAnswerRepair;
  counterpart?: { pointer: string; mode: string; distinguish: boolean };
}

export interface BehaviourReference {
  pointer: string;
  name: string;
  relation: string;
  paused: boolean;
  fallback: boolean;
}

export interface RuleIndex {
  behaviours?: { uses: Record<string, BehaviourReference[]>; unresolved: boolean };
  sources: Record<string, { event: string; layout: string; data?: string[]; repeatable?: boolean }>;
  uses: Record<string, string[]>;
  unresolved: number;
}

export type Presentations = Record<string, Partial<Record<'edit' | 'view', { component: string; template?: boolean }>>>;

export interface FormCheck {
  presentations?: Presentations;
  sharedFields?: Record<string, { inherited: SharedField[]; applied: SharedField[] }>;
  rules?: RuleIndex;
  findings: Finding[];
  answerKinds?: Record<string, FormAnswerKind>;
  translations: Record<string, string>;
}

export interface FormDetail extends FormSummary, FormCheck {
  workflowStages: Stage[];
  configuration: unknown;
  defaultConfiguration?: unknown;
  revision: string;
}

export interface ValidationTest {
  status: 'resolved' | 'unresolved';
  mode: 'shadow' | 'enforce';
  shouldBlock: boolean;
  diagnostics: Array<{ severity: 'error' | 'warning' | 'info'; code: string; message: string }>;
  blockingErrors: Array<{
    code?: string;
    class?: string;
    reason?: 'retired-choice';
    message: string;
    params?: Record<string, unknown>;
    field?: string;
    pointer?: string;
    targetField?: import('@researchdatabox/sails-ng-common').LineagePathsPartial;
    lineagePaths?: { formConfig?: Array<string | number>; dataModel?: Array<string | number> };
  }>;
  advisoryErrors: ValidationTest['blockingErrors'];
  effectiveGroups: string[];
  advisoryGroups: string[];
  requiredConditions?: Array<Omit<RequiredConditionResult, 'lineagePaths'> & ValidationTest['blockingErrors'][number]>;
}

export interface PreviewLimitations {
  components: string[];
  operations: number;
  behaviours: number;
  skippedBehaviours?: Array<{ index: number; name: string; reason: 'record-lookup' | 'unknown-step' }>;
}

interface Response<T> {
  data: T;
}

@Injectable({ providedIn: 'root' })
export class FormConfigApiService extends HttpClientService {
  constructor(
    http: HttpClient,
    @Inject(APP_BASE_HREF) rootContext: string,
    utilService: UtilityService,
    configService: ConfigService
  ) {
    super(http, rootContext, utilService, configService);
  }

  override async waitForInit(): Promise<this> {
    await super.waitForInit();
    this.enableCsrfHeader();
    return this;
  }

  async list(): Promise<FormCatalog> {
    return this.request('GET', '');
  }

  get(name: string): Promise<FormDetail> {
    return this.request('GET', '/' + encodeURIComponent(name));
  }

  validate(
    name: string,
    configuration: unknown,
    arrangement?:
      ArrangementPreflight | RuleProjectionPreflight | { kind: 'behaviour-compile'; index: number; roles?: string[] }
  ): Promise<FormCheck> {
    return this.request('POST', '/' + encodeURIComponent(name) + '/validate', {
      configuration,
      ...(arrangement && { arrangement }),
    });
  }

  save(name: string, expectedRevision: string, configuration: unknown): Promise<FormDetail> {
    return this.request('PUT', '/' + encodeURIComponent(name) + '/save', { expectedRevision, configuration });
  }

  reset(name: string, expectedRevision: string): Promise<FormDetail> {
    return this.request('POST', '/' + encodeURIComponent(name) + '/reset', { expectedRevision });
  }

  async prepareDraftPreview(
    name: string,
    configuration: unknown,
    role: string,
    mode: 'edit' | 'view',
    sample: Record<string, unknown> | undefined,
    additionalRoles: string[],
    version: number
  ): Promise<{ token: string; url: string; limitations?: PreviewLimitations }> {
    const { token, limitations } = await this.request<{ token: string; limitations?: PreviewLimitations }>(
      'POST',
      '/' + encodeURIComponent(name) + '/draft-preview',
      { configuration, mode, role, sample, additionalRoles }
    );
    const url = new URL(`${this.brandingAndPortalUrl}/admin/form-config/preview`);
    url.search = new URLSearchParams({
      mode,
      revision: String(version),
      lng: document.documentElement.lang || 'en',
    }).toString();
    url.hash = new URLSearchParams({ draft: token }).toString();
    return { token, url: url.href, limitations };
  }

  test(
    name: string,
    input: {
      configuration: unknown;
      metadata: Record<string, unknown>;
      recordType: string;
      role: string;
      additionalRoles?: string[];
      stage?: string;
      targetStep?: string;
      operation?: string;
    }
  ): Promise<ValidationTest> {
    return this.request('POST', '/' + encodeURIComponent(name) + '/test', input);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    await this.waitForInit();
    const locale = document.documentElement.lang || 'en';
    const response = await firstValueFrom(
      this.http.request<Response<T>>(method, `${this.brandingAndPortalUrl}/admin/form-config/forms${path}`, {
        body,
        context: this.httpContext,
        headers: new HttpHeaders({ 'X-ReDBox-Api-Version': '2.0' }),
        params: { locale },
      })
    );
    return response.data;
  }
}
