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

import { SearchService } from '../SearchService';
import type {
  VocabExternalEndpoint,
  VocabServiceLookupConfig,
  VocabServiceLookupOption,
  VocabServiceLookupRequest,
  VocabServiceLookupResponse,
} from '../config/vocab.config';
import { VocabQueryConfig } from '../model/config/VocabQueryConfig';
import { BrandingModel } from '../model/storage/BrandingModel';
import _ from 'lodash';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { VocabConfig } from '../config/vocab.config';
import type { Services as Queries } from '../queries/NamedQueries';
import type { EditorDiagnostic, TypeaheadInputFieldComponentConfigCommonFrame } from '@researchdatabox/sails-ng-common';
import { graphqlDiagnostic, type inspectGraphqlNamedQuery, validateGraphqlNamedQuery } from '../services/named-query/owned-validation';
import type { ReadCaller } from '../record-graphql/read-record';
import { completeGraphqlCaller, GraphqlNamedQueryExecutionError, GRAPHQL_NAMED_QUERY_ROWS } from '../services/named-query/owned-execution';
import type { ResolvedNamedQueryConfig } from '../queries/NamedQueries';
import axios from 'axios';

export namespace Services {
  type FormVocabularyUserContext = Record<string, unknown>;
  type ExternalServiceParams = { options: Record<string, unknown>; postBody?: unknown };
  type ServiceLookupRequestParams = {
    search: string;
    start: number;
    rows: number;
    branding: string;
    portal: string;
    brand: BrandingModel;
    user?: Record<string, unknown> | null;
  };
  type ServiceLookupErrorCode =
    | 'service-lookup-not-configured'
    | 'service-lookup-invalid-target'
    | 'service-lookup-invalid-response';
  type FormVocabularyErrorCode =
    | 'external-vocab-invalid-config'
    | 'external-vocab-not-configured'
    | 'query-vocab-invalid-config'
    | 'query-vocab-not-configured';

  export class FormVocabulary {
    constructor(
      protected readonly input: {
        config: Pick<VocabConfig, 'queries' | 'external' | 'services'>;
        log: ILogger;
        queries: Pick<Queries.NamedQueryService, 'getNamedQueryConfig' | 'performNamedQueryFromConfig'>;
        search: Pick<SearchService, 'searchAdvanced'>;
        inspectGraphql: typeof inspectGraphqlNamedQuery;
        bootstrapSchema(brand: BrandingModel, portal: string): Promise<import('graphql').GraphQLSchema>;
        resolveLookup(
          service: string,
          method: string
        ): ((request: VocabServiceLookupRequest) => Promise<unknown>) | undefined;
      }
    ) {}

    /** Static consumer selection/configuration inspection. Never executes a query.
     * Without a caller, only trusted server config tooling may supply brand/portal.
     * Execution always revalidates with the actual authenticated caller.
     */
    public async inspectNamedQueryLookup(
      queryId: string, brand: BrandingModel, portal: string,
      fields: Pick<TypeaheadInputFieldComponentConfigCommonFrame, 'labelField' | 'valueField'> = {},
      caller?: ReadCaller
    ): Promise<EditorDiagnostic[]> {
      const issue = (code: string, field: string, message: string) => [graphqlDiagnostic(code, field, message, true)];
      const config = this.input.config.queries?.[queryId];
      if (!config) return issue('LOOKUP_ALIAS_UNKNOWN', 'queryId', 'Select a configured query vocabulary alias.');
      if (config.querySource === 'solr') return [];
      if (config.querySource !== 'database') return issue('LOOKUP_SOURCE_INVALID', 'queryId', 'Select a supported query vocabulary source.');
      const name = String(config.databaseQuery?.queryName ?? '').trim();
      if (!name) return issue('LOOKUP_QUERY_UNKNOWN', 'queryId', 'The vocabulary alias requires a saved named query.');
      let definition: ResolvedNamedQueryConfig | null;
      try { definition = await this.input.queries.getNamedQueryConfig(brand, name); }
      catch { return issue('LOOKUP_QUERY_INVALID', 'queryId', 'Repair the named query referenced by this vocabulary alias.'); }
      if (!definition) return issue('LOOKUP_QUERY_UNKNOWN', 'queryId', 'The vocabulary alias references a missing named query.');
      if (definition.source !== 'graphql') return [];
      const inspected = caller
        ? await this.input.inspectGraphql(definition, caller, String(brand.id))
        : validateGraphqlNamedQuery(definition, await this.input.bootstrapSchema(brand, portal));
      if (!inspected.validation.valid) return inspected.validation.diagnostics;
      if (!inspected.validation.capabilities?.lookup) return inspected.validation.capabilities?.diagnostics ??
        issue('GRAPHQL_LOOKUP_UNSUPPORTED', 'queryId', 'Select a lookup-compatible named query.');
      if (Object.keys(config.resultObjectMapping ?? {}).length)
        return issue('GRAPHQL_VOCAB_MAPPING_UNSUPPORTED', 'queryId', 'Use the GraphQL named query mappings instead of vocabulary templates.');
      if (config.queryField?.type !== 'text' || config.queryField.property !== definition.graphql.lookup?.searchParameter)
        return issue('LOOKUP_SEARCH_BINDING', 'queryId', 'Map the vocabulary text search to the declared lookup search parameter.');
      if (!['label', 'title'].includes(fields.labelField || 'label') || !['value', 'oid'].includes(fields.valueField || 'value'))
        return issue('LOOKUP_RESULT_FIELDS', 'queryId', 'Use title/oid (or label/value defaults) from the validated GraphQL lookup wrapper.');
      return [];
    }

