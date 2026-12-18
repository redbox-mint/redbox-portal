import assert from 'node:assert/strict';
import { firstValueFrom, of } from 'rxjs';
import * as sinon from 'sinon';
import { RBValidationError } from '../../src/model/RBValidationError';
import { Services } from '../../src/records/WorkflowTriggers';
import { createSinonStubLogger } from '../logger.test';
import { captureGlobals, cleanupServiceTestGlobals, createMockSails, setupServiceTestGlobals } from './testHelper';

function sample() {
  return {
    redboxOid: 'id',
    metaMetadata: { brandId: 'test brand', type: 'test type' },
    metadata: { value: { count: 1 }, date: '2026-11-26T13:00:00Z' },
  };
}

const patch = {
  readSavedRecord: true,
  patch:
    '<%= JSON.stringify({"metadata.copy": original && [original.redboxOid, original.metaMetadata.brandId, original.metaMetadata.type]}) %>',
};
const dateOptions = { fields: ['metadata.date'], errorCode: '@invalid-date' };

for (const mode of ['host', 'owned']) {
  describe(`Workflow fields (${mode})`, () => {
    let service: Pick<
      Services.Trigger,
      | 'preserveSavedFields'
      | 'patchRecordFields'
      | 'rejectOperation'
      | 'normalizeDateOnlyFields'
      | 'runHooksSync'
      | 'applyFieldLevelPermissions'
      | 'validateFieldUsingRegex'
      | 'validateFieldMapUsingRegex'
    >;
    let restore: () => void;
    let getMeta: sinon.SinonStub;
    let operations: Record<string, unknown>;
    const hostNames = {
      group: 'sails.services.triggerservice.runHooksSync',
      restore: 'sails.services.triggerservice.preserveSavedFields',
      patch: 'sails.services.triggerservice.patchRecordFields',
      date: 'sails.services.triggerservice.normalizeDateOnlyFields',
      finish: 'sails.services.triggerservice.rejectOperation',
    };
    const name = (key: keyof typeof hostNames) => (mode === 'host' ? hostNames[key] : key);

    beforeEach(() => {
      operations = {};
      getMeta = sinon.stub();
      const records = { getMeta, updateMetaInternal: sinon.stub() };
      const translation = {
        prefix: 'translated ',
        t(key: string) {
          return this.prefix + key;
        },
        tInter(key: string) {
          return this.t(key);
        },
      };
      const calendarTimeZone = 'Australia/Sydney';
      if (mode === 'host') {
        restore = captureGlobals('RecordsService', 'TranslationService');
        const host = createMockSails({ services: operations });
        host.config.record = { calendarTimeZone };
        setupServiceTestGlobals(host);
        const adapter: typeof import('../../src/services/TriggerService') = require('../../src/services/TriggerService');
        Object.defineProperties(globalThis, {
          RecordsService: { configurable: true, value: records },
          TranslationService: { configurable: true, value: translation },
        });
        service = new adapter.Services.Trigger();
      } else {
        service = new Services.Trigger({
          log: createSinonStubLogger(sinon),
          records,
          translation,
          calendarTimeZone,
          brand: sinon.stub(),
          resolveHook: key => operations[key],
        });
      }
    });

    afterEach(() => {
      if (mode === 'host') {
        restore();
        cleanupServiceTestGlobals();
      }
    });

    for (const method of ['preserveSavedFields', 'applyFieldLevelPermissions'] as const) {
      it(`${method} uses configured array and quoted paths on both records`, async () => {
        const path = 'metadata.rows[0]["custom.name/~"]';
        const make = (value: string) => ({
          ...sample(),
          metadata: { rows: [{ 'custom.name/~': value }] },
          [path]: 'decoy ' + value,
        });
        const record = make('submitted');
        getMeta.resolves(make('saved'));
        await service[method]('id', record, { fields: [path], fieldDBNames: [path] }, {});
        assert.equal(record.metadata.rows[0]['custom.name/~'], 'saved');
        assert.equal(record[path], 'decoy submitted');
      });
    }

    it('removes an absent saved field despite matching literal keys', async () => {
      const record = { ...sample(), 'metadata.value': 'decoy' };
      getMeta.resolves({ ...sample(), metadata: {}, 'metadata.value': 'other' });
      await service.preserveSavedFields('id', record, { fields: ['metadata.value'] });
      assert(!Object.hasOwn(record.metadata, 'value'));
      assert.equal(record['metadata.value'], 'decoy');
    });

    it('patches, normalizes and unsets nested fields without changing literal keys', async () => {
      const record = { ...sample(), 'metadata.value': 'decoy', 'metadata.date': 'invalid' };
      await service.patchRecordFields('id', record, { patch: '{"metadata.value":{"count":5}}' });
      assert.equal(record.metadata.value.count, 5);
      service.normalizeDateOnlyFields('id', record, dateOptions);
      assert.equal(record.metadata.date, '2026-11-27');
      await service.patchRecordFields('id', record, { unset: ['metadata.value'] });
      assert(!Object.hasOwn(record.metadata, 'value'));
      assert.equal(record['metadata.value'], 'decoy');
      assert.equal(record['metadata.date'], 'invalid');
    });

    it('writes cleaned string arrays back to the validated path', async () => {
      const record = { metadata: { codes: [' ok ', ' '] }, 'metadata.codes': [' ok '] };
      await service.validateFieldUsingRegex('id', record, {
        fieldDBName: 'metadata.codes',
        arrayOfStrings: true,
        regexPattern: '^ok$',
        stripBlankEntries: true,
        trimLeadingAndTrailingSpacesBeforeValidation: true,
      });
      assert.deepEqual(record.metadata.codes, ['ok']);
      assert.deepEqual(record['metadata.codes'], [' ok ']);
    });

    for (const method of ['validateFieldUsingRegex', 'validateFieldMapUsingRegex'] as const) {
      it(`${method} checks and trims nested row fields despite valid decoys`, async () => {
        const row = { details: { code: 'wrong' }, 'details.code': ' ok ' };
        const record = { metadata: { rows: [row] }, 'metadata.rows': [{ details: { code: 'ok' } }] };
        const field = { name: 'rows', arrayObjFieldDBName: 'details.code', regexPattern: '^ok$', allowNulls: false };
        const options = {
          ...field,
          fieldDBName: 'metadata.rows',
          trimLeadingAndTrailingSpacesBeforeValidation: true,
          forceRun: true,
          fieldObjectList: [field],
          errorLanguageCode: '@invalid',
        };
        await assert.rejects(service[method]('id', record, options), RBValidationError);
        row.details.code = ' ok ';
        await service[method]('id', record, options);
        assert.equal(row.details.code, 'ok');
        assert.equal(row['details.code'], ' ok ');
      });
    }

    for (const method of ['preserveSavedFields', 'patchRecordFields'] as const) {
      it(`${method} captures shared metadata once and checks each outer identity independently`, async () => {
        const saved = sample();
        const brand = sinon.stub().returns('test brand');
        const type = sinon.stub().returns('test type');
        Object.defineProperties(saved.metaMetadata, { brandId: { get: brand }, type: { get: type } });
        getMeta.resolves(saved);
        const record = { ...sample(), metaMetadata: saved.metaMetadata };
        record.metadata.value.count = 5;
        const options = { ...patch, fields: ['metadata.value'] };
        await service[method]('id', record, options);
        assert.equal(brand.callCount, 1);
        assert.equal(type.callCount, 1);
        if (method === 'patchRecordFields') {
          assert.deepEqual(Reflect.get(record.metadata, 'copy'), ['id', 'test brand', 'test type']);
        } else assert.equal(record.metadata.value.count, 1);
        for (const conflict of [
          { redboxOid: 'other' },
          { 'metaMetadata.brandId': 'other' },
          { 'metaMetadata.type': 'other' },
        ]) {
          await assert.rejects(service[method]('id', { ...record, ...conflict }, options), RBValidationError);
        }
        assert.equal(brand.callCount, 4);
        assert.equal(type.callCount, 4);
      });
    }

    it('restores isolated data, clears absent paths and accepts an omitted candidate OID', async () => {
      const saved = sample();
      getMeta.resolves({ ...saved, empty: null, active: false, count: 0 });
      const record = { metaMetadata: saved.metaMetadata, metadata: { value: { count: 9 } }, missing: true };
      const fields = [' metadata.value ', 'missing', 'empty', 'active', 'count'];
      assert.equal(await service.preserveSavedFields('id', record, { fields }), record);
      assert.deepEqual(record, {
        metaMetadata: saved.metaMetadata,
        metadata: { value: { count: 1 } },
        empty: null,
        active: false,
        count: 0,
      });
      record.metadata.value.count++;
      assert.equal(saved.metadata.value.count, 1);
    });

    for (const method of ['preserveSavedFields', 'patchRecordFields'] as const) {
      for (const side of ['saved', 'candidate']) {
        it(`${method} rejects conflicting ${side} identity before accessing private data`, async () => {
          const saved = sample(),
            record = sample();
          const target = side === 'saved' ? saved : record;
          Object.assign(target, { 'metaMetadata.type': 'test type' });
          target.metaMetadata.type = 'private-type';
          Object.defineProperty(saved, 'metadata', { get: () => assert.fail('private data read') });
          getMeta.resolves(saved);
          const before = structuredClone(record);
          const options = { ...patch, fields: ['metadata'] };
          await assert.rejects(service[method]('id', record, options), error => {
            assert(error instanceof RBValidationError);
            assert.equal(error.problemKind, 'processing');
            assert.deepEqual(error.displayErrors, [
              {
                code: 'record-unavailable',
                title: '@record-unavailable',
                detail: 'translated @record-unavailable',
              },
            ]);
            assert(!error.message.includes('private-type'));
            return true;
          });
          assert.deepEqual(record, before);
        });

        it(`${method} reads each ${side} identity once and retains the checked values`, async () => {
          const saved = sample(),
            record = sample();
          const target = side === 'saved' ? saved : record;
          const reads: string[] = [];
          function once(obj: object, key: string) {
            const value = Reflect.get(obj, key);
            Object.defineProperty(obj, key, {
              get() {
                assert(!reads.includes(key), key);
                reads.push(key);
                return value;
              },
            });
          }
          Object.assign(target, { 'metaMetadata.type': 'test type' });
          once(target.metaMetadata, 'type');
          once(target.metaMetadata, 'brandId');
          for (const key of ['redboxOid', 'metaMetadata', 'metaMetadata.type']) once(target, key);
          getMeta.resolves(saved);
          const options = { ...patch, fields: ['metadata.value'] };
          record.metadata.value.count = 9;
          assert.equal(await service[method]('id', record, options), record);
          assert.equal(reads.length, 5);
          if (method === 'patchRecordFields') {
            assert.deepEqual(Reflect.get(record.metadata, 'copy'), ['id', 'test brand', 'test type']);
          } else assert.equal(record.metadata.value.count, 1);
        });
      }
    }

    it('does not trim matching padded identifiers into a valid identity', async () => {
      const record = sample();
      record.metaMetadata.brandId = ' test brand ';
      getMeta.resolves(structuredClone(record));
      await assert.rejects(service.patchRecordFields('id', record, patch), RBValidationError);
    });

    it('keeps preallocated create context through nested dispatch and direct calendar results', async () => {
      const record = sample(),
        context = Object.freeze({ operation: 'create' }),
        response = {};
      operations.group = service.runHooksSync.bind(service);
      operations.restore = service.preserveSavedFields.bind(service);
      operations.patch = service.patchRecordFields.bind(service);
      operations.date = service.normalizeDateOnlyFields.bind(service);
      const finish = (...args: unknown[]) => {
        assert.equal(args.length, 6);
        assert.equal(args[4], response);
        assert.equal(args[5], context);
        assert.equal(record.metadata.date, '2026-11-27');
        return of('first', 'last');
      };
      const hostFinish = mode === 'host' ? sinon.spy(finish) : undefined;
      if (hostFinish) Object.defineProperty(service, 'rejectOperation', { value: hostFinish });
      else operations.finish = finish;
      const hooks = [
        { function: name('restore'), options: { fields: ['metadata'] } },
        { function: name('patch'), options: { ...patch, unset: ['metadata.value'] } },
        { function: name('date'), options: dateOptions },
        { function: name('finish') },
      ];
      const group = { hooks: [{ function: name('group'), options: { hooks } }] };
      const result = service.runHooksSync('id', record, group, {}, response, context);
      assert.equal(record.metadata.value.count, 1);
      assert.equal(await firstValueFrom(result), 'last');
      if (hostFinish) {
        sinon.assert.calledOnce(hostFinish);
        sinon.assert.calledOn(hostFinish, service);
      }
      assert.deepEqual(record.metadata, { date: '2026-11-27' });
      assert.equal(getMeta.callCount, 0);
    });

    it('patches without saved data and skips false conditions before unset', async () => {
      const record = sample();
      const options = { patch: '{"metadata.date":null}', unset: ['metadata.value'] };
      await service.patchRecordFields('id', record, { ...options, triggerCondition: ' false ' });
      assert.deepEqual(record, sample());
      await service.patchRecordFields('id', record, options);
      assert.deepEqual(record.metadata, { date: null });
      assert.equal(getMeta.callCount, 0);
    });

    it('rejects malformed conditions without disclosing template data or reading storage', async () => {
      const options = { ...patch, triggerCondition: '<%= privateValue.secret %>' };
      for (const method of ['patchRecordFields', 'rejectOperation'] as const) {
        await assert.rejects(service[method]('id', sample(), options), error => {
          assert(error instanceof RBValidationError);
          assert.equal(error.problemKind, 'processing');
          assert.equal(error.displayErrors[0].code, 'invalid-hook-configuration');
          assert(!JSON.stringify(error).includes('privateValue'));
          return true;
        });
      }
      assert.equal(getMeta.callCount, 0);
    });

    it('translates a rejection and retains its authorization kind and pointer', async () => {
      const options = {
        triggerCondition: 'true',
        problemKind: 'authorization',
        errorLanguageCode: 'locked',
        errorCode: 'denied',
        errorPointer: '/metadata/value',
      };
      await assert.rejects(service.rejectOperation('id', sample(), options), error => {
        assert(error instanceof RBValidationError);
        assert.equal(error.problemKind, 'authorization');
        assert.deepEqual(error.displayErrors, [
          {
            title: '@record-save-record-validation-failed',
            code: 'denied',
            detail: 'translated locked',
            source: { pointer: '/metadata/value' },
          },
        ]);
        return true;
      });
    });

    it('normalizes synchronously and reports escaped pointers without invalid field contents', () => {
      const record = sample();
      assert.equal(service.normalizeDateOnlyFields('id', record, dateOptions), record);
      assert.equal(record.metadata.date, '2026-11-27');
      const invalid = { 'a/b~': 'private-date' };
      assert.throws(
        () => service.normalizeDateOnlyFields('id', invalid, { ...dateOptions, fields: ['a/b~'] }),
        error => {
          assert(error instanceof RBValidationError);
          assert.deepEqual(error.displayErrors, [
            {
              detail: '@invalid-date',
              code: 'invalid-date',
              source: { pointer: '/a~1b~0' },
            },
          ]);
          return true;
        }
      );
    });
  });
}
