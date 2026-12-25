import type { Services as BrandingTypes } from '@researchdatabox/redbox-core/dist/branding/Branding';
import type { PersistenceOwner } from '@researchdatabox/redbox-core/dist/persistence/owner';
import assert from 'node:assert/strict';
import { getReferenceRepositories } from '@researchdatabox/redbox-core/dist/persistence/runtime';

interface BoundServices {
  BrandingService: BrandingTypes.Branding;
}
const { current, service } = require('../../helpers/portalFixture.cjs') as {
  current(): { owner: PersistenceOwner };
  service<K extends keyof BoundServices>(name: K): BoundServices[K];
};

describe('reference persistence', () => {
  it('reads bootstrapped forms through Prisma', async () => {
    const forms = getReferenceRepositories(current().owner).forms;
    const brand = service('BrandingService').getDefault();
    const existing = (await forms.list(brand.id))[0];
    assert(existing);
    assert.equal((await forms.findByName(existing.name, brand.id))?.id, existing.id);
  });
});
