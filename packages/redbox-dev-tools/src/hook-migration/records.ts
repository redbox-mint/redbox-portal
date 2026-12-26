import { missingOperations, type RuntimeSamples } from './record-runtime';
import { domainOf } from './value-domain';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { UpgradeRule, ContractNode, RecordContract } from '@researchdatabox/redbox-core';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import type { convert, Review, Runtime } from './convert';
import { Blocked } from './bootstrap';
import { hash, json, safePath, separate } from './files';
import { safeFieldKey } from './legacy-fields';

type Summary = Awaited<ReturnType<typeof convert>>['summary'];
type Field = Omit<Summary[number]['fields'][number], 'source'> & { source?: string[] };
type Decision = Review['plan']['recordDecisions'][number];
type Change = 'unchanged' | 'unresolved' | 'missing' | 'moved' | 'reshaped' | 'narrowed';
function resolve(root: ContractNode, keys: string[]): ContractNode | undefined {
  let node: ContractNode = root;
  for (const key of keys) {
    if (node.kind === 'array' && /^\d+$/.test(key)) node = node.items;
    else if (node.kind === 'object' && Object.hasOwn(node.properties, key)) node = node.properties[key];
    else return undefined;
  }
  return node;
}

// A permissive schema may accept unknown keys. Never use those keys in a
// diagnostic, even when a record uses a person's name as a map key.
function unchecked(node: ContractNode, value: unknown): number {
  if (node.kind === 'any' || node.kind === 'conditional' || node.kind === 'union') return 1;
  if (node.kind === 'array' && Array.isArray(value)) return value.reduce((n, v) => n + unchecked(node.items, v), 0);
  if (node.kind !== 'object' || !value || typeof value !== 'object' || Array.isArray(value)) return 0;
  return Object.entries(value).reduce(
    (n, [k, v]) => n + (Object.hasOwn(node.properties, k) ? unchecked(node.properties[k], v) : 1),
    0
  );
}

// Paths written by v4.6.1 angular-legacy/shared/form/field-*.component.ts.
// These components construct objects internally, without child controls.
const attachment = {
  '0.type': 'string',
  '0.location': 'string',
  '0.notes': 'string',
  '0.pending': 'boolean',
  '0.mimeType': 'string',
  '0.name': 'string',
  '0.fileId': 'string',
  '0.uploadUrl': 'string',
};
const location = { ...attachment, '0.isc': 'string', '0.size': 'number' };
const structures = new Map<string, Record<string, string>>([
  ['DataLocation', location],
  ['PublishDataLocationSelector', { ...location, '0.selected': 'boolean' }],
  ['RelatedFileUpload', attachment],
  // setParentTree actually spells this geneaology. Do not silently rename it.
  ['ANDSVocab', { '0.name': 'string', '0.label': 'string', '0.notation': 'string', '0.geneaology.0': 'string' }],
]);

