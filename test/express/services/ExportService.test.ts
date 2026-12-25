const { current: portal, service } = require('../../helpers/portalFixture.cjs');
async function release(...steps: Array<() => Promise<unknown>>) {
  let failed = 0;
  for (const step of steps) {
    try { await step(); } catch { failed++; }
  }
  if (failed) throw new Error('Reporting fixture cleanup failures: ' + failed);
}
const sessions = new Set<supertest.Agent>();
async function csrfToken(agent: supertest.Agent): Promise<string> {
  const response = await agent.get('/csrfToken').query({ branding: 'default', portal: 'rdmp' }).expect(200);
  const token = response.body._csrf;
  if (typeof token !== 'string' || !token) throw new Error('Session CSRF unavailable');
  return token;
}
async function signIn(agent: supertest.Agent, username = 'admin', password = 'rbadmin') {
  const token = await csrfToken(agent);
  sessions.add(agent);
  const response = await agent.post('/user/login_local').set('X-CSRF-Token', token)
    .set('X-Source', 'jsclient').send({ username, password, branding: 'default', portal: 'rdmp' }).expect(200);
  if (response.body.user?.username !== username) throw new Error('Wrong session identity');
}
async function closeSessions() {
  await release(...Array.from(sessions, agent => async () => {
    const token = await csrfToken(agent);
    await agent.post('/default/rdmp/user/logout').set('X-CSRF-Token', token).send({}).expect(302);
    sessions.delete(agent);
  }));
}
import { defer } from 'rxjs';
function ownedUser(username: string, name: string, email: string, password: string) {
  return defer(async () => {
    if (await getIdentityRepositories(portal().owner).one('user', { username }))
      throw new Error('Fixture account already exists');
    try {
      return await firstValueFrom<any>(service('UsersService').addLocalUser(username, name, email, password));
    } catch {
      await fixtureRemove('User', { username, email });
      throw new Error('Fixture account creation failed');
    }
  });
}
import { escapeRegExp } from 'lodash';
const { getIdentityRepositories, getBrandingRepository, getReferenceRepositories, prismaDatabase, mongoDatabase, mongoResourceDatabase } =
  require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { prismaModelFilter } = require('@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js');
