// Copyright (c) 2021 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
//
// GNU GENERAL PUBLIC LICENSE
//    Version 2, June 1991

import { of } from 'rxjs';
import axios from 'axios';
import _ from 'lodash';
import { toBoolean } from '@researchdatabox/sails-ng-common';
import { metTriggerCondition } from '../utilities/metTriggerCondition';
import type { DoiInput } from './doi/input';
import { RBValidationError } from '../model/RBValidationError';
import { BrandingModel } from '../model/storage/BrandingModel';
import type {
  VocabServiceLookupOption,
  VocabServiceLookupRequest,
  VocabServiceLookupResponse,
} from '../config/vocab.config';
import { evaluateBinding, asTrimmedString } from '../services/doi-v2/bindings';
import { createBindingContext, createRunContext, createDoiMappingRecord } from '../services/doi-v2/owned-context';
import { buildDoiPayload } from '../services/doi-v2/payload';
import { resolveProfile } from '../services/doi-v2/profiles';
import type { DoiRecordModel, DoiRelatedOptions } from '../services/doi-v2/types';
import { IntegrationAuditAction } from '../model/storage/IntegrationAuditModel';
import type { DoiPublishing } from '../services/doi-v2/types';
import type { IntegrationAuditContext } from '../queries/IntegrationAudits';
import { createRecordMetadataDelta } from '../RecordsService';

type DoiAction = 'create' | 'update';
// Internal per-run view, shared with citation writeback without exposing it on the record.
const mappingRecordKey = Symbol('doiMappingRecord');
type DoiAuditOptions = Record<string, unknown> & DoiRelatedOptions & {
  [mappingRecordKey]?: { record?: DoiRecordModel };
  auditContext?: IntegrationAuditContext | null;
};
/** Path copies must never turn runtime related data into persisted source projections. */
function assertLocalExtraFieldSources(extraFields: Array<{ sourcePath: string }> = []): void {
  for (const { sourcePath } of extraFields) {
    if (_.toPath(sourcePath)[0] === 'relatedMetadata') {
      throw new RBValidationError({
        message: `Invalid DOI writeBack.extraFields sourcePath '${sourcePath}': copying relatedMetadata is not permitted`,
        displayErrors: [{ code: 'doi-configuration-error', title: 'DOI extra-field copies cannot read relatedMetadata' }],
      });
    }
  }
}

type DataciteLookupValueField = 'doi' | 'id' | 'url';
type DataciteLookupParamValue = string | number | boolean | Array<string | number | boolean>;

interface DataciteDoiLookupOptions {
  baseUrl?: string;
  timeoutMs?: number;
  maxRows?: number;
  defaultParams?: Record<string, DataciteLookupParamValue>;
  fields?: string[];
  labelTemplate?: string;
  valueField?: DataciteLookupValueField;
  includeRaw?: boolean;
  allowEmptySearch?: boolean;
}

interface NormalizedDataciteDoiLookupOptions {
  baseUrl: string;
  timeoutMs: number;
  maxRows: number;
  defaultParams: Record<string, DataciteLookupParamValue>;
  fields: string[];
  labelTemplate?: string;
  valueField: DataciteLookupValueField;
  includeRaw: boolean;
  allowEmptySearch: boolean;
}

interface DataciteDoiItem {
  id?: string;
  attributes?: {
    doi?: string;
    titles?: Array<{ title?: string }>;
    publisher?: string | { name?: string };
    publicationYear?: number;
    types?: { resourceTypeGeneral?: string; resourceType?: string };
    url?: string;
  };
}

interface DataciteDoiLookupApiResponse {
  data?: DataciteDoiItem[];
  meta?: {
    total?: number;
    totalPages?: number;
    page?: number;
  };
  links?: Record<string, unknown>;
}

export namespace Services {
  export class Doi {
    constructor(protected readonly input: DoiInput) {}
    protected metTriggerCondition(...args: Parameters<typeof metTriggerCondition>): string {
      return metTriggerCondition(...args);
    }

    private _msgPrefix!: string;

    private msgPrefix() {
      if (!this._msgPrefix) {
        this._msgPrefix = this.input.translate('doi-api-error');
      }
      return this._msgPrefix;
    }

    private async resolveConfig(record?: DoiRecordModel): Promise<DoiPublishing | null> {
      return Promise.resolve(this.input.configuration.record(record));
    }

