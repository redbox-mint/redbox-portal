import assert from 'node:assert/strict';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { dashboardRecordsApiRoutes } from '../../../src/api-routes/groups/dashboard-records.js';
import { listRecordsRoute } from '../../../src/api-routes/groups/records.js';
import { executeReferenceRead, type ReferenceRequest } from '../../../src/http/actions/reference.js';
import {
  getRecordList,
  listRecords,
  recordReadFailure,
  type RecordReadInput,
} from '../../../src/http/actions/recordReads.js';
import { BrandingModel } from '../../../src/model/storage/BrandingModel.js';
import { RecordLists } from '../../../src/records/RecordLists.js';
import { StorageServiceResponse } from '../../../src/StorageServiceResponse.js';

const brand = { id: 'brand-id', name: 'default' };
const user = { id: 'user-id', username: 'editor' };
const row = {
  redboxOid: 'record-id',
  revision: 3,
  metadata: { title: 'Example', extra: 'retained' },
  dateCreated: '2026-01-01',
  lastSaveDate: '2026-02-01',
  authorization: { edit: [user.username] },
};
const responseRow = {
  oid: row.redboxOid,
  revision: 3,
  title: 'Example',
  metadata: { title: 'Example', extra: 'retained' },
  dateCreated: '2026-01-01',
  dateModified: '2026-02-01',
  hasEditAccess: true,
};
// These expected bytes and storage arguments were checked against the positional implementation.
const listBody = (start: number | string, page: number | null) => ({
  summary: { numFound: 17, page, start },
  records: [responseRow],
});
const cacheHeaders = { 'Cache-Control': 'no-cache, private', Pragma: 'no-cache', Expires: '0' };

function unexpected(): never {
  throw new Error('Unexpected collaborator');
}

function fixture() {
  const calls: unknown[][] = [];
  const storage = {
    async getRecords(...args: unknown[]) {
      calls.push(args);
      return Object.assign(new StorageServiceResponse(), { success: true, totalItems: 17, items: [row] });
    },
    getDeletedRecords: unexpected,
  };
  const input: RecordReadInput = {
    storage: {
      ...storage,
      getMeta: unexpected,
      getDeletedRecordMeta: unexpected,
      getTombstone: unexpected,
      getRelatedRecords: unexpected,
      exportAllPlans: unexpected,
    },
    schemas: { resolveCreate: unexpected, resolveUpdate: unexpected, resolveImmutable: unexpected },
    audit: { getRecordAudit: unexpected, getResolvedPermissionsSummary: unexpected },
    forms: {
      getFormByName: unexpected,
      getFormByStartingWorkflowStep: unexpected,
      buildClientFormConfig: unexpected,
    },
    contextVariables: { evaluateContextVariables: unexpected },
    recordTypes: { get: unexpected },
    search: { searchFuzzy: unexpected },
    returnFields: [],
    maxRows: 30,
    log: nothingLogger,
    translate: unexpected,
  };
  return { calls, input, storage };
}

function expectedHttpCall(
  state?: string,
  types?: string[],
  start = 0,
  rows = 10,
  editOnly = false,
  packages?: string[],
  sort?: string,
  fields?: string[],
  filter?: string
) {
  return [
    [
      state,
      types,
      start,
      rows,
      user.username,
      [],
      Object.assign(new BrandingModel(), brand),
      editOnly,
      packages,
      sort,
      fields,
      filter,
    ],
  ];
}

async function requestList(overrides: Partial<ReferenceRequest>) {
  const { calls, input } = fixture();
  const request: ReferenceRequest = {
    context: { brand, portal: 'rdmp', actor: { ...user, roles: [] } },
    params: {},
    query: {},
    ...overrides,
  };
  const { status, headers, json } = await executeReferenceRead(
    request,
    listRecordsRoute,
    valid => listRecords(input, request, valid),
    error => recordReadFailure(input, request, error)
  );
  return { status, headers, json, calls };
}

function assertExchange(
  actual: Awaited<ReturnType<typeof requestList>>,
  status: number,
  body: unknown,
  calls: unknown[][]
) {
  assert.equal(actual.status, status);
  assert.deepEqual(actual.headers, cacheHeaders);
  assert.equal(actual.json, JSON.stringify(body));
  assert.deepEqual(actual.calls, calls);
}

