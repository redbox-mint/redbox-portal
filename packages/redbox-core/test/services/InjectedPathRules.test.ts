import assert from 'node:assert/strict';
import { auth } from '../../src/config/auth.config';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { PathRules } from '../../src/authorization/PathRules';
import { bootstrapPathRules } from '../../src/identity/bootstrap';

describe('Injected PathRules', function () {
  const adminId = 'a'.repeat(24),
    guestId = 'b'.repeat(24);
  const branding = { id: 'brand1', name: 'brand1' };
  const row = () => ({
    id: 'rule1',
    path: '/foo',
    role: { id: adminId },
    branding: { ...branding },
    can_read: true,
    can_update: false,
  });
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
      roleId: name => (name === 'admin' ? adminId : guestId),
    });
    return service.loadRules();
  }
  describe('bootstrap', function () {
    it('should load existing rules', async function () {
      const existingRules = [row()];
      read.resolves(existingRules);
      const create = sinon.stub().resolves({});
      expect(await bootstrap(create)).to.deep.equal(existingRules);
      sinon.assert.notCalled(create);
    });
    it('should seed rules if missing', async function () {
      const createdRules = [row()];
      read.onFirstCall().resolves([]);
      read.onSecondCall().resolves(createdRules);
      const create = sinon.stub().resolves({});
      expect(await bootstrap(create)).to.deep.equal(createdRules);
      sinon.assert.calledTwice(create);
      expect(create.firstCall.args).to.deep.equal(['pathrule', { ...rules[0], role: adminId, branding: 'brand1' }]);
      expect(create.secondCall.args).to.deep.equal(['pathrule', { ...rules[1], role: guestId, branding: 'brand1' }]);
    });
  });
  describe('getRulesFromPath', function () {
    beforeEach(async function () {
      read.resolves([
        { id: '1', path: '/admin/*', branding, role: { id: 'admin' } },
        { id: '2', path: '/public/*', branding, role: { id: 'guest' } },
        { id: '3', path: '/other/*', branding: { id: 'brand2', name: 'brand2' }, role: { id: 'guest' } },
      ]);
      await service.loadRules();
    });
    it('should return matching rules for brand', function () {
      const brand = { id: 'brand1' };
      const rules = service.getRulesFromPath('/admin/dashboard', brand);
      expect(rules).to.have.length(1);
      expect(rules?.[0]).to.have.property('id', '1');
    });

    it('should not return matching rules for other brand', function () {
      const brand = { id: 'brand1' };
      const rules = service.getRulesFromPath('/other/foo', brand);
      // Rule 3 matches path but wrong brand
      expect(rules).to.equal(null);
    });

    it('should return null if no match', function () {
      const brand = { id: 'brand1' };
      const rules = service.getRulesFromPath('/nomatch', brand);
      expect(rules).to.equal(null);
    });
  });

  describe('canRead', function () {
    it('should return true if user has role with can_read=true', function () {
      const rules = [{ can_read: true, can_update: false, role: { id: 'role1' }, branding }];
      const roles = [{ id: 'role1' }];
      const result = service.canRead(rules, roles, 'brand1');
      expect(result).to.equal(true);
    });

    it('should return true if user has role with can_update=true', function () {
      const rules = [{ can_read: false, can_update: true, role: { id: 'role1' }, branding }];
      const roles = [{ id: 'role1' }];
      const result = service.canRead(rules, roles, 'brand1');
      expect(result).to.equal(true);
    });

    it('should return false if user does not have role', function () {
      const rules = [{ can_read: true, can_update: false, role: { id: 'role1' }, branding }];
      const roles = [{ id: 'role2' }];
      const result = service.canRead(rules, roles, 'brand1');
      expect(result).to.equal(false);
    });

    it('should return false if wrong branding', function () {
      const rules = [{ can_read: true, can_update: false, role: { id: 'role1' }, branding }];
      const roles = [{ id: 'role1' }];
      const result = service.canRead(rules, roles, 'brand2');
      expect(result).to.equal(false);
    });
  });

  describe('canWrite', function () {
    it('should return true if user has role with can_update=true', function () {
      const rules = [{ can_read: true, can_update: true, role: { id: 'role1' }, branding }];
      const roles = [{ id: 'role1' }];
      const result = service.canWrite(rules, roles, 'brand1');
      expect(result).to.equal(true);
    });

    it('should return false if user has role with can_update=false', function () {
      const rules = [{ can_read: true, can_update: false, role: { id: 'role1' }, branding }];
      const roles = [{ id: 'role1' }];
      const result = service.canWrite(rules, roles, 'brand1');
      expect(result).to.equal(false);
    });
  });

  describe('exports', function () {
    it('should export all public methods', function () {
      const exported = service;
      expect(exported).to.have.property('loadRules');
      expect(exported).to.have.property('getRulesFromPath');
      expect(exported).to.have.property('canRead');
      expect(exported).to.have.property('canWrite');
    });
  });

  describe('snapshot', function () {
    const lookup = () => service.getRulesFromPath('/foo', branding);
    it('shares one explicit load per instance and never reads on lookup', async function () {
      const other = new PathRules(async () => []);
      assert.throws(lookup, /Initialize/);
      sinon.assert.notCalled(read);
      read.resolves([row()]);
      const first = service.loadRules();
      assert.equal(service.loadRules(), first);
      await first;
      assert.throws(() => other.getRulesFromPath('/foo', branding));
      await other.loadRules();
      assert.equal(other.getRulesFromPath('/foo', branding), null);
      assert.deepEqual(lookup(), [row()]);
      assert.deepEqual(lookup(), [row()]);
      sinon.assert.calledOnce(read);
    });

    it('retries synchronous and asynchronous failures and preserves the last complete policy', async function () {
      read.onFirstCall().throws('unavailable');
      read.onSecondCall().resolves([row()]);
      read.onThirdCall().rejects(new Error('offline'));
      await assert.rejects(service.loadRules());
      assert.throws(lookup);
      await service.loadRules();
      const refresh = service.loadRules();
      assert.equal(service.loadRules(), refresh);
      assert.deepEqual(lookup(), [row()]);
      await assert.rejects(refresh, /offline/);
      assert.deepEqual(lookup(), [row()]);
      await service.loadRules();
      assert.equal(lookup(), null);
    });

    it('rejects holes, broken references and invalid patterns without publishing a prefix', async function () {
      read.resolves([row()]);
      await service.loadRules();
      read.resolves(Array(1));
      await assert.rejects(service.loadRules());
      assert.deepEqual(lookup(), [row()]);
      for (const invalid of [
        null,
        undefined,
        { role: null },
        { branding: null },
        { branding: { name: 'brand1' } },
        { role: { id: [] } },
        { role: false },
        { branding: ' ' },
        { path: undefined },
        { path: 42 },
        { path: ' ' },
        { path: '/(' },
      ]) {
        read.resolves([{ ...row(), can_update: true }, invalid && { ...row(), ...invalid }]);
        await assert.rejects(service.loadRules());
        assert.deepEqual(lookup(), [row()]);
      }
      read.resolves([]);
      await service.loadRules();
      assert.equal(lookup(), null);
    });

    it('rejects padded scalar and populated references without replacing any grants', async function () {
      const grant = { ...row(), can_update: true };
      const replacement = { ...row(), role: { id: guestId } };
      read.resolves([grant]);
      await service.loadRules();
      for (const field of ['role', 'branding'] as const) {
        const reference = grant[field];
        for (const id of [' ' + reference.id, reference.id + '\t', '\t' + reference.id, reference.id + ' ']) {
          for (const value of [id, { ...reference, id }]) {
            read.resolves([replacement, { ...grant, [field]: value }]);
            await assert.rejects(service.loadRules(), /role ID and branding ID/);
            const retained = lookup();
            assert.ok(retained);
            assert.deepEqual(retained, [grant]);
            assert(service.canRead(retained, [grant.role], branding.name));
            assert(service.canWrite(retained, [grant.role], branding.name));
            assert(!service.canRead(retained, [replacement.role], branding.name));
            assert(!service.canRead(retained, [], branding.name));
          }
        }
      }
      read.resolves([replacement]);
      await service.loadRules();
      assert.deepEqual(lookup(), [replacement]);
    });

    it('keeps interior whitespace significant and never trims an ID into a grant', async function () {
      const brand = { ...branding, id: 'brand one' };
      const grant = { ...row(), branding: brand, role: 'local admin' };
      read.resolves([grant]);
      await service.loadRules();
      const matches = service.getRulesFromPath('/foo', brand);
      assert.ok(matches);
      assert(service.canRead(matches, [{ id: grant.role }], brand.name));
      assert(!service.canRead(matches, [{ id: 'localadmin' }], brand.name));
      assert(!service.canRead(matches, [{ id: ' local admin' }], brand.name));
      assert.equal(service.getRulesFromPath('/foo', { id: 'brand one ' }), null);
    });

    it('isolates nested relationships and metadata from callers', async function () {
      const source = { ...row(), custom: { label: 'original' } };
      read.resolves([source]);
      const loaded = await service.loadRules();
      const found = lookup();
      assert.ok(found);
      for (const rule of [source, loaded[0], found[0]]) {
        Object.assign(rule, { can_update: true });
        Object.assign(rule.role, { id: guestId });
        Object.assign(rule.branding, { id: 'other', name: 'other' });
      }
      source.custom.label = 'changed';
      assert.deepEqual(lookup(), [{ ...row(), custom: { label: 'original' } }]);
    });

    it('preserves order, normalizes case and slashes and matches scalar and numeric IDs', async function () {
      const rows = [
        { ...row(), path: '/FOO/', role: 0, branding: { id: 7, name: 'seven' } },
        { ...row(), path: '/*', role: 'guest', branding: 7 },
      ];
      read.resolves(rows);
      await service.loadRules();
      const matches = service.getRulesFromPath('/Foo/', { id: '7' });
      assert.deepEqual(matches, rows);
      assert.ok(matches);
      assert(service.canRead(matches, [{ id: 0 }], 'seven'));
      assert(!service.canRead(matches, [{ id: 'guest' }], 'seven'));
      assert.equal(service.getRulesFromPath('/Foo', {}), null);
    });

    it('denies missing or malformed IDs and blank or inexact brand names', function () {
      for (const id of [undefined, null, '', ' ', NaN, Infinity, {}, [], false]) {
        const grant = { ...row(), can_update: true };
        Object.assign(grant.role, { id });
        assert(!service.canRead([grant], [grant.role], branding.name));
        assert(!service.canWrite([grant], [grant.role], branding.name));
      }
      for (const name of ['', ' ']) {
        const grant = { ...row(), branding: { ...branding, name } };
        assert(!service.canRead([grant], [grant.role], name));
      }
      assert(!service.canRead([row()], [row().role], 'Brand1'));
    });

    it('requires boolean grants and ignores can_write alone', function () {
      const grant = { ...row(), can_read: false, can_write: true };
      for (const value of [false, 1, 'true']) {
        Object.assign(grant, { can_read: value, can_update: value });
        assert(!service.canRead([grant], [grant.role], branding.name));
        assert(!service.canWrite([grant], [grant.role], branding.name));
      }
    });

    it('compiles all 108 configured rules and retains the Librarian metadata grant', async function () {
      const configured = auth.rules.map(rule => ({ ...rule, role: { id: rule.role }, branding }));
      read.resolves(configured);
      assert.equal((await service.loadRules()).length, 108);
      const matches = service.getRulesFromPath('/brand1/rdmp/recordmeta/example', branding);
      assert.ok(matches);
      assert(service.canWrite(matches, [{ id: 'Librarians' }], branding.name));
      assert(!service.canRead(matches, [{ id: 'Guest' }], branding.name));

      const path = '/:branding/:portal/api/figshare-admin(/*)';
      const adminMatches = service.getRulesFromPath('/brand1/rdmp/api/figshare-admin/preview', branding);
      assert.ok(adminMatches);
      const figshare = adminMatches.filter(rule => rule.path === path);
      assert.deepEqual(figshare, [{ path, role: { id: 'Admin' }, branding, can_update: true }]);
      assert(service.canWrite(figshare, [{ id: 'Admin' }], branding.name));
      assert(!service.canWrite(figshare, [{ id: 'Librarians' }], branding.name));
      assert(!service.canWrite(figshare, [{ id: 'Admin' }], 'other'));
      sinon.assert.calledOnce(read);
    });
  });
});
