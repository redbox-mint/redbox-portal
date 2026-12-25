'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const { session, current, service, replace, portalFixture } = require('../helpers/portalFixture.cjs');
const { attachments, Contrast, createCache } = require('../helpers/expressPorts.cjs');

function scenario(failure, rollback = false) {
  const events = [];
  let stopped = false;
  const owner = {};
  const host = {
    async initialize() { await phase('initialize'); },
    async activate() { await phase('activate'); },
    async stop() {
      events.push('stop');
      assert.equal(stopped, false);
      stopped = true;
      if (failure === 'stop') throw new Error('stop');
    },
    status: () => ({ stopped }),
  };
  async function phase(name) {
    events.push(name);
    if (failure !== name) return;
    if (rollback) await host.stop();
    throw new Error(name);
  }
  const fixture = session({
    async create() { await phase('create'); return { host, owner }; },
    async bind(portal, target, own) {
      assert.equal(portal.owner, owner);
      const original = { id: 1 };
      target.services = { cache: original };
      own(() => { events.push('release ' + original.id); });
      own(() => {
        events.push('routes');
        if (failure === 'routes') throw new Error('routes');
      });
      await phase('bind');
    },
    persistenceStatus(value) {
      assert.equal(value, owner);
      events.push('pools');
      return { pools: failure === 'pools' ? 1 : 0 };
    },
  });
  return { fixture, events };
}

for (const phase of ['create', 'initialize', 'activate', 'bind']) {
  for (const rollback of ['initialize', 'activate'].includes(phase) ? [false, true] : [false]) {
    test('rollback once after ' + phase + ', host rollback ' + rollback, async () => {
      const { fixture, events } = scenario(phase, rollback);
      await assert.rejects(fixture.start(), { message: phase });
      assert.deepEqual(portalFixture, {});
      await Promise.all([fixture.close(), fixture.close()]);
      assert.equal(events.filter(x => x === 'stop').length, phase === 'create' ? 0 : 1);
      assert.equal(events.filter(x => x === 'pools').length, phase === 'create' ? 0 : 1);
      if (phase === 'bind') assert.deepEqual(events.slice(-4), ['routes', 'release 1', 'stop', 'pools']);
      assert.throws(current, /not ready/);
    });
  }
}

test('serialized ownership, late lookup, scoped replacement and reverse cleanup', async () => {
  const { fixture, events } = scenario();
  const first = fixture.start();
  assert.equal(fixture.start(), first);
  assert.throws(current, /not ready/);
  await first;
  try {
    assert.equal(current(), portalFixture);
    await assert.rejects(scenario().fixture.start(), /already in use/);
    assert.throws(() => service('constructor'), /Unbound/);
    assert.throws(() => replace('missing', {}), /Unbound/);
    const restore = replace('cache', { id: 2 });
    const nested = replace('cache', { id: 3 });
    assert.equal(service('cache').id, 3);
    assert.throws(restore, /reverse order/);
    nested();
    restore();
    restore();
    assert.equal(service('cache').id, 1);
    replace('cache', { id: 4 });
  } finally {
    const closed = fixture.close();
    assert.equal(fixture.close(), closed);
    await closed;
  }
  assert.deepEqual(events, ['create', 'initialize', 'activate', 'bind', 'routes', 'release 1', 'stop', 'pools']);
  assert.throws(current, /not ready/);
  await assert.rejects(fixture.start(), /closed/);
});

for (const failure of ['routes', 'stop', 'pools']) {
  test('cleanup reports ' + failure + ' and retains no published fixture', async () => {
    const { fixture, events } = scenario(failure);
    await fixture.start();
    await assert.rejects(fixture.close(), AggregateError);
    await assert.rejects(fixture.close(), AggregateError);
    assert.deepEqual(events.slice(-4), ['routes', 'release 1', 'stop', 'pools']);
    assert.deepEqual(portalFixture, {});
  });
}

test('missing compiled files fail only in strict mode', () => {
  const { compiledPath } = require('../helpers/compiledCore.cjs');
  const missing = path.join(__dirname, 'src', 'missing-fixture.ts');
  assert.equal(compiledPath(missing, __dirname, false), missing);
  assert.throws(() => compiledPath(missing, __dirname, true), /Missing compiled core file/);
  assert.equal(compiledPath(__filename, __dirname, true), __filename);
});

test('attachment port retains receiver, arguments and rejection identity', async () => {
  const failure = new Error('repository unavailable');
  const repository = {
    async findByOid(...args) { assert.equal(this, repository); return args; },
    async recordAccess() { throw failure; },
  };
  const { findByOid, recordAccess } = attachments(repository);
  assert.deepEqual(await findByOid('oid', { includeDeleted: false }), ['oid', { includeDeleted: false }]);
  await assert.rejects(recordAccess(), error => error === failure);
});

test('contrast covers both thresholds and bounded adjustment', () => {
  const port = new Contrast();
  assert.equal(port.calculateRatio('#000000', '#ffffff'), 21);
  const result = port.validate({ 'body-text-color': '#ffffff', 'heading-text-color': '#ffffff' });
  assert.deepEqual(result.violations.slice(-2).map(v => [v.pair, v.required, v.ratio]),
    [['body-text-on-surface', 4.5, 1], ['heading-text-on-surface', 3, 1]]);
  const adjusted = port.suggestCompliant('#eeeeee', '#ffffff');
  assert.ok(adjusted.newRatio >= 4.5 && adjusted.adjustments > 0 && adjusted.adjustments <= 60);
  assert.throws(() => port.suggestCompliant('invalid', '#ffffff'), /Invalid foreground/);
});