describe('Record list query golden contract', () => {
  it('uses v1 defaults with empty filters and ignores inherited parameters and reserved query keys', async () => {
    const query = Object.setPrototypeOf(
      {
        recordType: '',
        packageType: '',
        sort: '',
        filterFields: '',
        filter: '',
        ['__proto__']: { rows: 29 },
        constructor: 'ignored',
      },
      { start: '7', rows: '1', state: 'hidden', editOnly: 'true' }
    );
    assertExchange(await requestList({ query }), 200, listBody(0, 1), expectedHttpCall());
  });

  it('uses v2, retaining numeric coercion, CSV tokens, field names and exact scalar filters', async () => {
    const query = {
      apiVersion: ['2.0'],
      state: ' draft ',
      recordType: 'plan,, data ',
      packageType: ',published',
      start: ' 0x10 ',
      rows: '5.9',
      editOnly: ' TrUe ',
      sort: ' title asc ',
      filterFields: 'metadata.title,__proto__,constructor',
      filter: ' ,exact ',
      filterMode: 'ignored by this API contract',
    };
    assertExchange(
      await requestList({ query }),
      200,
      { data: listBody(16, 4), meta: {} },
      expectedHttpCall(
        ' draft ',
        ['plan', '', ' data '],
        16,
        5,
        true,
        ['', 'published'],
        ' title asc ',
        ['metadata.title', '__proto__', 'constructor'],
        ' ,exact '
      )
    );
  });

  it('honors the body fallback and uses v1 on a successful request with conflicting versions', async () => {
    assertExchange(
      await requestList({
        query: { apiVersion: '1.0', recordType: '' },
        headers: { 'x-redbox-api-version': '2.0' },
        body: { recordType: 'ignored', packageType: 'published', start: '1e1', rows: 5 },
      }),
      200,
      listBody(10, 3),
      expectedHttpCall(undefined, undefined, 10, 5, false, ['published'])
    );
  });

  it('rejects an array-valued type without storage access and uses the validation version on conflict', async () => {
    assertExchange(
      await requestList({
        query: { apiVersion: '1.0', recordType: ['plan'] },
        headers: { 'x-redbox-api-version': '2.0' },
      }),
      400,
      { errors: [{ title: 'query.recordType', detail: 'Invalid input: expected string, received array' }], meta: {} },
      []
    );
  });

  it('rejects blank pagination before the action and honors v1 validation errors', async () => {
    assertExchange(
      await requestList({ query: { rows: '' } }),
      400,
      { message: 'query.rows', details: 'Invalid input: expected number, received string' },
      []
    );
  });

  it('reports the page limit before bad filters and uses the action version on conflict', async () => {
    assertExchange(
      await requestList({
        query: { apiVersion: '1.0', rows: '31', filterFields: 'metadata.title, metadata.other' },
        headers: { 'x-redbox-api-version': '2.0' },
      }),
      400,
      { message: 'You have reached the maximum of request available; Max rows per request 30', details: '' },
      []
    );
  });

  it('rejects filter fields containing empty CSV tokens', async () => {
    assertExchange(
      await requestList({ query: { apiVersion: '2.0', filterFields: 'metadata.title,' } }),
      400,
      { errors: [{ detail: 'Invalid filter field.' }], meta: {} },
      []
    );
  });

  it('rejects an invalid scalar override after validating filters', async () => {
    assertExchange(
      await requestList({ params: { packageType: ['value'] }, query: { packageType: 'valid' } }),
      400,
      { message: 'Invalid parameter: packageType', details: '' },
      []
    );
  });

  it('preserves positional passthrough, CSV conversion and numeric quirks', async () => {
    const { calls, storage } = fixture();
    const lists = new RecordLists({ records: { ...storage, hasEditAccess: () => true }, log: nothingLogger });
    const state = ['draft'];
    const roles = [{ id: 'role' }];
    const packageType: unknown[] = [];
    const fields = { kind: 'legacy fields' };
    const result = await lists.api(
      state,
      'plan,,',
      '0x10',
      '',
      user,
      roles,
      brand,
      'false',
      packageType,
      null,
      fields,
      0
    );
    assert.equal(JSON.stringify(result), JSON.stringify(listBody('0x10', null)));
    assert.deepEqual(calls, [
      [state, ['plan', '', ''], '0x10', '', user.username, roles, brand, 'false', packageType, null, fields, 0],
    ]);
  });

  it('preserves positional nullish defaults and errors on nonempty CSV arrays before calling storage', async () => {
    const { calls, storage } = fixture();
    const lists = new RecordLists({ records: { ...storage, hasEditAccess: () => true }, log: nothingLogger });
    const result = await lists.api(undefined, '', null, null, user, [], brand, undefined, null);
    assert.equal(JSON.stringify(result), JSON.stringify(listBody(0, 1)));
    assert.deepEqual(calls, [
      [undefined, '', 0, 10, user.username, [], brand, undefined, null, undefined, undefined, undefined],
    ]);
    await assert.rejects(lists.api(undefined, ['plan'], 0, 10, user, [], brand), {
      name: 'TypeError',
      message: 'recordType.split is not a function',
    });
    await assert.rejects(lists.api(undefined, undefined, 0, 10, user, [], brand, undefined, ['published']), {
      name: 'TypeError',
      message: 'packageType.split is not a function',
    });
    assert.equal(calls.length, 1);
  });

  it('retains positional arity and rejects incomplete JavaScript calls before storage', async () => {
    const { calls, storage } = fixture();
    const lists = new RecordLists({ records: { ...storage, hasEditAccess: () => true }, log: nothingLogger });
    const api = lists.api.bind(lists);
    const dtoLike = { user, roles: [], brand };
    for (const args of [[], [undefined], [null], ['draft'], [dtoLike], ['draft', 'plan', 0, 10]]) {
      const pending: unknown = Reflect.apply(api, undefined, args);
      assert(pending instanceof Promise);
      await assert.rejects(pending, {
        name: 'TypeError',
        message: "Cannot read properties of undefined (reading 'username')",
      });
    }
    assert.deepEqual(calls, []);
    assert.equal(api.length, 7);
  });

  it('detects changes to status, headers, wire bytes and storage arguments', async () => {
    const actual = await requestList({});
    const body = listBody(0, 1);
    const calls = expectedHttpCall();
    assertExchange(actual, 200, body, calls);
    for (const changed of [
      { ...actual, status: 201 },
      { ...actual, headers: {} },
      { ...actual, json: JSON.stringify(listBody(0, 2)) },
      { ...actual, calls: expectedHttpCall(undefined, undefined, 0, 11) },
    ]) {
      assert.throws(() => assertExchange(changed, 200, body, calls), { name: 'AssertionError' });
    }
  });
});

