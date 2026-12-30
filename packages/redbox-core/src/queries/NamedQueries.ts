// Copyright (c) 2017 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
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

import { normalizeRelatedReferences } from '../related-records/references.js';
import type { NormalizedRecordRelation } from '../config/recordtype.config.js';
import {
  NamedQueryExecutionBudget,
  NamedQueryAssistanceError,
  previewDeadlineIssue,
} from '../utilities/NamedQueryPreview.js';
import {
  NamedQueryPreviewOutputLimitError,
  renderNamedQueryPreviewTemplate,
} from '../utilities/NamedQueryPreviewTemplate.js';
import { NamedQueryInUseError, type NamedQueryUsage } from './namedQueryUsage.js';
import { assertNamedQueryParameterSafe } from './namedQueryParameters.js';
import { bootstrapFailureDetails } from './bootstrapDiagnostics.js';
import _ from 'lodash';
import { randomBytes } from 'node:crypto';
import type { GraphQLSchema } from 'graphql';
import type {
  DatabaseNamedQueryResult,
  GraphqlNamedQueryOperation,
  GraphqlNamedQueryResult,
  InvalidNamedQueryCatalogueEntry,
  NamedQueryCatalogueEntry,
  NamedQueryUpdateReview,
} from '@researchdatabox/sails-ng-common';
import type { ReadCaller } from '../record-graphql/read-record.js';
import type { RecordGraphql } from '../record-graphql/RecordGraphql.js';
import { SavedGridError, type SavedGrids } from '../services/SavedGridService.js';
import { validateExplorerReference } from '../services/named-query/explorer-links.js';
import {
  assertNamedQueryDefinition,
  NamedQueryDefinitionError,
  namedQuerySource,
  requireDatabaseNamedQuery,
} from '../services/named-query/definition.js';
import {
  graphqlDiagnostic,
  GraphqlNamedQueryValidationError,
  inspectGraphqlNamedQuery,
  validateGraphqlNamedQuery,
} from '../services/named-query/graphql-validation.js';
import {
  completeGraphqlCaller,
  executeGraphqlNamedQuery,
  type GraphqlNamedQueryRecord,
} from '../services/named-query/graphql-execution.js';
import {
  namedQueryBreakingChanges,
  NamedQueryUpdateConfirmationError,
  NamedQueryUpdateConflictError,
  updateConfirmation,
} from '../services/named-query/update-review.js';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { NamedQueryDefinitionRow, ReferenceRepositories } from '../persistence/reference/ReferenceRepositories.js';
import type {
  NamedQueryRequest,
  NamedQueryPage,
  NamedQueryTargetMetadata,
} from '../persistence/reference/NamedQueryExecution.js';
import { recordServiceChronicle } from '../utilities/serviceChronicle.js';
import { assertNamedQueryPath } from '../persistence/reference/NamedQueryExecution.js';

import type {
  DatabaseNamedQueryDefinition,
  NamedQueryDefinition,
  NamedQueryParam,
} from '../config/namedQuery.config.js';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import luxon = require('luxon');
import DateTime = luxon.DateTime;
import { ListAPIResponse } from '../model/ListAPIResponse.js';
import type { BrandingModel } from '../model/storage/BrandingModel.js';
import type { RecordModel } from '../model/storage/RecordModel.js';
import type { RecordsService } from '../RecordsService.js';
import type { NamedQueryAttributes } from '../persistence/rows/index.js';
import { handlebarsCompile } from '@researchdatabox/sails-ng-common';

export interface NamedQueriesInput {
  usage(brand: BrandingModel): Promise<NamedQueryUsage>;
  relations?(brand: BrandingModel, type: string): Promise<NormalizedRecordRelation[]>;
  readonly queries: ReferenceRepositories['namedQueries'];
  readonly log: ILogger;
  readonly config: {
    bootstrap?: { bootstrapDataPath?: string };
    namedQuery?: { supportedCollections?: string[]; queries?: Record<string, NamedQueryDefinition> };
  };
  readonly recordGraphql?: Pick<RecordGraphql, 'getReadSchema' | 'getBootstrapReadSchema' | 'execute'>;
  readonly savedGrids?: Pick<SavedGrids, 'sources'>;
  readonly defaultPortal?: string;
  readonly confirmationSecret?: string;
  readonly records?: Pick<RecordsService, 'getRelatedRecords'>;
  target(name: string): NamedQueryTargetMetadata;
  execute(request: NamedQueryRequest, count?: boolean): Promise<NamedQueryPage>;
}

export type NamedQueryResponseMetadata = Record<string, unknown> | string | number | boolean | null;

type AnyRecord = Record<string, unknown>;
type BrandScope = { type: 'field'; fieldPath: string } | { type: 'userRoles'; fieldPath: '' };
const isRecordValue = (value: unknown): value is AnyRecord => typeof value === 'object' && value !== null;

const getStringProperty = (value: unknown, propertyName: string): string | undefined => {
  if (!isRecordValue(value)) {
    return undefined;
  }

  const propertyValue = value[propertyName];
  return typeof propertyValue === 'string' ? propertyValue : undefined;
};

const getIdentifierProperty = (value: unknown, propertyName: string): string | undefined => {
  if (!isRecordValue(value)) {
    return undefined;
  }

  const propertyValue = value[propertyName];
  if (typeof propertyValue === 'string' || typeof propertyValue === 'number') {
    return String(propertyValue);
  }

  return undefined;
};

const parseSerializedValue = <T>(input: unknown, fallback: T): T => {
  if (typeof input === 'string') {
    if (input.length === 0) {
      return fallback;
    }
    try {
      return JSON.parse(input) as T;
    } catch (_error) {
      return fallback;
    }
  }

  if (input === undefined || input === null) {
    return fallback;
  }

  return input as T;
};

class InvalidStoredNamedQueryError extends Error {}

const parseStoredValue = <T>(input: unknown, fallback: T): T => {
  if (typeof input === 'string' && input.length > 0) {
    try {
      return JSON.parse(input) as T;
    } catch {
      throw new InvalidStoredNamedQueryError(
        'Invalid stored named-query JSON. Repair the definition using the named-query API or restore the operator checkpoint before execution.'
      );
    }
  }
  return input === undefined || input === null || input === '' ? fallback : (input as T);
};

