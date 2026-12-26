import { oidIndex, oidName } from '../../src/hook-migration/portal-indexes';
import { applyBlockers, blockers } from '../../src/hook-migration/convert';
import { dashboardProof } from '../../src/hook-migration/dashboard-proof';
import { publicationHash } from '../../src/hook-migration/verify';
import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as sinon from 'sinon';
import { generateHookArchetype } from '../../src/templates/hook-archetype';
import { apply, reviewed } from '../../src/hook-migration/apply';
import { planMigration } from '../../src/hook-migration/plan';
import { approvalHashes, dashboardReview } from '../../src/hook-migration/review-inputs';
import { readScenarios } from '../../src/hook-migration/record-runtime';
import { hash, json, publish } from '../../src/hook-migration/files';
import { cutover, gate } from '../../src/hook-migration/cutover';
import { seeds } from '../../src/hook-migration/seed-inventory';
import { sailsPath } from '../../src/hook-migration/sails-path';
import { Capture, Trial, deployment } from '../../src/hook-migration/deployment';

describe('cutover rehearsal evidence', function () {
  this.timeout(90000);
  it('requires exact initialiser evidence for additions and retains reviewed targets', () => {
    const { fingerprint } = require('@researchdatabox/redbox-core/dist/configmodels/DashboardSettings');
    const draft = { searchable: true };
    const review = { tableConfig: { rowConfig: [] }, searchable: false };
    const proof = (rdmp: object, initialised: string[] = []) =>
      dashboardProof('default', 'brand', { workflows: { rdmp } }, { initialised });
    const expected = proof({ draft });
    const seeds = [fingerprint(['brand', ['workflows', 'rdmp', 'review'], review])];
    assert.equal(proof({ draft, review }, seeds), expected);
    assert.notEqual(proof({ draft, review }), expected);
    assert.notEqual(proof({ draft }, seeds), expected);
    assert.notEqual(proof({ draft, review: {} }, seeds), expected);
    assert.notEqual(proof({ draft: {}, review }, seeds), expected);
  });
  it('requires the compiled hook and all declared exports in the package', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'publication-'));
    try {
      const packed = ['package.json', 'dist/index.js'];
      fs.mkdirSync(path.join(root, 'dist'));
      fs.writeFileSync(path.join(root, 'dist/index.js'), 'module.exports = {};');
      const check = (main: string, exports: unknown) => {
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ main, exports }));
        return publicationHash(root, packed);
      };
      assert(check('dist/index.js', { '.': { require: './dist/index.js' } }));
      assert.equal(check('dist/missing.js', './dist/index.js'), null);
      assert.equal(check('dist/index.js', { '.': './dist/missing.js' }), null);
      assert.equal(check('dist/index.js', { '.': './dist/index.js', './other': './dist/missing.js' }), null);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  it('matches rc nesting and shipped direct environment aliases', () => {
    for (const name of [
      'sails_agendaQueue__options__db',
      'SAILS___agendaQueue____options__db__',
      'sails_x_y__a_b',
      'sails__other_key',
    ]) {
      const parsed = require('rc/lib/utils').env('sails_', { [name]: 'test' });
      assert.equal(
        sailsPath(name, seeds.direct).reduce((v, k) => v[k], parsed),
        'test'
      );
    }
    for (const key of [
      'redboxSession_adapter',
      'redboxSession_secret',
      'redboxSession_mongoUrl',
      'agendaQueue_options_collection',
      'agendaQueue_options_db',
    ])
      assert.deepEqual(sailsPath('sails__' + key, seeds.direct), key.split('_'));
  });
  it('requires both recovery proofs and resets the streak on failure', () => {
    const clean = { clean: true, restart: 'recovered', v4Restore: 'working' } as const;
    const failed = { ...clean, clean: false };
    assert(!gate([clean, failed, clean]));
    assert(!gate([clean, clean, failed]));
    assert(gate([failed, clean, clean]));
    assert(!gate([clean, clean].map(r => ({ ...r, restart: 'untested' }))));
  });

  it('counts only final apply blockers after a manual initializer port', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'initializer-'));
    const file = (name: string) => path.join(root, name);
    try {
      fs.cpSync(path.join(__dirname, '../resources/hook-migration/two-step'), root, { recursive: true });
      sinon.stub(require('../../src/hook-migration/discovery'), 'registryVersion').value('5.1.2');
      generateHookArchetype({
        cwd: file('new'),
        packageName: '@org/client',
        hookName: 'client',
        coreVersion: '5.1.2',
        recordStarter: true,
      });
      fs.writeFileSync(
        file('old/index.js'),
        "module.exports=function(sails){return {initialize(done){sails.after(['hook:orm:loaded'],done)}}}"
      );
      fs.mkdirSync(file('new/src/ports'), { recursive: true });
      fs.writeFileSync(file('new/src/ports/init.ts'), 'export default async (sails:any) => {sails.ready = true};');
      const opts = { from: file('old'), to: file('new'), out: file('review'), v4Base: file('base') };
      const plan = file('review/plan.json');
      const log = file('trials.json');
      const interrupted: Trial = {
        startedAt: new Date(Date.now() - 1000).toISOString(),
        finishedAt: new Date().toISOString(),
        manualFixes: null,
        migrationSeconds: null,
        reindexSeconds: null,
        restoreSeconds: null,
        outageSeconds: null,
        restart: 'untested',
        v4Restore: 'untested',
        solrBefore: null,
        solrAfter: null,
        samples: [],
        indexes: [],
        fullSizeRestored: false,
        outboundBlocked: false,
        portalUpgrade: false,
        refreshConfiguredDefinitions: false,
        bootstrapAlways: false,
        environmentReviewed: false,
        secretsConfigured: false,
        definitionsAllBrands: false,
        dashboardPreflight: false,
        adminCustomisations: false,
        allRolePaths: false,
        anonymous: false,
        researcher: false,
        administrator: false,
        attachmentsVerified: false,
        reindexComplete: false,
        dataVerified: false,
        portalVerified: false,
      };
      fs.writeFileSync(log, json({ windowSeconds: null, runs: [interrupted] }));
      const check = () => {
        const { review } = reviewed(plan);
        const expected = applyBlockers(review, false);
        const trial = cutover(plan, log, true).results[0];
        assert.deepEqual(
          new Set(trial.items.filter(item => item.status === 'blocked').map(item => item.id)),
          expected.contributions
        );
        assert.equal(trial.counts.blocked > 0, blockers(review, false).length > 0);
        return trial.counts;
      };
      const initial = planMigration(opts);
      publish(opts.out, initial.reports);
      assert(check().blocked > 0);
      const { id, evidence } = initial.plan.contributions.find(c => c.subject === 'initialize')!;
      fs.writeFileSync(
        file('review/decisions.json'),
        json({ version: 1, decisions: [{ id, evidence, choice: { action: 'manual', target: 'src/ports/init.ts' } }] })
      );
      publish(opts.out, planMigration(opts).reports);
      await apply(plan, false, false);
      const counts = check();
      assert.equal(counts.blocked, 0);
      assert.equal(counts.unverified, 15);
    } finally {
      sinon.restore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('binds two distinct clean trials to an applied plan, preserves edits and fails closed', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cutover-'));
    const file = (name: string) => path.join(root, name);
    const write = (name: string, value: unknown) => fs.writeFileSync(file(name), json(value));
    const date = (seconds: number) => new Date(now + seconds * 1000).toISOString();
    const now = Date.now() - 600000;
    const { auth } = require('@researchdatabox/redbox-core/dist/config/auth.config');
    const grants = auth.rules.map((r: any, i: number) => ({
      brand: 'default',
      role: r.role,
      path: r.path,
      can_read: !!r.can_read,
      can_update: i === 0 ? false : !!r.can_update,
      fingerprint: i.toString(16).padStart(64, '0'),
    }));
    const brandRoles = auth.roles.map((r: any) => ({ brand: 'default', role: r.name }));
    const before: Capture = {
      version: 1,
      server: '9.0.4',
      sourceVersion: '4.6.1',
      capturedAt: date(0),
      brands: ['default'],
      missing: [],
      jobs: ['pending'],
      unverifiedJobs: [],
      rules: grants.map(({ role, path }: any) => ({ role, path })),
      grants,
      brandRoles,
      legacyForms: ['f'.repeat(64)],
      deleted: [{ type: 'rdmp', step: 'draft', count: 1 }],
      unbrandedForms: 1,
      duplicateFormNames: 0,
      dashboardOverrides: ['a'.repeat(64)],
      dashboards: [{ collection: 'dashboardtype', id: 'a'.repeat(64), contents: 'b'.repeat(64) }],
      records: [{ type: 'rdmp', step: 'draft', count: 2 }],
      disabledSchedules: ['MoveCompletedJobsToHistory'],
      buckets: [{ bucket: 'fs', chunks: 0, count: 0, bytes: 0, fingerprint: '1'.repeat(64) }],
      attachments: { store: 'fs', count: 0, bytes: 0 },
      collections: [
        'brandingconfig',
        'dashboardtype',
        'role',
        'pathrule',
        'agendaJobs',
        'recordtype',
        'workflowstep',
        'deletedrecord',
        'record',
        'fs.files',
        'fs.chunks',
      ].map(name => ({
        store: name === 'deletedrecord' || name.startsWith('fs.') || name === 'record' ? 'storage' : 'portal',
        name,
        count:
          name === 'pathrule'
            ? grants.length
            : name === 'role'
              ? brandRoles.length
              : name === 'record'
                ? 2
                : name.startsWith('fs.')
                  ? 0
                  : 1,
        indexes: [
          {
            definitionHash: 'c'.repeat(64),
            name: '_id_',
            keys: [['_id', 1]],
            unique: false,
            partial: false,
            hidden: false,
            sparse: false,
            ttl: null,
            collation: false,
          },
        ],
      })),
    };
    try {
      fs.cpSync(path.join(__dirname, '../resources/hook-migration/two-step'), root, { recursive: true });
      sinon.stub(require('../../src/hook-migration/discovery'), 'registryVersion').value('5.1.2');
      generateHookArchetype({
        cwd: file('new'),
        packageName: '@org/client',
        hookName: 'client',
        coreVersion: '5.1.2',
        recordStarter: true,
      });
      write('before.json', before);
      fs.writeFileSync(file('names'), 'sails_vocab__nonAnds__campus__url');
      const opts = {
        from: file('old'),
        to: file('new'),
        out: file('review'),
        v4Base: file('base'),
        liveInventory: file('before.json'),
        envNames: file('names'),
      };
      publish(opts.out, planMigration(opts).reports);
      const unsupported = cutover(file('review/plan.json'));
      assert.match(unsupported.markdown, /NO_V5_READER/);
      assert.match(unsupported.markdown, /no confirmed v5 equivalent/);
      fs.writeFileSync(file('names'), 'sails__agendaQueue_options_db sails__redboxSession_adapter');
      fs.writeFileSync(
        file('base/config/retired.js'),
        "exports.form={forms:{retired:{fields:[{class:'TextField',definition:{name:'retired'}}]}}};"
      );
      const { id, evidence } = planMigration(opts).plan.retention.find(r => r.form === 'retired')!;
      write('review/decisions.json', {
        version: 1,
        decisions: [{ id, evidence, choice: { action: 'drop-form', reason: 'retired' } }],
      });
      const { reports } = planMigration(opts);
      publish(opts.out, reports);
      const plan = file('review/plan.json');
      await apply(plan, false, false);
      const compiled = file('new/dist/index.js');
      fs.mkdirSync(path.dirname(compiled), { recursive: true });
      fs.writeFileSync(compiled, 'module.exports = {};');
      const context = reviewed(plan);
      const log = file('trials.json');
      assert(!cutover(plan).ready);
      const scenarios = [
        { type: 'rdmp', from: 'draft', allowed: 'Admin', denied: 'Guest', locked: 'reserved', invalid: 'title' },
      ];
      write('review/record-scenarios.json', scenarios);
      const resolutions = {
        captureFingerprints: { default: 'a'.repeat(64) },
        acceptedFindingIdsByBrand: { default: ['mandatory'] },
        replacements: [],
      };
      fs.mkdirSync(file('review/dashboard-review'));
      write('review/dashboard-review/resolutions.json', resolutions);
      const report = [
        {
          brand: { name: 'default', id: 'example' },
          alreadyMigrated: false,
          conversion: {
            inputFingerprint: resolutions.captureFingerprints.default,
            targets: [],
            data: { schemaVersion: 1, workflows: {} },
            findings: [{ severity: 'resolution', id: 'mandatory' }],
          },
        },
      ];
      const reviewedPlan = context.review.plan;
      assert.equal(approvalHashes(reviewedPlan).dashboardHash, null);
      write('review/dashboard-review/report.json', report);
      for (const patch of [
        { acceptedFindingIdsByBrand: { default: [] } },
        { captureFingerprints: { default: 'b'.repeat(64) } },
      ]) {
        write('review/dashboard-review/resolutions.json', { ...resolutions, ...patch });
        assert.equal(approvalHashes(reviewedPlan).dashboardHash, null);
      }
      write('review/dashboard-review/resolutions.json', resolutions);
      const migration = dashboardReview(reviewedPlan)!.expected.get('default')!;
      const config = { collection: 'dashboardconfiguration', id: '3'.repeat(64), contents: '4'.repeat(64), migration };
      const post = {
        ...before,
        dashboards: [...before.dashboards!, config],
        collections: [...before.collections, { ...before.collections[0], name: 'dashboardconfiguration' }],
      };
      const verifiedPublication = publicationHash(file('new'));
      const runs: Trial[] = [];
      const check = () => {
        write('trials.json', { windowSeconds: 100, runs });
        return cutover(plan, log);
      };
      for (const i of [1, 2]) {
        const offset = i * 120;
        // Synthetic unit inputs only. No customer run is attested by this fixture.
        write(i + '.verify.json', {
          operation: 'verify',
          hook: 'verified (config)',
          code: 'registration checks passed',
          presentation: 'offline checks passed',
          runtime: 'enforced record checks passed',
          data: 'sample round trips passed',
          issues: context.review.plan.live!.portal.blockers,
          portal: context.review.plan.live!.portal,
          missingProbes: [],
          readiness: 'blocked pending restored portal checks',
          structural: { passed: 2, failed: 0, issues: {} },
          business: { passed: 2, failed: 0, unresolved: 0, issues: {} },
          malformed: 0,
          unmapped: 0,
          unresolved: 0,
          receipt: {
            ...approvalHashes(context.review.plan),
            scenarioHash: hash(json(readScenarios(file('review/record-scenarios.json')))),
            planHash: context.planHash,
            destinationHash: context.review.plan.destinationHash,
            publicationHash: verifiedPublication,
            verifiedAt: date(offset + 20),
            hook: true,
            data: true,
          },
        });
        write(i + '.post.json', { ...post, jobs: [], capturedAt: date(offset + 60) });
        runs.push({
          startedAt: date(offset),
          finishedAt: date(offset + 90),
          fullSizeRestored: true,
          outboundBlocked: true,
          manualFixes: 0,
          migrationSeconds: 20,
          reindexSeconds: 20,
          outageSeconds: 50,
          restoreSeconds: 30,
          restart: i === 1 ? 'recovered' : 'untested',
          v4Restore: i === 2 ? 'working' : 'untested',
          solrBefore: '8.1.1',
          solrAfter: '9.1.0',
          portalUpgrade: true,
          refreshConfiguredDefinitions: true,
          bootstrapAlways: false,
          environmentReviewed: true,
          secretsConfigured: true,
          definitionsAllBrands: true,
          dashboardPreflight: true,
          adminCustomisations: true,
          allRolePaths: true,
          anonymous: true,
          researcher: true,
          administrator: true,
          attachmentsVerified: true,
          reindexComplete: true,
          queueStoreReviewed: true,
          dataVerified: true,
          portalVerified: true,
          indexes: [],
          samples: [{ type: 'rdmp', step: 'draft', open: true, save: true, download: true }],
        });
        const result = check();
        assert.equal(result.ready, i === 2, result.markdown);
        assert.match(result.markdown, /sails__agendaQueue_options_db → agendaQueue.options.db /);
        assert.match(result.markdown, /sails__redboxSession_adapter → redboxSession.adapter /);
        assert.match(result.markdown, /Disabled unlocked recurring schedules — MoveCompletedJobsToHistory/);
        assert.equal(result.results[0].counts.intentionallyExcluded, 1);
      }
      const complete = [1, 2].map(i => JSON.parse(fs.readFileSync(file(i + '.verify.json'), 'utf8')));
      fs.renameSync(compiled, file('held.js'));
      assert.equal(publicationHash(file('new')), null);
      complete.forEach((v, i) =>
        write(i + 1 + '.verify.json', { ...v, receipt: { ...v.receipt, publicationHash: null } })
      );
      const uncompiled = check();
      assert(!uncompiled.ready);
      assert.match(uncompiled.markdown, /COMPILED_PUBLICATION_REQUIRED/);
      for (const trial of uncompiled.results) {
        assert.equal(trial.counts.blocked, 0);
        assert.equal(trial.counts.unverified, context.review.plan.contributions.length);
      }
      complete.forEach((v, i) => write(i + 1 + '.verify.json', v));
      fs.renameSync(file('held.js'), compiled);
      fs.writeFileSync(compiled, 'module.exports = {old:true};');
      const stale = check();
      assert(!stale.ready && stale.results.every(result => result.issues.includes('STALE_DIST')));
      fs.writeFileSync(compiled, 'module.exports = {};');
      write('review/record-scenarios.json', [{ ...scenarios[0], denied: 'Researcher' }]);
      assert(!check().ready);
      write('review/record-scenarios.json', scenarios);
      write('review/dashboard-review/resolutions.json', {
        ...resolutions,
        acceptedFindingIdsByBrand: { default: ['changed'] },
      });
      assert(!check().ready);
      write('review/dashboard-review/resolutions.json', resolutions);
      write('review/index-decisions.json', [
        { name: 'legacy', decision: 'retain', approved: true, reproduced: false, rollbackTested: true },
      ]);
      assert(!check().ready);
      write('review/index-decisions.json', []);
      assert(check().ready);

      const withOid = (base: Capture, unique: boolean): Capture => {
        const capture = structuredClone(base);
        capture.duplicateOidGroups = 0;
        capture.jobs = [];
        const record = capture.collections.find(c => c.store === 'storage' && c.name === 'record')!;
        if ('indexes' in record) record.indexes.push(oidIndex(unique) as (typeof record.indexes)[number]);
        return capture;
      };
      const oldStore = withOid(before, false);
      const newStore = withOid(post as Capture, true);
      const approved: Trial['indexes'][number] = {
        name: oidName,
        collection: 'storage.record',
        decision: 'replace',
        replacement: oidName,
        reproduced: true,
        approved: true,
        rollbackTested: true,
        rollback: 'restore-v4-backup',
      };
      const compareOid = (indexes: Trial['indexes'], source = oldStore, target = newStore) =>
        deployment(source, target, { ...runs[0], indexes }, undefined, dashboardReview(reviewedPlan)!.expected);
      assert.deepEqual(compareOid([approved]), []);
      assert(compareOid([]).includes('INDEX_DECISIONS'));
      assert(compareOid([{ ...approved, rollback: undefined }]).includes('INDEX_DECISIONS'));
      assert(compareOid([approved], { ...oldStore, duplicateOidGroups: 1 }).includes('INDEX_DECISIONS'));
      assert(compareOid([approved], oldStore, withOid(post as Capture, false)).includes('INDEX_DECISIONS'));
      assert.deepEqual(compareOid([], withOid(before, true)), []);

      const legacy = {
        name: 'legacy',
        unique: true,
        keys: [['name', 1]],
        partial: false,
        sparse: false,
        hidden: false,
        ttl: null,
        collation: false,
        definitionHash: 'd'.repeat(64),
        definition: { v: 2, name: 'legacy', key: { name: 1 }, unique: true },
      };
      const withIndex = (index: object, base = before): Capture => ({
        ...base,
        jobs: [],
        collections: [
          ...base.collections,
          { store: 'portal', name: 'form', count: 1, indexes: [index] },
        ] as Capture['collections'],
      });
      for (const replacement of ['legacy', 'scoped']) {
        const run: Trial = {
          ...runs[0],
          indexes: [
            {
              name: 'legacy',
              decision: 'replace',
              approved: true,
              reproduced: true,
              rollbackTested: true,
              replacement,
            },
          ],
        };
        const valid = {
          ...legacy,
          name: replacement,
          definition: undefined,
          keys: [
            ['name', 1],
            ['branding', 1],
          ],
        };
        const compare = (index: object) =>
          deployment(
            withIndex(legacy),
            withIndex(index, post as Capture),
            run,
            undefined,
            dashboardReview(reviewedPlan)!.expected
          );
        assert.deepEqual(compare(valid), []);
        for (const patch of [
          { unique: false },
          { partial: true },
          { sparse: true },
          {
            keys: [
              ['branding', 1],
              ['name', 1],
            ],
          },
        ])
          assert(compare({ ...valid, ...patch }).includes('INDEX_DECISIONS'));
      }
      for (const patch of [
        { manualFixes: 1 },
        { queueStoreReviewed: false },
        { migrationSeconds: null },
        { solrAfter: null },
        { restoreSeconds: 101 },
        { restoreSeconds: 50 },
        { restart: 'failed' },
        { administrator: false },
        { adminCustomisations: false },
        { outageSeconds: 101 },
        { outboundBlocked: false },
        { fullSizeRestored: false },
        { anonymous: false },
        { samples: [] },
        { bootstrapAlways: true },
        { v4Restore: 'untested' },
        { startedAt: runs[0].startedAt },
      ]) {
        const saved = runs[1];
        runs[1] = { ...saved, ...patch } as Trial;
        assert(!check().ready);
        runs[1] = saved;
      }
      const changed = structuredClone(post.collections);
      if ('indexes' in changed[0]) changed[0].indexes[0].definitionHash = 'e'.repeat(64);
      for (const patch of [
        { dashboards: [{ ...before.dashboards![0], contents: 'd'.repeat(64) }, config] },
        { dashboards: before.dashboards, collections: before.collections },
        { dashboards: [...before.dashboards!, { ...config, migration: undefined }] },
        { dashboards: [...before.dashboards!, { ...config, migration: '5'.repeat(64) }] },
        { collections: changed },
        { buckets: [] },
        { buckets: [{ ...before.buckets![0], chunks: 1 }] },
        { buckets: [{ ...before.buckets![0], fingerprint: '3'.repeat(64) }] },
        { capturedAt: date(250) },
        { deleted: [] },
        { legacyForms: [], unbrandedForms: 0 },
        { grants: grants.slice(1) },
        { grants: [{ ...grants[0], can_update: true }, ...grants.slice(1)] },
        { dashboardOverrides: [] },
        { dashboards: [] },
        { records: [] },
        { jobs: ['pending'] },
        { collections: [] },
      ]) {
        write('2.post.json', { ...post, jobs: [], capturedAt: date(300), ...patch });
        assert(!check().ready);
      }
      write('2.post.json', { ...post, jobs: [], capturedAt: date(300) });
      const good = JSON.parse(fs.readFileSync(file('2.verify.json'), 'utf8'));
      for (const patch of [
        { issues: ['RECORD_REVIEW'] },
        { issues: ['RUNTIME_RECORD_VALIDATION_UNTESTED'] },
        { missingProbes: ['missing'] },
        { business: { ...good.business, passed: 0 } },
        { business: { ...good.business, passed: 1 } },
      ]) {
        write('2.verify.json', { ...good, ...patch });
        assert(!check().ready);
      }
      write('2.verify.json', {
        receipt: { hook: true, data: true, planHash: 'wrong', destinationHash: 'wrong', verifiedAt: date(300) },
      });
      assert(!check().ready);
      write('trials.json', { runs, token: 'never-print-this' });
      assert(!cutover(plan, log).markdown.includes('never-print-this'));
      fs.writeFileSync(file('review/cutover.md'), 'operator notes');
      assert.throws(check);
      assert.equal(fs.readFileSync(file('review/cutover.md'), 'utf8'), 'operator notes');
    } finally {
      sinon.restore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
