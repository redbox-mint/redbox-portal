import _ from 'lodash';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { StorageService } from '../StorageService';
import type { RecordAuditParams } from '../RecordAuditParams';

export interface RecordAuditReaderInput {
  readonly storage: Pick<StorageService, 'getMeta' | 'getRecordAudit'>;
  readonly log: ILogger;
  resolveUser(username: string): Promise<unknown>;
}

function strings(value: unknown): string[] {
  return _.castArray(value ?? []).map(item => String(item ?? ''));
}

function usernames(value: unknown): string[] {
  return Array.isArray(value) ? strings(value).filter(Boolean) : [];
}

export class RecordAuditReader {
  public constructor(private readonly input: RecordAuditReaderInput) {}

  public async getRecordAudit(params: RecordAuditParams): Promise<Record<string, unknown>[]> {
    const query: Partial<RecordAuditParams> = { oid: params.oid };
    if ('dateFrom' in params) query.dateFrom = params.dateFrom;
    if ('dateTo' in params) query.dateTo = params.dateTo;
    if ('action' in params) query.action = params.action;
    if ('workflowState' in params) query.workflowState = params.workflowState;
    if (_.isDate(query.dateFrom)) query.dateFrom = new Date(query.dateFrom);
    if (_.isDate(query.dateTo)) query.dateTo = new Date(query.dateTo);

    // Storage owns the date range and may mutate its argument during the read.
    const action = _.isString(query.action) ? query.action.trim().toLowerCase() : '';
    const stage = _.isString(query.workflowState) ? query.workflowState.trim().toLowerCase() : '';
    const rows = (await this.input.storage.getRecordAudit(query)) as Record<string, unknown>[];
    return rows.filter(row => {
      const label = String(_.get(row, 'record.workflow.stageLabel', ''))
        .trim()
        .toLowerCase();
      return (
        (!action ||
          String(row.action ?? '')
            .trim()
            .toLowerCase() === action) &&
        label.includes(stage)
      );
    });
  }

  public async getResolvedPermissionsSummary(oid: string) {
    const record = await this.input.storage.getMeta(oid);
    if (_.isEmpty(record)) {
      throw new Error(`Record not found: ${oid}`);
    }

    const grants = record.authorization;
    const edit = usernames(grants?.edit);
    const view = usernames(grants?.view);
    const editPending = strings(grants?.editPending);
    const viewPending = strings(grants?.viewPending);
    const editRoles = strings(grants?.editRoles);
    const viewRoles = strings(grants?.viewRoles);

    return {
      edit: await this.resolveUsers(edit),
      view: await this.resolveUsers(view),
      editPending,
      viewPending,
      editRoles,
      viewRoles,
    };
  }

  private async resolveUsers(names: string[]) {
    const users = [];
    for (const username of names) {
      try {
        const user = await this.input.resolveUser(username);
        users.push({
          username,
          name: String(_.get(user, 'name', '')),
          email: String(_.get(user, 'email', '')),
        });
      } catch {
        this.input.log.warn('RecordsService.getResolvedPermissionsSummary could not resolve a user.');
        users.push({ username, name: '', email: '' });
      }
    }
    return users;
  }
}
