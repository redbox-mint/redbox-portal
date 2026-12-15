import type { EmailAdminContent, EmailAdminToken as EmailTemplateVersion } from '@researchdatabox/sails-ng-common';
export interface Live {
  id: string;
  uid: string;
  brandId: string;
  templateId: string;
  subject: string;
  body: string;
  format: 'html' | 'text';
  revision: number;
  defaultHash?: string;
  updatedByName?: string;
  updatedBy?: string;
  createdAt: string;
  updatedAt: string;
}
export type DraftRow = EmailAdminContent & {
  uid: string;
  brandId: string;
  templateId: string;
  draftRevision: number;
  baseVersion: EmailTemplateVersion | null;
  restoredFromVersion: number | null;
  updatedBy: string;
  updatedByName: string;
  createdAt: string;
  updatedAt: string;
};
export interface EmailHistoryRow {
  brandId: string;
  templateId: string;
  version: number;
  event: 'publish' | 'reset' | 'restore-published';
  subject: string | null;
  body: string | null;
  format: 'html' | 'text' | null;
  restoredFromVersion: number | null;
  defaultHash: string;
  liveId: string | null;
  previousLiveToken: EmailTemplateVersion | null;
  draftRevision: number | null;
  actorId: string;
  actorDisplayName: string;
  createdAt: string;
}

/** Private, unpruned lifecycle fence; no template content is stored here. */
export interface EmailLifecycleHead {
  brandId: string;
  templateId: string;
  version: number;
  committedVersion: number;
  liveToken: EmailTemplateVersion | null;
  reservation: number | null;
}

export interface EmailReconciliation {
  brandId: string;
  templateId: string;
  version: number;
  outcome: 'completed' | 'rolled-back';
  actorId: string;
  actorDisplayName: string;
  createdAt: string;
}

type Scope = { brandId: string; templateId: string };
type Search = { brandId: string; templateId?: string };
type Version = Scope & { version: number };
type DraftVersion = Scope & { draftRevision: number };
type LiveVersion = Scope & EmailTemplateVersion;
export interface EmailRepository {
  newLiveId(): Promise<string>;
  live(scope: Scope): Promise<Live | null>;
  listLive(scope: Search): Promise<Live[]>;
  insertLive(row: Live): Promise<boolean>;
  replaceLive(expected: LiveVersion, values: Omit<Live, 'id' | 'createdAt'>): Promise<Live | null>;
  removeLive(expected: LiveVersion): Promise<boolean>;
  draft(scope: Scope & { draftRevision?: number }): Promise<DraftRow | null>;
  nextDraftRevision(scope: Scope): Promise<number>;
  insertDraft(row: DraftRow): Promise<boolean>;
  replaceDraft(
    expected: DraftVersion,
    values: Omit<DraftRow, 'uid' | 'brandId' | 'templateId' | 'createdAt'>
  ): Promise<DraftRow | null>;
  discardDraft(expected: DraftVersion): Promise<boolean>;
  head(scope: Scope & { version?: number; reservation?: number }): Promise<EmailLifecycleHead | null>;
  heads(scope: Search): Promise<EmailLifecycleHead[]>;
  initializeHead(row: EmailLifecycleHead): Promise<boolean>;
  reserve(scope: Version, next: number): Promise<boolean>;
  finish(scope: Version, committedVersion: number, liveToken: EmailTemplateVersion | null): Promise<boolean>;
  history(scope: Search & { event?: 'reset' }): Promise<EmailHistoryRow[]>;
  historyEntry(scope: Scope & { version?: number }): Promise<EmailHistoryRow | null>;
  appendHistory(row: EmailHistoryRow): Promise<boolean>;
  prune(scope: Scope, versions: number[]): Promise<void>;
  audit(scope: Version): Promise<EmailReconciliation | null>;
  audits(scope: Scope): Promise<EmailReconciliation[]>;
  appendAudit(row: EmailReconciliation): Promise<boolean>;
}