    public async findRecords(sourceType: string, brand: BrandingModel, searchString: string, start: number, rows: number, user: FormVocabularyUserContext, caller?: ReadCaller): Promise<Record<string, unknown> | Array<Record<string, unknown>>> {
      const normalizedSourceType = String(sourceType ?? '').trim();
      const queryConfig = this.input.config.queries?.[normalizedSourceType] as VocabQueryConfig | undefined;
      if (!this.isPlainObject(queryConfig)) {
        throw this.createFormVocabularyError(
          'query-vocab-not-configured',
          `No query vocabulary configured for '${normalizedSourceType}'.`
        );
      }

      if (queryConfig.querySource == 'database') {
        const queryName = String(queryConfig.databaseQuery?.queryName ?? '').trim();
        if (!queryName) {
          throw this.createFormVocabularyError(
            'query-vocab-invalid-config',
            `Query vocabulary '${normalizedSourceType}' is missing a database query name.`
          );
        }

        const namedQueryConfig = await this.input.queries.getNamedQueryConfig(brand, queryName);
        if (!namedQueryConfig) {
          throw this.createFormVocabularyError(
            'query-vocab-invalid-config',
            `Query vocabulary '${normalizedSourceType}' references unknown named query '${queryName}'.`
          );
        }
        if (namedQueryConfig.source === 'graphql') {
          if (!completeGraphqlCaller(caller, brand)) throw new GraphqlNamedQueryExecutionError('GRAPHQL_CONTEXT_REQUIRED', 401);
          if (Object.keys(queryConfig.resultObjectMapping ?? {}).length)
            throw new GraphqlNamedQueryExecutionError('GRAPHQL_VOCAB_MAPPING_UNSUPPORTED');
          if (!namedQueryConfig.graphql.lookup || queryConfig.queryField?.type !== 'text' ||
              queryConfig.queryField.property !== namedQueryConfig.graphql.lookup.searchParameter)
            throw new GraphqlNamedQueryExecutionError('GRAPHQL_LOOKUP_CONFIG_INVALID');
          // The executor performs current-schema/capability validation inside its
          // existing single deadline; do not add an unbudgeted second schema pass here.
          // Empty input is never an unfiltered lookup. Paging/context checks remain enforced.
          if (!searchString.trim()) {
            if (!Number.isNaN(start) && start !== 0) throw new GraphqlNamedQueryExecutionError('GRAPHQL_OFFSET_UNSUPPORTED', 400);
            if (!Number.isNaN(rows) && (!Number.isSafeInteger(rows) || rows < 1)) throw new GraphqlNamedQueryExecutionError('GRAPHQL_PAGE_INVALID', 400);
            return { source: 'graphql', records: [], summary: { numFound: null, start: 0, page: 1 }, pagination: { mode: 'firstPage', hasNextPage: false } };
          }
        }
        const paramMap = this.buildNamedQueryParamMap(queryConfig, searchString, user);
        // The legacy HTTP adapter represents omitted paging as NaN. Normalize
        // that sentinel only for GraphQL; database calls retain the original values.
        const graphql = namedQueryConfig.source === 'graphql';
        const dbResults = await this.input.queries.performNamedQueryFromConfig(
          namedQueryConfig, paramMap, brand,
          graphql && Number.isNaN(start) ? 0 : start,
          graphql && Number.isNaN(rows) ? GRAPHQL_NAMED_QUERY_ROWS : rows,
          user, undefined, caller
        );
        if (dbResults.source === 'graphql') return { ...dbResults };
        if (queryConfig.resultObjectMapping) {
          return this.getResultObjectMappings({ ...dbResults }, queryConfig);
        } else {
          return { ...dbResults };
        }
      } else if (queryConfig.querySource == 'solr') {
        const searchCore = String(queryConfig.searchQuery?.searchCore ?? '').trim();
        if (!searchCore) {
          throw this.createFormVocabularyError(
            'query-vocab-invalid-config',
            `Query vocabulary '${normalizedSourceType}' is missing a search core.`
          );
        }
        const solrQuery = this.buildSolrParams(brand, searchString, queryConfig, start, rows, 'json', user);
        const solrResults = await this.getSearchService().searchAdvanced(searchCore, '', solrQuery);
        if (queryConfig.resultObjectMapping) {
          return this.getResultObjectMappings(solrResults, queryConfig);
        } else {
          return solrResults;
        }
      }

      throw this.createFormVocabularyError(
        'query-vocab-invalid-config',
        `Query vocabulary '${normalizedSourceType}' has unsupported querySource '${String(queryConfig.querySource ?? '')}'.`
      );
    }