export function compareField(field: Field, contract: RecordContract, fields: Field[]) {
  const bindings = field.bindings.filter(b => !b.companion);
  const ancestors = fields.filter(f => field.path.startsWith(f.path + '/'));
  // v4 repeatable rows persist directly at the array index. The row's
  // control name identifies the template, never a nested metadata key.
  const parents = ancestors.filter(f => !f.presentation && !f.rowTemplate && ['object', 'array'].includes(f.shape));
  const array = parents.at(-1);
  const template = field.rowTemplate && array?.shape === 'array';
  const arrayBindings = template ? array.bindings.filter(b => !b.companion) : [];
  const inferred = template && !bindings.length && arrayBindings.length === 1;
  const target = inferred
    ? [...arrayBindings[0].dataModel.map(String), '0']
    : (bindings[0]?.dataModel.map(String) ?? []);
  const source =
    field.source ??
    [
      ...parents.flatMap(f => [f.name, ...(f.shape === 'array' ? ['0'] : [])]),
      ...(template ? [] : [field.name]),
    ].flatMap(n => n?.split('.') ?? []);
  function narrowed(values: string[] | undefined, allowed: readonly unknown[] | undefined) {
    return !!allowed && (!values?.length || values.some(o => !allowed.some(v => hash(json(v)) === o)));
  }
  const node = resolve(contract.root, target);
  function classify(): Change {
    if (
      field.shape === 'unknown' ||
      // v4 lookup projections carry arbitrary provider values, even for known
      // keys. Neither a label nor an option object proves complete coverage.
      (field.component === 'VocabField' && field.shape !== 'string') ||
      // Leaflet persists geometry.coordinates. The map contributor permits
      // extra geometry keys but does not validate the nested coordinate arrays.
      field.component === 'MapField' ||
      (!template && !field.name) ||
      !source.every(k => safeFieldKey(k) || k === '0') ||
      (!inferred && bindings.length !== 1) ||
      !target.length ||
      target.some(k => !safeFieldKey(k) && !/^\d+$/.test(k)) ||
      parents.some(f => !f.name)
    )
      return 'unresolved';
    if (!node) return contract.completeness === 'partial' ? 'unresolved' : 'missing';
    if (
      node.kind === 'any' ||
      node.kind === 'union' ||
      node.kind === 'conditional' ||
      contract.diagnostics.some(d => d.pointer === '/' + target.join('/') && d.severity !== 'info')
    )
      return 'unresolved';
    if ((node.kind === 'scalar' ? node.scalarType : node.kind) !== field.shape) return 'reshaped';
    const owner = resolve(contract.root, target.slice(0, -1));
    if (owner?.kind === 'object' && owner.required?.includes(target.at(-1)!) && !field.required) return 'narrowed';
    // A container shape alone says nothing about its children or item type.
    if (node.kind !== 'scalar') {
      const children = fields.filter(f => f.path.startsWith(field.path + '/'));
      const object = node.kind === 'array' ? node.items : node;
      if (children.some(child => child.rowTemplate && child.component === 'VocabField' && child.shape !== 'string'))
        return 'unresolved';
      const structure = structures.get(field.component ?? '');
      if (structure) {
        if (node.kind === 'array' && ['scalar', 'array'].includes(node.items.kind)) return 'reshaped';
        for (const [path, expected] of Object.entries(structure)) {
          const part = resolve(node, path.split('.'));
          if (!part || ['any', 'conditional', 'union'].includes(part.kind)) return 'unresolved';
          if ((part.kind === 'scalar' ? part.scalarType : part.kind) !== expected) return 'reshaped';
        }
      } else if (node.kind === 'array' && object.kind === 'scalar') {
        const templates = children.filter(
          c => c.rowTemplate && /^\/definition\/fields\/\d+$/.test(c.path.slice(field.path.length))
        );
        const item = templates.length === 1 ? templates[0] : undefined;
        const shape = field.checkbox ? 'string' : item?.shape;
        if (!shape || shape === 'unknown') return 'unresolved';
        if (object.scalarType !== shape) return 'reshaped';
        if (narrowed(item?.options ?? field.options, object.enum)) return 'narrowed';
      } else {
        if (object.kind !== 'object' || !children.length) return 'unresolved';
        if (Object.keys(object.properties).some(k => !children.some(c => !c.rowTemplate && c.name === k)))
          return 'unresolved';
      }
    }
    if (node.kind === 'scalar' && narrowed(field.options, node.enum)) return 'narrowed';
    if (
      contract.validatorSummaries.some(
        v => v.pointers.some(p => p === '/' + target.join('/')) && (v.code !== 'form.required' || !field.required)
      )
    )
      return 'narrowed';
    if (source.join('.') !== target.join('.')) return 'moved';
    return 'unchanged';
  }
  return {
    path: field.path,
    shape: field.shape as string,
    ...(field.vocabKeys ? { vocabKeys: field.vocabKeys } : {}),
    ...(field.component === 'MapField' ? { uncheckedPath: 'features.0.geometry.coordinates' } : {}),
    source: source.every(k => safeFieldKey(k) || k === '0') ? source : [],
    target: target.every(k => safeFieldKey(k) || /^\d+$/.test(k)) ? target : [],
    change: classify(),
  };
}

