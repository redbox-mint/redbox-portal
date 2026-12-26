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

function coverageKey(from, { operation, writeKind, to }) {
  return JSON.stringify([operation ?? '<unnamed>', writeKind === 'create' ? '<create>' : from, to ?? '<in-place>']);
}

const roleNames = value => (Array.isArray(value) ? value : [value]);

async function coverage({ records, cases }) {
  const brand = BrandingService.getDefault();
  for (const type of new Set(records.map(r => r.type))) {
    const probes = cases.filter(c => c.type === type);
    const supplied = new Set(probes.flatMap(p => submissions(p).map(write => coverageKey(p.from, write))));
    const required = new Map();
    const definition = await firstValueFrom(RecordTypesService.get(brand, type));
    const steps = await firstValueFrom(WorkflowStepsService.getAllForRecordTypeIncludingHidden(definition));
    assert(steps.length);
    const guards = definition.workflowGuards?.transitions;
    const { Services } = require('@researchdatabox/redbox-core/dist/services/RecordsService');
    const resolver = Object.create(Services.Records.prototype);
    // Discovery lists named operations only. Establish reachable pairs first,
    // including returns with no operation, button or explicit guard map.
    const reachable = new Map();
    for (const target of steps) {
      const incoming = [];
      reachable.set(target.name, incoming);
      for (const source of steps) {
        if (source.name === target.name) continue;
        const names = new Set([
          ...probes.flatMap(p => roleNames(p.allowed)),
          ...(target.config.authorization?.transitionRoles ?? []),
          ...(guards?.[source.name]?.[target.name]?.roles ?? []),
        ]);
        const actor = { roles: [...names].map(name => RolesService.getRole(brand, name)) };
        assert(actor.roles.every(Boolean));
        if (!RecordsService.hasTransitionRoleAuthorization(target, actor, brand)) continue;
        if (
          resolver.authorizeWorkflowTransition(definition, source.name, target.name, brand, actor, 'pre-save').problem
        )
          continue;
        incoming.push(source);
      }
    }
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
      // Named operations and the default submission can use different
      // validator groups even for the same source and destination.
      const requireContext = async (source, writeKind, to) => {
        const operations = await discover(writeKind, to, source);
        const names = new Set(operations.map(op => op.name));
        if (!to) for (const name of Object.keys(declared)) assert(names.has(name));
        for (const operation of [undefined, ...names]) {
          const key = coverageKey(source, { operation, writeKind, to });
          required.set(key, to ? 'Missing reachable transition probe' : 'Missing in-place operation probe');
        }
      };
      await requireContext(from, 'update');
      if (step.starting) await requireContext(from, 'create');
      for (const source of reachable.get(from)) {
        await requireContext(source.name, 'transition', from);
        if (source.starting) await requireContext(source.name, 'create', from);
      }
    }
    for (const [key, message] of required) assert(supplied.has(key), message);
    for (const key of supplied) assert(required.has(key), 'Unexpected operation probe');
  }
}

// Observe the real save at the service boundary, before the controller maps
// it to a browser response. Never replay pre-save hooks to predict a result.
async function observe(controller, method, req) {
  const { recordSaveFailureStatus } = require('@researchdatabox/redbox-core/dist/RecordSaveResponse');
  const validations = [];
  const resolve = RecordValidationService.resolve;
  const services = Object.create(RecordsService);
  let status;
  const mutation = method === 'create' ? 'create' : 'updateMeta';
  services[mutation] = async (...args) => {
    const result = await RecordsService[mutation](...args);
    status = result.wasPersisted() ? 'saved' : recordSaveFailureStatus(result);
    return result;
  };
  controller.recordsService = services;
  const access = RecordsService.hasEditAccess;
  services.hasEditAccess = (...args) => {
    const permitted = access.apply(RecordsService, args);
    if (!permitted) status = 403;
    return permitted;
  };
  const matches = controller.saveFormNameMatches.bind(controller);
  controller.saveFormNameMatches = (...args) => {
    const permitted = matches(...args);
    if (!permitted) status = 409;
    return permitted;
  };
  // The isolated runner serializes controller calls. Restore the resolver
  // even when a hook throws or the controller rejects the request.
  let reply;
  try {
    RecordValidationService.resolve = async function (input) {
      const result = await resolve.call(this, input);
      validations.push(result);
      return result;
    };
    // create returns void. Both routes finish through sendResp.
    reply = await new Promise((done, reject) => {
      controller.sendResp = (_req, _res, envelope) => done(envelope);
      Promise.resolve(controller[method](req, {})).catch(reject);
    });
  } finally {
    RecordValidationService.resolve = resolve;
  }
  for (const validation of validations) assert.equal(validation.mode, 'enforce');
  assert(status === 'saved' || status < 500);
  if (status === 'saved' && (method === 'create' || req.query.targetStep)) assert(validations.length);
  return {
    reply,
    prediction: {
      status,
      restricted: validations.some(v => v.resolved?.operationPolicy?.roles?.length),
      blocking: validations.some(v => v.shouldBlock && v.blockingErrors?.length),
    },
  };
}

