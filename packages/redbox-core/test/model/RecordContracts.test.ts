import assert from 'node:assert/strict';
import type { Request } from 'express';
import * as sinon from 'sinon';
import { RequestDetails } from '../../src/model/RequestDetails';
import { RBValidationError } from '../../src/model/RBValidationError';
import { RecordAuditModel } from '../../src/model/storage/RecordAuditModel';
import { emitRecordConcurrencyEvent } from '../../src/RecordConcurrencyObservability';

describe('Standalone record contracts', () => {
  const fixture: Partial<Request> = {
    headers: { 'user-agent': 'test' },
    query: { filters: { type: 'dataset' }, tags: ['one', 'two'] },
  };
  const request = fixture as Request;

  describe('request branding', () => {
    let original: PropertyDescriptor | undefined;

    beforeEach(() => {
      original = Object.getOwnPropertyDescriptor(globalThis, 'BrandingService');
    });

    afterEach(() => {
      if (original) Object.defineProperty(globalThis, 'BrandingService', original);
      else Reflect.deleteProperty(globalThis, 'BrandingService');
    });

    it('uses explicit context without reading host branding even when brand is absent', () => {
      Object.defineProperty(globalThis, 'BrandingService', {
        configurable: true,
        get() { throw new Error('unexpected host lookup'); },
      });
      const details = new RequestDetails(request, { portalId: 'portal' });
      assert.equal(details.brandId, undefined);
      assert.equal(details.portalId, 'portal');
      assert.equal(details.query, request.query);
      assert.equal(details.userAgent, 'test');
      assert.equal(new RequestDetails(request, { brandId: '', portalId: '' }).brandId, '');
    });

    it('requires context for plain Express requests and accepts a structural host request', () => {
      type Args = ConstructorParameters<typeof RequestDetails>;
      const acceptsPlainRequest: [Request] extends Args ? true : false = false;
      assert.equal(acceptsPlainRequest, false);

      const hostRequest = Object.assign({}, request, { param: (name: string) => 'test-' + name });
      Object.defineProperty(globalThis, 'BrandingService', {
        configurable: true,
        value: {
          getBrandFromReq: (req: typeof hostRequest) => ({ id: req.param('brand') }),
          getPortalFromReq: (req: typeof hostRequest) => req.param('portal'),
        },
      });
      const details = new RequestDetails(hostRequest);
      assert.equal(details.brandId, 'test-brand');
      assert.equal(details.portalId, 'test-portal');
    });

    it('looks up the current host for each Sails request', () => {
      const req = request as Sails.Req;
      for (const id of ['first', 'second']) {
        const host = {
          id,
          getBrandFromReq(input: Sails.Req) {
            assert.equal(input, req);
            return { id: this.id };
          },
          getPortalFromReq(input: Sails.Req) {
            assert.equal(input, req);
            return this.id + '-portal';
          },
        };
        Object.defineProperty(globalThis, 'BrandingService', { configurable: true, value: host });
        const details = new RequestDetails(req);
        assert.equal(details.brandId, id);
        assert.equal(details.portalId, id + '-portal');
      }
    });
  });

  it('calls the translator with its receiver and combines distinct messages', () => {
    const translator = { prefix: 'translated ', t(key: string) { return this.prefix + key; } };
    const message = RBValidationError.displayMessage({
      t: translator,
      displayErrors: [{ title: ' Title ', detail: 'Detail' }, { title: 'Name', detail: 'Name' }],
    });
    assert.equal(message, 'translated Title: translated Detail. translated Name.');
  });

  it('takes a shallow actor snapshot without changing frozen or empty credentials', () => {
    const profile = { name: 'test' };
    for (const value of ['', 'secret']) {
      const actor = Object.freeze({ id: 'actor', profile, password: value, token: value });
      const audit = new RecordAuditModel('oid', {}, actor);
      assert.deepEqual(audit.user, { id: 'actor', profile });
      assert.equal(audit.user?.profile, profile);
      assert.equal(actor.password, value);
      assert.equal(actor.token, value);
    }
    const actor = { id: 'original' };
    const audit = new RecordAuditModel('oid', {}, actor);
    actor.id = 'changed';
    assert.equal(audit.user?.id, 'original');
    assert.equal(new RecordAuditModel('oid', {}, null).user, null);
  });

  it('uses console by default and routes warnings only to the supplied logger', () => {
    const event = {
      kind: 'save-outcome', routeFamily: 'internal', writeKind: 'update', phase: 'persistence',
      outcome: 'saved', precondition: 'matching', privateData: 'private',
    } as const;
    const logger = { info: sinon.stub(), warn: sinon.stub() };
    const info = sinon.stub(console, 'info');
    try {
      const safe = emitRecordConcurrencyEvent(event);
      emitRecordConcurrencyEvent({ ...event, outcome: 'not-saved' }, logger);
      sinon.assert.calledOnceWithExactly(info, 'record_concurrency_event', { event: 'record_concurrency_event', ...safe });
      assert.ok(!('privateData' in safe));
      sinon.assert.calledOnce(logger.warn);
      sinon.assert.notCalled(logger.info);
    } finally {
      info.restore();
    }
  });
});
