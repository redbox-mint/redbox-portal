let expect: Chai.ExpectStatic;
import("chai").then(mod => expect = mod.expect);
import * as sinon from 'sinon';
import { Services } from '../../src/services/PathRulesService';
import { createRuleLedger, setupServiceTestGlobals, cleanupServiceTestGlobals, createMockSails } from './testHelper';
import { of } from 'rxjs';
import { firstValueFrom } from 'rxjs';
import { auth } from '../../src/config/auth.config';

describe('PathRulesService', function() {
  let service: Services.PathRules;
  let mockSails: any;

  beforeEach(function() {
    mockSails = createMockSails();
    mockSails.models = { migration: createRuleLedger() };
    mockSails.config.auth = {
      rules: [
        { role: 'admin', path: '/admin/*', can_read: true, can_update: true },
        { role: 'guest', path: '/public/*', can_read: true, can_update: false }
      ]
    };
    
    setupServiceTestGlobals(mockSails);
    
    const mockDeferred = (result: unknown) => ({
      exec: sinon.stub().yields(null, result)
    });

    (global as any).PathRule = {
      find: sinon.stub().returns(mockDeferred([])),
      create: sinon.stub().returns(mockDeferred({}))
    };

    (global as any).RolesService = {
      getRoleWithName: sinon.stub().returns({ id: 'role1' })
    };

    (global as any).BrandingService = {
      getDefault: sinon.stub().returns({ id: 'brand1', name: 'default' })
    };
    
    service = new Services.PathRules();
  });

  afterEach(function() {
    cleanupServiceTestGlobals();
    delete (global as any).PathRule;
    delete (global as any).RolesService;
    delete (global as any).BrandingService;
    sinon.restore();
  });

  describe('bootstrap', function() {
    it('should load existing rules', async function() {
      const existingRules = [{ id: 'rule1', path: '/foo', branding: { id: 'brand1' } }];
      
      const findStub = sinon.stub().returns({
        populate: sinon.stub().returns({
          populate: sinon.stub().returns({
             exec: sinon.stub().yields(null, existingRules)
          })
        })
      });
      (global as any).PathRule.find = findStub;
      
      const result = await new Promise((resolve, reject) => {
        service.bootstrap(null, []).subscribe(resolve, reject);
      });
      
      expect(result).to.deep.equal(existingRules);
    });

    it('reports absent hook roles and blocks overlaps with protected paths before completing a seed', async function() {
      const brand = (global as any).BrandingService.getDefault();
      (global as any).BrandingService.getAvailable = () => [brand.name];
      (global as any).BrandingService.getBrand = () => brand;
      (global as any).RolesService.getRoleWithName.returns(undefined);
      const query: any = { populate: () => query, exec: (cb: any) => cb(null, []) };
      (global as any).PathRule.find = () => query;
      mockSails.config.appmode = { portalUpgrade: true };
      mockSails.config.auth.rules = ['/client/reports', '/app/branding/draft'].map(path => ({
        path: '/:branding/:portal' + path, role: 'Custom', can_read: true
      }));
      await require('node:assert/strict').rejects(firstValueFrom(service.bootstrap(null, [])), /unique brand role/);
      expect(mockSails.log.warn.calledOnce).to.equal(true);
      expect(await mockSails.models.migration.findOne({ name: 'core-path-rules:v5:seed:brand1' })).to.equal(undefined);
      expect((global as any).PathRule.create.called).to.equal(false);
    });

    it('resumes at every configured grant and completion write without collapsing hook permissions', async function() {
      const brand = { id: 'brand1', name: 'default', roles: [{ id: 'role1', name: 'Researcher' }] };
      const base = { role: 'Researcher', path: '/:branding/:portal/query/vocab(/*)' };
      const grants = [{ ...base, can_read: true }, { ...base, can_update: true },
        { ...base, can_update: true, custom: 'hook' }];
      mockSails.config.auth.rules = grants;
      // Each cut simulates a crash immediately before a row or marker is persisted.
      for (let cut = 0; cut < grants.length + 3; cut++) {
        let writes = 0;
        const stop = () => { if (writes++ === cut) throw Error('interrupt'); };
        const rows: any[] = [];
        const ledger = createRuleLedger();
        mockSails.models.migration = { ...ledger, create: async (entry: { name: string }) => {
          stop();
          return ledger.create(entry);
        } };
        const query: any = { populate: () => query, exec: (cb: any) => cb(null, rows.slice()) };
        (global as any).PathRule.find = () => query;
        (global as any).PathRule.create = (row: any) => ({ exec: (cb: any) => {
          stop();
          rows.push({ ...row, role: brand.roles[0], branding: brand });
          cb(null, row);
        } });
        const lift = () => firstValueFrom(new Services.PathRules().bootstrap(null, brand.roles));
        await require('node:assert/strict').rejects(lift(), /interrupt/);
        await lift();
        await lift();
        expect(rows.map(({ role, branding, seedMigration, ...rule }) => ({ ...rule, role: role.name })))
          .to.deep.equal(grants);
      }
    });

    it('should seed rules if missing', async function() {
      // First find returns empty, second find returns created rules
      const createdRules = [{ id: 'rule1', path: '/foo' }];
      
      const findStub = sinon.stub();
      findStub.onFirstCall().returns({
        populate: sinon.stub().returns({
          populate: sinon.stub().returns({
             exec: sinon.stub().yields(null, [])
          })
        })
      });
      findStub.onSecondCall().returns({
        populate: sinon.stub().returns({
          populate: sinon.stub().returns({
             exec: sinon.stub().yields(null, createdRules)
          })
        })
      });
      
      (global as any).PathRule.find = findStub;
      
      const createDeferred = (data: unknown) => ({
        exec: sinon.stub().yields(null, data)
      });
      (global as any).PathRule.create.callsFake((data: unknown) => createDeferred(data));
      
      const result = await new Promise((resolve, reject) => {
        service.bootstrap(null, []).subscribe(resolve, reject);
      });
      
      expect(result).to.deep.equal(createdRules);
      expect((global as any).PathRule.create.calledTwice).to.be.true; // 2 rules in config
      const empty = { populate: () => empty, exec: sinon.stub().yields(null, []) };
      findStub.onThirdCall().returns(empty);
      expect(await firstValueFrom(new Services.PathRules().bootstrap(null, []))).to.deep.equal([]);
      expect((global as any).PathRule.create.calledTwice).to.be.true;
    });
  });

  describe('legacy Librarian metadata permission upgrade', function() {
    const brand = { id: 'brand1', name: 'default' };
    const librarian = { id: 'librarian', name: 'Librarians' };
    const researcher = { id: 'researcher', name: 'Researcher' };
    const metadataPath = '/:branding/:portal/recordmeta(/*)';
    let rows: any[];
    beforeEach(function() {
      mockSails.config.auth = structuredClone(auth);
      rows = [
        { path: '/:branding/:portal/record(/*)', branding: brand, role: librarian, can_update: true },
        { path: metadataPath, branding: brand, role: researcher, can_update: true },
      ];
      const query: any = { populate: () => query, exec: (callback: any) => callback(null, rows) };
      (global as any).PathRule.find = sinon.stub().returns(query);
      (global as any).PathRule.create = sinon.stub().callsFake((data: any) => ({ exec: (callback: any) => {
        const row = { ...data, branding: brand, role: librarian }; rows.push(row); callback(null, row);
      } }));
    });

    const states = ['missing', 'disabled', 'custom', 'enabled'];
    for (const record of states) {
      for (const metadata of states) {
        it(`preserves bootstrap evidence with ${record} Librarian record and ${metadata} Researcher metadata grants`, async function() {
          const migration = require('../../../../api/migrations/20261224T000000-core-path-rules');
          const recordPath = rows[0].path;
          const roles = [librarian, researcher];
          rows = rows.flatMap((row, index) => {
            const state = index === 0 ? record : metadata;
            if (state === 'missing') return [];
            if (state === 'disabled') row.can_update = false;
            if (state === 'custom') row.custom = 'operator policy';
            return [row];
          });
          // This is an upgrade even when neither grant existed.
          rows.push({ path: '/unrelated', branding: brand, role: researcher, can_read: true });
          const evidence = () => rows.filter(row => row.path === metadataPath ||
            (row.role.id === librarian.id && row.path === recordPath));
          const before = structuredClone(evidence());
          const models = {
            migration: mockSails.models.migration,
            brandingconfig: { find: async () => [brand] },
            role: { find: async () => roles.map(role => ({ ...role, branding: brand.id })) },
            pathrule: {
              find: async () => rows.map(row => ({ ...row, role: row.role.id, branding: brand.id })),
              create: async (row: { role: string }) => rows.push({ ...row, branding: brand, role: roles.find(role => role.id === row.role) }),
            },
          };
          await migration.up({ context: { models } });
          expect(evidence()).to.deep.equal(before);
          await firstValueFrom(service.bootstrap(null, roles));
          if (record === 'enabled' && metadata === 'enabled') {
            before.push({ path: metadataPath, branding: brand, role: librarian, can_update: true });
          }
          expect(evidence()).to.deep.equal(before);
        });
      }
    }

    for (const stage of ['grant', 'marker']) {
      it('resumes immediately before the metadata repair ' + stage, async function() {
        const ledger = mockSails.models.migration;
        if (stage === 'grant') {
          (global as any).PathRule.create.onFirstCall().throws(Error('interrupted'));
        } else {
          const save = ledger.create;
          let interrupt = true;
          ledger.create = async (entry: { name: string }) => {
            if (interrupt && entry.name.includes(':bootstrap:')) {
              interrupt = false;
              throw Error('interrupted');
            }
            return save(entry);
          };
        }
        const lift = () => firstValueFrom(new Services.PathRules().bootstrap(null, [librarian, researcher]));
        await require('node:assert/strict').rejects(lift(), /interrupted/);
        await lift();
        await lift();
        expect(rows.filter(row => row.path === metadataPath && row.role.id === librarian.id)).to.have.length(1);
      });
    }

    it('repairs the stock upgrade once and reloads authorization without changing existing rules', async function() {
      const before = structuredClone(rows);
      await firstValueFrom(service.bootstrap(null, [librarian, researcher]));
      await firstValueFrom(service.bootstrap(null, [librarian, researcher]));
      expect((global as any).PathRule.create.calledOnce).to.equal(true);
      expect((global as any).PathRule.create.firstCall.args[0]).to.deep.equal({ path: metadataPath, role: librarian.id, branding: brand.id, can_update: true });
      expect(rows.slice(0, 2)).to.deep.equal(before);
      const rules = service.getRulesFromPath('/default/rdmp/recordmeta/record-1', brand as any)!;
      expect(service.canWrite(rules, [librarian], brand.name)).to.equal(true);
      expect(service.canWrite(rules, [{ id: 'guest' }], brand.name)).to.equal(false);
      rows.pop();
      await firstValueFrom(new Services.PathRules().bootstrap(null, [librarian, researcher]));
      expect(rows).to.deep.equal(before);
    });

    for (const scenario of ['configured grant removed', 'configured grant disabled', 'configured record disabled', 'configured metadata restriction',
      'stored record disabled', 'stored metadata restriction', 'stored metadata custom', 'stored explicit denial', 'stored broad denial']) {
      it(`preserves ${scenario} without adding authorization`, async function() {
        const configured = mockSails.config.auth.rules;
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
        await firstValueFrom(service.bootstrap(null, [librarian, researcher]));
        expect((global as any).PathRule.create.called).to.equal(false);
        expect(rows).to.deep.equal(before);
      });
    }
  });

  describe('getRulesFromPath', function() {
    beforeEach(async function() {
       // Load some rules into the service cache
       const rules = [
         { id: '1', path: '/admin/*', branding: { id: 'brand1' }, role: { id: 'admin' } },
         { id: '2', path: '/public/*', branding: { id: 'brand1' }, role: { id: 'guest' } },
         { id: '3', path: '/other/*', branding: { id: 'brand2' }, role: { id: 'guest' } }
       ];
       
       const findStub = sinon.stub().returns({
        populate: sinon.stub().returns({
          populate: sinon.stub().returns({
             exec: sinon.stub().yields(null, rules)
          })
        })
      });
      (global as any).PathRule.find = findStub;
      
      await new Promise((resolve) => service.loadRules().subscribe(resolve));
    });

    it('should return matching rules for brand', function() {
      const brand = { id: 'brand1' };
      const rules = service.getRulesFromPath('/admin/dashboard', brand as any);
      expect(rules).to.have.length(1);
      expect((rules as any[])[0].id).to.equal('1');
    });
    
    it('should not return matching rules for other brand', function() {
      const brand = { id: 'brand1' };
      const rules = service.getRulesFromPath('/other/foo', brand as any);
      // Rule 3 matches path but wrong brand
      expect(rules).to.be.null;
    });

    it('should return null if no match', function() {
      const brand = { id: 'brand1' };
      const rules = service.getRulesFromPath('/nomatch', brand as any);
      expect(rules).to.be.null;
    });
  });

  describe('canRead', function() {
    it('should return true if user has role with can_read=true', function() {
      const rules = [
        { can_read: true, can_update: false, role: { id: 'role1' }, branding: { name: 'brand1' } }
      ];
      const roles = [{ id: 'role1' }];
      const result = service.canRead(rules, roles, 'brand1');
      expect(result).to.be.true;
    });

    it('should return true if user has role with can_update=true', function() {
      const rules = [
        { can_read: false, can_update: true, role: { id: 'role1' }, branding: { name: 'brand1' } }
      ];
      const roles = [{ id: 'role1' }];
      const result = service.canRead(rules, roles, 'brand1');
      expect(result).to.be.true;
    });

    it('should return false if user does not have role', function() {
      const rules = [
        { can_read: true, can_update: false, role: { id: 'role1' }, branding: { name: 'brand1' } }
      ];
      const roles = [{ id: 'role2' }];
      const result = service.canRead(rules, roles, 'brand1');
      expect(result).to.be.false;
    });
    
    it('should return false if wrong branding', function() {
      const rules = [
        { can_read: true, can_update: false, role: { id: 'role1' }, branding: { name: 'brand1' } }
      ];
      const roles = [{ id: 'role1' }];
      const result = service.canRead(rules, roles, 'brand2');
      expect(result).to.be.false;
    });
  });

  describe('canWrite', function() {
    it('should return true if user has role with can_update=true', function() {
      const rules = [
        { can_read: true, can_update: true, role: { id: 'role1' }, branding: { name: 'brand1' } }
      ];
      const roles = [{ id: 'role1' }];
      const result = service.canWrite(rules, roles, 'brand1');
      expect(result).to.be.true;
    });

    it('should return false if user has role with can_update=false', function() {
      const rules = [
        { can_read: true, can_update: false, role: { id: 'role1' }, branding: { name: 'brand1' } }
      ];
      const roles = [{ id: 'role1' }];
      const result = service.canWrite(rules, roles, 'brand1');
      expect(result).to.be.false;
    });
  });

  describe('exports', function() {
    it('should export all public methods', function() {
      const exported = service.exports();
      expect(exported).to.have.property('bootstrap');
      expect(exported).to.have.property('getRulesFromPath');
      expect(exported).to.have.property('canRead');
      expect(exported).to.have.property('canWrite');
    });
  });
});
