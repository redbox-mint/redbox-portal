import { ReportingError } from '../reporting/types';
import { solrLiteral, assertReportingPrincipal } from '../reporting/authorization';
import type { ReportingPrincipal } from '../reporting/types';
// Copyright (c) 2020 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
//
// GNU GENERAL PUBLIC LICENSE
//    Version 2, June 1991
//
// This program is free software; you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation; either version 2 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License along
// with this program; if not, write to the Free Software Foundation, Inc.,
// 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.

import { QueueService } from '../QueueService';
import { SearchService } from '../SearchService';
import type { SolrSearchConfig, SolrCoreConfig, SolrCoreOptions, SolrCoreSchema, SolrFieldDefinition, SolrCopyFieldDefinition } from '../config/solr.config';
import { SOLR_EXACT_ACL_FIELDS, SOLR_EXACT_ACL_VERSION } from '../config/solr.config';
import { RecordModel } from '../model/storage/RecordModel';
import { SolrDocument } from '../model/SolrDocument';
import _ from 'lodash';
import { DateTime } from 'luxon';
import { SolrReads, type SolrReadsInput } from './SolrReads';
import { recordServiceChronicle } from '../utilities/serviceChronicle';

export interface SolrInput extends SolrReadsInput {
  readonly queue?: Pick<QueueService, 'now'>;
  retainFollowup(work: Promise<unknown>): Promise<unknown>;
}

type SolrOptions = SolrCoreOptions;
type SolrCore = SolrCoreConfig;
type SolrConfig = SolrSearchConfig;

const axios = require('axios');
// Bound both socket inactivity and total elapsed time for every startup request.
// waitTime is already the configured Solr readiness interval; zero must not disable timeouts.
function solrSetupRequestOptions(config: SolrConfig): { timeout: number; signal: AbortSignal } {
  const configured = Number(config.waitTime);
  const timeout = Number.isFinite(configured) && configured > 0 ? Math.ceil(configured) : 5000;
  return { timeout, signal: AbortSignal.timeout(timeout) };
}

type FlatModule = { flatten: (obj: Record<string, unknown>, options?: Record<string, unknown>) => Record<string, unknown> };
/**
 * Convert full ISO calendar dates and native dates to UTC for Solr.
 * Leave incomplete or invalid values unchanged instead of inventing missing date parts.
 */
function normalizeSolrDateValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeSolrDateValue);
  }
  if (value instanceof Date) {
    const date = DateTime.fromJSDate(value, { zone: 'utc' });
    return date.isValid ? date.toUTC().toISO() ?? value : value;
  }
  if (typeof value !== 'string' || !/^(?:[+-]\d{6}|\d{4})-?\d{2}-?\d{2}(?:T|$)/.test(value)) {
    return value;
  }
  const date = DateTime.fromISO(value, { zone: 'utc', setZone: true });
  return date.isValid ? date.toUTC().toISO() ?? value : value;
}

function exactAclValues(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).filter((entry): entry is string => typeof entry === 'string');
}

// These names may have incompatible persisted DocValues from the first rollout.
// Leave their schema untouched and never send them in newly indexed documents.
const RETIRED_EXACT_ACL_FIELD_NAMES = [
  'authorization_view_exact', 'authorization_edit_exact',
  'authorization_viewRoles_exact', 'authorization_editRoles_exact',
  'metaMetadata_brandId_exact', 'authorization_exact_version'
];