const aliases: Record<string, string> = { RBReport: 'report' };
const collection = (name: string) => aliases[name] ?? name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = name === 'Record';
  const client = storage ? await prismaDatabase(portal().owner, 'redboxStorage') : await prismaDatabase(portal().owner, 'mongodb');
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
async function fixtureRows(name: string, where: any = {}, options: any = {}): Promise<any[]> {
  const query = (await model(name)).where(prismaModelFilter(predicate(where)));
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureCreate(name: string, values: any): Promise<any> {
  if (name === 'NamedQuery') return getReferenceRepositories(portal().owner).namedQueries.createDefinition(values);
  if (name === 'RBReport') return getReferenceRepositories(portal().owner).reports.createDefinition(values);
  if (name === 'BrandingConfig') return getBrandingRepository(portal().owner).createBrand(values);
  const { id, ...data } = values;
  return snapshot(
    await (
      await model(name)
    ).create({
      ...data,
      ...(id ? { _id: id } : {}),
      createdAt: data.createdAt ?? new Date().toISOString(),
      updatedAt: data.updatedAt ?? new Date().toISOString(),
    })
  );
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  await release(...rows.map(row => async () => {
    const remove = async () => entity.where(prismaModelFilter({ _id: row.id })).delete();
    if (name === 'User') await release(
      async () => getIdentityRepositories(portal().owner).replaceMemberships('user', row.id, []),
      async () => fixtureRemove('UserAudit', { 'user.id': row.id }),
      async () => fixtureRemove('UserAudit', { 'user.username': row.username }),
      remove);
    else await remove();
  }));
  return rows;
}
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { firstValueFrom } from 'rxjs';
import supertest from 'supertest';
import { ObjectId } from 'mongodb';
import type { ExportJobDto } from '@researchdatabox/sails-ng-common';
import type { ExportJobModel } from '@researchdatabox/redbox-core/dist/model/storage/ExportJobModel';
import { Services as StorageServices } from '@researchdatabox/redbox-core/dist/storage/StorageManager';
import { GridFSDriver } from '@researchdatabox/redbox-core/dist/storage/GridFSDriver';

/** Real application, users, records, Agenda submission, Mongo jobs, and StorageManager disks. */
describe('Background admin CSV export integration', function () {
  this.timeout(90_000);
  const suffix = randomUUID();
  const baseUrl = '/default/rdmp/export/jobs';
  const modifiedAfter = '2026-01-01T00:00:00.000Z';
  const modifiedBefore = '2026-01-01T00:00:30.000Z';
  const recordOids: string[] = [];
  const jobIds: string[] = [];
  const userIds: string[] = [];
  let admin: supertest.Agent;
  let adminId: string;
  let librarian: supertest.Agent;
  let otherLibrarian: supertest.Agent;
  let researcher: supertest.Agent;
  let anonymousUsed = false;
  let anonymous: supertest.Agent;
  let ownerId: string;
  let libRoleIds: string[];

  let database: import('mongodb').Db;
  before(async () => { database = await mongoDatabase(portal().owner, 'mongodb'); });
  function collection() {
    return database.collection<ExportJobModel>('exportjob');
  }

  async function csrf(agent: supertest.Agent): Promise<string> {
    if (agent === anonymous) anonymousUsed = true;
    return csrfToken(agent);
  }

  async function createExport(agent = librarian): Promise<ExportJobDto> {
    const token = await csrf(agent);
    const response = await agent
      .post(baseUrl)
      .set('X-Source', 'jsclient')
      .send({
        format: 'csv',
        recType: 'rdmp',
        before: modifiedBefore,
        after: modifiedAfter,
        _csrf: token,
      })
      .expect(202);
    const job: ExportJobDto = response.body;
    jobIds.push(job.id);
    assert.equal(response.headers.location, `${baseUrl}/${job.id}`);
    assert.equal(response.headers['cache-control'], 'private, no-store');
    assert.equal(job.status, 'queued');
    assert.equal(job.downloadUrl, null);
    assert.equal('objectKey' in response.body, false);
    assert.equal('authorizationContext' in response.body, false);
    return job;
  }

  async function waitUntilReady(id: string, agent = librarian): Promise<ExportJobDto> {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const response = await agent.get(`${baseUrl}/${id}`).expect(200);
      const job: ExportJobDto = response.body;
      if (job.status === 'ready') return job;
      assert.notEqual(job.status, 'failed', 'Export preparation failed');
      assert.ok(job.status === 'queued' || job.status === 'running');
      await new Promise<void>(resolve => setTimeout(resolve, 200));
    }
    throw new Error(`Export ${id} did not complete through the real Agenda worker within 60 seconds.`);
  }

  async function deleteExport(id: string, agent = librarian, status = 204) {
    const token = await csrf(agent);
    return agent.delete(`${baseUrl}/${id}`).set('X-Source', 'jsclient').send({ _csrf: token }).expect(status);
  }

  before(async function () {
    const app = portal().server;
    const brand = service('BrandingService').getDefault();
    libRoleIds = service('RolesService').getRoleIds(brand.roles, ['Librarians']);
    assert.ok(libRoleIds.length > 0, 'Librarians role must exist');
    anonymous = supertest.agent(app);
    const agents: supertest.Agent[] = [];
    for (const [name, roles] of [
      ['admin', service('RolesService').getRoleIds(brand.roles, ['Admin'])],
      ['owner', libRoleIds],
      ['other', libRoleIds],
      ['researcher', service('RolesService').getRoleIds(brand.roles, ['Researcher'])],
    ] as const) {
      const username = `export-${name}-${suffix}`;
      const user = await firstValueFrom<any>(
        ownedUser(username, `Export ${name}`, `${username}@example.test`, 'RBTest123!')
      );
      userIds.push(String(user.id));
      if (name === 'admin') adminId = String(user.id);
      if (name === 'owner') ownerId = String(user.id);
      assert.ok(roles.length > 0);
      await firstValueFrom(service('UsersService').updateUserRoles(user.id, [...roles]));
      const agent = supertest.agent(app);
      await signIn(agent, username, 'RBTest123!');
      agents.push(agent);
    }
    [admin, librarian, otherLibrarian, researcher] = agents;
    for (let index = 0; index < 25; index += 1) {
      const redboxOid = `export-${suffix}-${index}`;
      recordOids.push(redboxOid);
      await fixtureCreate('Record', {
        redboxOid,
        metaMetadata: { brandId: brand.id, type: 'rdmp' },
        metadata: {
          title: index === 0 ? '=UNTRUSTED()' : `Ångström ${index}`,
          ...(index === 24 ? { finalPageOnly: 'late column survives' } : {}),
        },
        lastSaveDate: new Date(Date.UTC(2026, 0, 1, 0, 0, 24 - index)).toISOString(),
        authorization: { view: [`export-owner-${suffix}`], edit: [], viewRoles: [], editRoles: [] },
      });
    }
    for (const kind of ['denied', 'foreign'] as const) {
      const redboxOid = `export-${suffix}-${kind}`;
      recordOids.push(redboxOid);
      await fixtureCreate('Record', {
        redboxOid,
        metaMetadata: { brandId: kind === 'foreign' ? 'another-brand' : brand.id, type: 'rdmp' },
        metadata: { title: `SECRET ${kind}` },
        lastSaveDate: '2026-01-01T00:00:10.000Z',
        authorization: {
          view: kind === 'foreign' ? [`export-owner-${suffix}`] : [],
          edit: [],
          viewRoles: [],
          editRoles: [],
        },
      });
    }
  });

  after(async function () {
    await release(
      async () => { if (anonymousUsed) await signIn(anonymous); },
      closeSessions,
      async () => {
    if (jobIds.length || userIds.length) {
      const jobs = await collection()
        .find({ $or: [{ jobId: { $in: jobIds } }, { requestedByUserId: { $in: userIds } }] })
        .toArray();
      await release(...jobs.map(job => async () => {
        if (job.objectKey && job.cleanedAt === null) {
          const disk = service('StorageManagerService').disk(job.diskName);
          if (await disk.exists(job.objectKey)) await disk.delete(job.objectKey);
        }
      }));
    }
      },
      async () => database && collection().deleteMany({ $or: [{ jobId: { $in: jobIds } }, { requestedByUserId: { $in: userIds } }] }),
      async () => recordOids.length && fixtureRemove('Record', { redboxOid: recordOids }),
      async () => userIds.length && fixtureRemove('User', { id: userIds }));
  });

  it('generates through Agenda, restores status after a new HTTP request, and downloads the complete private CSV', async function () {
    const queued = await createExport();
    const ready = await waitUntilReady(queued.id);
    assert.equal(ready.downloadUrl, `export/jobs/${queued.id}/download`);
    assert.ok(ready.completedAt && ready.expiresAt);
    assert.equal(
      Date.parse(ready.expiresAt) - Date.parse(ready.completedAt),
      portal().config.record.export.background.retentionHours * 3_600_000
    );
    const listed = await librarian.get(baseUrl).expect(200);
    assert.ok(listed.body.some((job: ExportJobDto) => job.id === queued.id));
    const file = await librarian.get(`${baseUrl}/${queued.id}/download`).expect(200);
    assert.equal(file.headers['cache-control'], 'private, no-store');
    assert.match(file.headers['content-disposition'], /attachment; filename=/);
    assert.equal(file.text.charCodeAt(0), 0xfeff);
    assert.equal(Number(file.headers['content-length']), Buffer.byteLength(file.text));
    assert.ok(file.text.includes('metadata.finalPageOnly'));
    assert.ok(file.text.includes('late column survives'));
    assert.ok(file.text.includes("'=UNTRUSTED()"));
    assert.ok(file.text.includes('Ångström'));
    for (const oid of recordOids.slice(0, 25)) assert.ok(file.text.includes(oid), `Missing ${oid}`);
    assert.equal(file.text.includes('SECRET'), false);
  });

  it('denies other owners, researchers, anonymous requests, and jobs in another brand or portal', async function () {
    const queued = await createExport();
    await waitUntilReady(queued.id);
    for (const suffix of ['', '/download']) await otherLibrarian.get(`${baseUrl}/${queued.id}${suffix}`).expect(404);
    await deleteExport(queued.id, otherLibrarian, 404);
    const listed = await otherLibrarian.get(baseUrl).expect(200);
    assert.equal(
      listed.body.some((job: ExportJobDto) => job.id === queued.id),
      false
    );
    for (const agent of [anonymous, researcher]) {
      for (const suffix of ['', `/${queued.id}`, `/${queued.id}/download`]) {
        await agent.get(`${baseUrl}${suffix}`).set('Content-Type', 'application/json').expect(agent === anonymous ? 401 : 403);
      }
      const token = await csrf(agent);
      await agent
        .post(baseUrl)
        .send({ format: 'csv', recType: 'rdmp', _csrf: token })
        .expect(agent === anonymous ? 401 : 403);
      await deleteExport(queued.id, agent, agent === anonymous ? 401 : 403);
    }
    const row = await collection().findOne({ jobId: queued.id });
    assert.ok(row);
    try {
      await collection().updateOne({ jobId: queued.id }, { $set: { brandId: 'different-brand' } });
      await librarian.get(`${baseUrl}/${queued.id}`).expect(404);
      await librarian.get(`${baseUrl}/${queued.id}/download`).expect(404);
      await deleteExport(queued.id, librarian, 404);
      await collection().updateOne(
        { jobId: queued.id },
        { $set: { brandId: row.brandId, portal: 'different-portal' } }
      );
      await librarian.get(`${baseUrl}/${queued.id}`).expect(404);
      await librarian.get(`${baseUrl}/${queued.id}/download`).expect(404);
      await deleteExport(queued.id, librarian, 404);
    } finally {
      await collection().updateOne({ jobId: queued.id }, { $set: { brandId: row.brandId, portal: row.portal } });
    }
  });

  it('explicitly deletes a downloaded export, removes its private bytes and hides its status', async function () {
    const queued = await createExport();
    await waitUntilReady(queued.id);
    const row = await collection().findOne({ jobId: queued.id });
    assert.ok(row?.objectKey);
    const disk = service('StorageManagerService').disk(row.diskName);
    await librarian.get(`${baseUrl}/${queued.id}/download`).expect(200);
    assert.equal(await disk.exists(row.objectKey), true, 'Downloading does not delete the retained export');
    assert.equal((await collection().findOne({ jobId: queued.id }))?.expiresAt, row.expiresAt);
    const deleted = await deleteExport(queued.id);
    assert.equal(deleted.text, '');
    assert.equal(deleted.headers['cache-control'], 'private, no-store');
    assert.equal(await disk.exists(row.objectKey), false);
    assert.equal((await collection().findOne({ jobId: queued.id }))?.status, 'deleted');
    const listed = await librarian.get(baseUrl).expect(200);
    assert.equal(
      listed.body.some((job: ExportJobDto) => job.id === queued.id),
      false
    );
    await librarian.get(`${baseUrl}/${queued.id}`).expect(404);
    await librarian.get(`${baseUrl}/${queued.id}/download`).expect(404);
    await deleteExport(queued.id);
    await deleteExport(randomUUID(), librarian, 404);
  });

  it('expires downloads immediately and deletes the artifact through its saved StorageManager disk', async function () {
    const queued = await createExport();
    await waitUntilReady(queued.id);
    const row = await collection().findOne({ jobId: queued.id });
    assert.ok(row?.objectKey);
    const disk = service('StorageManagerService').disk(row.diskName);
    assert.equal(await disk.exists(row.objectKey), true);
    await collection().updateOne({ jobId: queued.id }, { $set: { expiresAt: Date.now() - 1 } });
    await librarian.get(`${baseUrl}/${queued.id}/download`).expect(410);
    const status = await librarian.get(`${baseUrl}/${queued.id}`).expect(200);
    assert.equal(status.body.status, 'expired');
    assert.equal(status.body.downloadUrl, null);
    assert.equal(await disk.exists(row.objectKey), true, 'Download expiry must not wait for the deletion schedule');
    await service('ExportService').maintenanceJob();
    assert.equal(await disk.exists(row.objectKey), false);
    assert.equal((await collection().findOne({ jobId: queued.id }))?.status, 'expired');
    await service('ExportService').maintenanceJob();
    assert.equal(await disk.exists(row.objectKey), false, 'Repeat cleanup must be safe');
  });

  it('recovers crashed GridFS uploads with chunks but no completed file and preserves a live attempt', async function () {
    const diskName = portal().config.record.export.background.diskName ?? 'exports';
    const diskConfig = service('StorageManagerService').getDiskConfig(diskName);
    assert.equal(diskConfig.driver, 'gridfs', 'The default crash regression exercises the real GridFS driver');
    const config = diskConfig.config;
    const connection = config.url
      ? await mongoResourceDatabase(portal().owner, 'reporting-gridfs-' + suffix, {
          mongoUrl: config.url, ...(config.databaseName ? { dbName: config.databaseName } : {}),
        })
      : await mongoDatabase(portal().owner, config.datastore ?? 'mongodb');
    const db = config.databaseName ? connection.client.db(config.databaseName) : connection;
    const bucketName = config.bucketName ?? 'fs';
    const uploads = db.collection(`${bucketName}.uploads`);
    const chunks = db.collection(`${bucketName}.chunks`);
    const completed = db.collection(`${bucketName}.files`);
    const disk = service('StorageManagerService').disk(diskName);
    const startedAt = new Date(Date.now() - 10 * 60 * 1000);
    const objects = ['stale', 'orphan', 'live']
      .map(kind => ({
        kind,
        jobId: randomUUID(),
        uploadId: new ObjectId(),
        attemptId: randomUUID(),
      }))
      .map(value => ({ ...value, key: `exports/${value.jobId}/${value.attemptId}.csv` }));
    try {
      const queued = await createExport();
      await waitUntilReady(queued.id);
      const template = await collection().findOne({ jobId: queued.id });
      assert.ok(template);
      for (const object of objects) {
        // This is the durable state left by a process killed after flushing a GridFS chunk:
        // the pending key mapping exists, but GridFS has not created its files document yet.
        await uploads.insertOne({
          _id: object.uploadId,
          filename: object.key,
          startedAt,
          metadata: { visibility: 'private', contentType: 'text/csv' },
        });
        await chunks.insertOne({ files_id: object.uploadId, n: 0, data: Buffer.from('partial CSV') });
        assert.equal(await completed.countDocuments({ _id: object.uploadId }), 0);
        if (object.kind !== 'orphan') {
          const { _id: _ignored, ...fields } = template;
          await collection().insertOne({
            ...fields,
            jobId: object.jobId,
            attemptId: object.attemptId,
            objectKey: object.key,
            status: 'running',
            startedAt: startedAt.getTime(),
            completedAt: null,
            expiresAt: null,
            cleanedAt: null,
            cleanupAfter: null,
            byteLength: null,
            heartbeatAt: object.kind === 'live' ? Date.now() : startedAt.getTime(),
            deadlineAt: object.kind === 'live' ? Date.now() + 60 * 60 * 1000 : startedAt.getTime(),
          });
          jobIds.push(object.jobId);
        }
      }
      const stale = objects[0];
      const orphan = objects[1];
      const live = objects[2];
      // Reconstruct the driver to demonstrate that recovery does not rely on process memory.
      const restartedDriver = new GridFSDriver(config, undefined, undefined, portal().owner);
      assert.equal(await restartedDriver.exists(stale.key), false);
      assert.equal(Array.from((await disk.listAll(stale.key)).objects).length, 0);
      assert.ok((await disk.listIncompleteUploads?.(stale.key))?.some(upload => upload.key === stale.key));
      await assert.rejects(restartedDriver.getMetaData(stale.key), { code: 'ENOENT' });
      await assert.rejects(restartedDriver.getStream(stale.key), { code: 'ENOENT' });
      await service('ExportService').maintenanceJob();
      assert.equal((await collection().findOne({ jobId: stale.jobId }))?.status, 'failed');
      assert.equal(
        await uploads.countDocuments({ _id: orphan.uploadId }),
        0,
        'Unreferenced old pending mappings are removed'
      );
      assert.equal(await chunks.countDocuments({ files_id: orphan.uploadId }), 0, 'Orphan chunks are removed by key');
      assert.equal(await uploads.countDocuments({ _id: live.uploadId }), 1, 'A live job still owns its pending upload');
      assert.equal(await chunks.countDocuments({ files_id: live.uploadId }), 1);
      await collection().updateOne({ jobId: stale.jobId }, { $set: { cleanupAfter: Date.now() - 1 } });
      await service('ExportService').maintenanceJob();
      assert.equal(await uploads.countDocuments({ _id: stale.uploadId }), 0);
      assert.equal(await chunks.countDocuments({ files_id: stale.uploadId }), 0);
      assert.equal(await disk.exists(stale.key), false);
      assert.ok((await collection().findOne({ jobId: stale.jobId }))?.cleanedAt);
    } finally {
      await release(
        ...objects.map(object => async () => disk.delete(object.key)),
        async () => collection().deleteMany({ jobId: { $in: objects.map(object => object.jobId) } }));
    }
  });

  it('invalidates a prepared file when the requester gains a different set of brand roles', async function () {
    const queued = await createExport();
    await waitUntilReady(queued.id);
    const brand = service('BrandingService').getDefault();
    try {
      await firstValueFrom(
        service('UsersService').updateUserRoles(ownerId, service('RolesService').getRoleIds(brand.roles, ['Librarians', 'Researcher']))
      );
      await librarian.get(`${baseUrl}/${queued.id}/download`).expect(403);
    } finally {
      await firstValueFrom(service('UsersService').updateUserRoles(ownerId, libRoleIds));
    }
  });

  it('rejects export preparation without a CSRF token when protection is enabled', async function () {
    const count = await collection().countDocuments({ requestedByUserId: ownerId });
    await librarian.post(baseUrl).set('X-Source', 'jsclient').send({ format: 'csv', recType: 'rdmp' }).expect(403);
    assert.equal(await collection().countDocuments({ requestedByUserId: ownerId }), count);
  });

  it('rejects export deletion without a CSRF token when protection is enabled', async function () {
    const queued = await createExport();
    await waitUntilReady(queued.id);
    await librarian.delete(`${baseUrl}/${queued.id}`).set('X-Source', 'jsclient').expect(403);
    await librarian.get(`${baseUrl}/${queued.id}/download`).expect(200);
    await deleteExport(queued.id);
  });

  it('cancels an Admin-owned queued job with CSRF, rejects foreign scope, and ignores late delivery', async function () {
    // A real completed request supplies validated metadata. The test creates an unsubmitted
    // queued copy so the real queue cannot finish it before the HTTP authorization assertions.
    const templateJob = await createExport(admin);
    await waitUntilReady(templateJob.id, admin);
    const template = await collection().findOne({ jobId: templateJob.id });
    assert.ok(template);
    const { _id: _ignored, ...fields } = template;
    const id = randomUUID(); jobIds.push(id);
    await collection().insertOne({ ...fields, jobId: id, status: 'queued', attemptId: null,
      objectKey: null, completedAt: null, startedAt: null, expiresAt: null, cleanedAt: null });
    const url = `${baseUrl}/${id}/cancel`;
    {
      await admin.post(url).set('X-Source', 'jsclient').send({}).expect(403);
      assert.equal((await collection().findOne({ jobId: id }))?.status, 'queued');
    }
    for (const agent of [anonymous, researcher, librarian]) {
      const token = await csrf(agent);
      await agent.post(url).set('X-Source', 'jsclient').send({ _csrf: token }).expect(agent === anonymous ? 401 : 403);
    }
    const adminToken = await csrf(admin);
    for (const patch of [{ requestedByUserId: ownerId }, { brandId: 'another-brand' }, { portal: 'other' }]) {
      await collection().updateOne({ jobId: id }, { $set: patch });
      await admin.post(url).send({ _csrf: adminToken }).expect(404);
      await collection().updateOne({ jobId: id }, { $set: { requestedByUserId: adminId, brandId: fields.brandId, portal: fields.portal } });
    }
    const cancelled = await admin.post(url).set('X-ReDBox-Api-Version', '2.0').send({ _csrf: adminToken }).expect(200);
    assert.equal(cancelled.body.data.status, 'cancelled');
    assert.equal(cancelled.body.data.downloadUrl, null);
    assert.equal('objectKey' in cancelled.body.data, false);
    await service('ExportService').generateCsvJob({ attrs: { data: { jobId: id } } });
    assert.equal((await collection().findOne({ jobId: id }))?.status, 'cancelled');
    await admin.post(url).send({ _csrf: adminToken }).expect(409);
    await deleteExport(id, admin);
    await admin.get(`${baseUrl}/${id}`).expect(404);
    await admin.post(`${baseUrl}/not-a-uuid/cancel`).send({ _csrf: adminToken }).expect(400);
  });

  it('rejects malformed selections before creating or enqueueing a job', async function () {
    const count = await collection().countDocuments({ requestedByUserId: ownerId });
    for (const input of [
      { format: 'json', recType: 'rdmp' },
      { format: 'csv', recType: 'missing-record-type' },
      { format: 'csv', recType: 'rdmp', before: 'not-a-date' },
      { format: 'csv', recType: 'rdmp', before: '2026-01-01T00:00:00.000Z', after: '2026-02-01T00:00:00.000Z' },
    ]) {
      const token = await csrf(librarian);
      await librarian
        .post(baseUrl)
        .send({ ...input, _csrf: token })
        .expect(400);
    }
    assert.equal(await collection().countDocuments({ requestedByUserId: ownerId }), count);
  });

  it('downloads and explicitly deletes from the saved private filesystem disk after selection changes', async function () {
    const input = service('ExportService').input;
    const previousDisks = input.disks;
    const previousSettings = input.settings;
    const root = await mkdtemp(join(tmpdir(), 'redbox-export-integration-'));
    let manager: StorageServices.StorageManager | undefined;
    const originalConfig = portal().config.storage;
    const originalBackground = portal().config.record.export.background;
    const diskName = `exports-test-${suffix}`;
    let artifactKey: string | null = null;
    try {
      portal().config.storage = {
        ...originalConfig,
        disks: { ...originalConfig.disks, [diskName]: { driver: 'fs', config: { root, visibility: 'private' } } },
      };
      const selected = new StorageServices.StorageManager({
        owner: portal().owner, config: portal().config.storage, log: portal().log,
      });
      manager = selected;
      await selected.initialize();
      input.disks = () => selected;
      input.settings = () => portal().config.record.export.background;
      portal().config.record.export.background = { ...originalBackground, diskName };
      const queued = await createExport();
      await waitUntilReady(queued.id);
      const row = await collection().findOne({ jobId: queued.id });
      assert.ok(row?.objectKey);
      artifactKey = row.objectKey;
      assert.equal(row.diskName, diskName);
      assert.equal(await manager.disk(diskName).exists(artifactKey), true);
      portal().config.record.export.background = originalBackground;
      const file = await librarian.get(`${baseUrl}/${queued.id}/download`).expect(200);
      assert.ok(file.text.includes('late column survives'));
      await deleteExport(queued.id);
      assert.equal(await manager.disk(diskName).exists(artifactKey), false);
    } finally {
      try {
        await release(
          async () => {
            if (manager && artifactKey && await manager.disk(diskName).exists(artifactKey))
              await manager.disk(diskName).delete(artifactKey);
          },
          async () => collection().deleteMany({ jobId: { $in: jobIds }, diskName }));
      } finally {
        input.settings = previousSettings;
        input.disks = previousDisks;
        portal().config.record.export.background = originalBackground;
        portal().config.storage = originalConfig;
        await rm(root, { recursive: true, force: true });
      }
    }
  });
});