// getForm has already resolved the stored value and default into model.config.value.
// Match FormFieldModel's empty control and DropdownInputComponent.setDefaultSelection.
function untouchedBody({ componentDefinitions }) {
  assert(Array.isArray(componentDefinitions));
  const controls = new Map();
  for (const { name, component, model } of componentDefinitions) {
    // FormService.groupComponentsByName skips unnamed entries. The server
    // also empties restricted panes in place. Only model-less boundaries
    // promote their controls into the enclosing group.
    if (!component || !name || model?.config.disabled || component.config.disabled) continue;
    if (!model) {
      const { tabs, panels, componentDefinitions: children } = component.config;
      if (children) {
        for (const [key, value] of Object.entries(untouchedBody({ componentDefinitions: children })))
          controls.set(key, value);
      }
      // Pane wrappers are instantiated directly, including inactive panes.
      // TabComponent keeps the first scalar control across repeated tabs.
      const panes = new Map();
      for (const pane of tabs ?? panels ?? []) {
        if (!pane?.component || pane.component.config.disabled) continue;
        const nested = untouchedBody({ componentDefinitions: pane.component.config.componentDefinitions ?? [] });
        for (const [key, value] of Object.entries(nested))
          if (!tabs || !panes.has(key)) panes.set(key, value);
      }
      for (const [key, value] of panes) controls.set(key, value);
      continue;
    }
    let value = model.config.value ?? null;
    if (component.class === 'DropdownInputComponent' && (value === null || value === '')) {
      const { options, placeholder } = component.config;
      if (placeholder || options.some(option => option.value === '')) value = '';
      else if (options.length) value = options[0].value;
    }
    controls.set(name, value);
  }
  return Object.fromEntries(controls);
}

class MetadataDrift extends Error {
  constructor(expected, stored) {
    super('RECORD_METADATA_DRIFT');
    const { isDeepStrictEqual } = require('node:util');
    this.fields = [...new Set([...Object.keys(expected), ...Object.keys(stored)])]
      .filter(key => Object.hasOwn(expected, key) !== Object.hasOwn(stored, key) ||
        !isDeepStrictEqual(expected[key], stored[key]))
      .sort();
  }
}

async function browser(brand, type, user, body, { operation, to }, oid, capture = true) {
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
      if (method === 'getForm' || !capture) return Promise.resolve(controller[method](req, {})).catch(reject);
      observe(controller, method, req).then(resolve, reject);
    });
  const opened = await call('getForm', { name: type, oid }, { edit: 'true', rowEdits: 'true' });
  // A denied edit never reaches the form. Do not submit a fabricated
  // save after a refusal or after a failed vocabulary or form lookup.
  if (opened.status === 403) return capture ? { reply: opened, prediction: { status: 403 } } : opened;
  assert(
    (opened.status ?? 200) === 200 && opened.data && Object.keys(opened.data).length && opened.meta?.formName,
    'Record form retrieval failed'
  );
  if (typeof body === 'function') body = body(opened.data);
  const { formFingerprint, entityTag, formName } = opened.meta;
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

async function exercise(samples) {
  await coverage(samples);
  await exerciseProbes(samples, true);
}

class NoBlockingProbe extends Error {}

