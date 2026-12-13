import { fixtureCreate, fixtureRemove, fixtureRow, fixtureRows } from '../../helpers/persistenceFixtures';
import supertest from 'supertest';
import { csrfToken, loginSession } from '../helpers/admin-session';
import { firstValueFrom } from 'rxjs';

/** Real routes, session authorization and CSRF. All AppConfig rows/cache are restored. */
describe('AppConfig reset API', function () {
  this.timeout(60_000);
  const path = '/default/rdmp/admin/appconfig/menu/reset';
  const otherBrand = '000000000000000000000008';
  let admin: supertest.Agent;
  let ordinary: supertest.Agent;
  let csrf: string;
  let userId: string;
  let brand: any;
  let rows: any[];
  let otherRowId: string;
  const app = () => (sails as any).hooks.http.app;
  const token = csrfToken;
  const login = loginSession;
  before(async () => {
    brand = BrandingService.getBrand('default');
    rows = await fixtureRows('AppConfig', { branding: brand.id, configKey: 'menu' });
    const suffix = `resetfixture${Date.now()}`;
    const user = await firstValueFrom(
      UsersService.addLocalUser(suffix, 'Reset fixture', `${suffix}@example.test`, 'Testing123!')
    );
    userId = String(user.id);
    await firstValueFrom(
      UsersService.updateUserRoles(userId, RolesService.getRoleIds(BrandingService.getDefault().roles, ['Researcher']))
    );
    const otherRow = await fixtureCreate('AppConfig', {
      branding: otherBrand,
      configKey: 'menu',
      configData: { showSearch: false, items: [] },
    });
    otherRowId = String(otherRow.id);
    admin = await login('admin', 'rbadmin');
    ordinary = await login(suffix, 'Testing123!');
    csrf = await token(admin);
  });
  after(async () => {
    if (rows) {
      await fixtureRemove('AppConfig', { branding: brand.id, configKey: 'menu' });
      for (const row of rows) await fixtureCreate('AppConfig', row);
      await AppConfigService.bootstrap();
    }
    if (otherRowId) await fixtureRemove('AppConfig', { id: otherRowId });
    if (userId) await fixtureRemove('User', { id: userId });
  });
  it('rejects anonymous and ordinary users', async () => {
    const anonymous = supertest.agent(app());
    const anonymousToken = await token(anonymous);
    await anonymous
      .post(path)
      .set('X-CSRF-Token', anonymousToken)
      .send({})
      .expect(403);
    const ordinaryToken = await token(ordinary);
    await ordinary
      .post(path)
      .set('X-CSRF-Token', ordinaryToken)
      .send({})
      .expect(403);
  });
  it('requires session CSRF even for Admin', async function () {
    await admin.post(path).send({}).expect(403);
    await admin.post(path).set('X-CSRF-Token', 'invalid').send({}).expect(403);
  });
  it('removes the route brand override, refreshes the live config and reports no override on repeat', async () => {
    await AppConfigService.createOrUpdateConfig(brand, 'menu', { showSearch: false, items: [] });
    const otherBefore = await fixtureRow('AppConfig', { id: otherRowId });
    const result = await admin.post(path).set('X-CSRF-Token', csrf).send({}).expect(200);
    expect(result.body).to.deep.equal({ reset: true });
    expect(await fixtureRows('AppConfig', { branding: brand.id, configKey: 'menu' })).to.have.length(0);
    expect(await fixtureRow('AppConfig', { id: otherRowId })).to.deep.equal(otherBefore);
    const expected = await AppConfigService.loadAppConfigurationModel(String(brand.id));
    expect(sails.config.brandingAware('default').menu).to.deep.equal(expected.menu);
    const form = await admin.get('/default/rdmp/appconfig/form/menu').expect(200);
    expect(form.body.hasOverride).to.equal(false);
    expect(form.body.model).to.deep.equal(expected.menu);
    const repeat = await admin.post(path).set('X-CSRF-Token', csrf).send({}).expect(200);
    expect(repeat.body).to.deep.equal({ reset: false });
  });
  it('rejects unknown keys and tenant injection without changing rows', async () => {
    await admin.post(path.replace('/menu/', '/unregistered/')).set('X-CSRF-Token', csrf).send({}).expect(400);
    await admin.post(path).set('X-CSRF-Token', csrf).send({ branding: otherBrand }).expect(400);
    expect(await fixtureRow('AppConfig', { id: otherRowId })).to.exist;
  });
});