const parseObjectParamValue = (queryParamKey: string, value: unknown): Record<string, unknown> => {
  if (_.isPlainObject(value)) {
    return value as Record<string, unknown>;
  }

  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (_.isPlainObject(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch (_error) {
      throw Error(`${queryParamKey} must be a valid JSON object`);
    }
  }

  throw Error(`${queryParamKey} must be a valid JSON object`);
};

const DEFAULT_BOOTSTRAP_DATA_PATH = 'bootstrap-data';

export namespace Services {
  type RecordLike = AnyRecord & Partial<RecordModel> & { createdAt?: string | Date; updatedAt?: string | Date };

  export class NamedQueryService {
    private readonly confirmationSecret: string;

    public constructor(private readonly input: NamedQueriesInput) {
      // Without a shared key, confirmations are valid only for this application instance.
      this.confirmationSecret = input.confirmationSecret || randomBytes(32).toString('hex');
    }

    private updateChronicle(
      info: Record<string, unknown>,
      errors: unknown[] = [],
      level: 'debug' | 'info' | 'warn' = 'debug'
    ): void {
      recordServiceChronicle(this.input.log, info, errors, level);
    }

    public async bootstrapData(defBrand: BrandingModel) {
      const bootstrapPath = this.getBootstrapDataPath();
      let fileNames: string[] = [];
      const fileOps = this.getBootstrapFileOps();

      try {
        const fileEntries = await fileOps.readdir(bootstrapPath, { withFileTypes: true });
        fileNames = fileEntries
          .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
          .map(entry => entry.name)
          .sort((a, b) => a.localeCompare(b));
      } catch (error) {
        const ioError = error as NodeJS.ErrnoException;
        if (ioError.code === 'ENOENT') {
          this.input.log.verbose(`Named query bootstrap data path not found: ${bootstrapPath}`);
        } else {
          this.input.log.error(
            `Failed to read named query bootstrap data path: ${bootstrapPath}`,
            bootstrapFailureDetails(error)
          );
        }
      }

      for (const fileName of fileNames) {
        try {
          const filePath = path.join(bootstrapPath, fileName);
          const definition = await this.readJsonFile<NamedQueryDefinition>(filePath);
          if (!definition) {
            continue;
          }

          const name = fileName.replace(/\.json$/, '');
          assertNamedQueryDefinition(definition);
          if (
            !name ||
            (definition.source !== 'graphql' &&
              (typeof definition.collectionName !== 'string' || !definition.collectionName.length))
          ) {
            this.input.log.error(
              `Skipping named query bootstrap file with missing name or collectionName: ${fileName}`
            );
            continue;
          }

          const existing = await this.input.queries.findByKey(`${defBrand.id}_${name}`);
          if (existing) {
            this.input.log.verbose(`Skipping existing named query bootstrap data: ${name}`);
            continue;
          }

          if (definition.source === 'graphql') {
            // Trusted file import compiles the schema without granting a caller read access.
            const { recordGraphql, defaultPortal } = this.input;
            let schema: GraphQLSchema;
            try {
              if (!recordGraphql || !defaultPortal) throw new Error('Missing read schema scope');
              schema = await recordGraphql.getBootstrapReadSchema(defBrand, defaultPortal);
            } catch {
              throw new GraphqlNamedQueryValidationError([
                graphqlDiagnostic(
                  'GRAPHQL_SCHEMA_UNAVAILABLE',
                  'graphql.document',
                  'The configured read schema is unavailable for import.'
                ),
              ]);
            }
            const { validation } = validateGraphqlNamedQuery(definition, schema);
            if (!validation.valid) throw new GraphqlNamedQueryValidationError(validation.diagnostics);
            await this.persistNewDefinition(defBrand, name, definition);
          } else {
            await this.create(defBrand, name, definition);
          }
          this.input.log.verbose(`Bootstrapped named query: ${name}`);
        } catch (error) {
          const details =
            error instanceof GraphqlNamedQueryValidationError
              ? error.diagnostics
                  .slice(0, 10)
                  .map(item => `${item.code} at ${item.field} (${item.line}:${item.column})`)
                  .join('; ')
              : bootstrapFailureDetails(error);
          this.input.log.error(`Failed to bootstrap named query from file: ${fileName}`, details);
        }
      }

      // Deployments can supply database seeds even when no seed directory exists.
      // File seeds and existing administrator edits take precedence.
      for (const [name, definition] of Object.entries(this.input.config.namedQuery?.queries ?? {})) {
        try {
          if (!name || typeof definition?.collectionName !== 'string' || !definition.collectionName.length) {
            this.input.log.error(`Skipping named query config seed with missing name or collectionName: ${name}`);
            continue;
          }
          if (await this.input.queries.findByKey(`${defBrand.id}_${name}`)) continue;
          await this.create(defBrand, name, definition);
        } catch (error) {
          this.input.log.error(`Failed to bootstrap named query from config: ${name}`, bootstrapFailureDetails(error));
        }
      }
    }

    private getBootstrapDataPath(): string {
      const configuredPath = _.get(this.input.config, 'bootstrap.bootstrapDataPath', DEFAULT_BOOTSTRAP_DATA_PATH);
      return path.resolve(String(configuredPath), 'namedqueries');
    }

    protected getBootstrapFileOps(): Pick<typeof fs, 'readdir' | 'readFile'> {
      return fs;
    }

    private async readJsonFile<T>(filePath: string): Promise<T | null> {
      try {
        const content = await this.getBootstrapFileOps().readFile(filePath, 'utf8');
        return JSON.parse(content) as T;
      } catch (error) {
        this.input.log.error(
          `Failed to read named query bootstrap file: ${path.basename(filePath)}`,
          bootstrapFailureDetails(error)
        );
        return null;
      }
    }

    public resolveBrandScope(collectionName: string): BrandScope {
      return this.input.target(collectionName).scope;
    }

    private getMongoQueryValue(mongoQuery: Record<string, unknown>, path: string): unknown {
      return Object.prototype.hasOwnProperty.call(mongoQuery, path) ? mongoQuery[path] : _.get(mongoQuery, path);
    }

    private setMongoQueryValue(mongoQuery: Record<string, unknown>, path: string, value: unknown): void {
      if (path.includes('.')) {
        mongoQuery[path] = value;
      } else {
        _.set(mongoQuery, path, value);
      }
    }

    private unsetIgnoredQueryParameter(
      mongoQuery: Record<string, unknown>,
      queryParam: QueryParameterDefinition
    ): void {
      const existing = this.getMongoQueryValue(mongoQuery, queryParam.path);
      if (queryParam.type === DataType.Date && queryParam.queryType && _.isPlainObject(existing)) {
        // Date bounds can share a path. Remove only this parameter's comparison,
        // retaining supplied sibling bounds and unrelated static operators.
        const remaining = _.omit(existing as Record<string, unknown>, queryParam.queryType);
        if (!_.isEmpty(remaining)) {
          this.setMongoQueryValue(mongoQuery, queryParam.path, remaining);
          return;
        }
      }
      this.unsetMongoQueryValue(mongoQuery, queryParam.path);
    }

    private unsetMongoQueryValue(mongoQuery: Record<string, unknown>, path: string): void {
      if (Object.prototype.hasOwnProperty.call(mongoQuery, path)) {
        delete mongoQuery[path];
      } else {
        _.unset(mongoQuery, path);
      }
    }

    private serializeDefinition(
      brand: BrandingModel,
      name: string,
      config: NamedQueryDefinition,
      existing?: NamedQueryDefinitionRow
    ) {
      const common = {
        name,
        branding: brand.id,
        description: config.description ?? existing?.description ?? null,
      };
      if (config.source === 'graphql') {
        return {
          ...common,
          source: 'graphql',
          graphql: JSON.stringify(config.graphql),
          collectionName: null,
          mongoQuery: null,
          queryParams: null,
          resultObjectMapping: null,
          brandIdFieldPath: null,
          sort: null,
          relatedRecordFilters: null,
          expandRelations: false,
        };
      }
      // Always derive the database scope from the registered target.
      const brandScope = this.resolveBrandScope(config.collectionName);
      const replacing = existing?.source != null && existing.source !== 'database';
      if (replacing) {
        for (const field of ['mongoQuery', 'queryParams', 'resultObjectMapping'] as const) {
          if (config[field] === undefined) throw new NamedQueryDefinitionError(field);
        }
      }
      const serialize = (stored: string | null | undefined, value: unknown, changed = JSON.stringify(value)) =>
        stored && _.isEqual(parseSerializedValue(stored, undefined), value) ? stored : changed;
      return {
        ...common,
        // Preserve an explicit database source when a legacy editor omits it.
        ...(config.source !== undefined
          ? { source: config.source }
          : existing?.source === 'database'
            ? { source: 'database' }
            : replacing
              ? { source: null }
              : {}),
        ...(replacing ? { graphql: null } : {}),
        collectionName: config.collectionName,
        mongoQuery: serialize(existing?.mongoQuery, config.mongoQuery),
        queryParams: serialize(existing?.queryParams, config.queryParams),
        resultObjectMapping: serialize(existing?.resultObjectMapping, config.resultObjectMapping),
        brandIdFieldPath: brandScope.fieldPath,
        sort: serialize(
          existing?.sort,
          config.sort ?? [],
          Array.isArray(config.sort) && config.sort.length > 0 ? JSON.stringify(config.sort) : ''
        ),
        expandRelations: config.expandRelations === true,
        relatedRecordFilters: serialize(
          existing?.relatedRecordFilters,
          config.relatedRecordFilters ?? [],
          Array.isArray(config.relatedRecordFilters) && config.relatedRecordFilters.length > 0
            ? JSON.stringify(config.relatedRecordFilters)
            : ''
        ),
      };
    }

    private async validateWrite(
      brand: BrandingModel,
      input: unknown,
      caller?: ReadCaller,
      existing?: NamedQueryDefinitionRow
    ): Promise<NamedQueryDefinition> {
      assertNamedQueryDefinition(input);
      if (input.source === 'graphql') {
        const context = completeGraphqlCaller(caller, brand) ? caller : undefined;
        const { validation, prepared } = await inspectGraphqlNamedQuery(
          input,
          context,
          brand.id,
          this.input.recordGraphql
        );
        if (!prepared) throw new GraphqlNamedQueryValidationError(validation.diagnostics);
        if (prepared.definition.graphql.provenance?.explorerPortal) {
          if (!this.input.savedGrids) throw new SavedGridError(503, 'UNAVAILABLE');
          await validateExplorerReference(this.input.savedGrids, prepared.definition, context, existing);
        }
        return prepared.definition;
      }
      return input;
    }

    public async create(brand: BrandingModel, name: string, input: unknown, caller?: ReadCaller) {
      return this.persistNewDefinition(brand, name, await this.validateWrite(brand, input, caller));
    }

    private async persistNewDefinition(brand: BrandingModel, name: string, input: NamedQueryDefinition) {
      if (await this.input.queries.findByKey(`${brand.id}_${name}`)) {
        throw new Error(`Named query '${name}' already exists`);
      }
      return this.input.queries.createDefinition(this.serializeDefinition(brand, name, input));
    }

    public async list(brand: BrandingModel): Promise<NamedQueryCatalogueEntry[]> {
      const records = await this.input.queries.listForBrand(brand.id);
      return records.map(r => {
        try {
          namedQuerySource({ source: r.source ?? undefined });
        } catch (error) {
          if (!(error instanceof NamedQueryDefinitionError)) throw error;
          // Keep a damaged row identifiable/deletable without treating its stored
          // execution fields as a database definition or hiding unrelated rows.
          const invalid: InvalidNamedQueryCatalogueEntry = {
            name: r.name,
            source: r.source,
            valid: false,
            diagnostics: [
              {
                code: 'INVALID_NAMED_QUERY_SOURCE',
                severity: 'error',
                capability: 'definition',
                field: 'source',
                reason: 'The saved named query has an unsupported source.',
                line: 0,
                column: 0,
              },
            ],
          };
          return invalid;
        }
        if (r.source === 'graphql')
          return {
            name: r.name,
            source: 'graphql' as const,
            ...(r.description != null ? { description: r.description } : {}),
            graphql: new GraphqlNamedQueryConfig(r).graphql,
          };
        return {
          name: r.name,
          ...(r.source === 'database' ? { source: 'database' as const } : {}),
          ...(r.description != null ? { description: r.description } : {}),
          collectionName: r.collectionName ?? '',
          mongoQuery: parseStoredValue<Record<string, unknown>>(r.mongoQuery, {}),
          queryParams: parseStoredValue<Record<string, NamedQueryParam>>(r.queryParams, {}),
          resultObjectMapping: parseStoredValue<Record<string, string>>(r.resultObjectMapping, {}),
          brandIdFieldPath: r.brandIdFieldPath || undefined,
          sort: r.sort ? parseStoredValue<Array<Record<string, 'ASC' | 'DESC'>>>(r.sort, []) : undefined,
          expandRelations: r.expandRelations || false,
          relatedRecordFilters: r.relatedRecordFilters
            ? parseStoredValue<RelatedRecordFilter[]>(r.relatedRecordFilters, [])
            : undefined,
        };
      });
    }

    private async prepareUpdate(brand: BrandingModel, name: string, input: unknown, caller?: ReadCaller) {
      const key = `${brand.id}_${name}`;
      const existing = await this.input.queries.findByKey(key);
      if (!existing) throw new Error(`Named query '${name}' not found`);
      const definition = await this.validateWrite(brand, input, caller, existing);
      const serialized = this.serializeDefinition(brand, name, definition, existing);
      let previous: NamedQueryDefinition | undefined;
      try {
        previous = readNamedQueryConfig(existing);
      } catch (error) {
        // A damaged source or stored payload remains repairable after explicit review.
        if (!(error instanceof NamedQueryDefinitionError || error instanceof InvalidStoredNamedQueryError)) throw error;
      }
      const changes = namedQueryBreakingChanges(previous, definition);
      const review: NamedQueryUpdateReview = {
        required: changes.length > 0,
        changes,
        usageComplete: false,
        usedBy: changes.length ? ((await this.getUsage(brand))[name] ?? []) : [],
      };
      return { key, existing, serialized, review };
    }

    public async reviewUpdate(
      brand: BrandingModel,
      name: string,
      input: unknown,
      caller?: ReadCaller
    ): Promise<NamedQueryUpdateReview> {
      const { existing, serialized, review } = await this.prepareUpdate(brand, name, input, caller);
      if (!review.required) return review;
      return {
        ...review,
        confirmation: updateConfirmation(this.confirmationSecret, existing, serialized, review, caller),
      };
    }

    public async update(
      brand: BrandingModel,
      name: string,
      input: unknown,
      caller?: ReadCaller,
      confirmation?: string
    ) {
      const { key, existing, serialized, review } = await this.prepareUpdate(brand, name, input, caller);
      if (
        review.required &&
        (!confirmation ||
          !updateConfirmation(this.confirmationSecret, existing, serialized, review, caller, confirmation))
      ) {
        throw new NamedQueryUpdateConfirmationError(review);
      }
      const updated = await this.input.queries.reviseDefinition(key, serialized, existing);
      if (!updated) throw new NamedQueryUpdateConflictError();
      return updated;
    }

    public getUsage(brand: BrandingModel) {
      return this.input.usage(brand);
    }

    public async delete(brand: BrandingModel, name: string) {
      const key = `${brand.id}_${name}`;
      const existing = await this.input.queries.findByKey(key);
      if (!existing) {
        throw new Error(`Named query '${name}' not found`);
      }
      const consumers = (await this.getUsage(brand))[name] ?? [];
      if (consumers.length) throw new NamedQueryInUseError(consumers);
      return this.input.queries.removeByKey(key);
    }

    async getNamedQueryConfig(brand: BrandingModel, namedQuery: string): Promise<ResolvedNamedQueryConfig | null> {
      const row = await this.input.queries.findByKey(`${brand.id}_${namedQuery}`);
      return row ? readNamedQueryConfig(row) : null;
    }

    getSupportedCollections(): string[] {
      const collections = _.get(this.input.config, ['namedQuery', 'supportedCollections'], []) as unknown;
      return Array.isArray(collections) ? collections.filter((c): c is string => typeof c === 'string') : [];
    }

    /** Declared filters are trusted configuration; parameters can only replace literal leaves. */
    private async declaredRelationCriteria(
      filters: RelatedRecordFilter[],
      collectionName: string,
      queryParams: Record<string, QueryParameterDefinition>,
      paramMap: Record<string, unknown>,
      brand: BrandingModel,
      user: unknown,
      sort: NamedQuerySortConfig | undefined
    ): Promise<Record<string, unknown>[]> {
      const principal = user as { username?: string; roles?: Array<{ name: string; branding: unknown }> };
      if (collectionName !== 'record' || !principal?.username || !Array.isArray(principal.roles)) {
        throw new Error('Declared relation filters require an authenticated record query');
      }
      const safePath = (path: string) =>
        typeof path === 'string' &&
        path.length > 0 &&
        _.toPath(path).every(token => /^[A-Za-z_][A-Za-z0-9_]*$/.test(token)) &&
        _.toPath(path).join('.') === path;
      for (const entry of sort ?? [])
        for (const [field, direction] of Object.entries(entry)) {
          if (
            !safePath(field) ||
            !(
              field === 'redboxOid' ||
              field === 'lastSaveDate' ||
              field === 'dateCreated' ||
              field.startsWith('metadata.') ||
              field.startsWith('metaMetadata.')
            ) ||
            !['ASC', 'DESC'].includes(direction)
          ) {
            throw new Error('Unsupported declared relation sort');
          }
        }
      const roles = principal.roles
        .filter(role => {
          const brandingId =
            typeof role.branding === 'object' ? (role.branding as { id?: unknown })?.id : role.branding;
          return brandingId != null && String(brandingId) === String(brand.id);
        })
        .map(role => role.name);
      const acl = {
        $or: [
          { 'authorization.view': principal.username },
          { 'authorization.edit': principal.username },
          { 'authorization.viewRoles': { $in: roles } },
          { 'authorization.editRoles': { $in: roles } },
        ],
      };
      const criteria: Record<string, unknown>[] = [acl];
      const groups = new Map<string, RelatedRecordFilter[]>();
      for (const filter of filters) {
        if (
          !filter.rootRecordType ||
          !filter.relationId ||
          Object.keys(filter).some(
            key =>
              !['rootRecordType', 'relationId', 'mongoQuery', 'collectionName', 'localField', 'foreignField'].includes(
                key
              )
          )
        ) {
          throw new Error('Unsupported declared relation filter');
        }
        const key = JSON.stringify([filter.rootRecordType, filter.relationId]);
        groups.set(key, [...(groups.get(key) ?? []), filter]);
      }
      for (const group of groups.values()) {
        const { rootRecordType, relationId } = group[0];
        if (!this.input.relations) throw new Error('Record relations are unavailable');
        const relations = (await this.input.relations(brand, rootRecordType!)).filter(
          relation => relation.id === relationId
        );
        if (relations.length !== 1) throw new Error('Unknown declared relation');
        const relation = relations[0];
        const local = relation.localField || 'redboxOid';
        if (
          !safePath(local) ||
          !safePath(relation.foreignField) ||
          (relation.oidProperty && !safePath(relation.oidProperty))
        ) {
          throw new Error('Unsupported literal-field relation query path');
        }
        const predicates = group.map(filter => {
          const predicate = _.cloneDeep(filter.mongoQuery);
          const params = _.pickBy(queryParams, param => this.getMongoQueryValue(predicate, param.path) !== undefined);
          this.setParamsInQuery(predicate, params, paramMap, undefined, true);
          const validate = (value: unknown): void => {
            if (Array.isArray(value)) {
              value.forEach(validate);
              return;
            }
            if (!_.isPlainObject(value)) return;
            for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
              if (
                key.startsWith('$') &&
                ![
                  '$and',
                  '$or',
                  '$nor',
                  '$eq',
                  '$ne',
                  '$in',
                  '$nin',
                  '$gt',
                  '$gte',
                  '$lt',
                  '$lte',
                  '$exists',
                  '$not',
                  '$regex',
                  '$options',
                  '$elemMatch',
                ].includes(key)
              ) {
                throw new Error('Unsupported relation aggregation or predicate');
              }
              if (!key.startsWith('$') && !['>', '>=', '<', '<=', '!='].includes(key) && !safePath(key))
                throw new Error('Unsupported literal-field query path');
              validate(child);
            }
          };
          validate(predicate);
          return predicate;
        });
        const { records: sources } = await this.input.execute(
          {
            target: 'record',
            tenant: brand.id,
            start: 0,
            rows: 1001,
            expression: { $and: [{ 'metaMetadata.type': relation.recordType }, acl, ...predicates] },
            datePaths: Object.values(queryParams)
              .filter(param => param.type === DataType.Date)
              .map(param => param.path),
          },
          false
        );
        if (sources.length > 1000) throw new Error('Declared relation source ID limit exceeded');
        const ids = _.uniq(
          sources.flatMap(source => {
            // Mongo dotted paths traverse object arrays; Lodash get alone does not.
            // Walk those arrays, then reuse the resolver's reference normalization.
            const read = (value: unknown, tokens: string[]): unknown[] => {
              if (!tokens.length) return [value];
              if (Array.isArray(value)) return value.flatMap(item => read(item, tokens));
              return read(_.get(value, [tokens[0]]), tokens.slice(1));
            };
            return read(source, _.toPath(relation.foreignField)).flatMap(value => {
              const references = normalizeRelatedReferences(value);
              if (references.invalidIndices.length) throw new Error('Unsupported relation identifier');
              return references.values;
            });
          })
        );
        if (ids.length > 1000) throw new Error('Declared relation source ID limit exceeded');
        // Objects and scalar references share the same authorized source set.
        const reference = relation.oidProperty
          ? { $or: [{ [local]: { $in: ids } }, { [`${local}.${relation.oidProperty}`]: { $in: ids } }] }
          : { [local]: { $in: ids } };
        criteria.push({ 'metaMetadata.type': rootRecordType }, reference);
      }
      return criteria;
    }

    async performNamedQuery(
      _brandIdFieldPath: string,
      resultObjectMapping: Record<string, unknown>,
      collectionName: string,
      mongoQuery: Record<string, unknown>,
      queryParams: Record<string, QueryParameterDefinition>,
      paramMap: Record<string, unknown>,
      brand: BrandingModel,
      start: number,
      rows: number,
      _user: unknown = undefined,
      sort: NamedQuerySortConfig | undefined = undefined,
      expandRelations: boolean = false,
      relatedRecordFilters: RelatedRecordFilter[] = [],
      budget?: NamedQueryExecutionBudget
    ): Promise<ListAPIResponse<NamedQueryResponseRecord>> {
      if (budget && previewDeadlineIssue({ collectionName, expandRelations, relatedRecordFilters }))
        throw new NamedQueryAssistanceError('PREVIEW_DEADLINE_UNSUPPORTED', 422);
      const declared = relatedRecordFilters.filter(
        filter => filter.rootRecordType !== undefined || filter.relationId !== undefined
      );
      const criteria = declared.length
        ? await this.declaredRelationCriteria(declared, collectionName, queryParams, paramMap, brand, _user, sort)
        : [];
      if (declared.length && !(sort ?? []).some(entry => 'redboxOid' in entry))
        sort = [...(sort ?? []), { redboxOid: 'ASC' }];
      const rootParams = declared.length
        ? _.pickBy(queryParams, param => this.getMongoQueryValue(mongoQuery, param.path) !== undefined)
        : queryParams;
      if (budget) {
        budget.run(() => this.setParamsInQuery(mongoQuery, rootParams, paramMap, budget));
        if (budget.outputTruncated) return new ListAPIResponse<NamedQueryResponseRecord>();
        budget.run(() => budget.query(mongoQuery));
      } else this.setParamsInQuery(mongoQuery, rootParams, paramMap, undefined, declared.length > 0);

      if (relatedRecordFilters.length) {
        for (const filter of relatedRecordFilters.filter(filter => !declared.includes(filter))) {
          assertNamedQueryPath(filter.localField);
          assertNamedQueryPath(filter.foreignField);
          const filterMongoQuery = _.cloneDeep(filter.mongoQuery);
          const filterQueryParams = _.pickBy(queryParams, queryParam => _.has(filterMongoQuery, queryParam.path));
          this.setParamsInQuery(filterMongoQuery, filterQueryParams, paramMap, undefined, declared.length > 0);
          const { records: relatedRecords } = await this.input.execute(
            {
              target: filter.collectionName,
              tenant: String(brand.id),
              expression: filterMongoQuery,
              start: 0,
              select: [filter.foreignField],
            },
            false
          );
          const relatedIds = _.uniq(
            relatedRecords
              .map(relatedRecord => _.get(relatedRecord, filter.foreignField))
              .filter(id => id != null && id !== '')
          );
          const existingLocalFieldFilter = this.getMongoQueryValue(mongoQuery, filter.localField);
          const existingRelatedIds = _.isPlainObject(existingLocalFieldFilter)
            ? _.get(existingLocalFieldFilter, '$in')
            : undefined;
          if (
            existingLocalFieldFilter != null &&
            !(
              Array.isArray(existingRelatedIds) &&
              Object.keys(existingLocalFieldFilter as Record<string, unknown>).length === 1
            )
          ) {
            throw new Error(
              'Unsupported stored named-query related-filter intersection. Move the existing local-field criterion to an explicit and/$and clause before using a related filter. See p3-r-operations.md.'
            );
          }
          if (Array.isArray(existingRelatedIds)) {
            this.setMongoQueryValue(mongoQuery, filter.localField, {
              $in: _.intersection(existingRelatedIds, relatedIds),
            });
          } else {
            this.setMongoQueryValue(mongoQuery, filter.localField, { $in: relatedIds });
          }
        }
      }

      const brandScope = this.resolveBrandScope(collectionName);
      const that = this;
      if (brandScope.type === 'userRoles') {
        return this.performUserNamedQuery(resultObjectMapping, mongoQuery, brand, start, rows, sort);
      }

      const datePaths = Object.values(queryParams)
        .filter(param => param.type === DataType.Date)
        .map(param => param.path);
      const operation = this.input.execute({
        ...(budget ? { previewBudget: budget } : {}),
        target: collectionName,
        ...(collectionName === 'record' && datePaths.length ? { datePaths } : {}),
        tenant: String(brand.id),
        expression: criteria.length ? { $and: [mongoQuery, ...criteria] } : mongoQuery,
        start,
        rows,
        sort,
      });
      const { total: totalItems, records: results } = budget ? await budget.wait(operation) : await operation;
      budget?.scan(results.length);
      this.updateChronicle({
        namedQueryCollection: collectionName,
        namedQueryStart: start,
        namedQueryRows: rows,
        namedQueryTotalItems: totalItems,
      });

      const responseRecords: NamedQueryResponseRecord[] = [];
      const recordsService = this.input.records;
      const expandRelationsActual = expandRelations === true && collectionName === 'record';
      if (expandRelations === true && collectionName !== 'record') {
        this.updateChronicle({ namedQueryRelationsIgnored: true });
      }

      // 'user' collections are scoped and rendered separately via performUserNamedQuery,
      // so anything reaching this loop is a record-like (record or scoped dynamic) model.
      for (const record of results) {
        const recordItem = record as RecordLike;

        if (expandRelationsActual && recordsService && recordItem.redboxOid) {
          try {
            const relationships = await recordsService.getRelatedRecords(recordItem.redboxOid, brand);
            recordItem.relationships = relationships;
          } catch (err) {
            this.updateChronicle(
              { namedQueryRelationshipOid: recordItem.redboxOid, namedQueryRelationshipOutcome: 'failed' },
              [err]
            );
          }
        }

        let defaultMetadata: NamedQueryResponseMetadata = {};
        const variables: Record<string, unknown> = { record: recordItem };
        if (!_.isEmpty(resultObjectMapping)) {
          const resultMetadata = _.cloneDeep(resultObjectMapping);
          for (const [key, value] of Object.entries(resultObjectMapping)) {
            let mapped: unknown;
            try {
              mapped = budget
                ? budget.run(() => that.runTemplate(value as string, variables, budget))
                : that.runTemplate(value as string, variables);
            } catch (error) {
              if (!budget || !(error instanceof NamedQueryPreviewOutputLimitError || error instanceof RangeError))
                throw error;
              budget.outputTruncated = true;
              break;
            }
            if (budget && !budget.output({ [key]: mapped })) break;
            _.set(resultMetadata, key, mapped);
          }
          defaultMetadata = resultMetadata as NamedQueryResponseMetadata;
        } else {
          defaultMetadata =
            collectionName === 'record'
              ? (that.runTemplate('record.metadata', variables) as NamedQueryResponseMetadata)
              : (recordItem as unknown as NamedQueryResponseMetadata);
          if (budget && !budget.output(defaultMetadata)) break;
        }
        if (budget?.outputTruncated) break;

        const responseRecord: NamedQueryResponseRecord = new NamedQueryResponseRecord({
          oid: recordItem.redboxOid ?? getIdentifierProperty(recordItem, 'id') ?? '',
          title:
            getStringProperty(recordItem.metadata, 'title') ??
            getStringProperty(recordItem, 'name') ??
            getStringProperty(recordItem, 'title') ??
            '',
          metadata: defaultMetadata,
          lastSaveDate: recordItem.lastSaveDate ?? null,
          dateCreated: recordItem.dateCreated ?? null,
        });
        if (budget && !budget.output(Object.assign({}, responseRecord, { metadata: undefined }))) break;
        responseRecords.push(responseRecord);
      }
      const response = new ListAPIResponse<NamedQueryResponseRecord>();

      const startIndex = start;
      const noItems = rows;
      const pageNumber = Math.floor(startIndex / noItems + 1);

      response.records = responseRecords;
      response.summary.start = start;
      response.summary.page = pageNumber;
      response.summary.numFound = totalItems;

      return response;
    }

    private async performUserNamedQuery(
      resultObjectMapping: Record<string, unknown>,
      mongoQuery: Record<string, unknown>,
      brand: BrandingModel,
      start: number,
      rows: number,
      sort: NamedQuerySortConfig | undefined = undefined
    ): Promise<ListAPIResponse<NamedQueryResponseRecord>> {
      const { total: totalItems, records: pagedUsers } = await this.input.execute({
        target: 'user',
        tenant: String(brand.id),
        expression: mongoQuery,
        start,
        rows,
        sort,
      });
      const responseRecords: NamedQueryResponseRecord[] = [];

      for (const userRecord of pagedUsers) {
        let defaultMetadata: NamedQueryResponseMetadata = {};
        const variables: Record<string, unknown> = { record: userRecord };
        if (!_.isEmpty(resultObjectMapping)) {
          const resultMetadata = _.cloneDeep(resultObjectMapping);
          _.forOwn(resultObjectMapping, (value: unknown, key: string) => {
            _.set(resultMetadata, key, this.runTemplate(value as string, variables));
          });
          defaultMetadata = resultMetadata as NamedQueryResponseMetadata;
        } else {
          defaultMetadata = {
            type: this.runTemplate('record.type', variables),
            name: this.runTemplate('record.name', variables),
            email: this.runTemplate('record.email', variables),
            username: this.runTemplate('record.username', variables),
            lastLogin: this.runTemplate('record.lastLogin', variables),
          };
        }

        responseRecords.push(
          new NamedQueryResponseRecord({
            oid: '',
            title: '',
            metadata: defaultMetadata,
            lastSaveDate: typeof userRecord.updatedAt === 'string' ? userRecord.updatedAt : null,
            dateCreated: typeof userRecord.createdAt === 'string' ? userRecord.createdAt : null,
          })
        );
      }

      const response = new ListAPIResponse<NamedQueryResponseRecord>();
      response.records = responseRecords;
      response.summary.start = start;
      response.summary.page = Math.floor(start / rows + 1);
      response.summary.numFound = totalItems;
      return response;
    }

    setParamsInQuery(
      mongoQuery: Record<string, unknown>,
      queryParams: Record<string, QueryParameterDefinition>,
      paramMap: Record<string, unknown>,
      budget?: NamedQueryExecutionBudget,
      literalParameters = false
    ) {
      // Inspect raw client values without changing the retained conversion pipeline.
      for (const [name, definition] of Object.entries(queryParams))
        assertNamedQueryParameterSafe(name, definition, paramMap[name]);
      for (const queryParamKey in queryParams) {
        let value = paramMap[queryParamKey];
        const queryParam: QueryParameterDefinition = queryParams[queryParamKey];
        assertNamedQueryPath(queryParam.path);

        if (_.isUndefined(value) && queryParam.required === true) {
          throw Error(`${queryParamKey} is a required parameter`);
        }

        if (_.isUndefined(value)) {
          if (queryParam.whenUndefined == NamedQueryWhenUndefinedOptions.ignore) {
            this.unsetIgnoredQueryParameter(mongoQuery, queryParam);
            continue;
          }

          if (queryParam.whenUndefined == NamedQueryWhenUndefinedOptions.defaultValue) {
            value = queryParam.defaultValue;
          }
        }

        if (queryParam.template && !_.isEmpty(queryParam.template)) {
          value = this.runTemplate(queryParam.template, { value, queryParams, paramMap }, budget);
          if (budget?.outputTruncated) return mongoQuery;
        }

        // Validate the evaluated template result, including values selected from
        // undeclared request parameters, before coercion can hide its shape.
        const primitive = (item: unknown): boolean =>
          item == null || ['string', 'number', 'boolean', 'undefined'].includes(typeof item);
        if (
          literalParameters &&
          !(primitive(value) || (queryParam.type === DataType.Array && Array.isArray(value) && value.every(primitive)))
        ) {
          throw new Error('Relation parameters must be literal values of the declared type');
        }

        if (queryParam.type == DataType.Number) {
          if (!_.isUndefined(value) && value !== null && value !== '') {
            value = _.toNumber(value);
          }
        }

        if (queryParam.type == DataType.Boolean) {
          if (!_.isUndefined(value)) {
            if (typeof value === 'string') {
              value = value.toLowerCase() === 'true';
            } else {
              value = Boolean(value);
            }
          }
        }

        if (queryParam.type == DataType.Array) {
          if (!_.isUndefined(value) && !Array.isArray(value)) {
            if (typeof value === 'string') {
              const trimmed = value.trim();
              if (trimmed === '') {
                value = [];
              } else if (trimmed.startsWith('[')) {
                const parsed = parseSerializedValue<unknown[]>(trimmed, [value]);
                value = Array.isArray(parsed) ? parsed : [value];
              } else {
                value = [value];
              }
            } else {
              value = value !== null && value !== '' ? [value] : [];
            }
          }
        }

        if (queryParam.type == DataType.Object && !_.isUndefined(value)) {
          value = parseObjectParamValue(queryParamKey, value);
        }

        if (literalParameters && value != null) {
          const type = queryParam.type || DataType.String;
          const valid =
            type === DataType.String
              ? typeof value === 'string'
              : type === DataType.Number
                ? typeof value === 'number' && Number.isFinite(value)
                : type === DataType.Boolean
                  ? typeof value === 'boolean'
                  : type === DataType.Array
                    ? Array.isArray(value) && value.every(primitive)
                    : type === DataType.Date
                      ? typeof value === 'string' ||
                        (queryParam.format === NamedQueryFormatOptions.days &&
                          typeof value === 'number' &&
                          Number.isFinite(value))
                      : false;
          if (!valid) throw new Error('Relation parameters must be literal values of the declared type');
        }

        // Also inspect decoded/template operands before trusted query operators wrap them.
        if (paramMap[queryParamKey] !== undefined || !_.isEmpty(queryParam.template))
          assertNamedQueryParameterSafe(queryParamKey, queryParam, value);

        if (queryParam.type != DataType.Date && queryParam.queryType && !_.isEmpty(queryParam.queryType)) {
          const query: Record<string, unknown> = {};
          if (
            value != undefined ||
            (value == undefined && queryParam.whenUndefined != NamedQueryWhenUndefinedOptions.ignore)
          ) {
            query[queryParam.queryType] = value;
            value = query;
          }
        }

        if (queryParam.type == DataType.Date) {
          if (queryParam.queryType && !_.isEmpty(queryParam.queryType)) {
            const query: Record<string, unknown> = {};
            if (queryParam.format == NamedQueryFormatOptions.days && !_.isUndefined(value)) {
              let days = _.toInteger(value);
              let nowDateAddOrSubtract = DateTime.local();
              if (days > 0) {
                //Going forward in time X number of days
                nowDateAddOrSubtract = nowDateAddOrSubtract.plus({ days: days });
              } else if (days < 0) {
                //This "additional" step makes the code self explanatory
                days = days * -1;
                //Going backwards in time X number of days
                nowDateAddOrSubtract = nowDateAddOrSubtract.minus({ days: days });
              }
              value = nowDateAddOrSubtract.toISO();
            }

            query[queryParam.queryType] = value;
            value = query;
          }
        }

        if (value == undefined && queryParam.whenUndefined == NamedQueryWhenUndefinedOptions.ignore) {
          this.unsetIgnoredQueryParameter(mongoQuery, queryParam);
        } else {
          const existingValue = this.getMongoQueryValue(mongoQuery, queryParam.path);
          if (_.isPlainObject(existingValue) && _.isPlainObject(value)) {
            _.merge(value, existingValue);
          }
          this.setMongoQueryValue(mongoQuery, queryParam.path, value);
        }
      }
      return mongoQuery;
    }

    runTemplate(
      templateOrPath: string,
      variables: Record<string, unknown>,
      budget?: NamedQueryExecutionBudget
    ): unknown {
      const templateVars = { ...variables };

      if (templateOrPath && templateOrPath.indexOf('{{') != -1) {
        try {
          if (budget)
            return renderNamedQueryPreviewTemplate(templateOrPath, templateVars, budget.remainingOutputBytes());
          const compiledTemplate = handlebarsCompile(templateOrPath, { noEscape: true });
          return compiledTemplate(templateVars);
        } catch (err) {
          if (budget && (err instanceof NamedQueryPreviewOutputLimitError || err instanceof RangeError)) {
            budget.outputTruncated = true;
            return undefined;
          }
          this.updateChronicle({ namedQueryTemplateOutcome: 'failed' }, [err]);
          throw err;
        }
      }
      return _.get(templateVars, templateOrPath);
    }

    public async performNamedQueryFromConfig(
      config: unknown,
      paramMap: Record<string, unknown>,
      brand: BrandingModel,
      start: number,
      rows: number,
      user?: unknown,
      budget?: NamedQueryExecutionBudget,
      caller?: ReadCaller
    ): Promise<DatabaseNamedQueryResult<NamedQueryResponseRecord> | GraphqlNamedQueryResult<GraphqlNamedQueryRecord>> {
      if (namedQuerySource(config) === 'graphql') {
        return executeGraphqlNamedQuery(this.input.recordGraphql, config, paramMap, brand, start, rows, caller, budget);
      }
      requireDatabaseNamedQuery(config);
      this.updateChronicle({ namedQueryBrandId: brand.id, namedQueryParameterCount: _.size(paramMap) });
      const collectionName = _.get(config, 'collectionName', '') ?? '';
      const resultObjectMapping = _.get(config, 'resultObjectMapping', {}) ?? {};
      const mongoQuery = _.cloneDeep(_.get(config, 'mongoQuery', {}) ?? {});
      const queryParams = (_.get(config, 'queryParams', {}) ?? {}) as Record<string, QueryParameterDefinition>;
      const sort = _.cloneDeep(_.get(config, 'sort', []) ?? []);
      const expandRelations = _.get(config, 'expandRelations', false) as boolean;
      const relatedRecordFilters = _.cloneDeep(
        _.get(config, 'relatedRecordFilters', []) ?? []
      ) as RelatedRecordFilter[];
      return await this.performNamedQuery(
        '',
        resultObjectMapping,
        collectionName,
        mongoQuery,
        queryParams,
        paramMap,
        brand,
        start,
        rows,
        user,
        sort,
        expandRelations,
        relatedRecordFilters,
        budget
      );
    }

    public async performNamedQueryFromConfigResults(
      config: unknown,
      paramMap: Record<string, string>,
      brand: BrandingModel,
      queryName: string,
      start: number = 0,
      rows: number = 30,
      maxRecords: number = 100,
      user: unknown = undefined
    ) {
      requireDatabaseNamedQuery(config);
      const records = [];
      let requestCount = 0;
      this.updateChronicle({ namedQueryName: queryName, namedQueryMaxRecords: maxRecords });

      while (true) {
        // Keep going while there are more results.

        const response = await this.performNamedQueryFromConfig(config, paramMap, brand, start, rows, user);
        if (response?.source === 'graphql') throw new Error('GraphQL named queries do not support offset accumulation');
        requestCount += 1;

        if (!response) {
          // stop if there is no response
          this.updateChronicle({ namedQueryOutcome: 'invalid-response' }, [], 'warn');
          break;
        }

        // add the new records to the collected records
        this.updateChronicle({ namedQueryPageResultCount: response.records.length });
        for (const record of response.records) {
          records.push(record);
        }

        const currentRetrievedCount = start + rows;
        if (response.summary.numFound <= currentRetrievedCount) {
          // stop if the total count is less than or equal to the number of records retrieved so far
          this.updateChronicle({ namedQueryOutcome: 'complete' });
          break;
        }

        // update the start point
        start = currentRetrievedCount;

        // Check the number of records and stop if it exceeds maxRecords.
        if (records.length > maxRecords) {
          this.updateChronicle({ namedQueryOutcome: 'limit-reached' }, [], 'warn');
          break;
        }

        // continue the while loop
      }

      this.updateChronicle({ namedQueryResultCount: records.length, namedQueryRequestCount: requestCount });
      return records;
    }
  }
}

