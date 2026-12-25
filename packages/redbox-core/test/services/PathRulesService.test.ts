import { auth } from '../../src/config/auth.config';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { PathRules } from '../../src/authorization/PathRules';
import { bootstrapPathRules } from '../../src/identity/bootstrap';

describe('PathRulesService', function () {
  let service: PathRules;
  let read: sinon.SinonStub;
  const rules = [
    { role: 'admin', path: '/admin/*', can_read: true, can_update: true },
    { role: 'guest', path: '/public/*', can_read: true, can_update: false },
  ];
  beforeEach(function () {
    read = sinon.stub().resolves([]);
    service = new PathRules(() => read());
  });
  afterEach(() => sinon.restore());
  async function bootstrap(create: sinon.SinonStub) {
    await bootstrapPathRules({
      repository: { create },
      brandId: 'brand1',
      rules,
      readRules: () => read(),
      roleId: name => (name === 'admin' ? 'a'.repeat(24) : 'b'.repeat(24)),
    });
    return service.loadRules();
  }
  describe('bootstrap', function () {
    it('should load existing rules', async function () {
      const existingRules = [{ id: 'rule1', path: '/foo', role: 'admin', branding: 'brand1' }];
      read.resolves(existingRules);
      const create = sinon.stub().resolves({});
      expect(await bootstrap(create)).to.deep.equal(existingRules);
      sinon.assert.notCalled(create);
    });
    it('should seed rules if missing', async function () {
      const createdRules = [{ id: 'rule1', path: '/foo', role: 'admin', branding: 'brand1' }];
      read.onFirstCall().resolves([]);
      read.onSecondCall().resolves(createdRules);
      const create = sinon.stub().resolves({});
      expect(await bootstrap(create)).to.deep.equal(createdRules);
      sinon.assert.calledTwice(create);
      expect(create.firstCall.args).to.deep.equal(['pathrule', { ...rules[0], role: 'a'.repeat(24), branding: 'brand1' }]);
      expect(create.secondCall.args).to.deep.equal(['pathrule', { ...rules[1], role: 'b'.repeat(24), branding: 'brand1' }]);
    });
  });
  describe('legacy Librarian metadata permission upgrade', function() {
    const brand = { id: '1'.repeat(24), name: 'default' };
    const librarian = { id: '2'.repeat(24), name: 'Librarians' };
    const researcher = { id: '3'.repeat(24), name: 'Researcher' };
    const metadataPath = '/:branding/:portal/recordmeta(/*)';
    let rows: any[];
    let configured: any[];
    let create: sinon.SinonStub;

    async function upgrade() {
      await bootstrapPathRules({
        repository: { create }, brandId: brand.id, rules: configured, readRules: () => read(),
        roleId: name => [librarian, researcher].find(role => role.name === name)?.id,
      });
      await service.loadRules();
    }

    beforeEach(function() {
      configured = structuredClone(auth.rules);
      rows = [
        { path: '/:branding/:portal/record(/*)', branding: brand, role: librarian, can_update: true },
        { path: metadataPath, branding: brand, role: researcher, can_update: true },
      ];
      read.callsFake(async () => rows);
      create = sinon.stub().callsFake(async (_entity, data) => {
        const row = { ...data, branding: brand, role: librarian };
        rows.push(row);
        return row;
      });
    });

    it('repairs the stock upgrade once and reloads authorization without changing existing rules', async function() {
      const before = structuredClone(rows);
      await upgrade();
      await upgrade();
      expect(create.firstCall.args[0]).to.equal('pathrule');
      expect(create.calledOnce).to.equal(true);
      expect(create.firstCall.args[1]).to.deep.equal({ path: metadataPath, role: librarian.id, branding: brand.id, can_update: true });
      expect(rows.slice(0, 2)).to.deep.equal(before);
      const rules = service.getRulesFromPath('/default/rdmp/recordmeta/record-1', brand as any)!;
      expect(service.canWrite(rules, [librarian], brand.name)).to.equal(true);
      expect(service.canWrite(rules, [{ id: 'guest' }], brand.name)).to.equal(false);
    });

    for (const scenario of ['configured grant removed', 'configured grant disabled', 'configured record disabled', 'configured metadata restriction',
      'stored record disabled', 'stored metadata restriction', 'stored metadata custom', 'stored explicit denial', 'stored broad denial']) {
      it(`preserves ${scenario} without adding authorization`, async function() {
        const grant = configured.find((rule: any) => rule.path === metadataPath && rule.role === 'Librarians');
        if (scenario === 'configured grant removed') configured.splice(configured.indexOf(grant), 1);
        if (scenario === 'configured grant disabled') grant.can_update = false;
        if (scenario === 'configured record disabled') configured.find((rule: any) => rule.path === '/:branding/:portal/record(/*)' && rule.role === 'Librarians').can_update = false;
        if (scenario === 'configured metadata restriction') configured.push({ path: '/:branding/:portal/recordmeta/restricted', role: 'Librarians', can_update: false });
        if (scenario === 'stored record disabled') rows[0].can_update = false;
        if (scenario === 'stored metadata restriction') rows.push({ path: '/:branding/:portal/recordmeta/restricted', branding: brand, role: researcher, can_update: true });
        if (scenario === 'stored metadata custom') rows[1].custom = 'operator policy';
        if (scenario === 'stored explicit denial') rows.push({ path: metadataPath, branding: brand, role: librarian, can_read: false, can_update: false });
        if (scenario === 'stored broad denial') rows.push({ path: '/:branding/:portal(/*)', branding: brand, role: librarian, can_read: false, can_update: false });
        const before = structuredClone(rows);
        await upgrade();
        expect(create.called).to.equal(false);
        expect(rows).to.deep.equal(before);
      });
    }
  });

  describe('getRulesFromPath', function () {
    beforeEach(async function () {
      read.resolves([
        { id: '1', path: '/admin/*', branding: { id: 'brand1' }, role: { id: 'admin' } },
        { id: '2', path: '/public/*', branding: { id: 'brand1' }, role: { id: 'guest' } },
        { id: '3', path: '/other/*', branding: { id: 'brand2' }, role: { id: 'guest' } },
      ]);
      await service.loadRules();
    });
    it('should return matching rules for brand', function () {
      const brand = { id: 'brand1' };
      const rules = service.getRulesFromPath('/admin/dashboard', brand as any);
      expect(rules).to.have.length(1);
      expect((rules as any[])[0].id).to.equal('1');
    });

    it('should not return matching rules for other brand', function () {
      const brand = { id: 'brand1' };
      const rules = service.getRulesFromPath('/other/foo', brand as any);
      // Rule 3 matches path but wrong brand
      expect(rules).to.be.null;
    });

    it('should return null if no match', function () {
      const brand = { id: 'brand1' };
      const rules = service.getRulesFromPath('/nomatch', brand as any);
      expect(rules).to.be.null;
    });
  });

  describe('canRead', function () {
    it('should return true if user has role with can_read=true', function () {
      const rules = [{ can_read: true, can_update: false, role: { id: 'role1' }, branding: { id: 'brand-id', name: 'brand1' } }];
      const roles = [{ id: 'role1' }];
      const result = service.canRead(rules, roles, 'brand1');
      expect(result).to.be.true;
    });

    it('should return true if user has role with can_update=true', function () {
      const rules = [{ can_read: false, can_update: true, role: { id: 'role1' }, branding: { id: 'brand-id', name: 'brand1' } }];
      const roles = [{ id: 'role1' }];
      const result = service.canRead(rules, roles, 'brand1');
      expect(result).to.be.true;
    });

    it('should return false if user does not have role', function () {
      const rules = [{ can_read: true, can_update: false, role: { id: 'role1' }, branding: { id: 'brand-id', name: 'brand1' } }];
      const roles = [{ id: 'role2' }];
      const result = service.canRead(rules, roles, 'brand1');
      expect(result).to.be.false;
    });

    it('should return false if wrong branding', function () {
      const rules = [{ can_read: true, can_update: false, role: { id: 'role1' }, branding: { id: 'brand-id', name: 'brand1' } }];
      const roles = [{ id: 'role1' }];
      const result = service.canRead(rules, roles, 'brand2');
      expect(result).to.be.false;
    });
  });

  describe('canWrite', function () {
    it('should return true if user has role with can_update=true', function () {
      const rules = [{ can_read: true, can_update: true, role: { id: 'role1' }, branding: { id: 'brand-id', name: 'brand1' } }];
      const roles = [{ id: 'role1' }];
      const result = service.canWrite(rules, roles, 'brand1');
      expect(result).to.be.true;
    });

    it('should return false if user has role with can_update=false', function () {
      const rules = [{ can_read: true, can_update: false, role: { id: 'role1' }, branding: { id: 'brand-id', name: 'brand1' } }];
      const roles = [{ id: 'role1' }];
      const result = service.canWrite(rules, roles, 'brand1');
      expect(result).to.be.false;
    });
  });

  describe('exports', function () {
    it('should export all public methods', function () {
      expect(bootstrapPathRules).to.be.a('function');
      const exported = service;
      expect(exported).to.have.property('loadRules');
      expect(exported).to.have.property('getRulesFromPath');
      expect(exported).to.have.property('canRead');
      expect(exported).to.have.property('canWrite');
    });
  });
});