class SolrClient {
  options: SolrOptions;
  axios: { post: (url: string, body: unknown, options?: { signal: AbortSignal }) => Promise<unknown> };
  autoCommit: boolean = true;
  constructor(options: SolrOptions) {
    this.options = options;
    const baseUrl = `${this.options.https ? 'https' : 'http'}://${this.options.host}:${this.options.port}/solr/${this.options.core}/`;
    this.axios = axios.create({
      baseURL: baseUrl,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  public async add(doc: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
    try {
      await this.axios.post('/update', [doc], signal ? { signal } : undefined);
      if (this.autoCommit) {
        await this.commit(signal);
      }
    } catch (err) {
      console.error('Failed to add document to Solr:');
      throw err;
    }
  }

  public async delete(field: string, value: string | number): Promise<void> {
    try {
      const deleteQuery = { delete: { query: `${field}:"${value}"` } };
      await this.axios.post('/update', deleteQuery);
      if (this.autoCommit) {
        await this.commit();
      }
    } catch (err) {
      console.error('Failed to delete document from Solr:');
      throw err;
    }
  }

  public async commit(signal?: AbortSignal) {
    try {
      await this.axios.post('/update', { commit: {} }, signal ? { signal } : undefined);
    } catch (err) {
      console.error('Failed to commit changes to Solr:');
      throw err;
    }
  }
}
// Create a minimal SolrClient class if not already available
class Solr {
  static createClient(options: SolrOptions) {
    return new SolrClient(options);
  }
}

export namespace Services {
  type SolrFacetFields = Record<string, Array<string | number>>;
  type SolrResponse = {
    responseHeader?: { partialResults?: boolean | 'true' | 'false' | 'omitted' };
    response: { numFound: number; docs: Array<Record<string, unknown>> };
    facet_counts?: { facet_fields: SolrFacetFields };
  };
  type QueueJob<T = unknown> = { attrs: { data: T } };
  type PreIndexMoveConfig = { source: string; dest?: string };
  type PreIndexCopyConfig = { source: string; dest: string };
  type PreIndexJsonStringConfig = { source: string; dest?: string };
  type PreIndexTemplateConfig = { source?: string; dest?: string; template: string };
  type PreIndexFlattenSpecialConfig = { field: string; source: string; dest?: string; options?: Record<string, unknown> };
  type SolrSchema = {
    fields?: SolrFieldDefinition[];
    fieldTypes?: Array<{ name: string; class: string }>;
    dynamicFields?: SolrFieldDefinition[];
    copyFields?: SolrCopyFieldDefinition[];
  };
  type SolrSchemaResponse = { schema: SolrSchema };

  /**
   * Service class for adding documents to Solr.
   *
   */
  export class SolrSearchService extends SolrReads implements SearchService {

    protected queueService?: Pick<QueueService, 'now'>;
    private clients: Record<string, SolrClient> = {};
    private initialization?: Promise<void>;
    protected readonly logHeader = 'SolrIndexer::';
    private flat: FlatModule | null = null;
    constructor(protected override readonly input: SolrInput) { super(input); }
    public initialize(): Promise<void> { return this.ensureInitialized(); }
    protected override updateChronicle(info: Record<string, unknown>, errors: unknown[] = [], level: 'debug' | 'info' | 'warn' = 'debug') {
      recordServiceChronicle(this.input.log, info, errors, level);
    }
    protected sleep(ms: number): Promise<void> { return new Promise(resolve => setTimeout(resolve, ms)); }
    private ensureInitialized(): Promise<void> {
      // Inline bootstrap writes and queued workers share the same schema gate.
      if (!this.initialization) {
        this.initialization = (async () => {
          this.initClient();
          await Promise.all([this.processDynamicImports(), this.buildSchema()]);
        })().catch(err => {
          this.initialization = undefined;
          throw err;
        });
      }
      return this.initialization;
    }

    private async requireIndexSchema(coreId: string): Promise<void> {
      await this.ensureInitialized();
      if (!this.exactAclSchemaReady.has(coreId)) {
        throw new Error('Exact authorization search schema is not ready.');
      }
    }

    protected async processDynamicImports() {
      this.flat = await import("flat");
    }

    protected initClient(ref: SolrSearchService = this) {
      const solrConfig: SolrConfig = this.input.config;
      const coreIds: string[] = Object.keys(solrConfig.cores);
      for (const coreId of coreIds) {
        const solrOpts: SolrOptions = solrConfig.cores[coreId].options;
        const client: SolrClient = Solr.createClient(solrOpts);
        ref.clients[coreId] = client;
      }
    }

    protected async buildSchema(ref: SolrSearchService = this) {
      const solrConfig: SolrConfig = this.input.config;
      const coreNameKeys: string[] = Object.keys(solrConfig.cores);

      for (const coreId of coreNameKeys) {
        const core: SolrCore = solrConfig.cores[coreId];
        const coreName = core.options.core;
        ref.exactAclSchemaReady.delete(coreId);
        await ref.waitForSolr(coreId, ref);

        try {
          let liveSchema = await ref.getSchema(coreId, ref);
          const schemaDef = ref.getMissingSchemaDefinitions(coreId, core, liveSchema.schema, ref);
          if (ref.isSchemaDefinitionEmpty(schemaDef)) {
            this.input.log.verbose(`${ref.logHeader} Schema already reconciled for core: ${coreName}.`);
          } else {
            const schemaUrl = `${ref.getBaseUrl(core.options)}${coreName}/schema`;
            this.input.log.verbose(`${ref.logHeader} Sending missing schema definitions for core: ${coreName}.`);
            const response = await axios.post(schemaUrl, schemaDef, solrSetupRequestOptions(this.input.config)).then((response: { data: unknown }) => response.data);
            this.input.log.verbose(`${ref.logHeader} Schema reconciliation successful, response: `);
            this.input.log.verbose(JSON.stringify(response));
            // An accepted schema update is not proof of the live field types.
            liveSchema = await ref.getSchema(coreId, ref);
          }
          ref.assertExactAclSchema(liveSchema.schema);
          ref.exactAclSchemaReady.add(coreId);
          this.input.log.verbose(`${ref.logHeader} Exact authorization search schema verified for core: ${coreName}.`);
        } catch (err) {
          this.input.log.error(`${ref.logHeader} Failed to reconcile SOLR schema for core: ${coreName}.`);
          throw err;
        }
      }
    }

    private isSchemaDefinitionEmpty(schemaDef: Required<SolrCoreSchema>): boolean {
      return schemaDef['add-field'].length === 0 &&
        schemaDef['add-dynamic-field'].length === 0 &&
        schemaDef['add-copy-field'].length === 0;
    }

    private getMissingSchemaDefinitions(coreId: string, core: SolrCore, liveSchema: SolrSchema, ref: SolrSearchService = this): Required<SolrCoreSchema> {
      const configuredFields = [...(core.schema['add-field'] || [])];
      for (const field of SOLR_EXACT_ACL_FIELDS) {
        if (!configuredFields.some(configured => configured.name === field.name)) {
          configuredFields.push({ ...field });
        }
      }
      if (core.initSchemaFlag && !configuredFields.some(field => field.name === core.initSchemaFlag?.name)) {
        configuredFields.push({ ...core.initSchemaFlag });
      }

      return {
        'add-field': ref.getMissingFieldDefinitions(coreId, configuredFields, liveSchema.fields || [], ref),
        'add-dynamic-field': ref.getMissingFieldDefinitions(coreId, core.schema['add-dynamic-field'] || [], liveSchema.dynamicFields || [], ref),
        'add-copy-field': (core.schema['add-copy-field'] || []).filter(copyField =>
          !(liveSchema.copyFields || []).some(liveCopyField =>
            liveCopyField.source === copyField.source && liveCopyField.dest === copyField.dest))
      };
    }

    private getMissingFieldDefinitions(coreId: string, configured: SolrFieldDefinition[], live: SolrFieldDefinition[], ref: SolrSearchService): SolrFieldDefinition[] {
      return configured.filter(desired => {
        const existing = live.find(field => field.name === desired.name);
        if (!existing) {
          return true;
        }
        if (!ref.schemaFieldsMatch(desired, existing)) {
          this.input.log.error(JSON.stringify({
            message: 'Solr schema definition conflict; existing field will not be replaced.',
            core: coreId,
            fieldName: desired.name,
            desiredDefinition: desired,
            liveDefinition: existing
          }));
        }
        return false;
      });
    }

    private schemaFieldsMatch(desired: SolrFieldDefinition, live: SolrFieldDefinition): boolean {
      const properties: Array<keyof SolrFieldDefinition> = ['name', 'type', 'indexed', 'stored', 'multiValued', 'required', 'docValues'];
      return properties.every(property => {
        if (desired[property] === undefined) {
          return true;
        }
        const liveValue = live[property] === undefined && typeof desired[property] === 'boolean'
          ? false
          : live[property];
        return desired[property] === liveValue;
      });
    }

    private assertExactAclSchema(schema: SolrSchema): void {
      const stringType = schema.fieldTypes?.find(type => type.name === 'string');
      if (!stringType || !['solr.StrField', 'org.apache.solr.schema.StrField'].includes(stringType.class)) {
        throw new Error('Exact authorization search requires a non-analyzed string field type.');
      }
      for (const required of SOLR_EXACT_ACL_FIELDS) {
        const live = schema.fields?.find(field => field.name === required.name);
        if (!live || !this.schemaFieldsMatch(required, live)) {
          throw new Error(`Exact authorization search schema is missing or conflicts: ${required.name}.`);
        }
        // Solr copyFields run after preIndex and must not add untrusted grants.
        const hasIncomingCopy = schema.copyFields?.some(copy => {
          const wildcard = copy.dest.indexOf('*');
          return wildcard < 0 ? copy.dest === required.name :
            required.name.startsWith(copy.dest.slice(0, wildcard)) &&
            required.name.endsWith(copy.dest.slice(wildcard + 1));
        });
        if (hasIncomingCopy) {
          throw new Error(`Exact authorization search field cannot be a copyField destination: ${required.name}.`);
        }
      }
    }

    private async getSchema(coreId: string, ref: SolrSearchService = this): Promise<SolrSchemaResponse> {
      const solrConfig: SolrConfig = this.input.config;
      const core: SolrCore = solrConfig.cores[coreId];
      const schemaUrl = `${ref.getBaseUrl(core.options)}${core.options.core}/schema?wt=json&showDefaults=true`;
      return await axios.get(schemaUrl, solrSetupRequestOptions(this.input.config)).then((response: { data: SolrSchemaResponse }) => response.data);
    }

    private async waitForSolr(coreId: string, ref: SolrSearchService = this) {
      const solrConfig: SolrConfig = this.input.config;
      const core: SolrCore = solrConfig.cores[coreId];
      const coreName: string = core.options.core;
      const urlCheck = `${ref.getBaseUrl(core.options)}admin/cores?action=STATUS&core=${coreName}`;
      const configuredAttempts = Number(solrConfig.maxWaitTries);
      const maxAttempts = Number.isFinite(configuredAttempts) ? Math.max(1, Math.floor(configuredAttempts)) : 1;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          this.input.log.verbose(`${ref.logHeader} Checking if SOLR is up, try #${attempt}... ${urlCheck}`);
          const solrStat = await axios.get(urlCheck, solrSetupRequestOptions(this.input.config)).then((response: { data: { status: Record<string, { instanceDir?: string }> } }) => response.data);
          if (solrStat.status[coreName]?.instanceDir) {
            this.input.log.info(`${ref.logHeader} SOLR core is available: ${coreName}`);
            return;
          }
        } catch {
          this.input.log.info(`${ref.logHeader} SOLR core: ${coreName} is still down, waiting.`);
        }
        if (attempt < maxAttempts) {
          await ref.sleep(solrConfig.waitTime);
        }
      }
      throw new Error(`SOLR core: ${coreName} unavailable after ${maxAttempts} attempts.`);
    }

    public async index(id: string, data: RecordModel): Promise<boolean> {
      this.updateChronicle({ solrRecordId: id, solrOperation: 'index' });
      data.id = id;

      return this.enqueueOrRunNow(
        this.input.config.createOrUpdateJobName,
        data,
        async (job) => this.solrAddOrUpdate(job as QueueJob<RecordModel>)
      );
    }

    public remove(id: string): void {
      this.updateChronicle({ solrRecordId: id, solrOperation: 'delete' });
      const data = { id: id };

      void this.input.retainFollowup(this.enqueueOrRunNow(
        this.input.config.deleteJobName,
        data,
        async (job) => this.solrDelete(job as QueueJob<RecordModel>)
      ));
    }

    /** Tenant-scoped administration: never submit the legacy global wildcard. */
    public async removeBrand(brandId: string): Promise<void> {
      if (!brandId || /[\\"\r\n]/.test(brandId)) throw new Error('Invalid brand identifier');
      await this.ensureInitialized();
      for (const client of Object.values(this.clients)) {
        await client.delete('redbox_acl2_brand', brandId);
        await client.commit();
      }
    }

    private async enqueueOrRunNow<T>(
      jobName: string,
      data: T,
      fallback: (job: QueueJob<T>) => Promise<void>
    ): Promise<boolean> {
      const queue = this.queueService ?? this.input.queue;
      const usesQueue = queue && typeof queue.now === 'function';
      try {
        if (usesQueue) {
          await queue.now(jobName, data);
          return true;
        }

        this.updateChronicle({ solrJob: jobName, solrJobExecution: 'inline' }, [], 'warn');
        await fallback({ attrs: { data } });
        return true;
      } catch (err) {
        if (usesQueue) {
          this.updateChronicle({ solrJob: jobName, solrJobOutcome: 'submission-failed' }, [err]);
        }
        return false;
      }
    }

    /** Literal full-text discovery for reporting. No query syntax or caller filters. */
    public async searchReportingText(principal: ReportingPrincipal, coreId: string, recordType: string, text: string, start: number, rows: number): Promise<string[]> {
      assertReportingPrincipal(principal);
      if (typeof text !== 'string' || !text.trim() || text.length > 500 || !Number.isInteger(start) || start < 0 || start > 10000 ||
        !Number.isInteger(rows) || rows < 1 || rows > 101) throw new ReportingError('INVALID_QUERY');
      if (!this.exactAclSchemaReady.has(coreId)) {
        throw new ReportingError('UNAVAILABLE');
      }
      const core = this.input.config.cores[coreId];
      if (!core) throw new Error('Reporting search core unavailable');
      const params = new URLSearchParams({
        q: `full_text:${solrLiteral(text)}`,
        fl: 'redboxOid', start: String(start), rows: String(rows), wt: 'json',
        sort: 'date_object_modified desc,storage_id asc', timeAllowed: '5000',
      });
      params.append('fq', `metaMetadata_brandId:${solrLiteral(principal.brand.id)}`);
      params.append('fq', `metaMetadata_type:${solrLiteral(recordType)}`);
      this.addAuthParams(params, principal.user.username, principal.roles, principal.brand);
      const response = await axios.get(`${this.getBaseUrl(core.options)}${core.options.core}/select`, {
        params, timeout: 6000,
      }).then((response: { data: SolrResponse }) => response.data);
      // A time-limited page cannot establish either its contents or pagination safely.
      if (response.responseHeader?.partialResults && response.responseHeader.partialResults !== 'false') {
        throw new ReportingError('UNAVAILABLE');
      }
      return response.response.docs.flatMap((doc: Record<string, unknown>) => {
        // storage_id is Mongo's internal document ID; RecordsService resolves the public ReDBox OID.
        const oid = Array.isArray(doc.redboxOid) ? doc.redboxOid[0] : doc.redboxOid;
        return typeof oid === 'string' ? [oid] : [];
      });
    }

    private clientSleep() {
      if (!_.isUndefined(this.input.config.clientSleepTimeMillis)) {
        this.updateChronicle({ solrClientSleepMs: this.input.config.clientSleepTimeMillis });
        return this.sleep(this.input.config.clientSleepTimeMillis);
      } else {
        return Promise.resolve();
      }
    }

    public async solrAddOrUpdate(job: QueueJob<RecordModel>, signal?: AbortSignal) {
      try {
        await this.ensureInitialized();
        const data: RecordModel = job.attrs.data as RecordModel;
        const coreId = String(_.get(data, 'metaMetadata.searchCore', 'default'));
        if (!this.clients[coreId]) {
          throw new Error(`Unknown SOLR core: ${coreId}`);
        }
        await this.requireIndexSchema(coreId);
        // storage_id is used as the main ID in searches
        const solrDocument: SolrDocument = new SolrDocument(data);
        this.updateChronicle({ solrRecordId: solrDocument.id, solrOperation: 'index' });
        // flatten the JSON
        const processedData = this.preIndex(solrDocument);
        this.updateChronicle({ solrIndexFieldCount: Object.keys(processedData).length });
        await this.clients[coreId].add(processedData, signal);
        // intentionally adding the commit call as the client doesn't respect the 'autoCommit' flag
        await this.clients[coreId].commit(signal);
        await this.clientSleep();
      } catch (err) {
        this.updateChronicle({ solrIndexOutcome: 'failed' }, [err]);
        throw err;
      }
    }

    // TODO: This method shouldn't need to be public
    // but can't unit test it easily if it isn't
    public preIndex(data: SolrDocument): Record<string, unknown> {
      // Snapshot trusted values before templates/moves/copies can touch them.
      const exactAuthorization = {
        redbox_acl2_view: exactAclValues(data.authorization?.view),
        redbox_acl2_edit: exactAclValues(data.authorization?.edit),
        redbox_acl2_view_roles: exactAclValues(data.authorization?.viewRoles),
        redbox_acl2_edit_roles: exactAclValues(data.authorization?.editRoles),
        redbox_acl2_version: SOLR_EXACT_ACL_VERSION
      };
      const exactBrand = typeof data.metaMetadata?.brandId === 'string' ? data.metaMetadata.brandId : undefined;
      let processedData: Record<string, unknown> = _.cloneDeep(data) as unknown as Record<string, unknown>;

      const coreId = _.get(data, 'metaMetadata.searchCore', 'default');
      const moveObj = _.get(this.input.config.cores, coreId + '.preIndex.move') as unknown as PreIndexMoveConfig[];
      // moving
      _.each(moveObj, (moveConfig: PreIndexMoveConfig) => {
        const source: string = moveConfig.source;
        const dest: string = moveConfig.dest ?? '';
        // the data used will always be the original object
        const moveData: unknown = _.get(data, source);
        if (!_.isEmpty(moveData)) {
          _.unset(processedData, source);
          if (_.isEmpty(dest)) {
            // empty destination means the root object
            _.merge(processedData, moveData);
          } else {
            _.set(processedData, dest, moveData);
          }
        }
      });
      const copyObj = _.get(this.input.config.cores, coreId + '.preIndex.copy') as unknown as PreIndexCopyConfig[];
      // copying
      _.each(copyObj, (copyConfig: PreIndexCopyConfig) => {
        _.set(processedData, copyConfig.dest, _.get(data, copyConfig.source));
      });
      const jsonStringObj = _.get(this.input.config.cores, coreId + '.preIndex.jsonString') as unknown as PreIndexJsonStringConfig[];
      _.each(jsonStringObj, (jsonStringConfig: PreIndexJsonStringConfig) => {
        let setProperty: string = jsonStringConfig.source;
        if (jsonStringConfig.dest != null) {
          setProperty = jsonStringConfig.dest;
        }
        _.set(processedData, setProperty, JSON.stringify(_.get(data, jsonStringConfig.source, undefined)));
      });
      const templateObj = _.get(this.input.config.cores, coreId + '.preIndex.template') as unknown as PreIndexTemplateConfig[];
      //Evaluate a template to generate a value for the solr document
      _.each(templateObj, (templateConfig: PreIndexTemplateConfig) => {
        let setProperty: string = templateConfig.source ?? '';
        if (templateConfig.dest != null) {
          setProperty = templateConfig.dest;
        }

        // If no source property set, use the whole data object
        let templateData: unknown;
        if (templateConfig.source != null) {
          templateData = _.get(data, templateConfig.source)
        } else {
          templateData = _.cloneDeep(data);
        }

        const template = _.template(templateConfig.template)
        _.set(processedData, setProperty, template({ data: templateData }));
      });

      const flattenSpecialObj = _.get(this.input.config.cores, coreId + '.preIndex.flatten.special') as unknown as PreIndexFlattenSpecialConfig[];
      // flattening...
      // first remove those with special flattening options
      _.each(flattenSpecialObj, (specialFlattenConfig: PreIndexFlattenSpecialConfig) => {
        _.unset(processedData, specialFlattenConfig.field);
      });
      const flattenOptionsObj = _.get(this.input.config.cores, coreId + '.preIndex.flatten.options') as unknown as Record<string, unknown> | undefined;
      const flatModule = this.flat;
      if (!flatModule) {
        throw new Error('flat module not loaded');
      }
      processedData = flatModule.flatten(processedData, flattenOptionsObj);
      _.each(flattenSpecialObj, (specialFlattenConfig: PreIndexFlattenSpecialConfig) => {
        const dataToFlatten: Record<string, unknown> = {};
        if (specialFlattenConfig.dest) {
          _.set(dataToFlatten, specialFlattenConfig.dest, _.get(data, specialFlattenConfig.source));
        } else {
          _.set(dataToFlatten, specialFlattenConfig.source, _.get(data, specialFlattenConfig.source));
        }
        const flattened = flatModule.flatten(dataToFlatten, specialFlattenConfig.options);
        _.merge(processedData, flattened);
      });

      // Solr pdate fields require UTC ISO values with a Z suffix.
      _.forOwn(processedData, (value: unknown, fieldName: string) => {
        if (fieldName.startsWith('date_')) {
          processedData[fieldName] = normalizeSolrDateValue(value);
        }
      });

      // sanitise any empty keys so SOLR doesn't complain
      _.forOwn(processedData, (_v: unknown, k: string) => {
        if (_.isEmpty(k)) {
          _.unset(processedData, k);
        }
      });
      // Reserved fields always come from the original record envelope, after
      // every configurable transform, including flattening and templates.
      for (const field of SOLR_EXACT_ACL_FIELDS) delete processedData[field.name];
      for (const name of RETIRED_EXACT_ACL_FIELD_NAMES) delete processedData[name];
      Object.assign(processedData, exactAuthorization);
      if (exactBrand) processedData.redbox_acl2_brand = exactBrand;
      // The default Solr unique key must not be replaced by metadata/templates.
      if (typeof data.id === 'string' && data.id) processedData.id = data.id;
      return processedData;
    }

    public async solrDelete(job: QueueJob<RecordModel>) {
      try {
        await this.ensureInitialized();
        const data = job.attrs.data;
        const coreId = String(_.get(data, 'searchCore', 'default'));
        if (!this.clients[coreId]) {
          throw new Error(`Unknown SOLR core: ${coreId}`);
        }
        await this.requireIndexSchema(coreId);
        const solrDocument: SolrDocument = new SolrDocument(data);
        this.updateChronicle({ solrRecordId: solrDocument.id, solrOperation: 'delete' });
        await this.clients[coreId].delete('id', solrDocument.id);
        // intentionally adding the commit call as the client doesn't respect the 'autoCommit' flag
        await this.clients[coreId].commit();
        await this.clientSleep();
      } catch (err) {
        this.updateChronicle({ solrDeleteOutcome: 'failed' }, [err]);
        throw err;
      }
    }
  }
}