enum DataType {
  Date = 'date',
  Number = 'number',
  String = 'string',
  Boolean = 'boolean',
  Array = 'array',
  Object = 'object',
}

enum NamedQueryWhenUndefinedOptions {
  defaultValue = 'defaultValue',
  ignore = 'ignore',
}

enum NamedQueryFormatOptions {
  days = 'days',
  ISODate = 'ISODate',
}

type NamedQuerySortConfig = Record<string, 'ASC' | 'DESC'>[];

type QueryParameterDefinition = NamedQueryParam;

export class RelatedRecordFilter {
  rootRecordType?: string;
  relationId?: string;
  collectionName: string = '';
  mongoQuery: Record<string, unknown> = {};
  localField: string = '';
  foreignField: string = '';
}

type NamedQueryConfigInput = Omit<
  Partial<NamedQueryAttributes>,
  | 'branding'
  | 'graphql'
  | 'queryParams'
  | 'mongoQuery'
  | 'resultObjectMapping'
  | 'sort'
  | 'expandRelations'
  | 'relatedRecordFilters'
> & {
  branding?: unknown;
  graphql?: unknown;
  metadata?: unknown;
  createdAt?: string;
  updatedAt?: string;
  sort?: unknown;
  expandRelations?: boolean | string;
  relatedRecordFilters?: unknown;
  queryParams?: unknown;
  mongoQuery?: unknown;
  resultObjectMapping?: unknown;
};