    private summarizeError(error: unknown): {
      statusCode?: number;
      requestSummary?: Record<string, unknown>;
      responseSummary?: Record<string, unknown>;
    } {
      if (error instanceof RBValidationError) {
        return {
          requestSummary: _.get(error, 'requestSummary') as Record<string, unknown> | undefined,
          responseSummary: {
            displayErrors: error.displayErrors,
          },
        };
      }
      const statusCode = _.get(error, 'statusCode') as number | undefined;
      const responseBody = _.get(error, 'responseBody') as Record<string, unknown> | undefined;
      const causeCode = _.get(error, 'cause.code') as string | undefined;
      const causeMessage = _.get(error, 'cause.message') as string | undefined;
      const errorMessage = error instanceof Error ? error.message : String(error);
      return {
        statusCode,
        responseSummary:
          responseBody != null && typeof responseBody === 'object'
            ? responseBody
            : {
                errorType: error instanceof Error ? error.name : typeof error,
                message: errorMessage,
                ...(statusCode != null ? { statusCode } : {}),
                ...(causeCode != null ? { causeCode } : {}),
                ...(causeMessage != null ? { causeMessage } : {}),
              },
      };
    }

    private wrapHttpError(error: unknown, message: string, fallbackStatus?: number): never {
      const statusCode = (_.get(error, 'statusCode') as number | undefined) ?? fallbackStatus;
      if (error instanceof RBValidationError) {
        throw error;
      }
      throw new RBValidationError({
        message: `${this.msgPrefix()} ${message}`,
        options: { cause: error },
        displayErrors: this.doiResponseToRBValidationError(statusCode ?? 500).displayErrors,
      });
    }

    private doiResponseToRBValidationError(statusCode: number, messagePrefix?: string): RBValidationError {
      let message: string;
      switch (statusCode) {
        case 403:
          message = 'not-authorised';
          break;
        case 404:
          message = 'not-found';
          break;
        case 422:
          message = 'invalid-format';
          break;
        case 500:
          message = 'server-error';
          break;
        default:
          message = 'unknown-error';
          break;
      }
      const translated = this.input.translate(message);
      return new RBValidationError({
        message: `${this.msgPrefix()} ${messagePrefix ?? translated}`,
        displayErrors: [{ code: message, title: this.msgPrefix(), detail: translated }],
      });
    }

    public getAuthenticationString(record?: DoiRecordModel) {
      const config = this.input.configuration.record(record);
      const username = String(config?.connection.username ?? '');
      const password = String(config?.connection.password ?? '');
      return Buffer.from(`${username}:${password}`).toString('base64');
    }

    public async lookupDataciteDois(request: VocabServiceLookupRequest): Promise<VocabServiceLookupResponse> {
      const options = this.normalizeDataciteLookupOptions(request.options);
      const requestedRows = Number.isInteger(request.rows) ? request.rows : 0;
      const start = Number.isInteger(request.start) && request.start > 0 ? request.start : 0;

      if (requestedRows <= 0) {
        return {
          data: [],
          meta: {
            total: 0,
            start,
            rows: 0,
            source: 'datacite',
          },
        };
      }

      const rows = Math.min(requestedRows, options.maxRows);
      const search = String(request.search ?? '')
        .trim()
        .slice(0, 300);
      if (search === '' && !options.allowEmptySearch) {
        return {
          data: [],
          meta: {
            total: 0,
            start,
            rows,
            source: 'datacite',
          },
        };
      }

      const params = new URLSearchParams();
      if (search !== '') {
        params.set('query', search);
      }
      params.set('page[number]', String(Math.floor(start / rows) + 1));
      params.set('page[size]', String(rows));
      this.appendDataciteParams(params, options.defaultParams);
      if (options.fields.length > 0) {
        params.set('fields[dois]', options.fields.join(','));
      }

      try {
        const response = await axios.get<DataciteDoiLookupApiResponse>(`${options.baseUrl}/dois`, {
          timeout: options.timeoutMs,
          headers: {
            Accept: 'application/vnd.api+json',
          },
          params,
        });
        return this.mapDataciteLookupResponse(response.data, request, rows, options);
      } catch (error) {
        if (this.isDataciteLookupError(error)) {
          throw error;
        }

        const statusCode = axios.isAxiosError(error) ? error.response?.status : undefined;
        this.input.log.warn(
          `DataCite DOI lookup failed for provider '${request.serviceId}' with status '${statusCode ?? 'unknown'}' and query length ${search.length}.`
        );
        throw this.createDataciteLookupError(
          `DataCite DOI lookup request failed${statusCode != null ? ` with status ${statusCode}` : ''}.`,
          statusCode,
          error
        );
      }
    }

