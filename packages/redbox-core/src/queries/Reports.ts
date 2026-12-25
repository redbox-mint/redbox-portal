import { bootstrapFailureDetails } from './bootstrapDiagnostics';
import _ from 'lodash';
import { defer } from 'rxjs';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { ReferenceRepositories } from '../persistence/reference/ReferenceRepositories';
import type { Services as Queries } from './NamedQueries';

export interface ReportParameters {
  param(name: string): string | undefined | null;
}
export interface ReportsInput {
  readonly reports: ReferenceRepositories['reports'];
  readonly namedQueries: Pick<Queries.NamedQueryService, 'getNamedQueryConfig' | 'performNamedQueryFromConfig'>;
  readonly search: Pick<SearchService, 'searchAdvanced'>;
  readonly config: {
    bootstrap?: { bootstrapDataPath?: string };
    solr?: Pick<import('../config/solr.config').SolrSearchConfig, 'cores'>;
    recordGraphql?: Pick<import('../config/recordGraphql.config').RecordGraphqlConfig, 'cursorSecret' | 'reportExport'>;
  };
  readonly graphExecution?: Pick<import('../record-graphql/RecordGraphql').Services.RecordGraphql, 'getReadSchema' | 'execute'>;
  readonly editor: Pick<import('./NamedQueryEditor').Services.NamedQueryEditor, 'describeSaved' | 'previewDraft'>;
  readonly log: ILogger;
  portalUrl(parameters: ReportParameters): string;
}

import { reportDisplayValue } from '@researchdatabox/sails-ng-common';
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

import { Observable, firstValueFrom } from 'rxjs';
import { ListAPIResponse } from '../model/ListAPIResponse';
import { ReportConfig, ReportFilterType, ReportSource, ReportResult } from '../model/config/ReportConfig';
import type { ReportDefinition } from '../config/report.config';
import { NamedQueryConfig, type ResolvedNamedQueryConfig } from './NamedQueries';
import { ReportModel } from '../model/storage/ReportModel';
import { SearchService } from '../SearchService';

import { BrandingModel } from '../model/storage/BrandingModel';
import {handlebarsCompile, ReportDto, TemplateCompileInput} from '@researchdatabox/sails-ng-common';
import { reportSortFields, requestedReportSort } from '../services/reports/sorting';
import { stringify } from 'csv-stringify/sync';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { FormRecordAccessContext } from '../forms/Forms';
import {
  reportDisplayTemplateFields,
  reportCsvTemplateFields,
  type ReportConfigPreviewDto,
  type ReportConfigValidation,
  type ReportNamedQueryDescription,
  type NamedQuerySchemaSelection,
} from '@researchdatabox/sails-ng-common';
import {
  boundedJsonBytes,
  previewDeadlineIssue,
  checkDraftBudget,
  NAMED_QUERY_PREVIEW_LIMITS,
  NamedQueryExecutionBudget,
  NamedQueryAssistanceError,
} from '../utilities/NamedQueryPreview';
import { renderNamedQueryPreviewTemplate, NamedQueryPreviewOutputLimitError } from '../utilities/NamedQueryPreviewTemplate';
import {
  reportStructure,
  reportBindingAdvice,
  reportDiagnostic,
  reportTemplateAdvice,
  displayedReportDiagnostics,
} from '../utilities/ReportConfigAssistance';

import type { ReadCaller } from '../record-graphql/read-record';
import { graphqlReportPage, graphqlReportCsv, graphqlQueryVersionMatches, assertReportQueryVersion, describeGraphqlReport, graphqlReportLimits } from '../services/reports/owned';

const DEFAULT_BOOTSTRAP_DATA_PATH = 'bootstrap-data';

type ReportColumnLike = {
  format?: 'text' | 'date' | 'datetime';
  valueLabels?: { value: string; label: string }[];
  label: string;
  property: string;
  exportTemplate?: string;
  template?: string;
  multivalue?: boolean;
};

type ReportFilterLike = ReportConfig['filter'][number] & {
  [key: string]: unknown;
};

type TemplateConfig = {
  template: string;
  json?: boolean;
  noEscape?: boolean;
};

type SolrSearchResponse = {
  response: {
    numFound: number;
    start: number;
    docs: Array<Record<string, unknown>>;
  };
};

type ReportConfigFilterDto = {
  type: string;
  paramName: string;
  message: string;
  property: string;
  database?: { fromProperty: string; toProperty: string } | null;
};

type ReportConfigColumnDto = {
  format?: 'text' | 'date' | 'datetime';
  valueLabels?: { value: string; label: string }[];
  label: string;
  property: string;
  hide?: boolean;
  exportTemplate?: string;
  template?: string;
  multivalue?: boolean;
};

export type ReportConfigDto = {
  name: string;
  title: string;
  reportSource: 'database' | 'solr';
  databaseQuery: { queryName: string; queryVersion?: string } | null;
  solrQuery: { baseQuery: string; searchCore: string } | null;
  filter: ReportConfigFilterDto[];
  columns: ReportConfigColumnDto[];
  readOnly: boolean;
  readOnlyReason?: string;
  canEdit: boolean;
  canDelete: boolean;
  canPreview: boolean;
};

export namespace Services {
  /**
   * Reporting related functions...
   *
   * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
   *
   */
  export class Reports {
    constructor(protected readonly input: ReportsInput) {}
    protected getObservable<T>(operation: () => Promise<T>): Observable<T> {
      let pending: Promise<T> | undefined;
      return defer(() => (pending ??= Promise.resolve().then(operation)));
    }

    searchService!: SearchService;
    // Escaped UI and plain-text CSV templates must not share compiled options.
    private compiledTemplates: Map<string, HandlebarsTemplateDelegate> = new Map();

