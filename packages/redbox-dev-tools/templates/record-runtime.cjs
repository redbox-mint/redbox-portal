// Runs inside the disposable portal. Never echo exceptions or record values.
'use strict';
const assert = require('node:assert/strict');
const { text } = require('node:stream/consumers');
const { firstValueFrom } = require('rxjs');
const sails = require('sails');
const { generateAllShims, createRecordSaveContext } = require('@researchdatabox/redbox-core');

async function lift() {
  const { recordContractContributorState } = await generateAllShims(process.cwd());
  const options = {
    recordContractContributorState,
    hooks: { grunt: false },
    log: { level: 'silent' },
    datastores: {
      mongodb: { url: 'mongodb://mongodb:27017/redbox-portal' },
      redboxStorage: { url: 'mongodb://mongodb:27017/redbox-storage' },
    },
    vocab: { bootstrapRvaImports: false },
    bootstrapTimeout: 120000,
    session: { secret: 'disposable-record-rehearsal' },
    sockets: { onlyAllowOrigins: ['http://localhost:1337'] },
    security: { csrf: false },
  };
  await new Promise((resolve, reject) => sails.lift(options, e => (e ? reject(e) : resolve())));
}

function isolated(sample, brand, step) {
  const copy = structuredClone(sample.snapshot);
  delete copy.id;
  delete copy._id;
  copy.redboxOid = require('node:crypto').randomUUID();
  copy.metaMetadata.brandId = brand.id;
  copy.authorization ??= step.config.authorization;
  return copy;
}

