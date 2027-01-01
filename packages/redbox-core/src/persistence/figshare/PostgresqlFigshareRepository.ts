import { postgresqlPreviews } from './previews.js';
import type { PostgresqlPrismaClient } from '@researchdatabox/redbox-prisma-postgres';
import { postgresqlDocuments } from '../prisma/postgresqlDocuments.js';
import { figshareRepository } from './PrismaFigshareRepository.js';
import { PersistenceError } from '../errors.js';
import type { FigshareSyncModel } from '../../model/storage/FigshareSyncModel.js';

type Values = Record<string, unknown>;
const model = 'figsharesync';
const fields = {
  oid: { type: 'string' },
  brandId: { type: 'string' },
  revision: { type: 'number' },
  importedGeneration: { type: 'number' },
  work: { type: 'json' },
  nextActionAt: { type: 'number' },
  dispatchUntil: { type: 'number' },
  leaseOwner: { type: 'string' },
  leaseUntil: { type: 'number' },
  binding: { type: 'json' },
  namespace: { type: 'string' },
  articleId: { type: 'string' },
  namespaceKey: { type: 'string' },
  articleKey: { type: 'string' },
  pendingMetadata: { type: 'json' },
  bindingConflict: { type: 'boolean' },
  create: { type: 'json' },
  createGeneration: { type: 'number' },
  createRequest: { type: 'number' },
  publish: { type: 'json' },
  receipts: { type: 'json' },
  checkpoints: { type: 'json' },
  status: { type: 'string' },
  waitingReason: { type: 'string' },
  publication: { type: 'string' },
  embargoed: { type: 'boolean' },
  accessible: { type: 'boolean' },
  observedAt: { type: 'string' },
  publicationAuditKey: { type: 'string' },
  error: { type: 'json' },
  audit: { type: 'json' },
  auditClosed: { type: 'boolean' },
  corrections: { type: 'json' },
  createdAt: { type: 'string' },
  updatedAt: { type: 'string' },
  _present: { type: 'json' },
} as const;

export function postgresqlFigshareRepository(prisma: PostgresqlPrismaClient) {
  const { documents } = postgresqlDocuments(
    prisma,
    { [model]: fields },
    { [model]: row => prisma.orm.redbox.FigshareSync.create({ ...row, revision: Number(row.revision) }) },
    {
      [model]: [
        'figsharesync_oid_1',
        'figsharesync_namespace_1_articleId_1',
        'figsharesync_namespaceKey_1_articleKey_1',
      ],
    },
    'Figshare duplicate key: OID or exclusive namespace/article binding conflict.'
  );
  const encode = (state: FigshareSyncModel, replace: boolean) => {
    const values: Values = { ...state };
    const present = Object.keys(values).filter(key => values[key] === null);
    for (const key of Object.keys(values))
      if (!Object.hasOwn(fields, key) || key === '_present')
        throw new PersistenceError('invalid-figshare', 'Declare Figshare state fields in the PostgreSQL contract.');
    if (replace) for (const key of Object.keys(fields)) values[key] ??= null;
    return { ...values, _present: present };
  };
  const decode = ({ _present, ...row }: Values) => {
    const present = Array.isArray(_present) ? _present : [];
    return Object.fromEntries(
      Object.entries(row).filter(
        ([key, value]) => value !== null || present.includes(key) || ['nextActionAt', 'leaseOwner'].includes(key)
      )
    );
  };
  return figshareRepository({
    previews: postgresqlPreviews(prisma),
    insert: state => documents.create(model, encode(state, false)),
    async initialise(oid, initial) {
      if (!(await documents.find(model, { oid }))) await documents.create(model, encode(initial, false));
    },
    async get(oid) {
      const row = await documents.find(model, { oid });
      if (!row) return null;
      const { _id, ...values } = decode(row);
      return values as unknown as FigshareSyncModel;
    },
    replace: (where, state, reviewed) => {
      const filter: Values = { ...where };
      if (reviewed) {
        for (const [key, value] of Object.entries(encode(reviewed, true))) {
          if (key === '_present' || key === 'leaseUntil') continue;
          filter[key] = value !== null && typeof value === 'object' ? { $eq: value } : value;
        }
        filter.leaseUntil = { $eq: reviewed.leaseUntil, $gt: Date.now() };
      }
      return documents.update(model, filter, encode(state, true));
    },
    async update(where, values) {
      const row = await documents.update(model, where, values, 'revision');
      return row ? decode(row) : null;
    },
    list: (where, page) => documents.list(model, where, page),
  });
}
