// Runs inside the disposable portal. Never echo exceptions or record values.
'use strict';
const assert = require('node:assert/strict');
const { text } = require('node:stream/consumers');
const { firstValueFrom } = require('rxjs');
const sails = require('sails');
const { generateAllShims } = require('@researchdatabox/redbox-core');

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

// Every probe exercises the implicit save and its explicit browser submission.
// A starting form can submit before an oid exists as well as after the first save.
function submissions(probe) {
  const { type, from, operation, to } = probe;
  const writes = [{ writeKind: 'update' }];
  if (operation || to) writes.push({ writeKind: to ? 'transition' : 'update', operation, to });
  if (sails.config.workflow[type][from].starting)
    writes.push(...writes.map(write => ({ ...write, writeKind: 'create' })));
  return writes;
}

async function coverage({ records, cases }) {
  const brand = BrandingService.getDefault();
  for (const type of new Set(records.map(r => r.type))) {
    const probes = cases.filter(c => c.type === type);
    const definition = await firstValueFrom(RecordTypesService.get(brand, type));
    const steps = await firstValueFrom(WorkflowStepsService.getAllForRecordTypeIncludingHidden(definition));
    assert(steps.length);
    const guards = definition.workflowGuards?.transitions;
    for (const [from, targets] of Object.entries(guards ?? {}))
      for (const to of Object.keys(targets)) assert(probes.some(p => p.from === from && p.to === to));
    for (const step of steps) {
      const from = step.name;
      assert.equal(!!step.starting, !!sails.config.workflow[type][from].starting);
      const sample = records.find(r => r.type === type && r.step === from && !r.deleted);
      const sources = probes.filter(c => c.from === from);
      assert(sample && sources.length);
      const form = await firstValueFrom(FormsService.getFormByName(sample.form, true, brand.id));
      const declared = form.configuration.validationOperations ?? {};
      // Discovery is actor-filtered. Include restricted operations even when a
      // submitted probe omitted their role. Actual saves use one real role each.
      const roles = [
        ...new Set([...probes.map(c => c.allowed), ...Object.values(declared).flatMap(p => p.roles ?? [])]),
      ];
      const candidate = isolated(sample, brand, step);
      const discover = (writeKind, targetStep) =>
        RecordValidationService.discoverOperations({
          candidate,
          writeKind,
          targetStep,
          canEdit: true,
          actor: { authenticated: true, roles },
          authorizedTargetSteps: targetStep ? [targetStep] : [],
        });
      // Ask for each exact form separately. Merged discovery loses the distinction
      // between a base operation and a same-named operation on another form.
      for (const kind of step.starting ? ['update', 'create'] : ['update']) {
        const base = await discover(kind);
        const names = new Set(base.map(op => op.name));
        for (const name of Object.keys(declared)) assert(names.has(name));
        for (const name of names) {
          if (!declared[name]?.allowedTargetSteps?.length) assert(sources.some(p => p.operation === name && !p.to));
        }
      }
      // Core discovery checks target policies, but has no source guard map.
      // A base save with unrestricted targets does not declare a reverse edge.
      if (!steps.some(source => source.name !== from && (!guards || guards[source.name]?.[from]))) continue;
      const transitions = await discover('transition', from);
      const incoming = probes.filter(p => p.to === from);
      for (const op of transitions)
        if (declared[op.name]?.allowedTargetSteps?.includes(from)) assert(incoming.some(p => p.operation === op.name));
      for (const p of incoming) {
        if (!p.operation) continue;
        assert(transitions.some(op => op.name === p.operation));
        if (sails.config.workflow[type][p.from].starting) {
          const firstSaves = await discover('create', from);
          assert(firstSaves.some(op => op.name === p.operation));
        }
      }
    }
  }
}

async function browser(brand, type, user, body, { operation, to }, oid) {
  const { Controllers } = require('@researchdatabox/redbox-core/dist/controllers/RecordController');
  const controller = Object.create(Controllers.Record.prototype);
  controller.recordsService = RecordsService;
  controller.getApiVersion = () => '2.0';
  const call = (method, params, query, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = {
        body: method === 'getForm' ? {} : structuredClone(body),
        user,
        session: { branding: brand.name, portal: 'main' },
        options: { locals: { portal: 'main' } },
        headers,
        params,
        query,
        param: key => params[key] ?? query[key],
      };
      controller.sendResp = (_req, _res, envelope) => resolve(envelope);
      Promise.resolve(controller[method](req, {})).catch(reject);
    });
  const opened = await call('getForm', { name: type, oid }, { edit: 'true', rowEdits: 'true' });
  const { formFingerprint, entityTag, formName } = opened.meta ?? {};
  const headers = {
    ...(formFingerprint ? { 'x-redbox-form-fingerprint': formFingerprint } : {}),
    ...(entityTag ? { 'if-match': entityTag } : {}),
  };
  return call(
    oid ? 'update' : 'create',
    oid ? { oid } : { recordType: type },
    {
      ...(oid ? { formSave: 'true', formName } : {}),
      ...(operation ? { operation } : {}),
      ...(to ? { targetStep: to } : {}),
    },
    headers
  );
}