    /** Sends a DOI request and records the DataCite result in the integration audit. */
    private async publishV2Doi(
      oid: string,
      record: DoiRecordModel,
      config: DoiPublishing,
      event: string | undefined,
      action: DoiAction,
      options: DoiAuditOptions
    ): Promise<string | null> {
      const resolvedProfile = resolveProfile(config, options);
      const runContext = createRunContext(
        record,
        resolvedProfile.name,
        undefined,
        String(options.triggerSource ?? 'publishDoi')
      );
      const auditAction = action === 'update' ? IntegrationAuditAction.updateDoi : IntegrationAuditAction.publishDoi;
      const auditCtx = this.input.audit.start(
        oid,
        auditAction,
        runContext,
        {
          ...(event != null ? { event } : {}),
          action,
          profile: resolvedProfile.name,
        },
        options.auditContext
      );
      let requestSummary: Record<string, unknown> | undefined;

      try {
        assertLocalExtraFieldSources(resolvedProfile.profile.writeBack.extraFields);
        const mappingRecord = await createDoiMappingRecord(record, options, {
          brand: source => this.input.configuration.resolveBrand(source),
          enrich: (...args) => this.input.records.enrichWithRelatedMetadata(...args),
        });
        if (options[mappingRecordKey] != null) {
          options[mappingRecordKey].record = mappingRecord;
        }
        const prefix = asTrimmedString(
          await evaluateBinding(
            resolvedProfile.profile.metadata.prefix,
            createBindingContext(mappingRecord, oid, resolvedProfile.profile)
          )
        );
        const citationDoi = asTrimmedString(_.get(record, resolvedProfile.profile.writeBack.citationDoiPath));
        if (action === 'update' && citationDoi == null) {
          throw new RBValidationError({
            message: `Could not update DOI for oid ${oid}: doi-required`,
            displayErrors: [
              {
                code: 'doi-required',
                title: 'datacite-validation-error',
                meta: { oid, action, ...(event != null ? { event } : {}) },
              },
            ],
          });
        }
        if (action === 'update' && citationDoi != null && prefix != null && !citationDoi.startsWith(prefix)) {
          this.input.log.warn(
            `The citation DOI ${citationDoi} does not begin with the correct prefix ${prefix}. Will not attempt to update`
          );
          await this.input.audit.complete(auditCtx, {
            message: 'Skipped DOI update because the stored DOI prefix does not match the configured profile prefix.',
          });
          return null;
        }

        const payload = await buildDoiPayload(mappingRecord, oid, resolvedProfile.profile, action, event);
        requestSummary = {
          ...(event != null ? { event } : {}),
          action,
          profile: resolvedProfile.name,
          ...(citationDoi != null ? { doi: citationDoi } : {}),
          requestBody: payload,
        };
        const result =
          action === 'update'
            ? await this.input.programs.update(config, runContext, String(citationDoi), payload, {
                auditContext: auditCtx,
                requestSummary,
              })
            : await this.input.programs.create(config, runContext, payload, {
                auditContext: auditCtx,
                requestSummary,
              });

        await this.input.audit.complete(auditCtx, {
          message: action === 'update' ? 'DOI updated successfully.' : 'DOI published successfully.',
          httpStatusCode: result.statusCode,
          requestSummary,
          responseSummary: result.responseSummary,
        });
        return result.doi ?? null;
      } catch (error) {
        const errorSummary = this.summarizeError(error);
        await this.input.audit.fail(auditCtx, error, {
          message: action === 'update' ? 'DOI update failed.' : 'DOI publish failed.',
          httpStatusCode: errorSummary.statusCode,
          requestSummary: requestSummary ?? errorSummary.requestSummary,
          responseSummary: errorSummary.responseSummary,
        });
        this.wrapHttpError(
          error,
          action === 'update' ? this.input.translate('doi-error-updating') : this.input.translate('doi-error-creating')
        );
      }
    }