    public async bootstrapData(defBrand: BrandingModel) {
      const bootstrapPath = this.getBootstrapDataPath();
      let fileNames: string[] = [];
      const fileOps = this.getBootstrapFileOps();

      try {
        const fileEntries = await fileOps.readdir(bootstrapPath, { withFileTypes: true });
        fileNames = fileEntries
          .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
          .map((entry) => entry.name)
          .sort((a, b) => a.localeCompare(b));
      } catch (error) {
        const ioError = error as NodeJS.ErrnoException;
        if (ioError.code === 'ENOENT') {
          this.input.log.verbose(`Report bootstrap data path not found: ${bootstrapPath}`);
          return;
        }
        this.input.log.error(`Failed to read report bootstrap data path: ${bootstrapPath}`, bootstrapFailureDetails(error));
        return;
      }

      for (const fileName of fileNames) {
        try {
          const filePath = path.join(bootstrapPath, fileName);
          const definition = await this.readJsonFile<ReportDefinition>(filePath);
          if (!definition) {
            continue;
          }

          const name = fileName.replace(/\.json$/, '');
          if (!name || typeof definition.title !== 'string' || definition.title.length === 0) {
            this.input.log.error(`Skipping report bootstrap file with missing name or title: ${fileName}`);
            continue;
          }

          const existing = await this.input.reports.findByKey(`${defBrand.id}_${name}`);
          if (existing) {
            const updatedAt = (existing as typeof existing & { updatedAt?: number | Date }).updatedAt;
            // Repair only an unchanged stock RDMP report through the same bootstrap path
            // as a fresh install. Never replace an administrator's customized report.
            if (name === 'rdmpRecords' && definition.reportSource === 'database' &&
                definition.databaseQuery?.queryName === 'listRDMPRecords' && updatedAt != null &&
                definition.columns.some(column => column.label === 'Date Modified' && column.property === 'lastSaveDate')) {
              const previous = _.cloneDeep(definition);
              previous.columns = previous.columns.map(column => column.label === 'Date Modified' && column.property === 'lastSaveDate'
                ? { ...column, property: 'dateModified' } : column);
              const previousConfig = this.getReportConfigDto({ ...previous, name } as unknown as ReportModel);
              if (_.isEqual(this.getReportConfigDto(existing as unknown as ReportModel), previousConfig)) {
                await this.input.reports.reviseDefinition(`${defBrand.id}_${name}`, { columns: definition.columns }, { updatedAt });
              }
            }
            this.input.log.verbose(`Skipping existing report bootstrap data: ${name}`);
            continue;
          }

          await firstValueFrom(this.create(defBrand, name, definition as unknown as ReportConfig));
          this.input.log.verbose(`Bootstrapped report: ${name}`);
        } catch (error) {
          this.input.log.error(`Failed to bootstrap report from file: ${fileName}`, bootstrapFailureDetails(error));
        }
      }
    }

    private getBootstrapDataPath(): string {
      const configuredPath = _.get(this.input.config, 'bootstrap.bootstrapDataPath', DEFAULT_BOOTSTRAP_DATA_PATH);
      return path.resolve(String(configuredPath), 'reports');
    }

    protected getBootstrapFileOps(): Pick<typeof fs, 'readdir' | 'readFile'> {
      return fs;
    }

    private async readJsonFile<T>(filePath: string): Promise<T | null> {
      try {
        const content = await this.getBootstrapFileOps().readFile(filePath, 'utf8');
        return JSON.parse(content) as T;
      } catch (error) {
        this.input.log.error(`Failed to read report bootstrap file: ${path.basename(filePath)}`, bootstrapFailureDetails(error));
        return null;
      }
    }

    public findAllReportsForBrand(brand: BrandingModel) {
      const reports = this.input.reports;
      return this.getObservable(() => reports.listForBrand(brand.id));
    }

    public async get(brand: BrandingModel, name: string) {
      const reports = this.input.reports;
      return await reports.findByKey(brand.id + "_" + name)
    }

    public create(brand: BrandingModel, name: string, config: ReportConfig): Observable<ReportModel> {
      const reports = this.input.reports;
      return this.getObservable(async () => Object.assign(new ReportConfig(), await reports.createDefinition({
        name: name,
        branding: brand.id,
        solrQuery: config.solrQuery,
        databaseQuery: config.databaseQuery,
        reportSource: config.reportSource,
        title: config.title,
        filter: config.filter,
        columns: config.columns
      })));
    }

    public async listConfigs(brand: BrandingModel): Promise<ReportConfigDto[]> {
      const reports = await firstValueFrom(this.findAllReportsForBrand(brand));
      return reports.map(report => this.getReportConfigDto(report as unknown as ReportModel));
    }

    public async getConfig(brand: BrandingModel, name: string): Promise<ReportConfigDto | null> {
      const report = await this.get(brand, name);
      return report ? this.getReportConfigDto(report as unknown as ReportModel) : null;
    }

    public async createConfig(brand: BrandingModel, config: ReportConfigDto): Promise<ReportConfigDto> {
      const { dto: normalized } = await this.validateMutableConfig(brand, config, false);
      const existing = await this.get(brand, normalized.name);
      if (existing) {
        throw new ReportConfigServiceError(409, `Report '${normalized.name}' already exists`);
      }
      const created = await firstValueFrom(this.create(brand, normalized.name, normalized as unknown as ReportConfig));
      return this.getReportConfigDto(created as unknown as ReportModel);
    }

