import { assertReportingPrincipal, recordRoleNames, solrLiteral } from '../reporting/authorization.js';
import { ReportingError, type ReportingPrincipal } from '../reporting/types.js';
import { SOLR_EXACT_ACL_VERSION } from '../config/solr.config.js';
import _ from 'lodash';
import axios = require('axios');
import { escape as luceneEscapeQuery } from 'lucene-escape-query';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type {
  SolrSearchConfig as SolrConfig,
  SolrCoreConfig as SolrCore,
  SolrCoreOptions as SolrOptions,
} from '../config/solr.config.js';
import type { BrandingModel } from '../model/storage/BrandingModel.js';
import type { UserModel } from '../model/storage/UserModel.js';
import type { RoleModel } from '../model/storage/RoleModel.js';
import type { RecordsService } from '../RecordsService.js';
import { recordServiceChronicle } from '../utilities/serviceChronicle.js';
export interface SolrReadsInput {
  readonly exactAclSchemaReady: ReadonlySet<string>;
  readonly config: SolrConfig;
  readonly log: ILogger;
  hasEditAccess: RecordsService['hasEditAccess'];
}
type SearchField = { name: string; value: string | number | null | undefined };
type SolrResponse = {
  responseHeader?: { partialResults?: boolean | string };
  response: { numFound: number; docs: Array<Record<string, unknown>> };
  facet_counts?: { facet_fields?: Record<string, Array<string | number>> };
};

export class SolrReads {
  public constructor(private readonly input: SolrReadsInput) {}
  private updateChronicle(info: Record<string, unknown>): void {
    recordServiceChronicle(this.input.log, info);
  }
  private getBaseUrl(coreOptions: SolrOptions): string {
    return `${coreOptions.https ? 'https' : 'http'}://${coreOptions.host}:${coreOptions.port}/solr/`;
  }
  public async searchAdvanced(
    coreId: string = 'default',
    type: string,
    query: string | URLSearchParams
  ): Promise<Record<string, unknown>> {
    const solrConfig: SolrConfig = this.input.config;
    const core: SolrCore = solrConfig.cores[coreId];
    const coreName = core.options.core;
    const url = `${this.getBaseUrl(core.options)}${coreName}/select`;
    const params = query instanceof URLSearchParams ? query : this.parseQueryFragment(query);
    this.updateChronicle({ solrCore: coreId, solrSearchMode: 'advanced' });
    const response = await axios
      .get(url, { params })
      .then((response: { data: Record<string, unknown> }) => response.data);
    return response;
  }

