import { UserModel } from '../../src/model/storage/UserModel';

let expect: Chai.ExpectStatic;

describe('User model', function () {
  before(async function () {
    const chai = await import('chai');
    expect = chai.expect;
  });

  it('does not invent a last-login value for a new user', () => {
    expect(new UserModel().lastLogin).to.equal(undefined);
  });
});