    public async updateConfig(brand: BrandingModel, name: string, config: ReportConfigDto): Promise<ReportConfigDto> {
      const existing = await this.get(brand, name);
      if (!existing) {
        throw new ReportConfigServiceError(404, `Report '${name}' not found`);
      }
      if (this.getReportConfigDto(existing as unknown as ReportModel).readOnly) {
        throw new ReportConfigServiceError(403, 'Solr reports cannot be modified');
      }
      const { dto: normalized } = await this.validateMutableConfig(brand, { ...config, name }, true);
      if (config.name && config.name !== name) {
        throw new ReportConfigServiceError(400, 'Report name cannot be changed');
      }
      // List DTOs supply defaults for optional controls. A no-op save must not
      // materialize those defaults (or discard hook properties) in stored JSON.
      const current = this.getReportConfigDto(existing as unknown as ReportModel);
      if (_.isEqual(normalized, current)) return current;
      const reports = this.input.reports;
      const updated = await reports.reviseDefinition(`${brand.id}_${name}`, {
        title: normalized.title,
        reportSource: normalized.reportSource,
        databaseQuery: normalized.databaseQuery as unknown as Record<string, unknown>,
        solrQuery: normalized.solrQuery as unknown as Record<string, unknown>,
        filter: normalized.filter as unknown as Record<string, unknown>,
        columns: normalized.columns
      });
      if (!updated) {
        throw new ReportConfigServiceError(404, `Report '${name}' not found`);
      }
      return this.getReportConfigDto(updated as unknown as ReportModel);
    }

    public async deleteConfig(brand: BrandingModel, name: string): Promise<{ deleted: boolean }> {
      const existing = await this.get(brand, name);
      if (!existing) {
        throw new ReportConfigServiceError(404, `Report '${name}' not found`);
      }
      if (this.getReportConfigDto(existing as unknown as ReportModel).readOnly) {
        throw new ReportConfigServiceError(403, 'Solr reports cannot be deleted');
      }
      await this.input.reports.removeByKey(`${brand.id}_${name}`);
      return { deleted: true };
    }

    public async describeQuery(
      brand: BrandingModel,
      portal: string,
      caller: FormRecordAccessContext,
      name: string,
      property = '',
      multivalue = false,
      guidance?: NamedQuerySchemaSelection
    ): Promise<ReportNamedQueryDescription> {
      checkDraftBudget({ name, property, multivalue, guidance });
      const saved = await this.input.namedQueries.getNamedQueryConfig(brand, name);
      if (saved?.source === 'graphql') return describeGraphqlReport(this.input, brand, portal, caller, saved, property, multivalue);
      const description = await this.input.editor.describeSaved(brand, portal, caller, name, guidance);
      if (description.source === 'graphql') throw new ReportConfigServiceError(409, 'REPORT_QUERY_CHANGED');
      return {
        ...description,
        templateContexts: {
          display: {
            ...description.result,
            fields: reportDisplayTemplateFields(description.result.fields, property, multivalue),
          },
          csv: {
            ...description.result,
            fields: reportCsvTemplateFields(description.result.fields, property, multivalue),
          },
        },
      };
    }

    public async validateConfig(
      brand: BrandingModel,
      portal: string,
      caller: FormRecordAccessContext,
      config: unknown
    ): Promise<ReportConfigValidation> {
      checkDraftBudget(config);
      const diagnostics = reportStructure(config);
      if (diagnostics.some(item => item.severity === 'error'))
        return { valid: false, diagnostics: displayedReportDiagnostics(diagnostics) };
      const normalized = this.normalizeReportConfigDto(config as ReportConfigDto);
      const queryName = normalized.databaseQuery!.queryName;
      const saved = await this.input.namedQueries.getNamedQueryConfig(brand, queryName);
      if (!saved)
        return {
          valid: false,
          diagnostics: [
            reportDiagnostic(
              'QUERY_NOT_FOUND',
              'databaseQuery.queryName',
              'The selected saved query no longer exists in this brand.',
              'error'
            ),
          ],
        };
      if (saved.source === 'graphql') {
        const description = await describeGraphqlReport(this.input, brand, portal, caller, saved);
        const versionMatches = graphqlQueryVersionMatches(saved, normalized.databaseQuery!.queryVersion);
        if (!versionMatches) diagnostics.push(reportDiagnostic('REPORT_QUERY_CHANGED', 'databaseQuery.queryVersion', 'report-graphql-query-changed', 'error'));
        diagnostics.push(...description.diagnostics);
        return { valid: description.valid && versionMatches, diagnostics: displayedReportDiagnostics(diagnostics) };
      }
      if (normalized.databaseQuery?.queryVersion) {
        diagnostics.push(reportDiagnostic('REPORT_QUERY_CHANGED', 'databaseQuery.queryVersion', 'report-graphql-query-changed', 'error'));
        return { valid: false, diagnostics: displayedReportDiagnostics(diagnostics) };
      }
      const description = await this.input.editor.describeSaved(brand, portal, caller, queryName);
      if (description.source === 'graphql') throw new ReportConfigServiceError(409, 'REPORT_QUERY_CHANGED');
      diagnostics.push(
        ...reportBindingAdvice(normalized, description, Object.keys(saved.resultObjectMapping ?? {}).length > 0)
      );
      return { valid: true, diagnostics: displayedReportDiagnostics(diagnostics) };
    }

