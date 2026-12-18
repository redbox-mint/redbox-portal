import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { missingLibrarianMetadata } from '../../src/authorization/librarianMetadata';
import { auth } from '../../src/config/auth.config';
import { bootstrapPathRules } from '../../src/identity/bootstrap';

describe('Librarians metadata bootstrap', () => {
  const brandId = 'a'.repeat(24);
  const foreign = 'b'.repeat(24);
  const librarian = 'def'.repeat(8);
  const researcher = 'abc'.repeat(8);
  const record = '/:branding/:portal/record(/*)';
  const metadata = '/:branding/:portal/recordmeta(/*)';
  const grant = { path: metadata, role: librarian, branding: brandId, can_update: true };
  const ids = new Map(auth.roles.map(({ name }, i) => [name, String(i + 3).repeat(24)]));
  ids.set('Librarians', librarian);
  ids.set('Researcher', researcher);

  function fixture() {
    const rules = structuredClone(auth.rules);
    const rows = [
      { ...grant, path: record },
      { ...grant, role: researcher },
    ];
    const create = sinon.stub().resolves();
    const input = {
      repository: { create },
      brandId,
      rules,
      roleId: (name: string) => ids.get(name),
      readRules: async (): Promise<readonly unknown[]> => rows,
    };
    return { input, create, rows, rules };
  }

  for (const populated of [false, true]) {
    it(`repairs once across restarts with ${populated ? 'populated references and configured IDs' : 'raw IDs and configured names'}`, async () => {
      const { input, create, rows, rules } = fixture();
      rows.push({ ...grant, branding: foreign });
      if (!populated) rows.forEach(row => Object.assign(row, { can_read: false, custom: '' }));
      for (const rule of rules) {
        if (populated) rule.role = ids.get(rule.role) ?? rule.role;
        Object.freeze(rule);
      }
      Object.freeze(rules);
      input.readRules = async () =>
        Object.freeze(
          rows.map(row =>
            Object.freeze(
              populated
                ? { ...row, role: Object.freeze({ id: row.role }), branding: Object.freeze({ id: row.branding }) }
                : row
            )
          )
        );
      const before = structuredClone(rows);
      create.callsFake((_entity: string, row: typeof grant) => rows.push(row));
      await bootstrapPathRules(input);
      await bootstrapPathRules(input);
      sinon.assert.calledOnceWithExactly(create, 'pathrule', grant);
      assert.deepEqual(rows, [...before, grant]);
    });
  }

  it('respects configured and stored denials across ObjectId representations', async () => {
    const { input, create, rows, rules } = fixture();
    const deny = { ...grant, path: '/:branding/:portal(/*)', can_update: false };
    await bootstrapPathRules({ ...input, rules: [...rules, { ...deny, role: librarian.toUpperCase() }] });
    for (const extra of [
      { ...deny, role: librarian.toUpperCase() },
      { ...deny, branding: brandId.toUpperCase() },
      { ...grant, branding: { id: brandId.toUpperCase() } },
      { ...deny, role: { id: librarian.toUpperCase() } },
    ])
      await bootstrapPathRules({ ...input, readRules: async () => [...rows, extra] });
    sinon.assert.notCalled(create);
  });

  it('matches mixed-case selected, resolved, configured and populated ObjectIds', async () => {
    const { input, create, rows, rules } = fixture();
    const configured = rules.map(rule => ({ ...rule, role: ids.get(rule.role)?.toUpperCase() ?? rule.role }));
    await bootstrapPathRules({
      ...input,
      brandId: brandId.toUpperCase(),
      rules: configured,
      roleId: name => ids.get(name)?.toUpperCase(),
      readRules: async () => [
        { ...rows[0], role: { id: librarian, name: 'Librarians', branding: { id: brandId } } },
        { ...rows[1], role: { id: researcher, name: 'Researcher', branding: brandId.toUpperCase() } },
      ],
    });
    sinon.assert.calledOnceWithExactly(create, 'pathrule', grant);
  });

  it('rejects foreign or malformed role branding on either populated grant', async () => {
    const { input, create, rows } = fixture();
    for (const branding of [foreign, { id: foreign }, null, undefined, {}, [brandId], { id: ' ' + brandId }]) {
      for (const target of rows) {
        await bootstrapPathRules({
          ...input,
          readRules: async () => rows.map(row => (row === target ? { ...row, role: { id: row.role, branding } } : row)),
        });
      }
    }
    sinon.assert.notCalled(create);
  });

  it('rejects conflicting or malformed populated names in either direction', async () => {
    const { input, create, rows } = fixture();
    for (const name of ['Guest', 'librarians', 'Researcher', '', null, undefined, 42]) {
      await bootstrapPathRules({
        ...input,
        readRules: async () => [{ ...rows[0], role: { id: librarian, name } }, rows[1]],
      });
    }
    await bootstrapPathRules({
      ...input,
      readRules: async () => [...rows, { ...grant, path: '/extra', role: { id: foreign, name: 'Librarians' } }],
    });
    sinon.assert.notCalled(create);
  });

  it('keeps non-ObjectId host identities case sensitive', () => {
    const { rows, rules } = fixture();
    const resolve = (name: string) => (name === 'Librarians' ? 'Role' : 'role');
    const stored = rows.map((row, index) => ({ ...row, branding: 'Brand', role: index ? 'role' : 'Role' }));
    assert.deepEqual(missingLibrarianMetadata(stored, rules, 'Brand', resolve), {
      ...grant,
      branding: 'Brand',
      role: 'Role',
    });
    assert.equal(missingLibrarianMetadata(stored, rules, 'brand', resolve), undefined);
    assert.equal(
      missingLibrarianMetadata(stored, rules, 'Brand', () => 'Role'),
      undefined
    );
  });

  const controls = [
    'configured grant removed',
    'configured grant disabled',
    'configured record disabled',
    'configured metadata restriction',
    'stored record disabled',
    'stored metadata restriction',
    'stored metadata custom',
    'stored explicit denial',
    'stored broad denial',
    'duplicate stored record',
    'duplicate configured metadata',
    'foreign record only',
  ];
  for (const scenario of controls) {
    it(`preserves ${scenario}`, async () => {
      const { input, create, rows, rules } = fixture();
      const target = rules.find(rule => rule.path === metadata && rule.role === 'Librarians');
      const original = rules.find(rule => rule.path === record && rule.role === 'Librarians');
      assert(target && original);
      switch (scenario) {
        case 'configured grant removed':
          rules.splice(rules.indexOf(target), 1);
          break;
        case 'configured grant disabled':
          target.can_update = false;
          break;
        case 'configured record disabled':
          original.can_update = false;
          break;
        case 'configured metadata restriction':
          rules.push({ ...target, path: metadata + '/restricted', can_update: false });
          break;
        case 'stored record disabled':
          rows[0].can_update = false;
          break;
        case 'stored metadata restriction':
          rows.push({ ...rows[1], path: metadata + '/restricted' });
          break;
        case 'stored metadata custom':
          Object.assign(rows[1], { custom: 'operator' });
          break;
        case 'stored explicit denial':
          rows.push({ ...grant, can_update: false });
          break;
        case 'stored broad denial':
          rows.push({ ...grant, path: '/:branding/:portal(/*)', can_update: false });
          break;
        case 'duplicate stored record':
          rows.push({ ...rows[0] });
          break;
        case 'duplicate configured metadata':
          rules.push({ ...target });
          break;
        case 'foreign record only':
          rows[0].branding = foreign;
          break;
        default:
          assert.fail(scenario);
      }
      await bootstrapPathRules(input);
      sinon.assert.notCalled(create);
    });
  }

  it('rejects missing, padded, invalid or shared role IDs and malformed rows', async () => {
    const { input, create, rows } = fixture();
    for (const invalid of [undefined, '', 'invalid', librarian + ' ', researcher]) {
      await bootstrapPathRules({ ...input, roleId: name => (name === 'Librarians' ? invalid : researcher) });
    }
    for (const bad of [
      null,
      {},
      { ...grant, role: null },
      { ...grant, branding: { id: ' ' + brandId } },
      { ...grant, path: 42 },
    ]) {
      await bootstrapPathRules({ ...input, readRules: async () => [...rows, bad] });
    }
    await bootstrapPathRules({ ...input, brandId: ' ' + brandId });
    sinon.assert.notCalled(create);
  });

  it('leaves unrelated stored policy alone without role lookup', async () => {
    const { input, create } = fixture();
    await bootstrapPathRules({
      ...input,
      readRules: async () => [{ ...grant, path: '/other' }],
      roleId: () => assert.fail(),
    });
    sinon.assert.notCalled(create);
  });

  it('propagates failed reads, resolution and awaited persistence without retry', async () => {
    const { input, create } = fixture();
    const failure = new Error('fixture');
    const fail = (): never => {
      throw failure;
    };
    await assert.rejects(bootstrapPathRules({ ...input, readRules: fail }), failure);
    await assert.rejects(bootstrapPathRules({ ...input, roleId: fail }), failure);
    sinon.assert.notCalled(create);
    const pending = Promise.withResolvers<void>();
    create.returns(pending.promise);
    const result = bootstrapPathRules(input);
    await new Promise<void>(resolve => setImmediate(resolve));
    pending.reject(failure);
    await assert.rejects(result, failure);
    sinon.assert.calledOnce(create);
  });

  it('seeds all 108 frozen rules when storage is empty', async () => {
    const { input, create, rules } = fixture();
    rules.forEach(rule => Object.freeze(rule));
    Object.freeze(rules);
    await bootstrapPathRules({ ...input, readRules: async () => [] });
    assert.equal(create.callCount, 108);
    const path = '/:branding/:portal/api/figshare-admin(/*)';
    const admin = ids.get('Admin');
    assert.ok(admin);
    assert.deepEqual(
      create.args.filter(([, rule]) => rule.path === path),
      [['pathrule', { path, role: admin, branding: brandId, can_update: true }]]
    );
    assert.deepEqual(
      create.args,
      rules.map(rule => ['pathrule', { ...rule, role: ids.get(rule.role), branding: brandId }])
    );
  });
});
