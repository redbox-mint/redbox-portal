import { isDeepStrictEqual } from 'node:util';
import type { ResolvedExtensions } from '../../extensions/resolution';
import type { PortalConfiguration } from '../../configuration/portal';
import type { PersistenceOwner } from '../../persistence/owner';
import type { portalDataPlan } from './data';
import type { PortalApplicationOptions } from './application';
import type { RecordModel } from '../../model/storage/RecordModel';
import { getReferenceRepositories, getIdentityRepositories, getBrandingRepository } from '../../persistence/runtime';
import { resolveDatastore } from '../../persistence/mongodb/configuration';
import { createRecordSaveContext } from '../../RecordSaveResponse';

const provider = 'redbox-hook-reporting-demo';
const work = 'reporting-demo.seed';
const formName = 'rdmp-reporting-demo';
const directory = '/opt/redbox-portal/support/development/mcp-reporting';
const mongo = 'mongodb://mongodb:27017/reporting-demo-';
function requireDemo(condition: unknown): asserts condition {
  if (!condition) throw new Error('Reporting demo requires its isolated deployment and owned data.');
}

export function selectReportingDemo(resolved: ResolvedExtensions, config: Readonly<PortalConfiguration>,
  options: PortalApplicationOptions, forms: Record<string, unknown>) {
  const owners = resolved.providers.filter(p => p.name === provider);
  const contributors = resolved.providers.filter(p => Object.hasOwn(p.declaration.forms ?? {}, formName));
  const registrations = resolved.bootstrap.filter(b => b.provider === provider || b.declaration.name === work);
  const selected = options.environment === 'mcpdemo' || config.environment === 'mcpdemo';
  if (!selected && !owners.length && !contributors.length && !registrations.length) return;
  const entry = registrations[0];
  const form = forms[formName];
  requireDemo(options.environment === 'mcpdemo' && owners.length === 1 && contributors.length === 1 && contributors[0] === owners[0] &&
    owners[0]?.root === '/opt/redbox-portal/node_modules/' + provider &&
    owners[0].declaration.bootstrap?.length === 1 && owners[0].declaration.bootstrap[0]?.run === entry?.declaration.run &&
    registrations.length === 1 && entry?.provider === provider && entry.declaration.name === work &&
    entry.declaration.requires?.join(',') === 'records,search,roles,forms' &&
    form && typeof form === 'object' && Reflect.get(form, 'name') === formName &&
    form === owners[0]?.declaration.forms?.[formName] &&
    resolved.modules.find(m => m.declaration.name === 'storage')?.provider === '@researchdatabox/sails-hook-redbox-storage-mongo');
  requireDemo(options.files?.application === directory + '/application.cjs' && !options.files.environment && !options.files.local &&
    config.environment === 'mcpdemo' && config.reporting.enabled && config.auth.defaultBrand === 'default' &&
    config.agendaQueue.options?.backend === 'mongodb' &&
    config.redboxSession.name === 'redbox.reporting-demo.sid' &&
    config.redboxSession.mongoUrl === mongo + 'sessions' && config.agendaQueue.options?.db === mongo + 'agenda');
  const policy = config.recordtype.rdmp?.reporting;
  requireDemo(policy?.enabled && policy.forms?.length === 1 && policy.forms[0] === formName &&
    policy.searchCore === 'default' && isDeepStrictEqual(policy.allowedRoles, ['Researcher', 'Librarians', 'Admin']));
  for (const [key, suffix] of [['mongodb', 'portal'], ['redboxStorage', 'storage']] as const) {
    const db = resolveDatastore(config.datastores[key]);
    requireDemo(db.url === mongo + suffix && db.database === 'reporting-demo-' + suffix);
  }
  const solr = config.solr.cores.default?.options;
  requireDemo(solr?.host === 'solr' && String(solr.port) === '8983' && !solr.https && solr.core === 'redbox');
  return entry;
}