    public async previewConfig(
      brand: BrandingModel,
      config: ReportConfigDto,
      req: ReportParameters,
      context?: { portal: string; caller: FormRecordAccessContext; graphqlCaller?: ReadCaller }
    ): Promise<ReportConfigPreviewDto> {
      checkDraftBudget(config);
      const { dto: normalized, namedQuery } = await this.validateMutableConfig(brand, config, false);
      const paramMap = this.buildNamedQueryParamMap(req, normalized as unknown as ReportConfig);
      checkDraftBudget({ config, parameters: paramMap });
      if (!context?.caller?.user?.username || String(context.caller.brand?.id) !== String(brand.id))
        throw new NamedQueryAssistanceError('FORBIDDEN', 403);
      let budget = new NamedQueryExecutionBudget();
      const deadlineEnforced = namedQuery.source === 'graphql' || !previewDeadlineIssue({ ...namedQuery });
      const templateDiagnostics = budget.run(() =>
        normalized.columns.flatMap((column, i) =>
          (['template', 'exportTemplate'] as const).flatMap(key =>
            reportTemplateAdvice(column[key] ?? '', [], `columns.${i}.${key}`, false, false).filter(
              item => item.code !== 'UNKNOWN_TEMPLATE_REFERENCE'
            )
          )
        )
      );
      // Determine execution safety before capping diagnostics; later columns must not escape the guard.
      const templateBlocked = templateDiagnostics.some(item => item.code === 'TEMPLATE_COMPLEXITY');
      const sample = templateBlocked
        ? {
            summary: { numFound: 0, page: 1 },
            valid: false,
            records: [],
            truncated: false,
            truncationReasons: [],
            diagnostics: [
              reportDiagnostic(
                'PREVIEW_TEMPLATE_COMPLEXITY',
                'columns',
                'Simplify templates before previewing; saving remains available.',
                'error'
              ),
            ],
          }
        : namedQuery.source === 'graphql'
          ? await graphqlReportPage(this.input, brand, normalized, namedQuery, paramMap, undefined, 25, context.graphqlCaller, budget)
        : !deadlineEnforced
          ? await this.previewLegacyReportQuery(brand, namedQuery, paramMap, context.caller.user)
          : await this.input.editor.previewDraft(
              brand,
              context.portal,
              context.caller,
              {
                definition: { ...namedQuery },
                parameters: paramMap,
              },
              budget
            );

      // Legacy Waterline/hook execution has no enforceable DB deadline. Start the
      // bounded rendering window after it returns, without claiming to cancel it.
      if (!deadlineEnforced) budget = new NamedQueryExecutionBudget();
      const response: ReportConfigPreviewDto = {
        deadlineEnforced,
        total: sample.summary.numFound,
        pageNum: sample.summary.page,
        recordsPerPage: 0,
        records: [],
        success: sample.valid,
        valid: sample.valid,
        diagnostics: displayedReportDiagnostics([...sample.diagnostics, ...templateDiagnostics]),
        renderedRows: [],
        truncated: sample.truncated,
        truncationReasons: [...sample.truncationReasons],
        limits: {
          rows: NAMED_QUERY_PREVIEW_LIMITS.rows,
          responseBytes: NAMED_QUERY_PREVIEW_LIMITS.responseBytes,
          inputBytes: NAMED_QUERY_PREVIEW_LIMITS.inputBytes,
          timeMs: NAMED_QUERY_PREVIEW_LIMITS.timeMs,
        },
      };
      if (!sample.valid) return response;
      const optTemplateData = this.buildOptTemplateData(req);
      let bytes = boundedJsonBytes({ data: response }, response.limits.responseBytes) + 128;
      const truncate = () => {
        if (!response.truncationReasons.includes('bytes')) response.truncationReasons.push('bytes');
        response.truncated = true;
      };
      for (const result of sample.records.slice(0, response.limits.rows)) {
        const row = { ...result };
        try {
          const rendered = budget.run(() => {
            // Bound raw rows before serialization, including legacy executor results.
            if (boundedJsonBytes(row, response.limits.responseBytes - bytes) > response.limits.responseBytes - bytes)
              throw new NamedQueryPreviewOutputLimitError();
            // Angular receives JSON, while CSV renders templates against native values.
            const displayRow = JSON.parse(JSON.stringify(row)) as Record<string, unknown>;
            const exports = this.getDataRows(normalized as unknown as ReportConfig, [row], optTemplateData, budget)[0];
            return {
              cells: normalized.columns.map((column, i) => {
                const display = this.getColValue(displayRow, column, optTemplateData, budget, true);
                // The live table sanitizes via Angular [innerHTML]. PR 5 must use that
                // same binding, without bypassSecurityTrustHtml or a second sanitizer.
                const untrustedDisplayHtml = display == null ? '' : String(display);
                // Reuse the actual CSV serializer's casts, without cell quoting or
                // a record terminator. Dates become milliseconds; templates stay native.
                const exportValue = stringify([[exports[i]]], { quote: false, escape: '', eof: false });
                if (!budget.output(exportValue)) throw new NamedQueryPreviewOutputLimitError();
                return { untrustedDisplayHtml, export: exportValue };
              }),
            };
          });
          const size = boundedJsonBytes({ row, rendered }, response.limits.responseBytes - bytes) + 2;
          if (bytes + size > response.limits.responseBytes) {
            truncate();
            break;
          }
          response.records.push(row);
          response.renderedRows.push(rendered);
          bytes += size;
        } catch (error) {
          if (error instanceof NamedQueryPreviewOutputLimitError || error instanceof RangeError) {
            truncate();
            break;
          }
          throw error;
        }
      }
      response.recordsPerPage = response.records.length;
      return response;
    }

    private async previewLegacyReportQuery(
      brand: BrandingModel,
      namedQuery: NamedQueryConfig,
      parameters: Record<string, unknown>,
      user?: unknown
    ) {
      // Preserve the pre-assistance report preview path and its 100-row cap.
      // Draft named-query previews deliberately retain their stricter refusal.
      const result = await this.input.namedQueries.performNamedQueryFromConfig(
        namedQuery,
        parameters,
        brand,
        0,
        NAMED_QUERY_PREVIEW_LIMITS.rows,
        // Relation filters authorize declared related-record reads as the caller.
        user
      );
      if (result.source === 'graphql') throw new ReportConfigServiceError(409, 'REPORT_QUERY_CHANGED');
      const truncationReasons: Array<'rows' | 'bytes'> =
        result.summary.numFound > NAMED_QUERY_PREVIEW_LIMITS.rows ? ['rows'] : [];
      return {
        ...result,
        valid: true,
        diagnostics: [],
        truncated: truncationReasons.length > 0,
        truncationReasons,
      };
    }

