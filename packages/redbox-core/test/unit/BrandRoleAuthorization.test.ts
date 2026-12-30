import { expect } from 'chai';
import { brandRoleNames } from '../../src/BrandRoleAuthorization.js';

describe('brandRoleNames', function () {
  const brand = { id: 'brand-1' };

  it('keeps only role names held in the given brand', function () {
    const user = {
      roles: [
        { name: 'Researcher', branding: 'brand-1' },
        { name: 'Admin', branding: { id: 'brand-1' } },
        { name: 'Librarians', branding: 'brand-2' },
        { name: 'Guest' },
        null,
      ],
    };
    expect(brandRoleNames(brand, user)).to.deep.equal(['Researcher', 'Admin']);
  });

  it('returns no roles without a brand id or a role list', function () {
    expect(brandRoleNames(undefined, { roles: [{ name: 'Admin', branding: 'brand-1' }] })).to.deep.equal([]);
    expect(brandRoleNames(brand, undefined)).to.deep.equal([]);
  });
});
