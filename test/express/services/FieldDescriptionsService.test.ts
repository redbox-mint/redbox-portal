const { current: activePortal, service: selectedDomain } = require('../../helpers/portalFixture.cjs');
const compiled = (name: string) => require(require('node:path').join(
  require('node:path').dirname(require.resolve('@researchdatabox/redbox-core/package.json')), 'dist', name + '.js'
));
const { UserModel } = compiled('model/storage/UserModel');

import assert from 'node:assert/strict';

// Run through the standard lifted Mocha harness: real workflow ACLs and effective form construction.
describe('FieldDescriptionsService with the lifted portal', function () {
  it('describes an authorized stage and rejects cross-brand callers before any form fallback', async function () {
    const brand = selectedDomain('BrandingService').getDefault();
    const user = new UserModel();
    user.id = 'field-description-admin';
    user.username = 'admin';
    user.name = 'Field description admin';
    user.email = 'fields@example.test';
    user.roles = [selectedDomain('RolesService').getRole(brand, 'Admin')];
    const caller = { brand, user };
    const service = activePortal().fieldDescriptions();
    const targets = await service.schemaTargets(brand, caller);
    const type = targets.recordTypes.find(target => target.id === 'rdmp');
    assert.ok(type);
    const stage = type.stages.find(step => step.starting) ?? type.stages[0];
    assert.ok(stage);
    const result = await service.describeFields(brand, 'rdmp', caller, type.id, stage.id);
    assert.ok(result.fields.length);
    // The development hook used by the lifted harness names this field text_1_event.
    assert.ok(result.fields.some(field => field.path === 'text_1_event'));
    assert.ok(['record-schema', 'form-config'].includes(result.precision));
    assert.equal(Object.hasOwn(result, 'document'), false);
    await assert.rejects(
      service.describeFields(brand, 'rdmp', { ...caller, brand: { ...brand, id: 'foreign' } }, type.id, stage.id),
      { code: 'FORBIDDEN' }
    );
  });
});