    private async validateMutableConfig(brand: BrandingModel, config: ReportConfigDto, isUpdate: boolean): Promise<{ dto: ReportConfigDto; namedQuery: ResolvedNamedQueryConfig }> {
      const normalized = this.normalizeReportConfigDto(config);
      if (_.isEmpty(normalized.name) || !/^[A-Za-z0-9_-]+$/.test(normalized.name)) {
        throw new ReportConfigServiceError(400, 'Report name is required and must be URL safe');
      }
      if (_.isEmpty(normalized.title)) {
        throw new ReportConfigServiceError(400, 'Report title is required');
      }
      if (normalized.reportSource !== ReportSource.database) {
        throw new ReportConfigServiceError(403, 'Only database reports can be changed');
      }
      if (!normalized.databaseQuery || _.isEmpty(normalized.databaseQuery.queryName)) {
        throw new ReportConfigServiceError(400, 'Named query is required');
      }
      const namedQuery = await this.input.namedQueries.getNamedQueryConfig(brand, normalized.databaseQuery.queryName);
      if (!namedQuery) {
        throw new ReportConfigServiceError(400, `Named query '${normalized.databaseQuery.queryName}' not found`);
      }
      if (namedQuery.source === 'graphql' || normalized.databaseQuery.queryVersion) assertReportQueryVersion(normalized, namedQuery);
      for (const column of normalized.columns) {
        if (_.isEmpty(column.label) || _.isEmpty(column.property)) {
          throw new ReportConfigServiceError(400, 'Report columns require label and property');
        }
      }
      for (const filter of normalized.filter) {
        if (filter.type === ReportFilterType.dateRange && (!filter.database?.fromProperty || !filter.database?.toProperty)) {
          throw new ReportConfigServiceError(400, 'Database date-range filters require fromProperty and toProperty');
        }
      }
      if (!isUpdate && _.isEmpty(normalized.columns)) {
        normalized.columns = [];
      }
      return { dto: normalized, namedQuery };
    }

    private normalizeReportConfigDto(config: Partial<ReportConfigDto> & { filter?: Array<ReportConfigFilterDto & { messsage?: string }> }): ReportConfigDto {
      const source = config.reportSource ?? ReportSource.database;
      const filter = (config.filter ?? []).map((item: ReportConfigFilterDto) => ({
        paramName: item.paramName ?? '',
        type: item.type ?? ReportFilterType.text,
        property: item.property ?? '',
        message: item.message ?? (item as unknown as { messsage?: string }).messsage ?? '',
        database: item.database ?? null
      }));
      const columns: ReportConfigColumnDto[] = (config.columns ?? []).map((column: ReportConfigColumnDto) => ({
        label: column.label ?? '',
        property: column.property ?? '',
        hide: column.hide ?? false,
        exportTemplate: column.exportTemplate ?? '',
        template: column.template ?? '',
        multivalue: column.multivalue ?? false,
        ...(column.format ? { format: column.format } : {}),
        ...(column.valueLabels ? { valueLabels: column.valueLabels } : {})
      }));
      return {
        name: config.name ?? '',
        title: config.title ?? '',
        reportSource: source as 'database' | 'solr',
        databaseQuery: config.databaseQuery ?? null,
        solrQuery: config.solrQuery ?? null,
        filter,
        columns,
        readOnly: source !== ReportSource.database,
        readOnlyReason: source !== ReportSource.database ? 'Solr reports are read-only in this version' : undefined,
        canEdit: source === ReportSource.database,
        canDelete: source === ReportSource.database,
        canPreview: source === ReportSource.database
      };
    }

    private buildSolrParams(brand: BrandingModel, req: ReportParameters, report: ReportConfig, start: number, rows: number, format = 'json') {
      if (!report.solrQuery) {
        throw new Error('Missing solrQuery in report config');
      }
      const params = new URLSearchParams(report.solrQuery.baseQuery);
      const sort = requestedReportSort(req, reportSortFields(report, undefined, this.input.config.solr?.cores[report.solrQuery.searchCore]?.schema));
      if (sort) params.set('sort', `${sort.field} ${sort.direction}`);
      else params.append('sort', 'date_object_modified desc');
      params.append('version', '2.2');
      params.append('fl', report.columns.map(column => column.property).join(','));
      params.append('start', String(start));
      params.append('rows', String(rows));
      params.append('fq', `metaMetadata_brandId:${brand.id}`);
      params.append('wt', format);

      if (report.filter != null) {
        for (const filter of report.filter) {
          if (filter.type == ReportFilterType.dateRange) {
            const paramName = filter.paramName;
            const fromDate = req.param(paramName + "_fromDate");
            const toDate = req.param(paramName + "_toDate");
            const searchProperty = filter.property;
            params.append('fq', `${searchProperty}:[${fromDate == null ? '*' : fromDate} TO ${toDate == null ? 'NOW' : toDate}]`);
          }
          if (filter.type == ReportFilterType.text) {
            const paramName = filter.paramName;
            const value = req.param(paramName)
            if (!_.isEmpty(value)) {
              const searchProperty = filter.property;
              params.append('fq', `${searchProperty}:${value}*`);
            }
          }
        }
      }

      return params;
    }