    /** Creates or updates a DOI, optionally refreshing metadata without a state change. */
    public async publishDoi(
      oid: string,
      record: DoiRecordModel,
      event = 'publish',
      action: DoiAction = 'create',
      options: DoiAuditOptions = {}
    ): Promise<string | null> {
      const config = await this.resolveConfig(record);
      if (config == null) {
        if (options.relatedMetadata != null) {
          throw new Error('DOI related metadata requires enabled v2 DOI publishing; legacy publishing is unsupported');
        }
        return null;
      }
      // A metadata-only update sends no event, leaving an existing DataCite DOI in its current state.
      const metadataOnly = toBoolean(options.metadataOnly);
      if (metadataOnly && action === 'create') {
        this.input.log.warn(
          `Ignoring metadataOnly for oid ${oid}: a new DOI is created with the '${event || config.operations.createEvent}' event.`
        );
      }
      const effectiveEvent =
        metadataOnly && action === 'update'
          ? undefined
          : event || (action === 'update' ? config.operations.updateEvent : config.operations.createEvent);
      return this.publishV2Doi(oid, record, config, effectiveEvent, action, options);
    }

    public async deleteDoi(brand: BrandingModel, doi: string): Promise<boolean> {
      const config = this.input.configuration.brand(brand);
      if (config == null) {
        return false;
      }

      const runContext = createRunContext(
        { metadata: {}, branding: brand.name, metaMetadata: { brandId: brand.id } },
        undefined,
        undefined,
        'deleteDoi'
      );
      const auditCtx = this.input.audit.start(doi, IntegrationAuditAction.deleteDoi, runContext, { doi });
      try {
        const result = await this.input.programs.delete(config, runContext, doi, {
          auditContext: auditCtx,
          requestSummary: { doi },
        });
        await this.input.audit.complete(auditCtx, {
          message: 'DOI deleted successfully.',
          httpStatusCode: result.statusCode,
          responseSummary: result.responseSummary,
        });
        return result.statusCode === 204;
      } catch (error) {
        const errorSummary = this.summarizeError(error);
        await this.input.audit.fail(auditCtx, error, {
          message: 'DOI delete failed.',
          httpStatusCode: errorSummary.statusCode,
          responseSummary: errorSummary.responseSummary,
        });
        this.wrapHttpError(error, this.input.translate('doi-error-deleting'));
      }
    }

    /**
     * Sends a DataCite state change event for a DOI. Pass the record's oid so the audit appears in
     * that record's integration status; without it, the audit is filed under the DOI.
     */
    public async changeDoiState(brand: BrandingModel, doi: string, event: string, oid?: string): Promise<boolean> {
      const config = this.input.configuration.brand(brand);
      if (config == null) {
        return false;
      }

      const recordOid = asTrimmedString(oid);
      const runContext = createRunContext(
        { redboxOid: recordOid, metadata: {}, branding: brand.name, metaMetadata: { brandId: brand.id } },
        undefined,
        undefined,
        'changeDoiState'
      );
      const auditCtx = this.input.audit.start(recordOid ?? doi, IntegrationAuditAction.changeDoiState, runContext, {
        doi,
        event,
      });
      try {
        const result = await this.input.programs.changeState(config, runContext, doi, event, {
          auditContext: auditCtx,
          requestSummary: { doi, event },
        });
        await this.input.audit.complete(auditCtx, {
          message: 'DOI state changed successfully.',
          httpStatusCode: result.statusCode,
          responseSummary: result.responseSummary,
        });
        return result.statusCode === 200;
      } catch (error) {
        const errorSummary = this.summarizeError(error);
        await this.input.audit.fail(auditCtx, error, {
          message: 'DOI state change failed.',
          httpStatusCode: errorSummary.statusCode,
          responseSummary: errorSummary.responseSummary,
        });
        this.wrapHttpError(error, this.input.translate('doi-error-changing-state'));
      }
    }