export class NamedQueryConfig implements DatabaseNamedQueryDefinition {
  source?: 'database';
  description?: string;
  name: string;
  branding: string;
  metadata: unknown;
  createdAt: string;
  updatedAt: string;
  key: string;
  queryParams: Record<string, QueryParameterDefinition>;
  mongoQuery: Record<string, unknown>;
  collectionName: string;
  resultObjectMapping: Record<string, string>;
  brandIdFieldPath: string;
  sort: NamedQuerySortConfig | undefined;
  expandRelations: boolean;
  relatedRecordFilters: RelatedRecordFilter[];

  constructor(values: NamedQueryConfigInput | null | undefined) {
    requireDatabaseNamedQuery({ source: values?.source ?? undefined });
    if (values?.source === 'database') this.source = 'database';
    if (values?.description != null) this.description = values.description;
    this.name = values?.name ?? '';
    this.branding = values?.branding != null ? String(values.branding) : '';
    this.metadata = values?.metadata;
    this.createdAt = values?.createdAt ?? '';
    this.updatedAt = values?.updatedAt ?? '';
    this.key = values?.key ?? '';
    this.queryParams = parseStoredValue<Record<string, QueryParameterDefinition>>(values?.queryParams, {});
    this.mongoQuery = parseStoredValue<Record<string, unknown>>(values?.mongoQuery, {});
    this.collectionName = values?.collectionName ?? '';
    this.resultObjectMapping = parseStoredValue<Record<string, string>>(values?.resultObjectMapping, {});
    this.brandIdFieldPath = values?.brandIdFieldPath ?? '';
    this.sort = parseStoredValue<NamedQuerySortConfig>(values?.sort, []);
    this.expandRelations = values?.expandRelations === true || values?.expandRelations === 'true';
    this.relatedRecordFilters = parseStoredValue<RelatedRecordFilter[]>(values?.relatedRecordFilters, []);
    if (
      !_.isPlainObject(this.mongoQuery) ||
      !_.isPlainObject(this.queryParams) ||
      !_.isPlainObject(this.resultObjectMapping) ||
      !Array.isArray(this.sort) ||
      !Array.isArray(this.relatedRecordFilters)
    ) {
      throw new InvalidStoredNamedQueryError(
        'Invalid stored named-query structure. Migrate the stored definition through the named-query API before execution.'
      );
    }
  }
}