    public async getResults(brand: BrandingModel, name = '', req: ReportParameters, start = 0, rows = 10, user?: unknown, caller?: ReadCaller) {
      const reports = this.input.reports;
      const reportObs = this.getObservable(() => reports.findByKey(brand.id + "_" + name)) as Observable<ReportModel | null>;

      let reportObject = await firstValueFrom(reportObs)

      reportObject = this.convertLegacyReport(reportObject as ReportModel);
      const report: ReportConfig = reportObject as ReportConfig;
      if (report.reportSource == ReportSource.database) {
        if (!report.databaseQuery) {
          throw new Error(`Report '${name}' is missing databaseQuery config`);
        }
        const namedQueryConfig = await this.input.namedQueries.getNamedQueryConfig(brand, report.databaseQuery.queryName)
        if (!namedQueryConfig) {
          throw new Error(`Named query '${report.databaseQuery.queryName}' not found`);
        }
        if (report.databaseQuery.queryVersion) assertReportQueryVersion(report, namedQueryConfig);
        if (namedQueryConfig.source === 'graphql') {
          if (start !== 0) throw new ReportConfigServiceError(400, 'REPORT_OFFSET_UNSUPPORTED');
          const page = await graphqlReportPage(this.input, brand, report, namedQueryConfig, this.buildNamedQueryParamMap(req, report), req.param('cursor'), rows, caller);
          return { total: null, pageNum: 1, recordsPerPage: page.records.length, records: page.records, pagination: page.pagination };
        }
        const paramMap = this.buildNamedQueryParamMap(req, report)
        const dbResult = await this.input.namedQueries.performNamedQueryFromConfig(this.withReportSort(namedQueryConfig, report, req), paramMap, brand, start, rows, user);
        return this.getTranslateDatabaseResultToReportResult(dbResult as unknown as ListAPIResponse<Record<string, unknown>>, report);
      } else {
        if (!report.solrQuery) {
          throw new Error(`Report '${name}' is missing solrQuery config`);
        }
        const url = this.buildSolrParams(brand, req, report, start, rows, 'json');
        const solrResults = await this.getSearchService().searchAdvanced(report.solrQuery.searchCore, '', url);
        return this.getTranslateSolrResultToReportResult(solrResults as SolrSearchResponse, rows);
      }
    }

    getTranslateDatabaseResultToReportResult(dbResult: ListAPIResponse<Record<string, unknown>>, _report: ReportConfig) {
      const totalItems = dbResult.summary.numFound;
      const pageNumber = dbResult.summary.page;
      const docs = dbResult.records;

      const response: ReportResult = new ReportResult();
      response.total = totalItems;
      response.pageNum = pageNumber;
      response.recordsPerPage = docs.length;

      const items: Array<Record<string, unknown>> = [];

      for (let i = 0; i < docs.length; i++) {
        const doc = docs[i];
        // TODO: filter out the results so we dont have to present all the metadata in the front end
        // Not a huge issue now as only highly privileged users can use reports
        items.push(doc)
      }

      response.records = items;
      return response;
    }

    buildNamedQueryParamMap(req: ReportParameters, report: ReportConfig) {
      const paramMap: Record<string, unknown> = {}
      if (report.filter != null) {
        for (const filter of report.filter) {
          if (filter.type == ReportFilterType.dateRange) {
            const paramName = filter.paramName;
            const fromDate = req.param(paramName + "_fromDate");
            const toDate = req.param(paramName + "_toDate");
            if (filter.database) {
              paramMap[filter.database.fromProperty] = fromDate
              paramMap[filter.database.toProperty] = toDate
            }
          }
          if (filter.type == ReportFilterType.text) {
            const paramName = filter.paramName;
            const value = req.param(paramName)
            paramMap[paramName] = value;
          }
        }
      }

      return paramMap
    }

    getTranslateSolrResultToReportResult(results: SolrSearchResponse, noItems: number) {
      const totalItems = results.response.numFound;
      const startIndex = results.response.start;
      const pageNumber = (startIndex / noItems) + 1;

      const response: ReportResult = new ReportResult();
      response.total = totalItems;
      response.pageNum = pageNumber;
      response.recordsPerPage = _.toNumber(noItems);

      const items: Array<Record<string, unknown>> = [];
      const docs = results.response.docs;

      for (let i = 0; i < docs.length; i++) {
        const doc = docs[i];
        const item: Record<string, unknown> = {};
        for (const key in doc) {
          item[key] = doc[key];
        }
        items.push(item);
      }

      response.records = items;
      return response;
    }

    private getSearchService(): ReportsInput['search'] {
      return this.input.search;
    }

    private convertLegacyReport(report: ReportModel): ReportModel {
      const legacyReport = report as ReportModel & { filter?: unknown };
      if (!_.isArray(legacyReport.filter)) {
        const filterArray: ReportConfig['filter'] = []
        if (legacyReport.filter != null && typeof legacyReport.filter === 'object') {
          const filter = legacyReport.filter as ReportFilterLike;
          filter.paramName = "dateRange";
          filterArray.push(filter);
        }
        legacyReport.filter = filterArray;
      }
      return legacyReport;
    }

    public async getCSVResult(brand: BrandingModel, name = '', req: ReportParameters, start = 0, rows = 1000000000, user?: unknown, caller?: ReadCaller) {
      const reports = this.input.reports;
      const stored = await reports.findByKey(brand.id + "_" + name);

      const report = this.convertLegacyReport(stored as unknown as ReportModel);

      // TODO: Ensure we get all results in a tidier way
      //       Stream the resultset rather than load it in-memory
      let result: ReportResult = new ReportResult();
      if (report.reportSource == ReportSource.database) {
        if (!report.databaseQuery) {
          throw new Error(`Report '${name}' is missing databaseQuery config`);
        }
        const namedQueryConfig = await this.input.namedQueries.getNamedQueryConfig(brand, report.databaseQuery.queryName);
        if (!namedQueryConfig) {
          throw new Error(`Named query '${report.databaseQuery.queryName}' not found`);
        }
        if (report.databaseQuery.queryVersion) assertReportQueryVersion(report, namedQueryConfig);
        if (namedQueryConfig.source === 'graphql') {
          if (start !== 0 || req.param('cursor')) throw new ReportConfigServiceError(400, 'REPORT_OFFSET_UNSUPPORTED');
          return graphqlReportCsv(this.input, brand, report, namedQueryConfig, this.buildNamedQueryParamMap(req, report), caller, records =>
            stringify([this.getCSVHeaderRow(report), ...this.getDataRows(report, records, this.buildOptTemplateData(req))]));
        }
        const paramMap = this.buildNamedQueryParamMap(req, report);
        const dbResult = await this.input.namedQueries.performNamedQueryFromConfig(this.withReportSort(namedQueryConfig, report, req), paramMap, brand, start, rows, user);
        result = this.getTranslateDatabaseResultToReportResult(dbResult as unknown as ListAPIResponse<Record<string, unknown>>, report);
      } else {
        if (!report.solrQuery) {
          throw new Error(`Report '${name}' is missing solrQuery config`);
        }
        const url = this.buildSolrParams(brand, req, report, start, rows, 'json');
        const solrResults = await this.getSearchService().searchAdvanced(report.solrQuery.searchCore, '', url);
        result = this.getTranslateSolrResultToReportResult(solrResults as SolrSearchResponse, rows);
      }

      const headerRow: string[] = this.getCSVHeaderRow(report)
      const optTemplateData = this.buildOptTemplateData(req)
      const dataRows: string[][] = this.getDataRows(report, result.records, optTemplateData);
      dataRows.unshift(headerRow);
      const csvString = stringify(dataRows);
      return csvString;

    }

