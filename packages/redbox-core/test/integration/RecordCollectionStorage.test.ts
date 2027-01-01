import { BrandingModel } from '../../src/model/storage/BrandingModel.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { GraphQLError } from 'graphql';
import { readCollection } from '../../src/record-graphql/collection.js';
import { gridCaller, gridContracts, gridRecord } from '../fixtures/record-grid.fixtures.js';
import type { GridStorageRequest, GridQuery, GridFilter } from '../../src/record-graphql/grid-types.js';
import { cleanupPersistence, initializePersistence, mongoDatabase } from '../../src/persistence/runtime.js';
import { executeRecordCollection } from '../../src/persistence/storage/prismaAdapter.js';
import { postgresqlRecords } from '../../src/persistence/storage/postgresqlRecords.js';
import { postgresqlDatabase } from '../../src/persistence/postgresqlRuntime.js';
import { RoleModel } from '../../src/model/storage/RoleModel.js';

const role = (id: string, name: string) => Object.assign(new RoleModel(), { id, name });
const amountRank = (i: number) => (i % 3 === 0 ? -1 : i % 2);
const code = (expected: string) => (error: unknown) =>
  error instanceof GraphQLError && error.extensions.code === expected;
for (const [backend, url] of [
  ['MongoDB', process.env.PERSISTENCE_TEST_MONGO_URL],
  ['PostgreSQL', process.env.REDBOX_PRISMA_POSTGRESQL_TEST_URL],
] as const) {
  (url ? describe : describe.skip)(backend + ' Prisma record collection storage', function () {
    this.timeout(30000);
    const pg = backend === 'PostgreSQL';
    const app = {
      config: { datastores: pg ? { postgresql: { url, groups: ['record'] } } : { redboxStorage: { url } } },
      log: { warn() {} },
    };
    const brandId = randomUUID();
    const caller = {
      ...gridCaller,
      brand: Object.assign(new BrandingModel(), gridCaller.brand, {
        id: brandId,
        roles: [role('first', 'Editor'), role('second', 'Editor'), role('third', '7')],
      }),
      roles: [{ id: 'first' }, { id: 'third' }],
    };
    const contracts = gridContracts().map(contract => {
      const fields = { ...contract.root.properties };
      fields.scores = {
        kind: 'array',
        nullable: true,
        items: { kind: 'scalar', scalarType: 'integer', nullable: true },
      };
      fields['literal.list'] = { kind: 'array', nullable: true, items: fields.title };
      fields.flags = { kind: 'array', nullable: true, items: fields.active };
      fields.dates = { kind: 'array', nullable: true, items: fields.eventDate };
      return { ...contract, root: { ...contract.root, properties: fields } };
    });
    const oid = (id: string) => brandId + '-' + id;
    const request = (query: Partial<GridQuery> = {}, after?: GridStorageRequest['after']): GridStorageRequest => ({
      caller,
      contracts,
      query: { recordType: 'grid-fixture', ...query },
      deadline: Date.now() + 5000,
      after,
    });
    const page = (query: Partial<GridQuery> = {}, after?: GridStorageRequest['after']) =>
      executeRecordCollection(app, request(query, after));
    const ids = async (...filters: GridFilter[]) =>
      (await page({ filters })).candidates.map(row => row.oid.slice(brandId.length + 1));
    const meta = { brandId, type: 'grid-fixture', form: 'draft-form' };
    const record = (id: string, metadata: object, extra: object = {}) => ({
      redboxOid: oid(id),
      workflow: { stage: 'draft' },
      metaMetadata: meta,
      authorization: { view: ['viewer'] },
      metadata,
      ...extra,
    });
    const rows = [
      record(
        'a',
        {
          title: 'ÄBC%.',
          amount: 1.25,
          active: true,
          scores: [9, 1],
          flags: [false, true],
          dates: ['2025-04-01'],
          'literal.list': ['match'],
          details: { note: 'literal' },
          eventDate: '2026-01-02T02:00:00.125+02:00',
        },
        { metaMetadata: { ...meta, brandId: '\ufeff' + brandId + '\t' }, dateCreated: '2024-01-02' }
      ),
      record(
        'b',
        {
          title: 'äBC%.',
          amount: 2,
          active: false,
          scores: [2, '1', null, [], 2.5],
          flags: [null, false],
          eventDate: '2026-02-30',
          dates: [null, '2025-03-01T10:00:00+10:00'],
        },
        { authorization: { editRoles: ['Editor'] } }
      ),
      record(
        'c',
        {
          title: ['ÄBC%.'],
          amount: '2',
          scores: [null, {}, [3], 2.5],
          flags: 'true',
          literal: { list: ['match'] },
          details: [{ note: 'literal' }],
          eventDate: 123,
        },
        { authorization: { viewRoles: 7 } }
      ),
      record(
        'd',
        { scores: [1, 9], active: false, eventDate: '2026-01-02T00:00:00.125' },
        { authorization: null, authorization_edit: 'viewer' }
      ),
      record('e', { title: 'x'.repeat(4097) }, { authorization: { edit: 'viewer' } }),
      record('forbidden', { scores: [1] }, { authorization: { view: ['other'], viewRoles: ['Admin'] } }),
      record('foreign', { scores: [1] }, { metaMetadata: { ...meta, brandId: 'elsewhere' } }),
      record('array-type', { scores: [1] }, { metaMetadata: { ...meta, type: [meta.type] } }),
      record('array-stage', { scores: [1] }, { workflow: { stage: ['draft'] } }),
      record('other-type', { scores: [1] }, { metaMetadata: { ...meta, type: 'other' } }),
      record('old', { scores: [1] }, { metaMetadata: { ...meta, form: 'obsolete' } }),
      record('unknown-stage', { scores: [1] }, { workflow: { stage: 'obsolete' } }),
      ...Array.from({ length: 53 }, (_, i) =>
        record(
          'p' + String(i).padStart(2, '0'),
          { amount: i % 3 === 0 ? null : i % 2, active: i % 2 === 0 },
          { metaMetadata: { ...meta, form: 'published-form' }, workflow: { stage: 'published' } }
        )
      ),
    ];
    before(async () => {
      if (pg) assert.equal(new URL(url!).pathname, '/redbox_prisma_test');
      await initializePersistence(app);
      const sql = await postgresqlRecords(app);
      if (sql) {
        for (const row of rows) {
          await sql.identity.insertOne({ redboxOid: row.redboxOid });
          await sql.active.insertOne(row);
        }
      } else {
        const db = await mongoDatabase(app, 'redboxStorage');
        await db.collection('record').insertMany(rows);
      }
    });
    after(async () => {
      try {
        const sql = await postgresqlRecords(app);
        if (sql) {
          for (const { redboxOid } of rows) {
            await sql.active.deleteOne({ redboxOid });
            await sql.identity.deleteOne({ redboxOid });
          }
        } else {
          const db = await mongoDatabase(app, 'redboxStorage');
          await db.collection('record').deleteMany({ redboxOid: { $in: rows.map(row => row.redboxOid) } });
        }
      } finally {
        await cleanupPersistence(app);
      }
    });

    it('applies canonical roles, username, legacy ACL, brand, type, stage and metadata form before paging', async () => {
      const query = { workflowStages: ['draft'] };
      const readable = await page(query);
      assert.deepEqual(
        readable.candidates.map(row => row.oid),
        ['a', 'b', 'c', 'd', 'e', 'old'].map(oid)
      );
      const filtered = await page({ ...query, sort: [{ field: 'metadata:/scores', direction: 'ASC' }] });
      assert.deepEqual(
        filtered.candidates.map(row => row.keys),
        [
          [null, oid('c')],
          [null, oid('e')],
          [1, oid('a')],
          [1, oid('d')],
          [2, oid('b')],
        ]
      );
      const duplicate = await executeRecordCollection(app, {
        ...request(query),
        caller: { ...caller, roles: [{ id: 'second', name: 'Editor' }] },
      });
      assert.deepEqual(
        duplicate.candidates.map(row => row.oid),
        ['a', 'd', 'e', 'old'].map(oid)
      );
    });
    it('matches exact fields, typed values, case-sensitive contains and ASCII-only literal prefixes', async () => {
      assert.deepEqual(await ids({ field: 'metadata:/title', iprefix: 'ÄbC%.' }), ['a']);
      assert.deepEqual(await ids({ field: 'metadata:/title', contains: '%.' }), ['a', 'b']);
      assert.deepEqual(await ids({ field: 'metadata:/title', contains: 'bc' }), []);
      assert.deepEqual(await ids({ field: 'metadata:/title', contains: '\0' }), []);
      assert.deepEqual(await ids({ field: 'metadata:/literal.list', eq: { text: 'match' } }), ['a']);
      assert.deepEqual(await ids({ field: 'metadata:/details/note', eq: { text: 'literal' } }), ['a']);
      assert.deepEqual(await ids({ field: 'metadata:/amount', in: [{ number: 1.25 }, { number: 2 }] }), ['a', 'b']);
      assert.deepEqual(await ids({ field: 'metadata:/flags', eq: { boolean: false } }), ['a', 'b']);
    });
    it('supports independent list filters, single-element ranges and full-list extrema', async () => {
      const field = 'metadata:/scores';
      assert.deepEqual(await ids({ field, between: { from: { number: 2 }, to: { number: 3 } } }), ['b']);
      assert.deepEqual(await ids({ field, gt: { number: 8 } }, { field, lt: { number: 2 } }), ['a', 'd']);
      assert.deepEqual(await ids({ field, exists: true }), ['a', 'b', 'd']);
      const result = await page({
        filters: [{ field, eq: { number: 1 } }],
        sort: [
          { field, direction: 'DESC' },
          { field: 'metadata:/flags', direction: 'DESC' },
        ],
      });
      assert.deepEqual(
        result.candidates.map(row => row.keys),
        [
          [9, true, oid('a')],
          [9, null, oid('d')],
        ]
      );
    });
    it('normalizes UTC dates, offsets, invalid dates and fallback fields to typed milliseconds', async () => {
      const field = 'metadata:/eventDate';
      const dateTime = '2026-01-02T00:00:00.125Z';
      assert.deepEqual(await ids({ field, eq: { dateTime } }), ['a', 'd']);
      assert.deepEqual(await ids({ field: 'metadata:/dates', lt: { dateTime: '2025-03-02T00:00:00Z' } }), ['b']);
      assert.deepEqual(await ids({ field: 'record:createdOn', eq: { dateTime: '2024-01-02T00:00:00Z' } }), ['a']);
      const result = await page({ workflowStages: ['draft'], sort: [{ field, direction: 'DESC' }] });
      assert.deepEqual(
        result.candidates.map(row => row.keys[0]),
        [Date.parse(dateTime), Date.parse(dateTime), null, null, null]
      );
    });
    it('continues compound typed tuples including nulls across a bounded batch, with explicit OID direction', async () => {
      for (const direction of ['ASC', 'DESC'] as const) {
        const query: Partial<GridQuery> = {
          workflowStages: ['published'],
          first: 3,
          sort: [
            { field: 'metadata:/amount', direction },
            { field: 'metadata:/active', direction: 'ASC' },
            { field: 'record:oid', direction: 'DESC' },
          ],
        };
        const first = await page(query);
        assert.equal(first.candidates.length, 50);
        assert.equal(first.exhausted, false);
        const next = await page(query, { keys: first.candidates.at(-1)!.keys });
        assert.equal(next.exhausted, true);
        const all = [...first.candidates, ...next.candidates];
        const expected = Array.from({ length: 53 }, (_, i) => i).toSorted((a, b) => {
          return (amountRank(a) - amountRank(b)) * (direction === 'ASC' ? 1 : -1) || (b % 2) - (a % 2) || b - a;
        });
        assert.deepEqual(
          all.map(row => row.keys),
          expected.map(i => [i % 3 === 0 ? null : i % 2, i % 2 === 0, oid('p' + String(i).padStart(2, '0'))])
        );
        const fromNull = all.findIndex(row => row.keys[0] === null);
        assert.deepEqual(
          (await page(query, { keys: all[fromNull].keys })).candidates,
          all.slice(fromNull + 1, fromNull + 51)
        );
        await assert.rejects(page(query, { keys: [1, 'false', oid('a')] }), code('INVALID_CURSOR'));
      }
    });
    it('resumes the GraphQL cursor after a null list key and rechecks access on hydration', async () => {
      const query: GridQuery = {
        recordType: meta.type,
        workflowStages: ['draft'],
        first: 2,
        sort: [{ field: 'metadata:/scores', direction: 'ASC' }],
      };
      const environment = {
        cursorSecret: randomUUID(),
        execute: (input: GridStorageRequest) => executeRecordCollection(app, input),
      };
      const context = {
        caller,
        deadline: Date.now() + 5000,
        consumeUnits() {},
        async readRecord(id: string) {
          if (id === oid('a')) throw new GraphQLError('Revoked', { extensions: { code: 'FORBIDDEN' } });
          const row = gridRecord(id);
          return { ...row, metaMetadata: { ...row.metaMetadata, brandId } };
        },
      };
      const first = await readCollection(contracts, query, environment, context);
      assert.deepEqual(
        first.nodes.map(row => row.redboxOid),
        ['c', 'e'].map(oid)
      );
      assert.ok(first.endCursor);
      const second = await readCollection(contracts, { ...query, after: first.endCursor }, environment, context);
      assert.deepEqual(
        second.nodes.map(row => row.redboxOid),
        ['d', 'b'].map(oid)
      );
      assert.equal(second.hasNextPage, false);
    });
    it('bounds the returned keys and applies binary OID filters and continuation', async () => {
      await assert.rejects(
        page({ sort: [{ field: 'metadata:/title', direction: 'ASC' }], workflowStages: ['draft'] }),
        code('COLLECTION_LIMIT')
      );
      const result = await page(
        {
          filters: [{ field: 'record:oid', in: ['c', 'b', 'a', 'foreign'].map(id => ({ text: oid(id) })) }],
          sort: [{ field: 'record:oid', direction: 'DESC' }],
        },
        { keys: [oid('c')] }
      );
      assert.deepEqual(result, {
        candidates: ['b', 'a'].map(id => ({ oid: oid(id), keys: [oid(id)] })),
        exhausted: true,
      });
    });
    it('rejects expired requests and out-of-scope direct callers', async () => {
      await assert.rejects(executeRecordCollection(app, { ...request(), deadline: 0 }), code('QUERY_TIMEOUT'));
      await assert.rejects(
        executeRecordCollection(app, { ...request(), caller: { ...caller, portal: 'foreign' } }),
        code('INVALID_SCOPE')
      );
      await assert.rejects(page({ filters: [{ field: 'metadata:/secret', exists: true }] }), code('UNKNOWN_FIELD'));
    });
    if (pg)
      it('cancels a blocked statement and permits subsequent reads on the pooled connection', async () => {
        const pool = postgresqlDatabase(app, url);
        const blocker = await pool.connect();
        try {
          await blocker.query('BEGIN');
          await blocker.query("SET LOCAL idle_in_transaction_session_timeout = '5s'");
          await blocker.query('LOCK TABLE redbox.record IN ACCESS EXCLUSIVE MODE NOWAIT');
          await assert.rejects(
            executeRecordCollection(app, { ...request(), deadline: Date.now() + 150 }),
            code('QUERY_TIMEOUT')
          );
        } finally {
          await blocker.query('ROLLBACK');
          blocker.release();
        }
        assert.deepEqual(await ids({ field: 'record:oid', eq: { text: oid('a') } }), ['a']);
      });
  });
}