test('cache uses the selected repository, preserves falsy values and drains writes', async () => {
  const { requireCompiledCore } = require('../helpers/compiledCore.cjs');
  requireCompiledCore();
  assert.throws(() => require.resolve('@researchdatabox/redbox-core'), /Comparison import/);
  for (const name of ['CacheService', 'ContrastService', 'AttachmentMetadataService']) {
    assert.throws(() => require.resolve('@researchdatabox/redbox-core/dist/services/' + name + '.js'),
      /Comparison module|Cannot find module/);
  }
  const requireCore = createRequire(require.resolve('@researchdatabox/redbox-core/portal'));
  const { firstValueFrom } = requireCore('rxjs');
  const entries = new Map([['stale', { data: 'expired', ts_added: 0 }]]);
  const repository = {
    async findByName(name) { return entries.get(name); },
    async create(row) { entries.set(row.name, row); },
    async updateByName(name, row) { entries.set(name, row); },
  };
  const errors = [];
  const reader = () => createCache({
    entries: () => repository, config: { appPath: __dirname, custom_cache: { cacheExpiry: 30 } },
    log: { verbose() {}, error(value) { errors.push(value); } },
  });
  const writer = reader();
  const other = reader();
  try {
    await writer.bootstrap();
    await other.bootstrap();
    assert.equal(await firstValueFrom(other.get('stale')), null);
    assert.equal(writer.set('fresh', false), undefined);
    writer.set('stale', null);
    writer.set('invalid', Number.NaN);
    await writer.close();
    assert.equal(await firstValueFrom(other.get('fresh')), false);
    assert.equal(entries.get('stale').data, null);
    assert.equal(entries.has('invalid'), false);
    assert.ok(errors.length > 0);
    await assert.rejects(writer.bootstrap(), /closed/);
    assert.equal(global.sails, undefined);
  } finally { await Promise.all([writer.close(), other.close()]); }
});

test('close during startup waits for the acquired resources before releasing them', async () => {
  const { fixture, events } = scenario();
  const starting = fixture.start();
  const closing = fixture.close();
  await starting;
  await closing;
  assert.deepEqual(events, ['create', 'initialize', 'activate', 'bind', 'routes', 'release 1', 'stop', 'pools']);
});

test('failed host rollback is reported without hiding startup failure or attempting stop twice', async () => {
  let calls = 0;
  const failure = new Error('failed initialization');
  const fixture = session({
    create: async () => ({
      owner: {},
      host: {
        async initialize() { await this.stop().catch(() => {}); throw failure; },
        async stop() { calls++; throw new Error('stop failure'); },
        status: () => ({ stopFailed: true }),
      },
    }),
    bind: assert.fail,
    persistenceStatus: () => ({ pools: 1 }),
  });
  await assert.rejects(fixture.start(), error => error instanceof AggregateError &&
    error.errors[0] === failure && error.errors[1].errors.length === 2);
  await assert.rejects(fixture.close(), AggregateError);
  assert.equal(calls, 1);
  assert.throws(current, /not ready/);
});

test('virtual probes are literal, isolated and revoked on release', () => {
  const { scopedRoutes } = require('../helpers/portalFixture.cjs');
  let release;
  const probes = scopedRoutes(fn => { release = fn; });
  for (const path of ['/readyz', '/csrfToken', '/__fixture/:name', '/__fixture/../login', '/__fixture/*'])
    assert.throws(() => probes.bind(path, assert.fail), /literal/);
  const key = '/__fixture/warning';
  probes.bind(key, value => value);
  assert.throws(() => probes.bind(key, assert.fail), /Invalid/);
  assert.equal(probes.invoke(key, 42), 42);
  probes.unbind(key);
  assert.throws(() => probes.invoke(key), /Unknown/);
  probes.bind(key, assert.fail);
  release();
  assert.throws(() => probes.invoke(key), /closed/);
  assert.throws(() => probes.bind(key, assert.fail), /closed/);
});

test('shared operations dispatch to the selected receiver and honor zero TTL', async () => {
  const { Cache } = require('@researchdatabox/redbox-core/dist/Cache.js');
  const receiver = {
    calls: 0,
    async buildNgAppFileHash() { this.calls++; },
    getLuminance(color) { return color === 'dark' ? 0 : 1; },
    calculateRatio() { this.calls++; return 5; },
  };
  const contrast = new Contrast(receiver);
  assert.equal(contrast.calculateRatio('dark', 'light'), 21);
  assert.equal(contrast.validate({}).valid, true);
  assert.equal(receiver.calls, 5);
  const cache = new Cache({
    entries: () => ({ async findByName() {}, async create(row) { return row; } }),
    config: { appPath: __dirname, custom_cache: { cacheExpiry: 30 } },
    log: { verbose() {}, error: assert.fail },
  }, receiver);
  try {
    await cache.bootstrap();
    assert.equal(receiver.calls, 6);
    cache.set('forever', 'value', 0);
    assert.equal(cache.cache.getTtl('forever'), 0);
    const closing = cache.close();
    assert.equal(cache.close(), closing);
    assert.throws(() => cache.set('late', 'value'), /closed/);
  } finally { await cache.close(); }
});