export async function runReportingDemo(owner: PersistenceOwner, data: ReturnType<typeof portalDataPlan>,
  form: unknown, run: (input: never) => Promise<void>, log: PortalApplicationOptions['log']) {
  // Await each owned persistence operation even on expiry. Never leave a detached writer.
  const signal = AbortSignal.timeout(300_000);
  const refs = getReferenceRepositories(owner);
  const identities = getIdentityRepositories(owner);
  const brands = getBrandingRepository(owner);
  const brand = data.reference.branding.get().getDefault();
  const role = data.reference.roles.get().getRole(brand, 'Researcher');
  const records = data.records.get();
  const search = data.search.get();
  requireDemo(brand.name === 'default' && brand.id && role?.id &&
    typeof Reflect.get(data.storage(), 'executeReporting') === 'function');
  requireDemo(brand.roles.filter(item => item.name === 'Researcher').length === 1);
  const roleId = String(role.id);
  let foreign: string | undefined;
  const check = () => signal.throwIfAborted();
  async function request(path: string) {
    check();
    const response = await fetch('http://solr:8983/solr/redbox/' + path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]), redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Reporting demo search unavailable.');
    }
    return response.json() as Promise<{ schema?: { fields?: { name: string }[] }; response?: unknown; responseHeader?: { partialResults?: boolean | string } }>;
  }
  async function prepare() {
    check();
    const type = await refs.recordTypes.findByName(brand.id, 'rdmp');
    const definitions = await refs.forms.listByName(formName, brand.id);
    requireDemo(definitions.length === 1);
    const existing = definitions[0];
    requireDemo(type && existing && existing.branding === brand.id);
    const stages = await refs.workflows.listForRecordType(type.id);
    for (const name of ['draft', 'review', 'approved', 'archived'])
      requireDemo(stages.filter(stage => stage.name === name).length === 1 &&
        stages.some(stage => stage.name === name && stage.config.form === formName && stage.form === existing.id));
    if (!isDeepStrictEqual(existing.configuration, form)) {
      check();
      await refs.forms.reviseDefinition(existing.id, { configuration: form });
      requireDemo(isDeepStrictEqual((await refs.forms.findByName(formName, brand.id))?.configuration, form));
    }
    const user = { username: 'reporting-researcher', type: 'oidc' };
    const email = 'reporting-researcher@example.invalid';
    const matches = await identities.list('user', user, { limit: 2, caseInsensitiveUserText: true });
    requireDemo(matches.length <= 1);
    check();
    const row = matches[0] ?? await identities.create('user', { ...user, email, name: 'Reporting Demo Researcher' });
    requireDemo(row.id && row.email === email && row.username === user.username && row.type === user.type &&
      !row.linkedPrimaryUserId && !row.loginDisabled && (!row.accountLinkState || row.accountLinkState === 'active'));
    const id = String(row.id);
    const memberships = () => identities.memberships('user_roles', [id]);
    const current = await memberships();
    requireDemo(current.every(link => String(link.role_users) === roleId));
    if (!current.length) {
      check();
      await identities.addMemberships('user', id, [roleId]);
    }
    const links = await memberships();
    requireDemo(links.length === 1 && String(links[0]?.role_users) === roleId);
    const name = 'reporting-demo-other';
    const other = await brands.getBrand({ name });
    check();
    foreign = (other ?? await brands.createBrand({ name })).id;
    requireDemo(foreign && foreign !== brand.id);
    return { brand: brand.id, other: foreign };
  }
  const valid = (oid: string) => {
    check();
    requireDemo(foreign && /^reporting-demo-(?:202[456]-\d\d-\d{3}|(?:hidden|otherBrand)-\d+)$/.test(oid));
  };
  let message: string | undefined;
  const ports = {
    signal, prepare,
    async checkSchema() {
      await search.initialize();
      const schema = await request('schema');
      requireDemo(schema.schema?.fields?.some((field: { name: string }) => field.name === 'full_text'));
    },
    read(oid: string) { valid(oid); return records.getMeta(oid); },
    async create(record: RecordModel) {
      valid(record.redboxOid);
      const other = record.redboxOid.startsWith('reporting-demo-otherBrand-');
      requireDemo(record.metaMetadata.brandId === (other ? foreign : brand.id) &&
        record.metaMetadata.form === formName && record.metaMetadata.type === 'rdmp' && record.metaMetadata.searchCore === 'default');
      const actor = 'reporting-demo-loader';
      const result = await records.create(other ? { ...brand, id: foreign, name: 'reporting-demo-other' } : brand,
        record, {}, { username: actor }, false, false, undefined, createRecordSaveContext({
          routeFamily: 'internal', operation: 'create',
          validationBypass: { mode: 'bypass', reason: 'trusted-data-migration', actor: { kind: 'service', id: actor } },
        }));
      requireDemo(result.isSuccessful());
    },
    async index(job: { attrs: { data: RecordModel } }) {
      const record = job.attrs.data;
      valid(record.redboxOid);
      requireDemo(record.id === record.redboxOid && record.metaMetadata.searchCore === 'default');
      await search.solrAddOrUpdate(job, signal);
    },
    async indexed() {
      const result = await request('select?q=*:*&rows=361&fl=id,redbox_acl2_*&wt=json');
      requireDemo(!result.responseHeader?.partialResults);
      return result.response;
    },
    ready(result: unknown) {
      check();
      requireDemo(!message);
      message = JSON.stringify(result);
    },
  };
  await (run as (input: typeof ports) => Promise<void>)(ports);
  check();
  requireDemo(message);
  log.info(message);
}
