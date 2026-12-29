async function captureAdminToken(id: string | number) {
  const db = await compiled('persistence/runtime').mongoDatabase(activePortal().owner, 'mongodb');
  const users = db.collection('user');
  const row = await users.findOne({ username: 'admin' }, { projection: { token: 1 } });
  if (!row || String(row._id) !== String(id)) throw new Error('Wrong admin token owner');
  const present = Object.hasOwn(row, 'token');
  return async () => {
    const result = await users.updateOne({ _id: row._id },
      present ? { $set: { token: row.token } } : { $unset: { token: '' } });
    if (result.matchedCount !== 1) throw new Error('Admin token owner disappeared');
    const restored = await users.findOne({ _id: row._id }, { projection: { token: 1 } });
    if (!restored || Object.hasOwn(restored, 'token') !== present || restored.token !== row.token)
      throw new Error('Admin token was not restored exactly');
  };
}

const { current: activePortal, service: selectedDomain } = require('../../helpers/portalFixture.cjs');
const compiled = (name: string) => require(require('node:path').join(
  require('node:path').dirname(require.resolve('@researchdatabox/redbox-core/package.json')), 'dist', name + '.js'
));
import { escapeRegExp } from 'lodash';
const { prismaDatabase, getIdentityRepositories, getBrandingRepository } = compiled('persistence/runtime');
const { prismaModelFilter } = compiled('persistence/prisma/modelFilter');
const aliases: Record<string, string> = { RBReport: 'report' };
const collection = (name: string) => aliases[name] ?? name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = [
    'IntegrationAudit',
    'BrandingConfigHistory',
    'RecordAudit',
    'Record',
    'DeletedRecord',
    'RecordSchemaArtifact',
    'RecordSchemaReference',
  ].includes(name);
  const client = storage ? await prismaDatabase(activePortal().owner, 'redboxStorage') : await prismaDatabase(activePortal().owner, 'mongodb');
  return client.orm[collection(name)];
}
function predicate(input: any = {}): any {
  if (typeof input === 'string') return { _id: input };
  return Object.fromEntries(
    Object.entries(input.where ?? input).map(([key, value]: [string, any]) => {
      if (['or', 'and'].includes(key)) return ['$' + key, value.map(predicate)];
      if (Array.isArray(value)) value = { $in: value };
      else if (value && typeof value.startsWith === 'string') value = { $regex: '^' + escapeRegExp(value.startsWith) };
      else if (value && typeof value === 'object' && typeof value.contains === 'string')
        value = { $regex: escapeRegExp(value.contains) };
      else if (value && typeof value === 'object' && !(value instanceof Date))
        value = Object.fromEntries(
          Object.entries(value).map(([op, v]) => [
            { in: '$in', nin: '$nin', '!=': '$ne', '>': '$gt', '>=': '$gte', '<': '$lt', '<=': '$lte' }[op] ?? op,
            v,
          ])
        );
      return [key === 'id' ? '_id' : key, value];
    })
  );
}
function snapshot(row: any): any {
  if (!row) return null;
  const { _id, ...values } = row;
  return { ...values, id: _id };
}
function order(value: any): any {
  if (!value) return undefined;
  const parts =
    typeof value === 'string'
      ? value.split(',').map((v: string) => {
          const [field, direction = 'ASC'] = v.trim().split(/\s+/);
          return { [field]: direction };
        })
      : Array.isArray(value)
        ? value
        : [value];
  return Object.assign(
    {},
    ...parts.map((part: any) =>
      Object.fromEntries(
        Object.entries(part).map(([k, v]) => [k === 'id' ? '_id' : k, v === 'DESC' || v === -1 ? -1 : 1])
      )
    )
  );
}
async function fixtureRows(name: string, where: any = {}, options: any = {}): Promise<any[]> {
  if (options.populate && ['User', 'Role', 'PathRule'].includes(name))
    return getIdentityRepositories(activePortal().owner).list(collection(name) as any, where, { populate: [options.populate] });
  let query = (await model(name)).where(prismaModelFilter(predicate(where)));
  if (options.sort ?? where.sort) query = query.orderBy(order(options.sort ?? where.sort));
  if (options.skip) query = query.offset(options.skip);
  if (options.limit) query = query.limit(options.limit);
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureRow(name: string, where: any, options: any = {}): Promise<any> {
  return (await fixtureRows(name, where, options))[0] ?? null;
}
async function fixturePatch(name: string, where: any, values: any): Promise<any[]> {
  const rows = await fixtureRows(name, where);
  if (name === 'BrandingConfig')
    return Promise.all(rows.map(row => getBrandingRepository(activePortal().owner).reviseBrand(row.id, values)));
  const entity = await model(name),
    result = [];
  for (const row of rows) result.push(snapshot(await entity.where(prismaModelFilter({ _id: row.id })).update(values)));
  return result;
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  for (const row of rows) {
    if (name === 'User' || name === 'Role')
      await getIdentityRepositories(activePortal().owner).replaceMemberships(name === 'User' ? 'user' : 'role', row.id, []);
    await entity.where(prismaModelFilter({ _id: row.id })).delete();
  }
  return rows;
}
import { expect } from 'chai';
async function releaseAll(...steps: Array<() => unknown>) {
  const failures: unknown[] = [];
  for (const step of steps) {
    try { await step(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Query fixture cleanup failed');
}

import supertest from 'supertest';
import { of, firstValueFrom } from 'rxjs';

describe('Named query and notification API parameters', function () {
  let request: supertest.Agent;
  const token = 'd077835a-696b-4728-85cf-3ffd57152b1e';

  let adminId: string | number;
  let restoreToken: (() => Promise<void>) | undefined;

  before(async function () {
    request = supertest.agent(activePortal().server);
    const admin = await fixtureRow('User', { username: 'admin' });
    if (!admin) throw new Error('Integration admin fixture is missing');
    adminId = admin.id;
    restoreToken = await captureAdminToken(admin.id);
    await firstValueFrom(selectedDomain('UsersService').setUserKey(adminId, token));
  });

  after(async function () {
    await releaseAll(
      () => restoreToken?.(),
    );
  });

  it('passes custom query parameters from the bearer-authenticated HTTP request', async function () {
    const queries = selectedDomain('NamedQueryService');
    const brand = selectedDomain('BrandingService').getDefault();
    const name = 'customParams_' + require('node:crypto').randomUUID().replace(/-/g, '');
    const perform = queries.performNamedQueryFromConfig;
    const own = Object.getOwnPropertyDescriptor(queries, 'performNamedQueryFromConfig');
    let received: Record<string, unknown> | undefined;
    try {
      await queries.create(brand, name, {
        collectionName: 'record', mongoQuery: {}, queryParams: {}, resultObjectMapping: {},
      });
      queries.performNamedQueryFromConfig = function (config, params, ...args) {
        received = params;
        return perform.call(this, config, params, ...args);
      };
      await request
        .get('/default/rdmp/api/report/namedQuery')
        .set('Authorization', `Bearer ${token}`)
        .query({
          queryName: name,
          projectEndDateStart: '2026-10-21',
          projectEndDateDays: '30',
          start: '0',
          rows: '100',
        })
        .expect(200);
      expect(received).to.include({ projectEndDateStart: '2026-10-21', projectEndDateDays: '30' });
    } finally {
      await releaseAll(
        () => {
          if (own) Object.defineProperty(queries, 'performNamedQueryFromConfig', own);
          else delete queries.performNamedQueryFromConfig;
        },
        () => fixtureRemove('NamedQuery', { key: `${brand.id}_${name}` }),
      );
    }
  });

  it('forwards replyTo while stripping unsafe nodemailer options over HTTP', async function () {
    // Stub the send boundary: this test must never contact an SMTP server.
    const send = Object.getOwnPropertyDescriptor(selectedDomain('EmailService'), 'sendMessage');
    let received: Record<string, unknown> | undefined;
    try {
      selectedDomain('EmailService').sendMessage = (_to, _body, _subject, _from, _format, _cc, _bcc, options) => {
        received = options;
        return of({ success: true, msg: 'Email sent successfully. Mock transport.' });
      };
      await request
        .post('/default/rdmp/api/sendNotification')
        .set('Authorization', `Bearer ${token}`)
        .send({
          to: 'to@example.com',
          template: 'test',
          data: { data: 'test' },
          otherSendOptions: {
            replyTo: 'staffsupport-lib@uwa.edu.au',
            attachments: [{ path: '/etc/passwd' }],
            headers: { 'X-Test': 'unsafe' },
          },
        })
        .expect(200);
      expect(received).to.deep.equal({ replyTo: 'staffsupport-lib@uwa.edu.au' });
    } finally {
      if (send) Object.defineProperty(selectedDomain('EmailService'), 'sendMessage', send);
      else delete selectedDomain('EmailService').sendMessage;
    }
  });
});