describe('Dashboard record list filters', () => {
  async function dashboard(query: Record<string, string>) {
    const { calls, input } = fixture();
    const request: ReferenceRequest = {
      context: { brand, portal: 'rdmp', actor: { ...user, roles: [] } },
      params: {},
      query,
    };
    const result = await executeReferenceRead(
      request,
      dashboardRecordsApiRoutes[0],
      valid => getRecordList(input, request, valid),
      error => recordReadFailure(input, request, error)
    );
    return { ...result, calls };
  }

  it('passes literal search, mode, fields and paging through to the storage provider', async () => {
    for (const mode of ['', 'all', 'any', 'regex', 'equal']) {
      const result = await dashboard({
        filterMode: mode,
        filterFields: 'metadata.full-name,metadata.email',
        filter: 'print.*',
        rows: '25',
        start: '25',
      });
      assert.equal(result.status, 200, result.json);
      assert.deepEqual(result.calls[0].slice(2, 4), [25, 25]);
      assert.deepEqual(result.calls[0].slice(10, 13), [
        ['metadata.full-name', 'metadata.email'],
        'print.*',
        mode || undefined,
      ]);
    }
  });

  it('rejects invalid filter inputs before calling storage', async () => {
    for (const query of [
      { filterMode: 'invalid' },
      { filter: 'a'.repeat(1025) },
      { filterFields: 'a'.repeat(2049) },
      { filterFields: Array(21).fill('metadata.name').join(',') },
      { filterFields: 'a..b' },
      { filterFields: 'metadata.$where' },
      { filterFields: 'metadata.constructor' },
      { filterFields: '__proto__.x' },
    ] as Record<string, string>[]) {
      const result = await dashboard(query);
      assert.equal(result.status, 400, result.json);
      assert.deepEqual(result.calls, []);
    }
  });
});
