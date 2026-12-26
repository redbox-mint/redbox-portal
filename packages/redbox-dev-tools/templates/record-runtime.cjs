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

const roleNames = value => (Array.isArray(value) ? value : [value]);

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
      // submitted probe omitted their role. Each save uses only the roles of its own actor.
      const roles = [
        ...new Set([
          ...probes.flatMap(c => roleNames(c.allowed)),
          ...Object.values(declared).flatMap(p => p.roles ?? []),
        ]),
      ];
      const candidate = isolated(sample, brand, step);
      const discover = (writeKind, targetStep, currentStep = from) =>
        RecordValidationService.discoverOperations({
          candidate,
          currentStep: writeKind === 'create' ? undefined : currentStep,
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
          assert(
            sources.some(p => p.operation === name && !p.to),
            'Missing in-place operation probe'
          );
        }
      }
      // The candidate uses the destination form. Supply the source separately
      // and ask core about each reachable pair, including first saves.
      for (const source of steps) {
        if (source.name === from || (guards && !guards[source.name]?.[from])) continue;
        const incoming = probes.filter(p => p.from === source.name && p.to === from);
        for (const kind of source.starting ? ['transition', 'create'] : ['transition']) {
          const operations = await discover(kind, from, source.name);
          for (const op of operations) assert(incoming.some(p => p.operation === op.name));
          for (const p of incoming) if (p.operation) assert(operations.some(op => op.name === p.operation));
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
    actor: { authenticated: true, roles: roleNames(role) },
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
    assert(!roleNames(denied).some(name => roles.includes(name)));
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

function refused(reply, status) {
  assert.equal(reply.status, status);
  if (status === 400) {
    assert.equal(reply.meta?.outcome, 'not-saved');
    assert(reply.meta.problems.some(problem => problem.kind === 'validation'));
  }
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
  const actor = value => {
    const names = roleNames(value);
    const roles = names.map(name => RolesService.getRole(brand, name));
    assert(roles.every(Boolean));
    return { username: 'rehearsal-' + names.join('+'), roles };
  };
  for (const scenario of cases) {
    const { type, from, to, allowed, denied, operation, invalid } = scenario;
    const definition = await firstValueFrom(RecordTypesService.get(brand, type));
    assert.equal(definition.definitionSettings.enforceFormWritePolicy, true);
    const target = to ? await firstValueFrom(WorkflowStepsService.get(definition, to)) : undefined;
    const creator = actor(allowed);
    const refusalStatus = (who, current, write, restricted = false) => {
      const creating = write.writeKind === 'create';
      if (!creating && !RecordsService.hasEditAccess(brand, who, who.roles, current)) return 403;
      if (restricted || (write.to && !RecordsService.hasTransitionRoleAuthorization(target, who, brand))) return 403;
      if (creating && !write.to) return undefined;
      const saves = definition.workflowGuards?.saves;
      const rule = saves && Object.hasOwn(saves, from) ? saves[from] : true;
      const decision = write.to
        ? guards.authorizeWorkflowTransition(definition, from, write.to, brand, who, 'pre-save')
        : guards.authorizeWorkflowGuard(rule, brand, who, 'pre-save');
      if (decision.problem) return 403;
      const candidate = structuredClone(current);
      if (creating) candidate.metaMetadata.createdBy = who.username;
      if (write.to) {
        candidate.workflow.stage = write.to;
        candidate.metaMetadata.form = target.config.form;
      }
      const problem = guards.workflowConditionProblem(decision.rule, candidate, who, 'pre-save');
      if (!problem) return undefined;
      assert.equal(problem.kind, 'validation');
      return 400;
    };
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
      const refusal = refusalStatus(actor(denied), fresh, write, restricted);
      if (refusal) refused(await create(actor(denied), fresh.metadata), refusal);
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
        let editor = user;
        let editorProbe = scenario;
        // A transition role can be forbidden to edit in place. Prove that
        // denial, then check the ordinary save with an authorized editor.
        const refusal = ordinary && to ? refusalStatus(user, current, write) : undefined;
        if (refusal) {
          refused(await save(user, metadata), refusal);
          await check(from);
          const candidates = cases.filter(c => c.type === type && c.from === from);
          editorProbe = candidates.find(c => !refusalStatus(resolveActor(c), current, write));
          assert(editorProbe, 'No authorized ordinary editor for this step');
          editor = resolveActor(editorProbe);
        }
        const { blocks, restricted } = await enforce(current, editorProbe, write);
        const { locked: protectedField, invalid: invalidField } = editorProbe;
        if (ordinary) {
          const rule = form.configuration.metadataWritePolicy?.[protectedField];
          assert(
            rule?.readOnly ||
              (rule?.editRoles && !roleNames(editorProbe.allowed).some(name => rule.editRoles.includes(name)))
          );
          saved(await save(editor, { ...metadata, [protectedField]: 'rehearsal-' + oid }));
          await check(from);
        }
        const expected = refusalStatus(other, current, write, restricted);
        if (!ordinary || (!operation && !to)) assert(expected, 'Save probe needs a denied actor');
        const response = await save(other, metadata);
        if (expected) refused(response, expected);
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