async function validation(candidate, from, write, role) {
  const { writeKind, operation, to } = write;
  if (to) {
    candidate.workflow.stage = to;
    candidate.metaMetadata.form = sails.config.workflow[candidate.metaMetadata.type][to].config.form;
  }
  return RecordValidationService.resolve({
    candidate,
    writeKind,
    currentStep: writeKind === 'create' ? undefined : from,
    targetStep: to,
    validationOperation: operation,
    actor: { authenticated: true, roles: [role] },
  });
}

async function enforce(candidate, scenario, write) {
  const { allowed, denied, invalid, from } = scenario;
  const resolve = async (role, bad = false) => {
    const copy = structuredClone(candidate);
    if (bad) copy.metadata[invalid] = '';
    const result = await validation(copy, from, write, role);
    assert.equal(result.mode, 'enforce');
    return result;
  };
  const valid = await resolve(allowed);
  assert.equal(valid.status, 'resolved');
  assert.equal(valid.shouldBlock, false);
  const roles = valid.resolved.operationPolicy?.roles;
  if (roles) {
    assert(!roles.includes(denied));
    const refusal = await resolve(denied);
    assert.equal(refusal.shouldBlock, true);
    assert(refusal.diagnostics.some(d => d.code === 'record-validation-operation-role-unauthorized'));
  }
  const bad = await resolve(allowed, true);
  assert.equal(bad.status, 'resolved');
  // Core has already evaluated the effective groups, including conditional
  // membership and operation overrides. A draft may accept the empty field.
  const blocks = bad.blockingErrors.length > 0;
  assert.equal(bad.shouldBlock, blocks);
  return { restricted: !!roles, blocks };
}

const saved = reply => assert.equal(reply.meta?.outcome ?? reply.status, 'saved');

async function exercise(samples) {
  await coverage(samples);
  await exerciseProbes(samples);
}

class NoBlockingProbe extends Error {}