    buildOptTemplateData(req: ReportParameters) {
      const templateData: Record<string, unknown> = {
        'brandingAndPortalUrl': this.input.portalUrl(req)
      }
      return templateData;
    }

    //TODO: It's public only because we need it at the moment to unit test it
    public getDataRows(
      report: { columns: ReportColumnLike[] },
      data: Array<Record<string, unknown>>,
      optTemplateData: Record<string, unknown>,
      budget?: NamedQueryExecutionBudget
    ): string[][] {
      const dataRows: string[][] = [];

      for (const row of data) {
        const sanitizedRow = this.getDataRow(row, report.columns, optTemplateData, budget).map(cell => {
          if (typeof cell === 'string' && /^[=+\-@\t\r\n]/.test(cell)) {
            return "'" + cell;
          }
          return cell;
        });
        dataRows.push(sanitizedRow);
      }

      return dataRows;
    }

    getDataRow(
      row: Record<string, unknown>,
      columns: ReportColumnLike[],
      optTemplateData: Record<string, unknown>,
      budget?: NamedQueryExecutionBudget
    ): string[] {
      const dataRow: string[] = [];
      for (const column of columns) {
        dataRow.push(this.getColValue(row, column, optTemplateData, budget));
      }
      return dataRow;
    }

    getColValue(
      row: Record<string, unknown>,
      col: ReportColumnLike,
      optTemplateData: Record<string, unknown>,
      budget?: NamedQueryExecutionBudget,
      display = false
    ): string {
      if (col.multivalue && (display || !col.format)) {
        const retVal: string[] = [];
        const values = _.get(row, col.property);
        if (col.format && !Array.isArray(values))
          return this.getEntryValue(row, col, undefined, optTemplateData, budget, display) as string;
        if (Array.isArray(values) || (display && typeof values === 'string')) {
          for (const val of values) {
            const entry = this.getEntryValue(row, col, val, optTemplateData, budget, display) as string;
            if (budget && !budget.output(entry)) throw new NamedQueryPreviewOutputLimitError();
            retVal.push(entry);
          }
        }
        return retVal.join(display && col.format && Array.isArray(values) && !col.template ? '<br>' : '');
      } else {
        return this.getEntryValue(
          row,
          col,
          display ? undefined : _.get(row, col.property),
          optTemplateData,
          budget,
          display
        ) as string;
      }
    }

    getEntryValue(
      row: Record<string, unknown>,
      col: ReportColumnLike,
      val: unknown = undefined,
      optTemplateData: Record<string, unknown> = {},
      budget?: NamedQueryExecutionBudget,
      display = false
    ) {
      let retVal: unknown = '';
      const template = display ? (!_.isEmpty(col.template) ? col.template : null) : this.getExportTemplate(col);
      if (template != null) {
        const data = _.merge({}, row, {
          recordTableMeta: {
            col: col,
            val: val,
          },
          optTemplateData: optTemplateData,
        });

        retVal = this.runTemplate(data, { template: template, noEscape: !display }, {}, undefined, budget);
      } else {
        retVal = display && col.multivalue && col.format && val !== undefined ? val : _.get(row, col.property, val);
        if (display) retVal = reportDisplayValue(retVal, col);
      }
      if (budget && !budget.output(retVal)) throw new NamedQueryPreviewOutputLimitError();
      return retVal;
    }

    getExportTemplate(col: ReportColumnLike) {
      if (!_.isEmpty(col.exportTemplate)) {
        return col.exportTemplate;
      }
      if (!_.isEmpty(col.template)) {
        return col.template;
      }
      return null;
    }

    /**
     * Get or compile a Handlebars template.
     * Uses a cache to avoid recompiling the same template multiple times.
     */
    private getCompiledTemplate(templateString: string, noEscape = false): HandlebarsTemplateDelegate {
      const cacheKey = JSON.stringify([noEscape, templateString]);
      if (!this.compiledTemplates.has(cacheKey)) {
        const compiled = handlebarsCompile(templateString, { noEscape });
        this.compiledTemplates.set(cacheKey, compiled);
      }
      return this.compiledTemplates.get(cacheKey)!;
    }

