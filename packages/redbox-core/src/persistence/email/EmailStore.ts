import type { EmailAdminContent, EmailAdminToken } from '@researchdatabox/sails-ng-common';
import type { PostgresqlDocumentPage } from '../prisma/postgresqlDocuments.js';
import { PersistenceError } from '../errors.js';

export interface EmailTemplateAttributes extends EmailAdminContent {
  id: string;
  uid: string;
  brandId: string;
  templateId: string;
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
  baseVersion: EmailAdminToken | null;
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
  previousLiveToken: EmailAdminToken | null;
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
  liveToken: EmailAdminToken | null;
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

export type Values = Record<string, unknown>;
type Collection =
  | 'emailtemplate'
  | 'emailtemplatedraft'
  | 'emailtemplatedraftrevision'
  | 'emailtemplatehistory'
  | 'emailtemplatelifecyclehead'
  | 'emailtemplatereconciliation';
interface Documents {
  create(name: Collection, values: Values): Promise<unknown>;
  list(name: Collection, criteria: Values, page?: PostgresqlDocumentPage): Promise<Values[]>;
  update(name: Collection, criteria: Values, patch: Values): Promise<Values | null | undefined>;
  delete(name: Collection, criteria: Values, many: boolean): Promise<unknown>;
}

function document(values: Values) {
  const { id, ...rest } = values;
  return id === undefined ? rest : { ...rest, _id: id };
}
function row<T>(input: Values): T {
  const { _id, ...data } = input;
  return { ...data, id: String(_id) } as T;
}
export class EmailWriteConflict extends Error {}
export function emailStore(documents: Documents) {
  function table<T extends object>(name: Collection) {
    return {
      async find(criteria: Partial<T>, sort?: Record<string, 1 | -1>) {
        const [found] = await documents.list(name, document(criteria), { sort, rows: 1 });
        return found ? row<T>(found) : null;
      },
      async list(criteria: Partial<T>, sort?: Record<string, 1 | -1>) {
        return (await documents.list(name, document(criteria), { sort })).map(row<T>);
      },
      async insert(value: T) {
        try {
          await documents.create(name, document(value as Values));
        } catch (error) {
          if (
            error &&
            typeof error === 'object' &&
            'code' in error &&
            (error.code === 11000 || error.code === 'E_UNIQUE')
          )
            throw new EmailWriteConflict();
          throw error;
        }
      },
      async update(criteria: Partial<T>, values: Partial<T>) {
        const updated = await documents.update(name, document(criteria), values);
        return updated ? row<T>(updated) : null;
      },
      async remove(criteria: Partial<T>) {
        return Boolean(await documents.delete(name, document(criteria), false));
      },
    };
  }
  const counters = table<{ id: string; revision: number }>('emailtemplatedraftrevision');
  return {
    live: table<EmailTemplateAttributes>('emailtemplate'),
    drafts: table<DraftRow>('emailtemplatedraft'),
    heads: table<EmailLifecycleHead>('emailtemplatelifecyclehead'),
    history: table<EmailHistoryRow>('emailtemplatehistory'),
    decisions: table<EmailReconciliation>('emailtemplatereconciliation'),
    async prune(brandId: string, templateId: string, versions: number[]) {
      await documents.delete('emailtemplatehistory', { brandId, templateId, version: { $in: versions } }, true);
    },
    // Atomic compare-and-set on the durable per-pair counter. Concurrent creates race on the unique primary key.
    async allocateDraftRevision(brandId: string, templateId: string) {
      const id = JSON.stringify([brandId, templateId]);
      for (;;) {
        const previous = await counters.find({ id });
        const revision = (previous?.revision ?? 0) + 1;
        if (!Number.isSafeInteger(revision) || revision < 1)
          throw new PersistenceError('revision', 'Invalid email draft revision.');
        if (!previous) {
          try {
            await counters.insert({ id, revision });
            return revision;
          } catch (error) {
            if (!(error instanceof EmailWriteConflict)) throw error;
          }
        } else if (await counters.update({ id, revision: previous.revision }, { revision })) return revision;
      }
    },
  };
}
export type EmailStore = ReturnType<typeof emailStore>;