    public async publishDoiTrigger(
      oid: string,
      record: DoiRecordModel,
      options: Record<string, unknown>,
      user: Record<string, unknown> = {}
    ): Promise<unknown> {
      if (this.metTriggerCondition(oid, record, options) === 'true') {
        const runContext = createRunContext(record, String(options.profile ?? ''), undefined, 'publishDoiTrigger');
        const auditCtx = this.input.audit.start(oid, IntegrationAuditAction.publishDoiTrigger, runContext, options);
        const runOptions: DoiAuditOptions = {
          ...options, [mappingRecordKey]: {}, triggerSource: 'publishDoiTrigger', auditContext: auditCtx,
          user: user as unknown as DoiRelatedOptions['user'],
        };
        try {
          const doi = await this.publishDoi(oid, record, String(options.event ?? 'publish'), 'create', runOptions);
          if (doi != null) {
            const previousMetadata = _.cloneDeep(record.metadata);
            record = await this.addDoiDataToRecord(oid, record, doi, runOptions);
            try {
              const response = await this.input.records.updateMetaInternal({
                actor: { kind: 'service', id: 'DoiService.publishDoiTrigger' },
                authorization: { kind: 'service' },
                mutationClass: 'external-side-effect',
                oid,
                record,
                user,
                metadata: createRecordMetadataDelta(previousMetadata, record.metadata),
                metadataMode: 'pre-applied',
              });
              if (!response.wasPersisted()) {
                throw new Error(String(response.message ?? response.outcome));
              }
              if (response.outcome === 'saved-with-warnings') {
                this.input.log.warn(`DOI metadata writeback persisted with warnings for ${oid}`, {
                  requestId: response.requestId,
                });
              }
            } catch (error) {
              this.input.log.error(`Failed to persist DOI metadata for record '${oid}'.`);
              throw error;
            }
          }
          await this.input.audit.complete(auditCtx, { message: 'DOI trigger completed.' });
        } catch (error) {
          await this.input.audit.fail(auditCtx, error, this.summarizeError(error));
          throw error;
        }
      }
      return of(null);
    }

    public async publishDoiTriggerSync(
      oid: string,
      record: DoiRecordModel,
      options: Record<string, unknown>,
      user?: Record<string, unknown>
    ): Promise<DoiRecordModel> {
      if (this.metTriggerCondition(oid, record, options) === 'true') {
        const runContext = createRunContext(record, String(options.profile ?? ''), undefined, 'publishDoiTriggerSync');
        const auditCtx = this.input.audit.start(oid, IntegrationAuditAction.publishDoiTriggerSync, runContext, options);
        const runOptions: DoiAuditOptions = {
          ...options, [mappingRecordKey]: {}, triggerSource: 'publishDoiTriggerSync', auditContext: auditCtx,
          ...(user != null ? { user: user as unknown as DoiRelatedOptions['user'] } : {}),
        };
        try {
          const doi = await this.publishDoi(oid, record, String(options.event ?? 'publish'), 'create', runOptions);
          if (doi != null) {
            record = await this.addDoiDataToRecord(oid, record, doi, runOptions);
          }
          await this.input.audit.complete(auditCtx, { message: 'DOI trigger sync completed.' });
        } catch (error) {
          await this.input.audit.fail(auditCtx, error, this.summarizeError(error));
          throw error;
        }
      }
      return record;
    }

    public async updateDoiTriggerSync(
      oid: string,
      record: DoiRecordModel,
      options: Record<string, unknown>,
      user?: Record<string, unknown>
    ): Promise<DoiRecordModel> {
      if (this.metTriggerCondition(oid, record, options) === 'true') {
        const runContext = createRunContext(record, String(options.profile ?? ''), undefined, 'updateDoiTriggerSync');
        const auditCtx = this.input.audit.start(oid, IntegrationAuditAction.updateDoiTriggerSync, runContext, options);
        const runOptions: DoiAuditOptions = {
          ...options, [mappingRecordKey]: {}, triggerSource: 'updateDoiTriggerSync', auditContext: auditCtx,
          ...(user != null ? { user: user as unknown as DoiRelatedOptions['user'] } : {}),
        };
        try {
          await this.publishDoi(oid, record, String(options.event ?? 'publish'), 'update', runOptions);
          await this.input.audit.complete(auditCtx, { message: 'DOI update trigger sync completed.' });
        } catch (error) {
          await this.input.audit.fail(auditCtx, error, this.summarizeError(error));
          throw error;
        }
      }
      return record;
    }