    public async findInExternalService(providerName: string, params: ExternalServiceParams): Promise<Record<string, unknown>> {
      const normalizedProviderName = String(providerName ?? '').trim();
      const providerConfig = this.input.config.external?.[normalizedProviderName] as VocabExternalEndpoint | undefined;
      if (!this.isPlainObject(providerConfig)) {
        throw this.createFormVocabularyError(
          'external-vocab-not-configured',
          `No external vocabulary provider configured for '${normalizedProviderName}'.`
        );
      }

      const method = providerConfig.method;
      let url = String(providerConfig.url ?? '').trim();
      if (!url || (method !== 'get' && method !== 'post')) {
        throw this.createFormVocabularyError(
          'external-vocab-invalid-config',
          `External vocabulary provider '${normalizedProviderName}' has an invalid method or URL.`
        );
      }

      const templateFunction = this.getTemplateStringFunction(url, normalizedProviderName);
      const optionMap = this.isPlainObject(params?.options) ? params.options : {};
      url = templateFunction(optionMap);

      this.input.log.info(url);
      const options = this.isPlainObject(providerConfig.options) ? providerConfig.options : {};

      if (method == 'post') {
        const post = {
          method: method,
          url: url,
          data: params?.postBody,
          params: options
        };
        this.input.log.verbose(post);

        const response = await axios(post);
        return response.data as Record<string, unknown>;
      } else {
        const getSearch = {
          method: method,
          url: url,
          params: options
        };
        this.input.log.verbose(getSearch);

        const response = await axios(getSearch);
        return response.data as Record<string, unknown>;
      }
    }

    public async findInServiceLookup(serviceId: string, requestParams: ServiceLookupRequestParams): Promise<VocabServiceLookupResponse> {
      const normalizedServiceId = String(serviceId ?? '').trim();
      const serviceConfig = this.input.config.services?.[normalizedServiceId] as VocabServiceLookupConfig | undefined;
      if (!serviceConfig) {
        throw this.createServiceLookupError(
          'service-lookup-not-configured',
          `No service lookup configured for '${normalizedServiceId}'.`
        );
      }

      const serviceName = String(serviceConfig.serviceName ?? '').trim();
      const methodName = String(serviceConfig.methodName ?? '').trim();
      if (!serviceName || !methodName) {
        throw this.createServiceLookupError(
          'service-lookup-invalid-target',
          `Service lookup '${normalizedServiceId}' has an invalid target configuration.`
        );
      }

      const targetMethod = this.input.resolveLookup(serviceName, methodName);
      if (!targetMethod)
        throw this.createServiceLookupError('service-lookup-invalid-target', 'Unregistered service lookup');

      const lookupRequest: VocabServiceLookupRequest = {
        serviceId: normalizedServiceId,
        search: String(requestParams.search ?? ''),
        start: requestParams.start,
        rows: requestParams.rows,
        branding: String(requestParams.branding ?? ''),
        portal: String(requestParams.portal ?? ''),
        brand: requestParams.brand,
        user: this.isPlainObject(requestParams.user) ? requestParams.user : {},
        options: serviceConfig.options ?? {},
      };

      const response = await targetMethod(lookupRequest);
      return this.normalizeServiceLookupResponse(normalizedServiceId, response);
    }

    buildNamedQueryParamMap(queryConfig: VocabQueryConfig, searchString: string, user: FormVocabularyUserContext): Record<string, unknown> {
      const paramMap: Record<string, unknown> = {}
      if (queryConfig.queryField.type == 'text') {
        paramMap[queryConfig.queryField.property] = searchString;
      }
      if (queryConfig.userQueryFields != null) {
        for (const userQueryField of queryConfig.userQueryFields) {
          paramMap[userQueryField.property] = _.get(user, userQueryField.userValueProperty, null);
        }
      }
      return paramMap;
    }