type Row = ReturnType<typeof compareField> & { evidence: string; reviewed: boolean };
export function transform(metadata: Record<string, unknown>, rows: Row[]) {
  const copy = structuredClone(metadata);
  for (const row of rows)
    if (row.change === 'moved' && row.reviewed) {
      const [from] = row.source,
        [to] = row.target;
      if (!Object.hasOwn(copy, from)) continue;
      if (Object.hasOwn(copy, to)) throw Error('MOVE_COLLISION');
      copy[to] = copy[from];
      delete copy[from];
    }
  return copy;
}

function accepted(row: ReturnType<typeof compareField>, choice?: Decision) {
  if (row.change === 'unchanged') return true;
  if (row.change === 'narrowed') return choice?.action === 'validate' && json(row.source) === json(row.target);
  return (
    row.change === 'moved' &&
    choice?.action === 'move' &&
    ['string', 'boolean'].includes(row.shape) &&
    row.source.length === 1 &&
    row.target.length === 1
  );
}

export async function recordEvidence(
  core: Runtime,
  plan: Review['plan'],
  summary: Summary,
  forms: Record<string, any>,
  merged: Record<string, any>,
  directory?: string,
  preparing = false,
  runtime?: RuntimeSamples
) {
  const registry = new core.RecordContractContributorRegistry(
    core.createCoreRecordContractContributors().map(contributor => ({ contributor, source: 'core' as const }))
  );
  const limits = merged.recordSchema?.limits ?? core.Config.recordSchema.limits;
  const compiler = new core.RecordContractCompiler(registry, limits);
  const structural = { passed: 0, failed: 0, issues: {} as Record<string, number> };
  const business = { passed: 0, failed: 0, unresolved: 0, issues: {} as Record<string, number> };
  function unresolvedFields(legacy: Summary[number] | undefined) {
    return (
      legacy?.fields
        .filter(f => !f.presentation)
        .map(({ path, shape }) => ({
          path,
          shape,
          change: 'unresolved',
          reviewed: false,
          evidence: hash(json([plan.fingerprint, legacy.hash, path])),
        })) ?? []
    );
  }
  const contexts = [];
  const rules: UpgradeRule[] = [];
  const mappings = new Set(plan.upgrade?.contexts ?? []);
  if (plan.upgrade && plan.upgrade.fingerprint !== plan.fingerprint) throw new Blocked('STALE_UPGRADE');
  const structuralChecks = new Map<string, (metadata: Record<string, unknown>) => boolean>();
  const checks = new Map<string, (metadata: Record<string, unknown>) => Promise<void>>();
  const decisions = new Map(plan.recordDecisions.map(d => [d.evidence, d]));
  let unresolved = 0;
  for (const [type, steps] of Object.entries(merged.workflow ?? {}))
    for (const [step, stage] of Object.entries(steps as Record<string, any>)) {
      const id = stage.config?.form;
      if (!Object.hasOwn(forms, id)) continue;
      const form = forms[id];
      const legacy = summary.find(s => s.id === id);
      const context = {
        brand: 'default',
        portal: 'main',
        kind: 'update' as const,
        recordType: type,
        workflowStep: step,
        form: id,
        operation: 'update',
        enforcement: 'enforce' as const,
        unknownProperties:
          merged.recordtype?.[type]?.recordSchema?.unknownProperties ??
          merged.recordSchema?.unknownProperties ??
          'allow',
      };
      const compiled = await compiler.compile({
        form,
        context,
        reusableFormDefinitions: merged.reusableFormDefinitions,
      });
      if (compiled.kind !== 'compiled' || !legacy) {
        contexts.push({
          type,
          step,
          id,
          unresolved: true,
          rows: unresolvedFields(legacy),
          rule: compiled.kind === 'failed' ? compiled.code : 'missing-summary',
        });
        unresolved++;
        continue;
      }
      const contract = compiled.contract;
      const artifact = core.compileRecordJsonSchemaArtifact(core.renderRecordJsonSchema(contract), {
        maxDocumentBytes: limits.maxDocumentBytes,
        maxValidationErrors: limits.maxDiagnostics,
      });
      structuralChecks.set(json([type, step]), metadata => artifact.validator.validate(metadata).valid);
      const rows: Row[] = legacy.fields
        .filter(f => !f.presentation)
        .map(field => {
          const comparison = compareField(field, contract, legacy.fields);
          const samples = domainOf(field);
          const rejected = new Set<string>();
          if (!samples.length || !comparison.target.length) rejected.add('unsupported');
          else
            for (const { kind, value } of samples) {
              // Check actual nested paths and array items. A partial witness that cannot
              // satisfy the contract is insufficient evidence, even for optional fields.
              const candidate = comparison.target.reduceRight<unknown>(
                (child, key) => (/^\d+$/.test(key) ? [child] : { [key]: child }),
                value
              );
              if (!artifact.validator.validate(candidate as Record<string, unknown>).valid) rejected.add(kind);
            }
          const row = {
            ...comparison,
            sampleCount: samples.length,
            rejectedSamples: [...rejected],
            change: rejected.size ? ('unresolved' as const) : comparison.change,
          };
          const evidence = hash(json([plan.fingerprint, legacy.hash, artifact.digest, row]));
          const reviewed =
            accepted(row, decisions.get(evidence)) &&
            !(
              row.change === 'moved' &&
              legacy.fields.some(f => f !== field && (f.name === row.target[0] || f.name === row.source[0]))
            );
          decisions.delete(evidence);
          if (!reviewed) unresolved++;
          return { ...row, evidence, reviewed };
        });
      for (const item of plan.fields.filter(f => f.form === id)) {
        if (item.path && !legacy.fields.some(f => f.path === item.pointer)) {
          unresolved++;
          rows.push({
            path: '',
            source: item.path.split('.').every(safeFieldKey) ? item.path.split('.') : [],
            target: [],
            shape: 'unknown',
            change: 'unresolved',
            reviewed: false,
            evidence: hash(json([plan.fingerprint, artifact.digest, item.path])),
          });
        }
      }
      if (contract.completeness !== 'complete' || contract.diagnostics.some(d => d.severity === 'error')) unresolved++;
      contexts.push({
        type,
        step,
        id,
        rows,
        completeness: contract.completeness,
        diagnostics: contract.diagnostics.map(d => ({ path: d.pointer, rule: d.code })),
        validators: contract.validatorSummaries.map(v => ({ paths: v.pointers, rule: v.code })),
      });
      const to: UpgradeRule['to'] = [type, step, id];
      const mapping = [...mappings].find(m => json(m.to) === json(to));
      if (mapping) mappings.delete(mapping);
      const moves = rows
        .filter(r => r.reviewed && r.change === 'moved')
        .map(r => ({ source: r.source[0], target: r.target[0], shape: r.shape }));
      let destination: UpgradeRule['destination'];
      if (mapping && json(mapping.from) !== json(to)) {
        const packageType = merged.recordtype?.[type]?.packageType;
        const workflow = stage.config?.workflow;
        if (
          typeof packageType !== 'string' ||
          !packageType.trim() ||
          workflow?.stage !== step ||
          typeof workflow.stageLabel !== 'string' ||
          !workflow.stageLabel.trim()
        )
          throw new Blocked('DESTINATION_METADATA_REVIEW');
        destination = { packageType, workflow };
      }
      rules.push({
        sourcePackageType:
          mapping?.sourcePackageType ??
          (mapping && mapping.from[0] !== type ? undefined : merged.recordtype?.[type]?.packageType),
        from: mapping?.from ?? to,
        to,
        moves,
        known: Object.keys(contract.root.properties),
        destination,
      });
      checks.set(json([type, step]), async candidate => {
        candidate = { ...candidate };
        delete candidate['@context'];
        unresolved += unchecked(contract.root, candidate);
        const result = artifact.validator.validate(candidate);
        if (result.valid) structural.passed++;
        else {
          structural.failed++;
          for (const issue of result.issues) {
            // Unknown property names and array indices can originate in private data.
            const pointer = issue.pointer.replace(/\/\d+(?=\/|$)/g, '/0');
            const key = issue.code + (resolve(contract.root, pointer.split('/').slice(1)) ? pointer : '');
            structural.issues[key] = (structural.issues[key] ?? 0) + 1;
          }
        }
        try {
          const constructed = await new core.ConstructFormConfigVisitor(nothingLogger).start({
            data: form,
            record: structuredClone(candidate),
            formMode: 'edit',
            reusableFormDefs: merged.reusableFormDefinitions,
          });
          const validation = await new core.ValidatorFormConfigVisitor(nothingLogger).startWithResult({
            form: constructed,
            validatorDefinitions: merged.validators?.definitions ?? core.Config.validators.definitions,
            enabledValidationGroups: form.validationOperations?.update?.enabledValidationGroups ??
              constructed.enabledValidationGroups ?? ['all'],
          });
          const errors = validation.summaries.flatMap(s => s.errors);
          for (const error of errors) {
            const rule = contract.validatorSummaries.find(v => v.code === 'form.' + error.class)?.code ?? 'form.custom';
            business.issues[rule] = (business.issues[rule] ?? 0) + 1;
          }
          if (errors.length) business.failed++;
          else if (validation.transformations.length) business.unresolved++;
          else business.passed++;
        } catch {
          business.unresolved++;
        }
      });
    }
  for (const legacy of summary)
    if (!contexts.some(c => c.id === legacy.id)) {
      unresolved++;
      contexts.push({ id: legacy.id, rows: unresolvedFields(legacy), unresolved: true, rule: 'missing-workflow' });
    }
  unresolved += decisions.size + mappings.size;
  if (!checks.size) unresolved++;
  const transformIssues: Record<string, number> = {};
  const fingerprints: string[] = [];
  let malformed = 0,
    unmapped = 0;
  if (directory !== undefined) {
    try {
      if (!directory.trim()) throw Error();
      const root = safePath(directory);
      separate(root, plan.from, plan.out, plan.to, ...(plan.base ? [plan.base] : []));
      const files = fs.readdirSync(root, { withFileTypes: true });
      if (!files.length) malformed++;
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.json')) {
          malformed++;
          continue;
        }
        try {
          const bytes = fs.readFileSync(safePath(path.join(root, file.name)));
          fingerprints.push(hash(bytes));
          const payload = JSON.parse(bytes.toString());
          const record = payload?.deletedRecordMetadata ?? payload;
          if (typeof record?.metaMetadata?.type !== 'string' || typeof record?.workflow?.stage !== 'string')
            throw Error();
          const rule = rules.find(
            r =>
              r.from[0] === record.metaMetadata.type &&
              r.from[1] === record.workflow.stage &&
              (r.from[2] === record.metaMetadata.form || (!plan.upgrade && record.metaMetadata.form === undefined))
          );
          const check = rule && checks.get(json(rule.to.slice(0, 2)));
          if (!rule || !check) {
            unmapped++;
            continue;
          }
          if (!record.metadata || typeof record.metadata !== 'object' || Array.isArray(record.metadata)) throw Error();
          const [type, step, form] = rule.to;
          let snapshot = record;
          if (rule.moves.length || plan.upgrade || runtime) {
            const original = { ...record, metaMetadata: { ...record.metaMetadata, form: rule.from[2] } };
            try {
              snapshot = core.transformReviewedRecord(original, [rule]);
            } catch (error) {
              const ruleName =
                error instanceof Error && ['UNKNOWN_POPULATED_FIELD', 'RECORD_MOVE_REVIEW'].includes(error.message)
                  ? error.message
                  : 'TRANSFORM_REVIEW';
              transformIssues[ruleName] = (transformIssues[ruleName] ?? 0) + 1;
              unresolved++;
              continue;
            }
          }
          await check(snapshot.metadata);
          runtime?.records.push({
            type,
            step,
            form,
            deleted: !!payload.deletedRecordMetadata,
            snapshot,
          });
        } catch {
          malformed++;
        }
      }
    } catch {
      throw new Blocked('RECORD_INPUT_REVIEW');
    }
  }
  const missingProbes: string[] = [];
  if (runtime) {
    for (const type of new Set(rules.map(rule => rule.to[0]))) {
      missingProbes.push(
        ...missingOperations(
          type,
          merged.workflow[type],
          forms,
          merged.recordtype?.[type]?.recordValidation?.operations,
          runtime.cases,
          merged.recordtype?.[type]?.workflowGuards?.transitions
        )
      );
    }

    for (const rule of rules) {
      const [type, step] = rule.to;
      if (!runtime.cases.some(c => c.type === type && c.from === step))
        missingProbes.push(JSON.stringify([type, step, 'source-step']));
      if (!runtime.records.some(r => r.type === type && r.step === step)) unresolved++;
    }
    unresolved += missingProbes.length;
    for (const test of runtime.cases) {
      const samples = runtime.records.filter(r => r.type === test.type && r.step === test.from);
      const validate = structuralChecks.get(json([test.type, test.to ?? test.from]));
      if (
        !samples.some(r => r.deleted) ||
        !samples.some(r => !r.deleted) ||
        !validate ||
        json([test.allowed].flat().sort()) === json([test.denied].flat().sort()) ||
        test.from === test.to ||
        test.invalid === test.locked ||
        samples.some(
          r =>
            typeof r.snapshot.metadata[test.invalid] !== 'string' ||
            !r.snapshot.metadata[test.invalid] ||
            !validate({
              ...Object.fromEntries(Object.entries(r.snapshot.metadata).filter(([k]) => k !== '@context')),
              [test.invalid]: '',
            })
        )
      )
        unresolved++;
    }
  }
  const report = {
    version: 1,
    fingerprint: plan.fingerprint,
    decisionHash: plan.decisionHash,
    contexts,
    ...(runtime ? { missingProbes, scenarioHash: hash(json(runtime.cases)) } : {}),
    downstream: rules.flatMap(r =>
      r.moves.map(m => ({
        context: r.from,
        from: 'metadata.' + m.source,
        to: 'metadata.' + m.target,
        consumers: ['reports', 'exports', 'integrations', 'API clients'],
      }))
    ),
    unresolved,
    ...(directory
      ? {
          structural,
          business,
          transformIssues,
          malformed,
          unmapped,
          runtime: 'untested',
          inventoryIssues: plan.live?.issues,
        }
      : {}),
  };
  const body = json(report);
  const name = 'shapes-' + hash(body + json(fingerprints.sort())) + '.json';
  const file = safePath(path.join(plan.out, name));
  if (!preparing) {
    if (!fs.existsSync(file)) fs.writeFileSync(file, body, { flag: 'wx', mode: 0o600 });
    else if (fs.readFileSync(file, 'utf8') !== body) throw new Blocked('EDITED_SHAPE_REPORT');
  }
  return {
    name,
    rules,
    missingProbes,
    runtimeRequested: !!runtime,
    unresolved,
    structural,
    business,
    malformed,
    unmapped,
    blocked: !!(
      unresolved ||
      malformed ||
      unmapped ||
      structural.failed ||
      business.failed ||
      business.unresolved ||
      plan.live?.issues.length
    ),
  };
}
