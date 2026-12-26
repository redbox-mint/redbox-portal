import { hash } from './files';

// Compare the entire server definition, preserving compound key order. The
// mongosh capture emits only a digest, never customer filter literals.
function definition(
  store: string,
  collection: string,
  fields: string[],
  filter: object,
  options: { name?: string; unique?: true; expireAfterSeconds?: number } = {}
) {
  const keys = fields.map(field => [field, 1]);
  const name = options.name ?? fields.map(field => field + '_1').join('_');
  return hash(
    JSON.stringify([
      store,
      collection,
      keys,
      name,
      !!options.unique,
      options.expireAfterSeconds ?? null,
      hash(JSON.stringify(filter)),
    ])
  );
}

const exists = { $exists: true };
const string = { $type: 'string' };
const delivery = { 'data.deliveryKey': string, nextRunAt: { $type: 'date' } };
const managed = { name: 'refresh_managed_definition', unique: true } as const;
const refresh = { refreshManaged: true };
export const shipped = [
  definition('portal', 'form', ['name', 'branding'], refresh, managed),
  definition('portal', 'workflowstep', ['recordType', 'name'], refresh, managed),
  definition('portal', 'recordtype', ['branding', 'name'], refresh, managed),
  definition(
    'portal',
    'cacheentry',
    ['name'],
    {
      $or: ['figshare-vocabulary-sync', 'party-import'].map(prefix => ({
        name: { $gte: prefix + ':', $lt: prefix + ';' },
      })),
    },
    { name: 'lookup_claim_name_unique', unique: true }
  ),
  definition('portal', 'agendaJobs', ['name', 'data.deliveryKey'], delivery, {
    name: 'agenda_pending_delivery',
    unique: true,
  }),
  definition('portal', 'recordrenditionjob', ['leaseUntil', 'rendition'], { leaseUntil: exists }),
  definition('storage', 'record', ['redboxOid', 'savedRevisionHookIntent.token'], {
    'savedRevisionHookIntent.token': exists,
  }),
  definition(
    'storage',
    'recordschemareference',
    ['kind', 'expiresAt'],
    { kind: 'pin' },
    { name: 'record_schema_reference_pin_expiry' }
  ),
  definition('storage', 'figshareadminpreview', ['expiresAt'], { state: 'ready' }, { expireAfterSeconds: 0 }),
  definition('storage', 'figshareadminpreview', ['claimedAt'], { state: 'applying' }, { expireAfterSeconds: 86400 }),
  definition(
    'storage',
    'figshareadminpreview',
    ['retainUntil'],
    { state: { $in: ['applied', 'rejected', 'cancelled', 'expired'] } },
    { expireAfterSeconds: 0 }
  ),
  definition(
    'portal',
    'figsharesync',
    ['namespace', 'articleId'],
    { articleId: string, namespace: string },
    { unique: true }
  ),
  definition(
    'portal',
    'figsharesync',
    ['namespaceKey', 'articleKey'],
    { namespaceKey: string, articleKey: string },
    { unique: true }
  ),
  definition('portal', 'figsharesync', ['oid', 'namespaceKey'], {
    namespaceKey: null,
    bindingConflict: null,
    $or: [{ articleId: exists }, { 'binding.articleId': exists }],
  }),
  ...['portal', 'storage'].map(store =>
    definition(store, 'figsharesync', ['brandId', 'binding.articleId', 'oid'], { 'binding.articleId': exists })
  ),
];

// Restrict the portable Agenda definition to the selected portal collection.
// Never generalise other shipped indexes by key or by collection name.
export function indexOwner(store: string, collection: string, index: string, queue: string) {
  return store === 'portal' && collection === queue && index === 'agenda_pending_delivery' ? 'agendaJobs' : collection;
}

// Strict EJSON as emitted by getIndexes(). v4.6.1 storage 1.4.10 used the
// same key and generated name as v5 storage.mongodb.indices, without unique.
export const oidName = 'redboxOid_1';
export function oidIndex(unique: boolean) {
  const definitionHash = hash(
    JSON.stringify({
      v: { $numberInt: '2' },
      key: { redboxOid: { $numberInt: '1' } },
      name: oidName,
      ...(unique ? { unique: true } : {}),
    })
  );
  return {
    name: oidName,
    definitionHash,
    keys: [['redboxOid', 1]],
    unique,
    sparse: false,
    hidden: false,
    ttl: null,
    partial: false,
    collation: false,
  };
}