async function exerciseProbes({ records, cases }) {
  let checkedBlockingValidator = false;
  const brand = BrandingService.getDefault();
  // Use the lifted version's own brand-role and condition evaluation.
  const { Services } = require('@researchdatabox/redbox-core/dist/services/RecordsService');
  const guards = Object.create(Services.Records.prototype);
  const actor = role => ({ username: 'rehearsal-' + role, roles: [RolesService.getRole(brand, role)] });
  for (const scenario of cases) {
    const { type, from, to, allowed, denied, operation, invalid } = scenario;
    const definition = await firstValueFrom(RecordTypesService.get(brand, type));
    assert.equal(definition.definitionSettings.enforceFormWritePolicy, true);
    const target = to ? await firstValueFrom(WorkflowStepsService.get(definition, to)) : undefined;
    const creator = actor(allowed);
    assert(creator.roles[0] && actor(denied).roles[0]);
    const samples = records.filter(r => r.type === type && r.step === from);
    assert(samples.length);
    const writes = submissions(scenario);
    for (const write of writes.filter(w => w.writeKind === 'create')) {
      const starting = samples.find(r => !r.deleted);
      assert(starting);
      const fresh = isolated(starting, brand, sails.config.workflow[type][from]);
      const { restricted, blocks } = await enforce(fresh, scenario, write);
      const create = (who, data) => browser(brand, type, who, data, write);
      const before = await sails.models.record.count();
      if (restricted || (write.to && !RecordsService.hasTransitionRoleAuthorization(target, actor(denied), brand)))
        assert.equal((await create(actor(denied), fresh.metadata)).status, 403);
      else if (blocks) {
        // An edit-denied actor can still create when no create restriction applies.
        const invalidCreate = await create(actor(denied), { ...fresh.metadata, [invalid]: '' });
        assert.equal(invalidCreate.meta?.outcome, 'not-saved');
      }
      assert.equal(await sails.models.record.count(), before);
      const created = await create(creator, fresh.metadata);
      assert.equal(created.status === 403 ? 403 : created.meta?.outcome, 'saved');
      const empty = await create(creator, { ...fresh.metadata, [invalid]: '' });
      if (blocks) {
        assert.equal(empty.meta?.outcome, 'not-saved');
        assert.equal(empty.status, 400);
        checkedBlockingValidator = true;
      } else saved(empty);
      assert.equal(await sails.models.record.count(), before + (blocks ? 1 : 2));
      const persisted = await RecordsService.getMeta(String(created.meta.oid));
      assert.equal(persisted.workflow.stage, write.to ?? from);
      const expected = { ...starting.snapshot.metadata };
      if (sails.config.jsonld.addJsonLdContext)
        expected['@context'] = sails.config.jsonld.contexts[write.to ? target.config.form : starting.form] ?? null;
      assert.deepEqual(persisted.metadata, expected);
    }
    for (const sample of samples) {
      const step = await firstValueFrom(WorkflowStepsService.get(definition, sample.step));
      assert.equal(step.config.form, sample.form);
      const form = await firstValueFrom(FormsService.getFormByName(sample.form, true, brand.id));

      const snapshot = isolated(sample, brand, step);
      const resolveActor = probe => {
        const user = actor(probe.allowed);
        if (probe.actorSource) {
          const editors = snapshot.authorization?.edit;
          const username =
            probe.actorSource === 'creator'
              ? snapshot.metaMetadata.createdBy
              : Array.isArray(editors)
                ? editors[0]
                : undefined;
          assert(typeof username === 'string' && username.trim());
          user.username = username;
        }
        return user;
      };
      const user = resolveActor(scenario);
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
      for (const write of writes.filter(w => w.writeKind !== 'create')) {
        const save = (who, body) => browser(brand, type, who, body, write, oid);
        const current = await read();
        const { metadata } = current;
        const other = actor(denied);
        const ordinary = !write.operation && !write.to;
        const saves = definition.workflowGuards?.saves;
        const guard = saves && Object.hasOwn(saves, from) ? saves[from] : true;
        const refusalStatus = who => {
          if (!RecordsService.hasEditAccess(brand, who, who.roles, current)) return 403;
          const decision = guards.authorizeWorkflowGuard(guard, brand, who, 'pre-save');
          if (decision.problem) return 403;
          const problem = guards.workflowConditionProblem(decision.rule, current, who, 'pre-save');
          if (!problem) return undefined;
          assert.equal(problem.kind, 'validation');
          return 400;
        };
        let editor = user;
        let editorProbe = scenario;
        // A transition role can be forbidden to edit in place. Prove that
        // denial, then check the ordinary save with an authorized editor.
        const refusal = ordinary && to ? refusalStatus(user) : undefined;
        if (refusal) {
          assert.equal((await save(user, metadata)).status, refusal);
          await check(from);
          const candidates = cases.filter(c => c.type === type && c.from === from);
          editorProbe = candidates.find(c => !refusalStatus(resolveActor(c)));
          assert(editorProbe, 'No authorized ordinary editor for this step');
          editor = resolveActor(editorProbe);
        }
        const { blocks } = await enforce(current, editorProbe, write);
        const { locked: protectedField, invalid: invalidField } = editorProbe;
        if (ordinary) {
          const rule = form.configuration.metadataWritePolicy?.[protectedField];
          assert(rule?.readOnly || (rule?.editRoles && !rule.editRoles.includes(editorProbe.allowed)));
          saved(await save(editor, { ...metadata, [protectedField]: 'rehearsal-' + oid }));
          await check(from);
        }
        const response = await save(other, metadata);
        const expected = ordinary ? refusalStatus(other) : 403;
        if (!operation && !to) assert(expected, 'Ordinary save probe needs a denied actor');
        if (expected) assert.equal(response.status, expected);
        else saved(response);
        await check(from);
        const empty = { ...metadata, [invalidField]: '' };
        if (blocks) {
          const rejected = await save(editor, empty);
          assert.equal(rejected.meta?.outcome, 'not-saved');
          assert.equal(rejected.status, 400);
          checkedBlockingValidator = true;
        } else {
          // An accepted submission may transition. Keep the no-edit
          // round trip on its original record and workflow step.
          const copy = isolated(sample, brand, step);
          await sails.models.record.create(copy);
          saved(await browser(brand, type, editor, empty, write, copy.redboxOid));
        }
        await check(from);
        saved(await save(editor, metadata));
        await check(write.to ?? from);
      }
    }
  }
  if (!checkedBlockingValidator) throw new NoBlockingProbe('RECORD_NO_BLOCKING_VALIDATOR');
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
    const seen = new Set();
    for (const probe of probes)
      for (const write of submissions(probe)) {
        const key = JSON.stringify([write, probe.allowed]);
        if (seen.has(key)) continue;
        seen.add(key);
        const operation = write.operation ?? (write.writeKind === 'create' ? 'create' : 'update');
        const candidate = isolated(record, brand, sails.config.workflow[type][step]);
        const result = await validation(candidate, step, write, probe.allowed);
        assert.equal(result.mode, 'shadow');
        const issues =
          result.status !== 'resolved'
            ? ['unresolved']
            : result.blockingErrors.map(issue =>
                ['required', 'pattern', 'minLength', 'maxLength', 'email', 'regex'].includes(issue.class)
                  ? issue.class
                  : 'blocking-validator'
              );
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

module.exports = { lift, exercise, exerciseProbes, diagnose };
if (require.main === module)
  run().then(
    () => process.exit(0),
    error => process.exit(error instanceof NoBlockingProbe ? 42 : 1)
  );