    /**
     * Run a Handlebars template with the provided data context.
     * This replaces the old lodash template execution.
     *
     * @param data The data context for the template
     * @param config Configuration object containing the template string
     * @param additionalImports Additional data to merge into context (deprecated, for backward compat)
     * @param field Optional field data (deprecated, for backward compat)
     */
    runTemplate(
      data: Record<string, unknown>,
      config: TemplateConfig,
      additionalImports: Record<string, unknown> = {},
      _field: unknown = undefined,
      budget?: NamedQueryExecutionBudget
    ) {
      try {
        if (budget)
          return renderNamedQueryPreviewTemplate(
            config.template,
            _.merge({}, data, additionalImports),
            budget.remainingOutputBytes(),
            config.noEscape === true
          );
        const template = this.getCompiledTemplate(config.template, config.noEscape === true);
        // Build context compatible with the new Handlebars templates
        // The data is provided as the root context
        const context = _.merge({}, data, additionalImports);
        const templateRes = template(context);

        // added ability to parse the string template result into JSON
        // requirement: template must return a valid JSON string object
        if (config.json == true && !_.isEmpty(templateRes)) {
          return JSON.parse(templateRes);
        }
        return templateRes;
      } catch (error) {
        if (
          budget &&
          (error instanceof NamedQueryPreviewOutputLimitError ||
            error instanceof RangeError ||
            error instanceof NamedQueryAssistanceError)
        )
          throw error;
        this.input.log.error(`ReportsService: Error running template: ${error}`);
        return '';
      }
    }

    /**
     * Extract templates from report configuration for pre-compilation.
     * Converts report column templates to TemplateCompileInput format for Handlebars pre-compilation.
     *
     * Key structure: [reportName, 'columns', columnIndex, templateKind]
     * where templateKind is 'render' for UI display or 'export' for CSV export
     *
     * @param brand The branding model
     * @param reportName The name of the report
     * @returns Array of templates ready for compilation
     */
    public async extractReportTemplates(brand: BrandingModel, reportName: string): Promise<TemplateCompileInput[]> {
      const entries: TemplateCompileInput[] = [];

      const report = await this.get(brand, reportName);
      if (!report) {
        this.input.log.warn(`ReportsService: Report '${reportName}' not found for template extraction`);
        return entries;
      }

      const columns = report.columns || [];
      this.input.log.verbose(`ReportsService: Extracting templates from ${columns.length} columns for report '${reportName}'`);

      for (let i = 0; i < columns.length; i++) {
        const col = columns[i];

        // Extract render template (for UI display)
        if (!_.isEmpty(col.template)) {
          entries.push({
            key: [reportName, 'columns', i.toString(), 'render'],
            kind: 'handlebars',
            value: col.template ?? ''
          });
        }

        // Extract export template (for CSV export) - only if different from render
        if (!_.isEmpty(col.exportTemplate)) {
          entries.push({
            key: [reportName, 'columns', i.toString(), 'export'],
            kind: 'handlebars',
            value: col.exportTemplate ?? ''
          });
        }
      }

      this.input.log.verbose(`ReportsService: Extracted ${entries.length} templates for report '${reportName}'`);
      return entries;
    }

    public getCSVHeaderRow(report: ReportConfig): string[] {
      const headerRow: string[] = [];
      for (const column of report.columns) {
        headerRow.push(column.label)
      }
      return headerRow;
    }

    protected getQueryValue(report: ReportConfig) {
      if (!report.solrQuery) {
        throw new Error('Missing solrQuery in report config');
      }
      let query = `${report.solrQuery.baseQuery}&sort=date_object_modified desc&version=2.2&fl=`
      for (let i = 0; i < report.columns.length; i++) {
        const column = report.columns[i];
        query = query + column.property;
        if (i != report.columns.length - 1) {
          query = query + ","
        }
      }
      return query;
    }

    protected addPaginationParams(params: string, start = 0, rows: number) {
      params = params + "&start=" + start + "&rows=" + rows;
      return params;
    }

    private withReportSort(query: NamedQueryConfig, report: ReportConfig, req: ReportParameters): NamedQueryConfig {
      const sort = requestedReportSort(req, reportSortFields(report, query));
      return sort ? { ...query, sort: [{ [sort.field]: sort.direction === 'asc' ? 'ASC' : 'DESC' }] } : query;
    }

    public async getReportDto(reportModel: ReportModel, brand: BrandingModel): Promise<ReportDto> {
      const report = this.convertLegacyReport(reportModel);
      const source = report.reportSource === ReportSource.database ? ReportSource.database : ReportSource.solr;
      const query = source === ReportSource.database && report.databaseQuery
        ? await this.input.namedQueries.getNamedQueryConfig(brand, report.databaseQuery.queryName) : undefined;
      const graphql = query?.source === 'graphql';
      const fields = reportSortFields(report, graphql ? undefined : query ?? undefined,
        report.solrQuery ? this.input.config.solr?.cores[report.solrQuery.searchCore]?.schema : undefined);
      // Deliberate allowlist: report viewers never receive query bodies or connection details.
      return Object.assign(new ReportDto(), {
        name: report.name, title: report.title, filter: report.filter,
        reportSource: source,
        querySource: graphql ? 'graphql' : source,
        ...(graphql ? { exportMaxRows: graphqlReportLimits(this.input).maxRows } : {}),
        databaseQuery: source === ReportSource.database && report.databaseQuery ? { queryName: report.databaseQuery.queryName } : null,
        columns: report.columns.map(column => ({ ...column, sortable: !graphql && fields.has(column.property) }))
      });
    }

    public getReportConfigDto(reportModel: ReportModel): ReportConfigDto {
      const converted = this.convertLegacyReport(reportModel);
      const reportSource = converted.reportSource === ReportSource.database ? ReportSource.database : ReportSource.solr;
      return this.normalizeReportConfigDto({
        name: converted.name,
        title: converted.title,
        reportSource,
        databaseQuery: converted.databaseQuery,
        solrQuery: converted.solrQuery,
        filter: converted.filter as Array<ReportConfigFilterDto & { messsage?: string }>,
        columns: converted.columns
      });
    }

  }

  export class ReportConfigServiceError extends Error {
    public status: number;

    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  }
}