/** A schema-drifted GraphQL record is still readable; validate it before saving or running. */
export class GraphqlNamedQueryConfig {
  readonly source = 'graphql';
  name: string;
  branding: string;
  key: string;
  description?: string;
  graphql: GraphqlNamedQueryOperation;
  constructor(values: NamedQueryConfigInput) {
    this.name = values.name ?? '';
    this.branding = values.branding != null ? String(values.branding) : '';
    this.key = values.key ?? '';
    if (values.description != null) this.description = values.description;
    // Keep the saved document editable without asking the current schema to accept it.
    this.graphql = parseStoredValue<GraphqlNamedQueryOperation>(values.graphql, {
      document: '',
      variables: {},
      resultPath: [],
    });
  }
}
export type ResolvedNamedQueryConfig = NamedQueryConfig | GraphqlNamedQueryConfig;
export function readNamedQueryConfig(values: NamedQueryConfigInput): ResolvedNamedQueryConfig {
  return namedQuerySource({ source: values.source ?? undefined }) === 'graphql'
    ? new GraphqlNamedQueryConfig(values)
    : new NamedQueryConfig(values);
}

export class NamedQueryResponseRecord {
  oid: string;
  title: string;
  metadata: NamedQueryResponseMetadata;
  lastSaveDate: string | Date | null;
  dateCreated: string | Date | null;

  constructor(values: {
    oid: string;
    title: string;
    metadata: NamedQueryResponseMetadata;
    lastSaveDate: string | Date | null;
    dateCreated: string | Date | null;
  }) {
    this.oid = values.oid;
    this.title = values.title;
    this.metadata = values.metadata;
    this.lastSaveDate = values.lastSaveDate;
    this.dateCreated = values.dateCreated;
  }
}
