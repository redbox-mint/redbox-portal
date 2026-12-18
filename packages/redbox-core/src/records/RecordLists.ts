import _ from 'lodash';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import { deletedRecordSummary } from '../DeletedRecordSummary';
import { ListAPIResponse } from '../model/ListAPIResponse';
import type { BrandingModel } from '../model/storage/BrandingModel';
import { recordRepresentationRevision } from '../RecordHttpConcurrency';
import type { RecordsService } from '../RecordsService';
import type StorageServiceResponse from '../StorageServiceResponse';

type AnyRecord = Record<string, unknown>;
type ListRecords = Pick<RecordsService, 'getRecords' | 'getDeletedRecords' | 'hasEditAccess'> &
  Partial<Pick<RecordsService, 'getRecordsForDisplay'>>;

function splitTypes(value: unknown) {
  return _.isEmpty(value) ? value : (value as string).split(',');
}

function apiPage(results: StorageServiceResponse, start: number, rows: number, project: (doc: AnyRecord) => AnyRecord) {
  const response = new ListAPIResponse<unknown>();
  response.summary.numFound = results.totalItems;
  response.summary.start = start;
  response.summary.page = Math.floor(start / rows + 1);
  response.records = results.items.map(project);
  return response;
}

export class RecordLists {
  public constructor(
    private readonly input: {
      records: ListRecords;
      log: ILogger;
      translate?: (key: string) => string;
      getDocMetadata?: (doc: AnyRecord) => AnyRecord;
    }
  ) {}

  public static docMetadata(doc: AnyRecord): AnyRecord {
    const metadata: AnyRecord = {};
    for (const key in doc) {
      if (key === 'authorization_editRoles' || (!key.startsWith('authorization_') && !key.startsWith('metaMetadata_'))) {
        metadata[key] = doc[key];
      }
    }
    return metadata;
  }

  private activeItem(doc: AnyRecord, brand: unknown, user: AnyRecord, roles: AnyRecord[], browser: boolean) {
    const metadata = (doc.metadata ?? {}) as AnyRecord;
    return {
      oid: doc.redboxOid,
      revision: recordRepresentationRevision(doc),
      title: metadata.title,
      metadata: browser ? (this.input.getDocMetadata ?? RecordLists.docMetadata)(doc) : metadata,
      dateCreated: doc.dateCreated,
      dateModified: doc.lastSaveDate,
      hasEditAccess: this.input.records.hasEditAccess(brand, user, roles, doc),
    };
  }

  private deletedItem(doc: AnyRecord, brand: BrandingModel, browser: boolean) {
    const snapshot = (doc.deletedRecordMetadata ?? {}) as AnyRecord;
    const dates = browser ? snapshot : doc;
    const operation = (doc.lifecycleOperation ?? {}) as AnyRecord;
    const item: AnyRecord = {
      ...deletedRecordSummary(doc, brand.id, this.input.translate ?? (key => key)),
      oid: doc.redboxOid,
      revision: recordRepresentationRevision(doc),
      lifecycleState: doc.lifecycleState ?? 'deleted',
      title: (snapshot.metadata as AnyRecord | undefined)?.title,
      ...(browser ? {} : { deletedRecord: snapshot }),
      dateCreated: dates.dateCreated,
      dateModified: dates.lastSaveDate,
      dateDeleted: doc.dateDeleted,
    };
    if (Object.keys(operation).length) {
      item.lifecycle = {
        kind: operation.kind,
        attempts: operation.attempts,
        startedAt: operation.startedAt,
        updatedAt: operation.updatedAt,
        ...(operation.errorCode ? { errorCode: operation.errorCode } : {}),
      };
    }
    return item;
  }