  /** Literal full-text discovery for reporting. No query syntax or caller filters. */
  public async searchReportingText(
    principal: ReportingPrincipal,
    coreId: string,
    recordType: string,
    text: string,
    start: number,
    rows: number
  ): Promise<string[]> {
    assertReportingPrincipal(principal);
    if (
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 500 ||
      !Number.isInteger(start) ||
      start < 0 ||
      start > 10000 ||
      !Number.isInteger(rows) ||
      rows < 1 ||
      rows > 101
    )
      throw new ReportingError('INVALID_QUERY');
    if (!this.input.exactAclSchemaReady.has(coreId)) {
      throw new ReportingError('UNAVAILABLE');
    }
    const core = this.input.config.cores[coreId];
    if (!core) throw new ReportingError('UNAVAILABLE');
    const params = new URLSearchParams({
      q: `full_text:${solrLiteral(text)}`,
      fl: 'redboxOid',
      start: String(start),
      rows: String(rows),
      wt: 'json',
      sort: 'date_object_modified desc,storage_id asc',
      timeAllowed: '5000',
    });
    params.append('fq', `metaMetadata_brandId:${solrLiteral(principal.brand.id)}`);
    params.append('fq', `metaMetadata_type:${solrLiteral(recordType)}`);
    const names = recordRoleNames(principal.brand, principal.roles);
    const roles = principal.brand.roles.filter(role => names.includes(role.name));
    this.addAuthParams(params, principal.user.username, roles, principal.brand);
    const response = await axios
      .get(`${this.getBaseUrl(core.options)}${core.options.core}/select`, {
        params,
        timeout: 6000,
      })
      .then((response: { data: SolrResponse }) => response.data);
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

  public async searchFuzzy(
    coreId: string = 'default',
    type: string,
    workflowState: string,
    searchQuery: string,
    exactSearches: SearchField[],
    facetSearches: SearchField[],
    brand: BrandingModel,
    user: UserModel,
    roles: RoleModel[],
    returnFields: string[],
    start: number = 0,
    rows: number = 10
  ): Promise<Record<string, unknown>> {
    if (!this.input.exactAclSchemaReady.has(coreId)) {
      throw new Error('Exact authorization search schema is not ready.');
    }
    const username = user?.username ?? '';
    const solrConfig: SolrConfig = this.input.config;
    const core: SolrCore = solrConfig.cores[coreId];
    const coreName = core.options.core;
    const baseUrl = `${this.getBaseUrl(core.options)}${coreName}/select`;

    const allParams: Array<{ key: string; value: string }> = [];
    allParams.push({ key: 'fq', value: 'metaMetadata_brandId:' + this.luceneEscape(brand.id) });
    if (type) allParams.push({ key: 'fq', value: `metaMetadata_type:${this.luceneEscape(type)}` });
    if (workflowState) {
      allParams.push({ key: 'fq', value: `workflow_stage:${this.luceneEscape(workflowState)}` });
    }
    allParams.push({ key: 'q', value: `full_text:${searchQuery}` });

    _.forEach(exactSearches, (exactSearch: SearchField) => {
      allParams.push({ key: 'fq', value: `${exactSearch.name}:${this.luceneEscape(exactSearch.value)}` });
    });
    if (facetSearches.length > 0) {
      allParams.push({ key: 'facet', value: 'true' });
      allParams.push({ key: 'facet.mincount', value: '1' });
      _.forEach(facetSearches, (facetSearch: SearchField) => {
        allParams.push({ key: 'facet.field', value: facetSearch.name });
        if (!_.isEmpty(facetSearch.value)) {
          allParams.push({ key: 'fq', value: `${facetSearch.name}:${this.luceneEscape(facetSearch.value)}` });
        }
      });
    }
    allParams.push({ key: 'start', value: String(start) });
    allParams.push({ key: 'rows', value: String(rows) });
    allParams.push({ key: 'version', value: '2.2' });
    allParams.push({ key: 'wt', value: 'json' });
    allParams.push({ key: 'sort', value: 'date_object_modified desc' });

    this.addAuthParams(allParams, username, roles, brand, false);

    const params = new URLSearchParams();
    for (const param of allParams) {
      params.append(param.key, param.value);
    }

    this.updateChronicle({
      solrCore: coreId,
      solrSearchMode: 'fuzzy',
      solrRecordType: type,
      solrStart: start,
      solrRows: rows,
    });
    const response = await axios.get(baseUrl, { params }).then((response: { data: SolrResponse }) => response.data);
    const customResp: {
      records: Array<Record<string, unknown>>;
      facets?: Array<{ name: string; values: Array<{ value: string; count: number }> }>;
      totalItems?: number;
    } = {
      records: [],
    };
    const totalItems = response.response.numFound;

    _.forEach(response.response.docs, (solrdoc: Record<string, unknown>) => {
      const customDoc: Record<string, unknown> = {};
      _.forEach(returnFields, (retField: string) => {
        const fieldValue = solrdoc[retField];
        if (Array.isArray(fieldValue)) {
          customDoc[retField] = fieldValue[0];
        } else {
          customDoc[retField] = fieldValue;
        }
      });
      customDoc['hasEditAccess'] = this.input.hasEditAccess(
        brand,
        user,
        roles as unknown as Array<Record<string, unknown>>,
        solrdoc
      );
      customResp.records.push(customDoc);
    });
    // check if have facets turned on...
    const facetFields = response.facet_counts?.facet_fields;
    if (facetFields) {
      const facets: Array<{ name: string; values: Array<{ value: string; count: number }> }> = [];
      customResp['facets'] = facets;
      _.forOwn(facetFields, (facet_field: Array<string | number>, facet_name: string) => {
        const numFacetsValues = _.size(facet_field) / 2;
        const facetValues: Array<{ value: string; count: number }> = [];
        for (let i = 0, j = 0; i < numFacetsValues; i++) {
          facetValues.push({
            value: String(facet_field[j++]),
            count: Number(facet_field[j++]),
          });
        }
        facets.push({
          name: facet_name,
          values: facetValues,
        });
      });
    }
    this.updateChronicle({ solrTotalItems: totalItems, solrResultCount: customResp.records.length });
    customResp['totalItems'] = totalItems;
    return customResp;
  }

  public luceneEscape(str: string | number | null | undefined) {
    return luceneEscapeQuery(String(str ?? ''));
  }

  public addAuthParams(
    allParams: Array<{ key: string; value: string }> | URLSearchParams,
    username: string,
    roles: RoleModel[],
    brand: BrandingModel,
    editAccessOnly: boolean | undefined = undefined
  ) {
    const params =
      allParams instanceof URLSearchParams
        ? allParams
        : new URLSearchParams(allParams.map(param => [param.key, param.value]));
    // Parameter references must resolve only to server-supplied identities,
    // including when the URL already contains duplicate/reserved parameters.
    for (const name of new Set(params.keys())) {
      if (name.startsWith('rbAcl')) params.delete(name);
    }
    const clauses: string[] = [];
    if (typeof username === 'string' && username.length > 0) {
      params.set('rbAclUser', username);
      clauses.push('_query_:"{!term f=redbox_acl2_edit v=$rbAclUser}"');
      if (!editAccessOnly) clauses.push('_query_:"{!term f=redbox_acl2_view v=$rbAclUser}"');
    }
    const roleNames = new Set<string>();
    for (const role of roles ?? []) {
      const roleBrand = role.branding as BrandingModel | string | undefined;
      const roleBrandId = typeof roleBrand === 'object' ? roleBrand?.id : roleBrand;
      if (roleBrandId === brand?.id && typeof role.name === 'string' && role.name.length > 0) roleNames.add(role.name);
    }
    [...roleNames].forEach((name, index) => {
      const parameter = `rbAclRole${index}`;
      params.set(parameter, name);
      clauses.push(`_query_:"{!term f=redbox_acl2_edit_roles v=$${parameter}}"`);
      if (!editAccessOnly) clauses.push(`_query_:"{!term f=redbox_acl2_view_roles v=$${parameter}}"`);
    });
    params.set('rbAclVersion', SOLR_EXACT_ACL_VERSION);
    params.append('fq', '{!term f=redbox_acl2_version v=$rbAclVersion}');
    if (typeof brand?.id === 'string' && brand.id.length > 0 && clauses.length > 0) {
      params.set('rbAclBrand', brand.id);
      params.append('fq', '{!term f=redbox_acl2_brand v=$rbAclBrand}');
      params.append('fq', `{!lucene}(${clauses.join(' OR ')})`);
    } else {
      params.append('fq', '{!lucene}(*:* AND -(*:*))');
    }
    if (!(allParams instanceof URLSearchParams)) {
      allParams.splice(0, allParams.length, ...[...params].map(([key, value]) => ({ key, value })));
    }
  }
  public parseQueryFragment(query: string): URLSearchParams {
    const params = new URLSearchParams();
    for (const [index, part] of query.split('&').entries()) {
      const separator = part.indexOf('=');
      if (separator < 0) {
        if (index === 0 && part) params.set('q', part);
        continue;
      }
      params.append(part.slice(0, separator), part.slice(separator + 1));
    }
    return params;
  }

  public addAuthFilter(
    url: string,
    username: string,
    roles: RoleModel[],
    brand: BrandingModel,
    editAccessOnly: boolean | undefined = undefined
  ) {
    const parsed = new URL(url);
    this.addAuthParams(parsed.searchParams, username, roles, brand, editAccessOnly);
    return parsed.toString();
  }
}