async function exerciseProbes({ records, cases }, includeImplicitDenials = false) {
  const brand = BrandingService.getDefault();
  const outcomes = new Map();
  let checkedBlockingValidator = false;
  for (const scenario of cases) {
    const { type, from, allowed, denied, invalid, locked } = scenario;
    const definition = await firstValueFrom(RecordTypesService.get(brand, type));
    assert.equal(definition.definitionSettings.enforceFormWritePolicy, true);
    const step = await firstValueFrom(WorkflowStepsService.get(definition, from));
    const samples = records.filter(r => r.type === type && r.step === from);
    assert(samples.length);
    for (const write of submissions(scenario)) {
      const creating = write.writeKind === 'create';
      const destination = write.to ? await firstValueFrom(WorkflowStepsService.get(definition, write.to)) : step;
      for (const sample of creating ? samples.filter(r => !r.deleted) : samples) {
        assert.equal(step.config.form, sample.form);
        const actor = (value, source) => {
          const names = roleNames(value);
          const roles = names.map(name => RolesService.getRole(brand, name));
          assert(roles.every(Boolean));
          const username =
            source === 'creator'
              ? sample.snapshot.metaMetadata.createdBy
              : source === 'firstEditor'
                ? sample.snapshot.authorization?.edit?.[0]
                : 'rehearsal-' + names.join('+');
          assert(typeof username === 'string' && username.trim());
          return { username, roles };
        };
        const user = actor(allowed, creating ? undefined : scenario.actorSource);
        const other = actor(denied, creating ? undefined : scenario.deniedActorSource);
        const key = JSON.stringify([type, coverageKey(from, write), records.indexOf(sample)]);
        const initial = definition.workflowGuards?.initialStages;
        const prohibited = creating && initial && !initial.includes(destination.name);
        if (!outcomes.has(key))
          outcomes.set(key, {
            saved: false,
            refused: false,
            locked: false,
            ordinary: !creating && !write.operation && !write.to,
            prohibited,
            needsRefusal: false,
          });
        const coverage = outcomes.get(key);
        if (!creating && (includeImplicitDenials || !coverage.ordinary || (!scenario.operation && !scenario.to)))
          coverage.needsRefusal = true;
        const run = async (who, variant) => {
          const snapshot = isolated(sample, brand, step);
          const oid = creating ? undefined : snapshot.redboxOid;
          if (!creating) {
            if (sample.deleted) {
              await sails.models.deletedrecord.create({
                redboxOid: oid,
                brandId: brand.id,
                deletedRecordMetadata: snapshot,
              });
              assert.equal((await RecordsService.restoreRecord(oid, user, brand)).outcome, 'saved');
            } else await sails.models.record.create(snapshot);
            const before = await RecordsService.getMeta(oid);
            assert.deepEqual(before.metadata, sample.snapshot.metadata);
            assert.equal(before.workflow.stage, from);
          }
          const count = creating && (await sails.models.record.count());
          const expected = structuredClone(sample.snapshot.metadata);
          if (variant === 'empty') expected[invalid] = '';
          const body = structuredClone(expected);
          if (variant === 'locked') body[locked] = 'rehearsal-' + oid;
          const untouched = coverage.ordinary && variant === 'valid';
          const { reply, prediction } = await browser(brand, type, who, untouched ? untouchedBody : body, write, oid);
          const actual = reply.meta?.outcome === 'saved' ? 'saved' : reply.status;
          assert.equal(actual, prediction.status);
          const saved = actual === 'saved';
          if (creating) assert.equal(await sails.models.record.count(), count + Number(saved));
          if (!creating || saved) {
            const stored = await RecordsService.getMeta(oid ?? String(reply.meta.oid));
            assert.equal(stored.workflow.stage, saved ? (write.to ?? from) : from);
            if (saved && (creating || write.to) && sails.config.jsonld.addJsonLdContext)
              expected['@context'] = sails.config.jsonld.contexts[destination.config.form] ?? null;
            if (untouched && saved) {
              const drift = new MetadataDrift(expected, stored.metadata);
              if (drift.fields.length) throw drift;
            } else assert.deepEqual(stored.metadata, saved ? expected : sample.snapshot.metadata);
          }
          if (prediction.restricted) coverage.needsRefusal = true;
          if (prohibited) assert.equal(actual, 403);
          if (variant === 'negative' && !saved) coverage.refused = true;
          if (variant === 'valid' && saved) coverage.saved = true;
          if (variant === 'locked' && saved) coverage.locked = true;
          if (variant === 'empty' && actual === 400 && prediction.blocking) checkedBlockingValidator = true;
          return saved;
        };
        await run(other, 'negative');
        const permitted = await run(user, 'valid');
        if (permitted && coverage.ordinary) {
          const form = await firstValueFrom(FormsService.getFormByName(sample.form, true, brand.id));
          const rule = form.configuration.metadataWritePolicy?.[locked];
          if (rule?.readOnly || rule?.editRoles) await run(user, 'locked');
        }
        await run(user, 'empty');
      }
    }
  }
  for (const result of outcomes.values()) {
    if (result.prohibited) {
      assert(result.refused);
      continue;
    }
    if (result.ordinary) assert(result.locked, 'No authorized ordinary editor for this step');
    assert(result.saved, 'No permitted save for this operation');
    if (result.needsRefusal) assert(result.refused, 'No refused save for this operation');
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

module.exports = { untouchedBody, MetadataDrift, browser, lift, exercise, exerciseProbes, diagnose };
if (require.main === module)
  run().then(
    () => process.exit(0),
    error => {
      if (error instanceof MetadataDrift)
        return process.stdout.write('\nREDBOX_DRIFT ' + JSON.stringify(error.fields) + '\n', () => process.exit(43));
      process.exit(error instanceof NoBlockingProbe ? 42 : 1);
    }
  );