    getResultObjectMappings(results: Record<string, unknown>, queryConfig: VocabQueryConfig): Array<Record<string, unknown>> {

      let responseRecords = _.get(results, 'response.docs', '') as Array<Record<string, unknown>> | '';
      if (responseRecords == '') {
        responseRecords = (results as { records?: Array<Record<string, unknown>> }).records ?? [];
      }
      const response: Array<Record<string, unknown>> = [];
      const that = this;
      const resultObjectMapping = queryConfig.resultObjectMapping;
      for (const record of responseRecords) {
        try {
          const variables = {
            record: record,
            _: _
          };
          let defaultMetadata: Record<string, unknown> = {};
          if (!_.isEmpty(resultObjectMapping)) {
            const resultMetadata = _.cloneDeep(resultObjectMapping);
            _.forOwn(resultObjectMapping, function (value: unknown, key: string) {
              _.set(resultMetadata, key, that.runTemplate(value as string, variables));
            });
            defaultMetadata = resultMetadata as Record<string, unknown>;
            response.push(defaultMetadata);
          }
        } catch (_error) {
          continue;
        }
      }
      return response;
    }

    private buildSolrParams(brand: BrandingModel, searchString: string, queryConfig: VocabQueryConfig, start: number, rows: number, format: string = 'json', user: FormVocabularyUserContext): URLSearchParams {
      const query = new URLSearchParams();
      const baseQuery = String(queryConfig.searchQuery.baseQuery ?? '');
      const baseParts = baseQuery.split('&');
      const firstPart = baseParts.shift() ?? '';
      if (firstPart.startsWith('q=')) {
        query.set('q', firstPart.slice(2));
      } else if (firstPart) {
        query.set('q', firstPart);
      }
      for (const part of baseParts) {
        const separator = part.indexOf('=');
        if (separator > 0) {
          query.append(part.slice(0, separator), part.slice(separator + 1));
        }
      }
      query.set('sort', 'date_object_modified desc');
      query.set('version', '2.2');
      query.set('start', String(start));
      query.set('rows', String(rows));
      query.append('fq', `metaMetadata_brandId:${brand.id}`);
      query.set('wt', format);

      if (queryConfig.queryField.type == 'text') {
        const value = searchString;
        if (!_.isEmpty(value)) {
          const searchProperty = queryConfig.queryField.property;
          let valueWithWildcard = value;
          if (value.indexOf('*') != -1) {
            valueWithWildcard = value.replaceAll('*', '') + '*';
          } else {
            valueWithWildcard = value + '*';
          }
          query.append('fq', `${searchProperty}:${valueWithWildcard}`);
        }
      }

      if (queryConfig.userQueryFields != null) {
        for (const userQueryField of queryConfig.userQueryFields) {
          const searchProperty = userQueryField.property;
          query.append('fq', `${searchProperty}:${_.get(user, userQueryField.userValueProperty, null)}`);
        }
      }

      return query;
    }

    private getSearchService(): Pick<SearchService, 'searchAdvanced'> {
      return this.input.search;
    }

    private runTemplate(templateOrPath: string, variables: Record<string, unknown>) {
      if (templateOrPath && templateOrPath.indexOf('<%') != -1) {
        return _.template(templateOrPath)(variables);
      }
      return _.get(variables, templateOrPath);
    }

