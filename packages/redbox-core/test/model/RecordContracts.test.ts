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
    it('uses explicit context without reading host branding even when brand is absent', () => {
      const details = new RequestDetails(request, { portalId: 'portal' });
      assert.equal(details.brandId, undefined);
      assert.equal(details.portalId, 'portal');
      assert.equal(details.query, request.query);
      assert.equal(details.userAgent, 'test');
      assert.equal(new RequestDetails(request, { brandId: '', portalId: '' }).brandId, '');
    });

    it('requires explicit context even when the request exposes a parameter reader', () => {
      type Args = ConstructorParameters<typeof RequestDetails>;
      const acceptsPlainRequest: [Request] extends Args ? true : false = false;
      assert.equal(acceptsPlainRequest, false);
      const withParams = Object.assign({}, request, { param: () => { throw new Error('unexpected parameter lookup'); } });
      const acceptsWithParams: [typeof withParams] extends Args ? true : false = false;
      assert.equal(acceptsWithParams, false);
      const details = new RequestDetails(withParams, { brandId: 'test-brand', portalId: 'test-portal' });
      assert.equal(details.brandId, 'test-brand');
      assert.equal(details.portalId, 'test-portal');
    });

    it('keeps each resolved brand and portal isolated on a shared request', () => {
      const context = { brandId: 'first', portalId: 'first-portal' };
      const first = new RequestDetails(request, context);
      Object.assign(context, { brandId: 'second', portalId: 'second-portal' });
      const second = new RequestDetails(request, context);
      assert.deepEqual([first.brandId, first.portalId], ['first', 'first-portal']);
      assert.deepEqual([second.brandId, second.portalId], ['second', 'second-portal']);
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
