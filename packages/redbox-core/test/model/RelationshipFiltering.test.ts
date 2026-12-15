import assert from 'node:assert/strict';
import { of, throwError } from 'rxjs';
import { Controllers as Browser } from '../../src/controllers/RecordController';
import { Controllers as Api } from '../../src/controllers/webservice/RecordController';
import type { BrandingModel } from '../../src/model/storage/BrandingModel';
import type { RecordRelationshipGraph } from '../../src/RecordsService';
import { filterRelationshipGraph, relationshipOptions } from '../../src/records/relationships';

const brand = { id: 'active' } as BrandingModel;
const user = { username: 'reader' };
const node = (redboxOid: string, brandId = brand.id) => ({ redboxOid, metaMetadata: { brandId }, title: redboxOid });
const edge = (sourceOid: string, targetOid: string, relationId = 'link') =>
  ({ sourceOid, targetOid, relationId, targetRecordType: 'plan', label: 'Related' });

function graph(records: unknown[], edges: RecordRelationshipGraph['edges']): RecordRelationshipGraph {
  return { rootOid: 'root', relatedObjects: { plan: records, empty: [] }, edges, omittedByAccess: { link: 2 } };
}

for (const mode of ['brand-scoped', 'legacy-api'] as const) {
  const legacy = mode === 'legacy-api';
  for (const path of ['helper', 'controller']) {
    describe('Relationship filtering via ' + path + ' in ' + mode, () => {
      function filter(input: RecordRelationshipGraph, check: (oid: string) => boolean, active = brand) {
        function visible(b: BrandingModel, actor: unknown, record: Record<string, unknown>) {
          assert.equal(b, active);
          assert.equal(actor, user);
          return check(String(record.redboxOid));
        }
        if (path === 'helper') {
          return filterRelationshipGraph(active, user, input, async (...args) => visible(...args), mode);
        }
        const controller = Object.create((legacy ? Api : Browser).Record.prototype);
        controller.hasViewAccess = function (...args: Parameters<typeof visible>) {
          assert.equal(this, controller);
          if (legacy) return visible(...args);
          try {
            return of(visible(...args), false);
          } catch (error) {
            return throwError(() => error);
          }
        };
        return controller.filterRelationshipGraphByAccess(active, user, input) as Promise<RecordRelationshipGraph>;
      }

      it('keeps ordered visible edges and counts denied inbound and outbound links', async () => {
        const rows = [node('root'), node('ok'), node('denied'), node('foreign', 'other')];
        const edges = [edge('ok', 'root'), edge('denied', 'ok'), edge('root', 'ok'), edge('ok', 'foreign')];
        const calls: string[] = [];
        const out = await filter(graph(rows, edges), oid => {
          calls.push(oid);
          return oid !== 'denied';
        });
        assert.deepEqual(calls, legacy ? ['ok', 'denied'] : ['root', 'ok', 'denied']);
        assert.deepEqual(out.relatedObjects, { plan: rows.slice(0, 2) });
        assert.deepEqual(out.edges, [edges[0], edges[2]]);
        assert.equal(out.edges[0], edges[0]);
        assert.equal(out.relatedObjects.plan[1], rows[1]);
        assert.deepEqual(out.omittedByAccess, { link: 4 });
      });

      it('rejects foreign roots before access checks and suppresses both directions', async () => {
        const input = graph([node('root', 'other'), node('ok')], [edge('ok', 'root'), edge('root', 'ok')]);
        const out = await filter(input, oid => {
          assert.equal(oid, 'ok');
          return true;
        });
        assert.deepEqual(out.relatedObjects, { plan: [node('ok')] });
        assert.deepEqual(out.edges, []);
      });

      it('accepts dotted and consistent brand tags on canonical identifiers', async () => {
        const rows = [
          { redboxOid: 'root', 'metaMetadata.brandId': brand.id },
          { ...node('ok'), 'metaMetadata.brandId': brand.id },
        ];
        const input = graph(rows, [edge('root', 'ok')]);
        const calls: string[] = [];
        const out = await filter(input, oid => {
          calls.push(oid);
          return true;
        });
        assert.deepEqual(calls, legacy ? ['ok'] : ['root', 'ok']);
        assert.deepEqual(out.relatedObjects, { plan: rows });
        assert.deepEqual(out.edges, input.edges);
      });

      it('rejects either conflicting brand tag before root exemption or view checks', async () => {
        for (const tags of [
          { 'metaMetadata.brandId': 'other' },
          { 'metaMetadata.brandId': 'other', metaMetadata: { brandId: brand.id } },
          { 'metaMetadata.brandId': brand.id, metaMetadata: { brandId: 'other' } },
        ]) {
          const rows = ['root', 'other'].map(redboxOid => ({ redboxOid, ...tags }));
          const out = await filter(graph(rows, [edge('root', 'other')]), () => assert.fail());
          assert.deepEqual(out.relatedObjects, {});
          assert.deepEqual(out.edges, []);
        }
      });

      it('never converts malformed identifiers into authorized roots or endpoints', async () => {
        const rows = [' root ', ['root'], 'ok ', ['ok'], 7, '', '  '].map(redboxOid => ({ ...node('ignored'), redboxOid }));
        const input = graph([...rows, node('visible')], [edge('root', 'visible'), edge('visible', 'ok'), edge('7', 'visible')]);
        const out = await filter(input, oid => {
          assert.equal(oid, 'visible');
          return true;
        });
        assert.deepEqual(out.relatedObjects, { plan: [node('visible')] });
        assert.deepEqual(out.edges, []);
        assert.deepEqual(out.omittedByAccess, { link: 5 });
      });

      it('requires a nonblank active brand even for the root', async () => {
        for (const active of [{}, { id: '  ' }]) {
          const out = await filter(graph([node('root', '  ')], [edge('root', 'root')]), () => assert.fail(), active as BrandingModel);
          assert.deepEqual(out.relatedObjects, {});
          assert.deepEqual(out.edges, []);
        }
      });

      it('limits root, summary and missing source exceptions to the legacy API', async () => {
        const rows = [node('root'), { redboxOid: 'summary' }];
        const link = { targetOid: 'summary', relationId: 'link' } as RecordRelationshipGraph['edges'][number];
        const out = await filter(graph(rows, [link, edge('missing', 'summary')]), oid => oid === 'summary');
        assert.deepEqual(out.relatedObjects, legacy ? { plan: rows } : {});
        assert.deepEqual(out.edges, legacy ? [link] : []);
      });

      it('preserves own type and relation keys without consulting Object.prototype', async () => {
        const input = graph([], [edge('a', 'b', '__proto__'), edge('b', 'a', 'constructor')]);
        input.relatedObjects = { ['__proto__']: [node('a')] };
        const out = await filter(input, () => true);
        assert.deepEqual(out.relatedObjects, input.relatedObjects);
        assert.deepEqual(out.omittedByAccess, { link: 2, ['__proto__']: 1, constructor: 1 });
      });

      it('stops at the first failed access check and propagates the error', async () => {
        const error = new Error('access unavailable');
        const calls: string[] = [];
        await assert.rejects(filter(graph([node('a'), node('b')], []), oid => {
          calls.push(oid);
          throw error;
        }), cause => cause === error);
        assert.deepEqual(calls, ['a']);
      });
    });
  }

  describe('Relationship parameters in ' + mode, () => {
    it('uses nullish parameter precedence in ' + mode, () => {
      const controller = Object.create((legacy ? Api : Browser).Record.prototype);
      const params: Record<string, unknown> = { relationshipDepth: 0, fields: null, recordTypes: false, relationshipIds: '' };
      const query = { relationshipDepth: 5, fields: ' Summary ', recordTypes: 'plan', relationshipIds: 'link' };
      assert.deepEqual(controller.parseRelationshipExpandOptions({ param: (key: string) => params[key], query }, 3), {
        depth: 0, fields: 'summary', includeRecordTypes: ['false'], includeRelationIds: undefined,
      });
    });
  });
}

describe('Relationship options', () => {
  it('parses finite depth and normalized CSV values without dropping zero', () => {
    assert.deepEqual(relationshipOptions({ relationshipDepth: -1, relationshipIds: 0, recordTypes: ' a,, b, a ' }, 4), {
      depth: 4, fields: 'full', includeRelationIds: ['0'], includeRecordTypes: ['a', 'b', 'a'],
    });
  });
});