    public async addDoiDataToRecord(
      oid: string,
      record: DoiRecordModel,
      doi: string,
      options: Record<string, unknown> = {}
    ): Promise<DoiRecordModel> {
      const config = await this.resolveConfig(record);
      if (config == null) {
        return record;
      }

      const resolvedProfile = resolveProfile(config, options);
      assertLocalExtraFieldSources(resolvedProfile.profile.writeBack.extraFields);
      const mappingRecord = (options as DoiAuditOptions)[mappingRecordKey]?.record ?? record;
      const url = asTrimmedString(
        await evaluateBinding(
          resolvedProfile.profile.metadata.url,
          createBindingContext(mappingRecord, oid, resolvedProfile.profile)
        )
      );
      _.set(record, resolvedProfile.profile.writeBack.citationDoiPath, doi);
      if (url != null) {
        _.set(record, resolvedProfile.profile.writeBack.citationUrlPath, url);
      }

      // Overlay only the runtime view onto the current writeback candidate so bindings see the minted DOI.
      const writebackView = { ...mappingRecord, ...record, relatedMetadata: mappingRecord.relatedMetadata };
      const generatedPath = String(resolvedProfile.profile.writeBack.generatedCitationPath ?? '').trim();
      if (generatedPath !== '' && resolvedProfile.profile.writeBack.citationString != null) {
        const citationValue = await evaluateBinding(
          resolvedProfile.profile.writeBack.citationString,
          createBindingContext(writebackView, oid, resolvedProfile.profile)
        );
        const citation = asTrimmedString(citationValue);
        if (citation != null) {
          _.set(record, generatedPath, citation);
        }
      }

      for (const extraField of resolvedProfile.profile.writeBack.extraFields ?? []) {
        const value = _.get(record, extraField.sourcePath);
        if (value !== undefined) {
          _.set(record, extraField.targetPath, value);
        }
      }
      return record;
    }

    private normalizeDataciteLookupOptions(options: Record<string, unknown>): NormalizedDataciteDoiLookupOptions {
      const rawOptions = _.isPlainObject(options) ? (options as DataciteDoiLookupOptions) : {};
      const baseUrl = String(rawOptions.baseUrl ?? 'https://api.datacite.org')
        .trim()
        .replace(/\/+$/, '');
      const timeoutMs =
        Number.isInteger(rawOptions.timeoutMs) && Number(rawOptions.timeoutMs) > 0
          ? Number(rawOptions.timeoutMs)
          : 10000;
      const maxRows =
        Number.isInteger(rawOptions.maxRows) && Number(rawOptions.maxRows) > 0 ? Number(rawOptions.maxRows) : 25;
      const fields = Array.isArray(rawOptions.fields)
        ? rawOptions.fields.map(field => String(field ?? '').trim()).filter(field => field !== '')
        : ['doi', 'titles', 'publisher', 'publicationYear', 'types', 'url'];
      const valueField =
        rawOptions.valueField === 'id' || rawOptions.valueField === 'url' ? rawOptions.valueField : 'doi';

      return {
        baseUrl: baseUrl || 'https://api.datacite.org',
        timeoutMs,
        maxRows,
        defaultParams: this.normalizeDataciteDefaultParams(rawOptions.defaultParams),
        fields,
        labelTemplate: typeof rawOptions.labelTemplate === 'string' ? rawOptions.labelTemplate : undefined,
        valueField,
        includeRaw: rawOptions.includeRaw !== false,
        allowEmptySearch: rawOptions.allowEmptySearch === true,
      };
    }

    private normalizeDataciteDefaultParams(value: unknown): Record<string, DataciteLookupParamValue> {
      const defaults: Record<string, DataciteLookupParamValue> = {
        'disable-facets': true,
        state: 'findable',
        sort: 'relevance',
      };
      if (!_.isPlainObject(value)) {
        return defaults;
      }

      const providedDefaults = value as Record<string, unknown>;

      for (const [key, rawValue] of Object.entries(providedDefaults)) {
        const normalizedKey = String(key ?? '').trim();
        if (!normalizedKey) {
          continue;
        }
        if (Array.isArray(rawValue)) {
          defaults[normalizedKey] = rawValue.filter(item =>
            ['string', 'number', 'boolean'].includes(typeof item)
          ) as Array<string | number | boolean>;
          continue;
        }
        if (typeof rawValue === 'string' || typeof rawValue === 'number' || typeof rawValue === 'boolean') {
          defaults[normalizedKey] = rawValue;
        }
      }
      return defaults;
    }