    private getTemplateStringFunction(template: string, providerName: string) {
      const substitute = (map: Record<string, unknown>, rawPath: string) => {
        // Values are URL components, never raw URL syntax. The explicit solr
        // modifier escapes literal search punctuation before URL encoding.
        const [propertyPath, modifier, ...extra] = String(rawPath ?? '').split('|').map(part => part.trim());
        if (!this.isSafeTemplatePath(propertyPath) || extra.length || (modifier !== undefined && modifier !== 'solr')) {
          throw this.createFormVocabularyError(
            'external-vocab-invalid-config',
            `External vocabulary provider '${providerName}' contains unsupported template path '${propertyPath}'.`
          );
        }

        const value = _.get(map, propertyPath);
        const text = this.normalizeTemplateValue(value);
        // Escape punctuation, regex delimiters, backslashes and Boolean words
        // together so an input backslash cannot neutralize another escape.
        // Keep internal spaces for tokenized autocomplete; boundary spaces
        // must not separate the configured trailing wildcard into its own term.
        const literal = modifier === 'solr'
          ? text.trim().replace(/[+\-&|!(){}[\]^"~*?:/\\]|\b(?:AND|OR|NOT)\b/g, '\\$&')
          : text;
        return encodeURIComponent(literal);
      };

      return (map: Record<string, unknown>) => {
        const parts: string[] = [];
        let cursor = 0;
        // Consume each placeholder once. Empty or unterminated placeholders stay literal.
        while (cursor < template.length) {
          const start = template.indexOf('${', cursor);
          if (start === -1) break;
          const end = template.indexOf('}', start + 2);
          if (end === -1) break;
          parts.push(template.slice(cursor, start));
          parts.push(end === start + 2 ? '${}' : substitute(map, template.slice(start + 2, end)));
          cursor = end + 1;
        }
        return parts.join('') + template.slice(cursor);
      };
    }

    private normalizeServiceLookupResponse(serviceId: string, response: unknown): VocabServiceLookupResponse {
      if (!this.isPlainObject(response)) {
        throw this.createServiceLookupError(
          'service-lookup-invalid-response',
          `Service lookup '${serviceId}' returned a non-object response.`
        );
      }

      const data = response['data'];
      if (!Array.isArray(data)) {
        throw this.createServiceLookupError(
          'service-lookup-invalid-response',
          `Service lookup '${serviceId}' response is missing a data array.`
        );
      }

      const normalized: VocabServiceLookupResponse = {
        data: data.map((item, index) => this.normalizeServiceLookupOption(serviceId, item, index)),
      };

      if (response['meta'] !== undefined) {
        if (!this.isPlainObject(response['meta'])) {
          throw this.createServiceLookupError(
            'service-lookup-invalid-response',
            `Service lookup '${serviceId}' response meta must be an object.`
          );
        }
        normalized.meta = response['meta'];
      }

      return normalized;
    }

    private normalizeServiceLookupOption(serviceId: string, item: unknown, index: number): VocabServiceLookupOption {
      if (!this.isPlainObject(item)) {
        throw this.createServiceLookupError(
          'service-lookup-invalid-response',
          `Service lookup '${serviceId}' returned a non-object option at index ${index}.`
        );
      }

      const label = this.normalizeServiceLookupString(item['label']);
      const value = this.normalizeServiceLookupString(item['value']);
      if (!label || !value) {
        throw this.createServiceLookupError(
          'service-lookup-invalid-response',
          `Service lookup '${serviceId}' returned an option without a valid label/value at index ${index}.`
        );
      }

      if (item['historical'] !== undefined && typeof item['historical'] !== 'boolean') {
        throw this.createServiceLookupError(
          'service-lookup-invalid-response',
          `Service lookup '${serviceId}' returned a non-boolean historical flag at index ${index}.`
        );
      }

      if (item['disabled'] !== undefined && typeof item['disabled'] !== 'boolean') {
        throw this.createServiceLookupError(
          'service-lookup-invalid-response',
          `Service lookup '${serviceId}' returned a non-boolean disabled flag at index ${index}.`
        );
      }

      const normalized: VocabServiceLookupOption = {
        label,
        value,
        sourceType: 'service',
      };

      if (item['historical'] === true) {
        normalized.historical = true;
      }
      if (item['disabled'] === true) {
        normalized.disabled = true;
      }
      if (Object.prototype.hasOwnProperty.call(item, 'raw')) {
        normalized.raw = item['raw'];
      }

      return normalized;
    }

    private normalizeServiceLookupString(value: unknown): string | null {
      if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed ? trimmed : null;
      }
      if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
        return String(value);
      }
      return null;
    }

    private isPlainObject(value: unknown): value is Record<string, unknown> {
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    }

    private isSafeTemplatePath(propertyPath: string): boolean {
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*(?:\.(?:[A-Za-z_$][A-Za-z0-9_$]*|\d+))*$/.test(propertyPath)) {
        return false;
      }

      return propertyPath
        .split('.')
        .every(segment => !['__proto__', 'constructor', 'prototype'].includes(segment));
    }

    private normalizeTemplateValue(value: unknown): string {
      if (typeof value === 'string') {
        return value;
      }
      if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
        return String(value);
      }
      return '';
    }

    private createFormVocabularyError(code: FormVocabularyErrorCode, message: string): Error & { code: FormVocabularyErrorCode } {
      const error = new Error(message) as Error & { code: FormVocabularyErrorCode };
      error.code = code;
      return error;
    }

    private createServiceLookupError(code: ServiceLookupErrorCode, message: string): Error & { code: ServiceLookupErrorCode } {
      const error = new Error(message) as Error & { code: ServiceLookupErrorCode };
      error.code = code;
      return error;
    }
  }
}