  public async browser(
    workflowState: unknown,
    recordType: unknown,
    start: unknown,
    rows: unknown,
    user: AnyRecord,
    roles: AnyRecord[],
    brand: BrandingModel,
    editAccessOnly: unknown = undefined,
    packageType: unknown = undefined,
    sort: unknown = undefined,
    filterFields: unknown = undefined,
    filterString: unknown = undefined,
    filterMode: unknown = undefined,
    secondarySort: unknown = undefined
  ) {
    const { records } = this.input;
    const getRecords = records.getRecordsForDisplay ?? records.getRecords;
    const results = await getRecords.call(
      records,
      workflowState,
      splitTypes(recordType),
      start,
      rows,
      user.username,
      roles,
      brand,
      editAccessOnly,
      splitTypes(packageType),
      sort,
      filterFields,
      filterString,
      filterMode,
      secondarySort
    );
    if (!results.isSuccessful()) {
      this.input.log.verbose('Failed to retrieve records!');
      return null;
    }
    const startIndex = start as number;
    const noItems = rows as number;
    return {
      totalItems: results.totalItems,
      currentPage: startIndex / noItems + 1,
      noItems,
      items: results.items.map(doc => this.activeItem(doc, brand, user, roles, true)),
    };
  }

  public async browserDeleted(
    workflowState: unknown,
    recordType: unknown,
    start: unknown,
    rows: unknown,
    user: AnyRecord,
    roles: AnyRecord[],
    brand: BrandingModel,
    editAccessOnly: unknown = undefined,
    packageType: unknown = undefined,
    sort: unknown = undefined,
    filterFields: unknown = undefined,
    filterString: unknown = undefined,
    filterMode: unknown = undefined,
    deletionFilters?: { deletedWithin?: string; deletedBy?: string }
  ) {
    const results = await this.input.records.getDeletedRecords(
      workflowState,
      splitTypes(recordType),
      start,
      rows,
      user.username,
      roles,
      brand,
      editAccessOnly,
      splitTypes(packageType),
      sort,
      filterFields,
      filterString,
      filterMode,
      deletionFilters
    );
    if (!results.isSuccessful()) {
      this.input.log.verbose('Failed to retrieve deleted records!');
      return null;
    }
    const startIndex = Number(start ?? 0);
    const noItems = Number(rows ?? 10);
    return {
      totalItems: results.totalItems,
      currentPage: startIndex / noItems + 1,
      noItems,
      items: results.items.map(doc => this.deletedItem(doc, brand, true)),
    };
  }

  public async api(
    workflowState: unknown,
    recordType: unknown,
    start: unknown,
    rows: unknown,
    user: AnyRecord,
    roles: AnyRecord[],
    brand: unknown,
    editAccessOnly: unknown = undefined,
    packageType: unknown = undefined,
    sort: unknown = undefined,
    fieldNames: unknown = undefined,
    filterString: unknown = undefined
  ) {
    start ??= 0;
    rows ??= 10;
    const results = await this.input.records.getRecords(
      workflowState,
      splitTypes(recordType),
      start,
      rows,
      user.username,
      roles,
      brand,
      editAccessOnly,
      splitTypes(packageType),
      sort,
      fieldNames,
      filterString
    );
    return apiPage(results, start as number, rows as number, doc =>
      this.activeItem(doc, brand, user, roles, false)
    );
  }

  public async apiDeleted(
    workflowState: unknown,
    recordType: unknown,
    start: unknown,
    rows: unknown,
    user: AnyRecord,
    roles: AnyRecord[],
    brand: unknown,
    editAccessOnly: unknown = undefined,
    packageType: unknown = undefined,
    sort: unknown = undefined,
    fieldNames: unknown = undefined,
    filterString: unknown = undefined,
    deletionFilters?: { deletedWithin?: string; deletedBy?: string }
  ) {
    start ??= 0;
    rows ??= 10;
    const results = await this.input.records.getDeletedRecords(
      workflowState,
      splitTypes(recordType),
      start,
      rows,
      user.username,
      roles,
      brand,
      editAccessOnly,
      splitTypes(packageType),
      sort,
      fieldNames,
      filterString,
      undefined,
      deletionFilters
    );
    return apiPage(results, start as number, rows as number, doc =>
      this.deletedItem(doc, brand as BrandingModel, false)
    );
  }
}
