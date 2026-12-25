import { strict as assert } from 'node:assert';
import { firstValueFrom } from 'rxjs';
import { hasEditAccess, hasViewAccess } from '../../src/records/access';
import { Services } from '../../src/services/RDMPService';
import * as sinon from 'sinon';
import { createSinonStubLogger } from '../logger.test';

describe('Record trigger grants', () => {
  const brand = { id: 'brand', roles: [] };
  const run = { forceRun: true };
  let service: Services.RDMPS;

  beforeEach(() => {
    service = new Services.RDMPS({
      config: { maxUploadSize: 100, processRecordCountersLogLevel: 'verbose', checkTotalSizeOfFilesInRecordLogLevel: 'verbose' },
      log: createSinonStubLogger(sinon), queue: { now: sinon.stub() }, resolveHook: sinon.stub(),
      identities: { list: sinon.stub().resolves([]) },
      counters: { incrementGlobal: sinon.stub() },
      effectiveUser: async user => user, translate: key => key, interpolate: message => message,
      workspaces: { addWorkspaceToRecord: sinon.stub(), removeWorkspaceFromRecord: sinon.stub() },
    });
  });
  afterEach(() => sinon.restore());

  function fixture(authorization: Record<string, unknown>) {
    return { authorization, metaMetadata: { brandId: brand.id, createdBy: 'owner' } };
  }

  it('restores existing scalar snapshots without granting characters or pending addresses', async () => {
    const stored = { edit: 'Bob B', view: ' Alice L ', viewPending: ' A@invalid.test ', editPending: 'B@invalid.test' };
    const record = fixture({ stored, editRoles: ['Editor'], other: true });
    assert.equal(await firstValueFrom(service.restoreUserBasedPermissions('oid', record, run, {})), record);
    assert.deepEqual(record.authorization, {
      edit: ['Bob B'], view: [' Alice L '], viewPending: [' A@invalid.test '], editPending: ['B@invalid.test'],
      editRoles: ['Editor'], other: true
    });
    assert(hasEditAccess(brand, { username: 'Bob B' }, [], record));
    assert(hasViewAccess(brand, { username: ' Alice L ' }, [], record));
    for (const username of ['B', 'o', 'Alice L', 'bob b', stored.viewPending, stored.editPending]) {
      assert(!hasViewAccess(brand, { username }, [], record));
      assert(!hasEditAccess(brand, { username }, [], record));
    }
  });

  for (const permissionTypes of [undefined, 'view', 'view&edit']) {
    it(`round trips selected channels in ${permissionTypes ?? 'default'} mode`, async () => {
      const view = ['one', 'two', 'one'];
      const auth = { view, edit: 'owner', viewPending: 'reader', editPending: ['writer'], viewRoles: ['Reader'] };
      const record = fixture(auth);
      const strip = service.stripUserBasedPermissions('oid', record, { ...run, permissionTypes }, {});
      assert.equal(await firstValueFrom(strip), record);
      assert.deepEqual(auth.view, permissionTypes ? [] : view);
      assert.deepEqual(auth.edit, permissionTypes === 'view' ? 'owner' : []);
      assert.deepEqual(auth.viewPending, permissionTypes ? [] : 'reader');
      assert.deepEqual(auth.editPending, permissionTypes === 'view' ? ['writer'] : []);
      await firstValueFrom(service.restoreUserBasedPermissions('oid', record, run, {}));
      assert.deepEqual(auth, {
        view, edit: permissionTypes === 'view' ? 'owner' : ['owner'], viewPending: permissionTypes ? ['reader'] : 'reader',
        editPending: ['writer'], viewRoles: ['Reader']
      });
      if (permissionTypes) assert.notEqual(auth.view, view);
      assert(hasViewAccess(brand, { username: 'one' }, [], record));
      assert(hasEditAccess(brand, { username: 'owner' }, [], record));
    });
  }

  it('leaves both active and stored grants untouched when the trigger is false', async () => {
    const auth = { edit: ['active'], stored: { edit: 'other' } };
    const record = fixture(auth);
    const options = { triggerCondition: 'false' };
    await firstValueFrom(service.stripUserBasedPermissions('oid', record, options, {}));
    await firstValueFrom(service.restoreUserBasedPermissions('oid', record, options, {}));
    assert.deepEqual(auth, { edit: ['active'], stored: { edit: 'other' } });
  });

  for (const roundTrip of [false, true]) {
    it(`ignores dictionary values and nonstring scalars on ${roundTrip ? 'round trip' : 'restore'}`, async () => {
      const grants = { view: { first: 'outsider' }, edit: 123, viewPending: false, editPending: { user: 'other' } };
      const record = fixture(roundTrip ? grants : { stored: grants });
      if (roundTrip) {
        await firstValueFrom(service.stripUserBasedPermissions('oid', record, { ...run, permissionTypes: 'view&edit' }, {}));
      }
      await firstValueFrom(service.restoreUserBasedPermissions('oid', record, run, {}));
      assert.deepEqual(record.authorization, { view: [], edit: [], viewPending: [], editPending: [] });
      assert(!hasViewAccess(brand, { username: 'outsider' }, [], record));
    });
  }

  it('ignores inherited snapshots and inherited channels', async () => {
    const inherited = Object.create({ edit: 'outsider' });
    inherited.view = ['reader'];
    for (const auth of [Object.create({ stored: { edit: 'outsider' } }), { stored: inherited }]) {
      const record = fixture(auth);
      await firstValueFrom(service.restoreUserBasedPermissions('oid', record, run, {}));
      assert(!hasEditAccess(brand, { username: 'outsider' }, [], record));
    }
    assert.deepEqual(inherited.view, ['reader']);
  });

  it('does not promote authorization inherited from the record prototype', async () => {
    const authorization = { stored: { edit: 'outsider' }, view: 'outsider' };
    const record = Object.assign(Object.create({ authorization }), { metaMetadata: {} });
    await firstValueFrom(service.restoreUserBasedPermissions('oid', record, run, {}));
    await firstValueFrom(service.assignPermissions('oid', record, { preserveSubmittedGrants: true }, {}));
    assert(!hasViewAccess(brand, { username: 'outsider' }, [], record));
    assert.deepEqual(authorization, { stored: { edit: 'outsider' }, view: 'outsider' });
  });

  for (const operation of ['restore', 'strip', 'submit']) {
    it(`skips inherited array slots during ${operation}`, async () => {
      const edit = ['first'];
      edit[2] = 'last';
      Object.setPrototypeOf(edit, Object.assign(Object.create(Array.prototype), { 1: 'outsider' }));
      const record = fixture(operation === 'restore' ? { stored: { edit } } : { edit });
      if (operation === 'submit') {
        await firstValueFrom(service.assignPermissions('oid', record, { preserveSubmittedGrants: true }, {}));
      } else {
        if (operation === 'strip') await firstValueFrom(service.stripUserBasedPermissions('oid', record, run, {}));
        await firstValueFrom(service.restoreUserBasedPermissions('oid', record, run, {}));
      }
      assert.deepEqual(record.authorization.edit, ['first', 'last']);
      assert(!hasEditAccess(brand, { username: 'outsider' }, [], record));
    });
  }

  for (const flag of [{}, { preserveSubmittedGrants: false }, { preserveSubmittedGrants: 'true' }, { preserveSubmittedGrants: true }]) {
    it(`merges submitted grants only on boolean opt-in with ${JSON.stringify(flag)}`, async () => {
      const record = fixture({ edit: ['manual', 'manual'], view: 'reader', viewPending: 'v', editPending: 'e' });
      const options = { recordCreatorPermissions: 'view&edit', ...flag };
      assert.equal(await firstValueFrom(service.assignPermissions('oid', record, options, {})), record);
      const preserve = flag.preserveSubmittedGrants === true;
      assert.deepEqual(record.authorization, preserve
        ? { edit: ['manual', 'owner'], view: ['reader', 'owner'], editPending: ['e'], viewPending: ['v'] }
        : { edit: ['owner'], view: ['owner'], editPending: [], viewPending: [] });
      assert.equal(hasEditAccess(brand, { username: 'manual' }, [], record), preserve);
    });
  }
});