async function exercise({ records, cases }) {
  const brand = BrandingService.getDefault();
  const actor = role => ({ username: 'rehearsal-' + role, roles: [RolesService.getRole(brand, role)] });
  for (const scenario of cases) {
    const { type, from, to, allowed, denied, operation, locked, invalid } = scenario;
    const definition = await firstValueFrom(RecordTypesService.get(brand, type));
    assert.equal(definition.definitionSettings.enforceFormWritePolicy, true);
    const target = to ? await firstValueFrom(WorkflowStepsService.get(definition, to)) : undefined;
    const creator = actor(allowed);
    assert(creator.roles[0] && actor(denied).roles[0]);
    const samples = records.filter(r => r.type === type && r.step === from);
    assert(samples.length);
    if (sails.config.workflow[type][from].starting) {
      const starting = samples.find(r => !r.deleted && sails.config.workflow[type][r.step]?.starting === true);
      assert(starting);
      const fresh = {
        metadata: structuredClone(starting.snapshot.metadata),
        metaMetadata: { type, brandId: brand.id, form: starting.form, attachmentFields: [] },
      };
      const createCheck = await RecordValidationService.resolve({
        candidate: { ...fresh, workflow: { stage: starting.step } },
        writeKind: 'create',
        targetStep: starting.step,
        actor: { authenticated: true, roles: [allowed] },
      });
      assert.equal(createCheck.mode, 'enforce');
      assert.equal(createCheck.shouldBlock, false);
      const created = await RecordsService.create(brand, fresh, definition, creator, true, true);
      assert.equal(created.outcome, 'saved');
      const persisted = await RecordsService.getMeta(String(created.oid));
      const expected = { ...starting.snapshot.metadata };
      if (sails.config.jsonld.addJsonLdContext)
        expected['@context'] = sails.config.jsonld.contexts[starting.form] ?? null;
      assert.deepEqual(persisted.metadata, expected);
    }
    for (const sample of samples) {
      const step = await firstValueFrom(WorkflowStepsService.get(definition, sample.step));
      assert.equal(step.config.form, sample.form);
      const form = await firstValueFrom(FormsService.getFormByName(sample.form, true, brand.id));
      const rule = form.configuration.metadataWritePolicy?.[locked];
      assert(rule?.readOnly || (rule?.editRoles && !rule.editRoles.includes(allowed)));
      const snapshot = isolated(sample, brand, step);
      const user = actor(allowed);
      // Only the isolated in-memory actor takes on the reviewed record identity.
      if (scenario.actorSource) {
        const editors = snapshot.authorization?.edit;
        const username =
          scenario.actorSource === 'creator'
            ? snapshot.metaMetadata.createdBy
            : Array.isArray(editors)
              ? editors[0]
              : undefined;
        assert(typeof username === 'string' && username.trim());
        user.username = username;
      }
      const oid = snapshot.redboxOid;
      const model = sample.deleted ? sails.models.deletedrecord : sails.models.record;
      if (sample.deleted) {
        await model.create({ redboxOid: oid, brandId: brand.id, deletedRecordMetadata: snapshot });
        assert.equal((await RecordsService.restoreRecord(oid, user, brand)).outcome, 'saved');
      } else await model.create(snapshot);
      const read = () => RecordsService.getMeta(oid);
      const check = async stage => {
        const stored = await read();
        assert.equal(stored.workflow.stage, stage);
        const expected = { ...sample.snapshot.metadata };
        // Only an actual transition sets the destination JSON-LD context.
        // Mongo stores the absent context mapping as null.
        if (stage !== sample.step && sails.config.jsonld.addJsonLdContext)
          expected['@context'] = sails.config.jsonld.contexts[target.config.form] ?? null;
        assert.deepEqual(stored.metadata, expected);
      };
      await check(sample.step);
      assert.equal(RecordsService.hasEditAccess(brand, user, user.roles, await read()), true);
      const resolve = async (role, transition, bad = false, named = transition) => {
        const candidate = await read();
        if (transition) {
          candidate.workflow.stage = to;
          candidate.metaMetadata.form = target.config.form;
        }
        if (bad) candidate.metadata[invalid] = '';
        const result = await RecordValidationService.resolve({
          candidate,
          writeKind: transition ? 'transition' : 'update',
          currentStep: sample.step,
          ...(transition ? { targetStep: to, validationOperation: operation } : {}),
          ...(!transition && named ? { validationOperation: operation } : {}),
          actor: { authenticated: true, roles: [role] },
        });
        assert.equal(result.mode, 'enforce');
        assert.equal(result.shouldBlock, bad || role === denied);
        if (bad) assert(result.blockingErrors.length);
      };
      await resolve(allowed, false);
      const save = async (record, who) => RecordsService.updateMeta(brand, oid, record, who, true, true);
      assert.equal((await save(await read(), user)).outcome, 'saved');
      await check(sample.step);
      const changed = await read();
      changed.metadata[locked] = 'rehearsal-' + oid;
      assert.equal((await save(changed, user)).outcome, 'saved');
      await check(sample.step);

      if (!to) {
        const other = actor(denied);
        if (!operation) assert.equal(RecordsService.hasEditAccess(brand, other, other.roles, await read()), false);
        await resolve(allowed, false, false, true);
        await resolve(allowed, false, true, true);
        const ctx = createRecordSaveContext({
          operation: 'update',
          routeFamily: 'internal',
          validationOperation: operation,
        });
        if (operation) {
          await resolve(denied, false, false, true);
          const deniedSave = await RecordsService.updateMeta(
            brand,
            oid,
            await read(),
            other,
            true,
            true,
            {},
            undefined,
            ctx
          );
          assert.equal(deniedSave.outcome, 'not-saved');
          await check(from);
        }
        for (const bad of [true, false]) {
          const candidate = await read();
          if (bad) candidate.metadata[invalid] = '';
          const result = await RecordsService.updateMeta(brand, oid, candidate, user, true, true, {}, undefined, ctx);
          assert.equal(result.outcome, bad ? 'not-saved' : 'saved');
          await check(from);
        }
        continue;
      }
      for (const [role, bad] of [
        [denied, false],
        [allowed, true],
        [allowed, false],
      ]) {
        await resolve(role, true, bad);
        const candidate = await read();
        if (bad) candidate.metadata[invalid] = '';
        const ctx = createRecordSaveContext({
          operation: 'transition',
          routeFamily: 'internal',
          targetStep: to,
          validationOperation: operation,
        });
        const result = await RecordsService.updateMeta(
          brand,
          oid,
          candidate,
          role === allowed ? user : actor(role),
          true,
          true,
          target,
          undefined,
          ctx
        );
        const accepted = role === allowed && !bad;
        assert.equal(result.outcome, accepted ? 'saved' : 'not-saved');
        await check(accepted ? to : from);
      }
    }
  }
}
// Diagnostic only. Change mode on the disposable database, preserving operation policy.
async function diagnose({ records, cases }) {
  const brand = BrandingService.getDefault();
  const counts = new Map();
  for (const type of new Set(records.map(r => r.type))) {
    const definition = await firstValueFrom(RecordTypesService.get(brand, type));
    const policy = structuredClone(definition.recordValidation ?? {});
    policy.mode = 'shadow';
    for (const op of Object.values(policy.operations ?? {})) op.mode = 'shadow';
    await RecordType.update({ id: definition.id }).set({ recordValidation: policy });
  }
  for (const record of records) {
    const { type, step } = record;
    const probes = cases.filter(c => c.type === type && c.from === step);
    if (!probes.length) {
      const key = JSON.stringify(['update', 'uncovered']);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      continue;
    }
    const operations = [
      { operation: 'update', allowed: probes[0].allowed, unnamed: true },
      ...probes.filter(c => c.operation),
    ];
    if (sails.config.workflow[type][step].starting)
      operations.push({ operation: 'create', allowed: probes[0].allowed, unnamed: true });
    for (const { operation, allowed, to, unnamed } of operations) {
      const writeKind = to ? 'transition' : operation === 'create' ? 'create' : 'update';
      const candidate = isolated(record, brand, sails.config.workflow[type][step]);
      if (to) {
        candidate.workflow.stage = to;
        candidate.metaMetadata.form = sails.config.workflow[type][to].config.form;
      }
      const result = await RecordValidationService.resolve({
        candidate,
        writeKind,
        currentStep: step,
        targetStep: to ?? (writeKind === 'create' ? step : undefined),
        validationOperation: unnamed ? undefined : operation,
        actor: { authenticated: true, roles: [allowed] },
      });
      assert.equal(result.mode, 'shadow');
      const issues = result.blockingErrors.map(issue =>
        ['required', 'pattern', 'minLength', 'maxLength', 'email', 'regex'].includes(issue.class)
          ? issue.class
          : 'blocking-validator'
      );
      if (result.status !== 'resolved') issues.push('unresolved');
      for (const rule of new Set(issues)) {
        const key = JSON.stringify([operation, rule]);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
  }
  return [...counts].map(([key, count]) => {
    const [operation, rule] = JSON.parse(key);
    return { operation, rule, count };
  });
}

async function run() {
  const samples = JSON.parse(await text(process.stdin));
  await lift();
  if (samples.diagnosticShadow) {
    const counts = await diagnose(samples);
    await new Promise(resolve => process.stdout.write('\nREDBOX_SHADOW ' + JSON.stringify(counts) + '\n', resolve));
  } else await exercise(samples);
}

module.exports = { lift, exercise, diagnose };
if (require.main === module)
  run().then(
    () => process.exit(0),
    () => process.exit(1)
  );