    private appendDataciteParams(params: URLSearchParams, values: Record<string, DataciteLookupParamValue>): void {
      for (const [key, value] of Object.entries(values)) {
        if (Array.isArray(value)) {
          for (const item of value) {
            params.append(key, String(item));
          }
          continue;
        }
        params.set(key, String(value));
      }
    }

    private mapDataciteLookupResponse(
      response: DataciteDoiLookupApiResponse | undefined,
      request: VocabServiceLookupRequest,
      rows: number,
      options: NormalizedDataciteDoiLookupOptions
    ): VocabServiceLookupResponse {
      const candidate = response as DataciteDoiLookupApiResponse | undefined;
      if (!candidate || !_.isPlainObject(candidate) || !Array.isArray(candidate.data)) {
        throw this.createDataciteLookupError('DataCite DOI lookup returned an invalid response.');
      }

      const validResponse = candidate as DataciteDoiLookupApiResponse & { data: DataciteDoiItem[] };

      const data = validResponse.data
        .map(item => this.mapDataciteLookupItem(item, options))
        .filter((item): item is VocabServiceLookupOption => item != null);

      return {
        data,
        meta: {
          total: typeof validResponse.meta?.total === 'number' ? validResponse.meta.total : data.length,
          totalPages: validResponse.meta?.totalPages,
          page: validResponse.meta?.page,
          start: request.start,
          rows,
          source: 'datacite',
          links: _.isPlainObject(validResponse.links) ? validResponse.links : undefined,
        },
      };
    }

    private mapDataciteLookupItem(
      item: DataciteDoiItem,
      options: NormalizedDataciteDoiLookupOptions
    ): VocabServiceLookupOption | null {
      const id = this.asNonEmptyString(item?.id);
      const doi = this.asNonEmptyString(item?.attributes?.doi) ?? id;
      if (!doi) {
        return null;
      }

      const value = this.selectDataciteLookupValue(item, options.valueField);
      if (!value) {
        return null;
      }

      const title = Array.isArray(item.attributes?.titles)
        ? item.attributes?.titles.map(entry => this.asNonEmptyString(entry?.title)).find(Boolean)
        : undefined;
      const publisher =
        typeof item.attributes?.publisher === 'string'
          ? this.asNonEmptyString(item.attributes.publisher)
          : this.asNonEmptyString(item.attributes?.publisher?.name);
      const year = item.attributes?.publicationYear != null ? String(item.attributes.publicationYear) : undefined;
      const details = [publisher, year].filter((part): part is string => Boolean(part));
      const label = title ? `${title} (${doi})${details.length > 0 ? ` - ${details.join(', ')}` : ''}` : doi;

      return {
        label,
        value,
        sourceType: 'service',
        ...(options.includeRaw ? { raw: item } : {}),
      };
    }

    private selectDataciteLookupValue(item: DataciteDoiItem, valueField: DataciteLookupValueField): string | null {
      const doi = this.asNonEmptyString(item.attributes?.doi);
      const id = this.asNonEmptyString(item.id);
      const url = this.asNonEmptyString(item.attributes?.url);

      switch (valueField) {
        case 'id':
          return id ?? doi ?? null;
        case 'url':
          return url ?? doi ?? id ?? null;
        case 'doi':
        default:
          return doi ?? id ?? null;
      }
    }

    private asNonEmptyString(value: unknown): string | undefined {
      const normalized = String(value ?? '').trim();
      return normalized !== '' ? normalized : undefined;
    }

    private createDataciteLookupError(
      message: string,
      statusCode?: number,
      cause?: unknown
    ): Error & {
      code: 'datacite-lookup-failed';
      statusCode?: number;
      cause?: unknown;
    } {
      const error = new Error(message) as Error & {
        code: 'datacite-lookup-failed';
        statusCode?: number;
        cause?: unknown;
      };
      error.code = 'datacite-lookup-failed';
      if (statusCode != null) {
        error.statusCode = statusCode;
      }
      if (cause !== undefined) {
        error.cause = cause;
      }
      return error;
    }

    private isDataciteLookupError(error: unknown): error is Error & { code: 'datacite-lookup-failed' } {
      return _.isObject(error) && (error as { code?: string }).code === 'datacite-lookup-failed';
    }
  }
}
