import { expect } from 'chai';
import * as sinon from 'sinon';
const migration = require('../../../../api/migrations/20261106T120000-party-record-form');
describe('Party record form migration', () => {
  it('upgrades only stock read-only starting forms and keeps custom forms intact', async () => {
    const draft = { id: 'draft', name: 'party-1.0-draft', branding: 'brand-a' };
    const findByName = sinon.stub().onFirstCall().resolves(null).onSecondCall().resolves(draft);
    const bootstrap = sinon.stub().resolves();
    const setStartingConfig = sinon.stub().resolves({});
    const stock = { id: 'stock', starting: true, config: { form: 'generated-view-only', workflow: { stage: 'draft' } } };
    const context = { forms: { bootstrap } };
    expect(migration.name).to.equal('20261106T120000-party-record-form');
    const runtime = require('@researchdatabox/redbox-core/dist/persistence/reference/runtime');
    const stub = sinon.stub(runtime, 'getReferenceRepositories').returns({
      forms: { findByName },
      recordTypes: { listPartyTypes: async () => [{ id: 'type-a', branding: 'brand-a' }] },
      workflows: { listForRecordType: async () => [stock, { ...stock, starting: false },
        { id: 'custom', starting: true, config: { form: 'custom-party' } }], setStartingConfig },
    });
    try { await migration.up({ context }); } finally { stub.restore(); }
    sinon.assert.calledOnceWithExactly(stub, context);
    expect(bootstrap.calledOnce).to.equal(true);
    expect(bootstrap.firstCall.args[0].config.form).to.equal('party-1.0-draft');
    expect(bootstrap.firstCall.args[1]).to.equal('brand-a');
    expect(bootstrap.firstCall.args[0].definitionOnly).to.equal(true);
    sinon.assert.calledTwice(findByName);
    sinon.assert.alwaysCalledWithExactly(findByName, draft.name, draft.branding);
    sinon.assert.calledOnceWithExactly(setStartingConfig, stock, draft);
  });
});
