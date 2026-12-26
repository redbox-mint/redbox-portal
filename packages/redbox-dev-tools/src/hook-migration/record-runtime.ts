import { VALIDATION_OPERATION_NAME_PATTERN } from '@researchdatabox/sails-ng-common';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import { Blocked } from './bootstrap';
import { safePath } from './files';
import { safeFieldKey } from './legacy-fields';
import { credentialPath } from './static-config';

// Role, record type and workflow step lookups use exact names. Preserve
// internal whitespace and punctuation without normalizing distinct names.
const portalName = z.string().min(1).refine(name =>
  name === name.trim() &&
  !/[\p{C}\p{Zl}\p{Zp}]/u.test(name) &&
  !name.split('.').some(part => ['__proto__', 'prototype', 'constructor'].includes(part)) &&
  !credentialPath([name], 'name')
);
const roleName = portalName.refine(name => !name.split(/[\\/]/).some(part => part === '.' || part === '..'));
const routeName = portalName.refine(name => !/[\\/?#]/.test(name) && name !== '.' && name !== '..');
const field = z.string().refine(safeFieldKey);
const actorRoles = z.union([
  roleName,
  z
    .array(roleName)
    .min(1)
    .refine(names => new Set(names).size === names.length),
]);
const scenarios = z
  .array(
    z.strictObject({
      type: routeName,
      from: routeName,
      to: routeName.optional(),
      operation: z
        .string()
        .regex(VALIDATION_OPERATION_NAME_PATTERN)
        .refine(name => name !== 'constructor')
        .optional(),
      deniedActorSource: z.enum(['creator', 'firstEditor']).optional(),
      actorSource: z.enum(['creator', 'firstEditor']).optional(),
      allowed: actorRoles,
      denied: actorRoles,
      locked: field,
      invalid: field,
    })
  )
  .min(1);

export function readScenarios(file: string) {
  try {
    return scenarios.parse(JSON.parse(fs.readFileSync(safePath(file), 'utf8')));
  } catch {
    throw new Blocked('RECORD_SCENARIOS_REVIEW');
  }
}

export type RuntimeSamples = {
  diagnosticShadow?: boolean;
  cases: ReturnType<typeof readScenarios>;
  records: {
    type: string;
    step: string;
    form: string;
    deleted: boolean;
    snapshot: { metadata: Record<string, unknown>; [key: string]: unknown };
  }[];
};

// Build before sending private samples. No host ports, customer volumes,
// credentials, Compose overrides or outbound network in the lifted project.
export function runRecordPortal(build: string, samples: RuntimeSamples, entrypoint = ['node', 'record-runtime.cjs']) {
  const project = 'records-' + randomUUID();
  const compose = path.join(build, '.' + project + '.json');
  const portal = '/opt/redbox-portal';
  const script = path.resolve(__dirname, '../../templates/record-runtime.cjs');
  const spec = {
    networks: { default: { internal: true } },
    services: {
      mongodb: {
        image: 'mongo:9.0.4@sha256:452bdaf2127b8ff851e31410a267809b9829eded219979f2210e7c7efb85a058',
        healthcheck: {
          test: ['CMD', 'mongosh', '--eval', 'db.runCommand({ping:1})'],
          interval: '5s',
          timeout: '10s',
          retries: 15,
        },
      },
      solr: {
        image: 'solr:latest@sha256:8a731ef4d81455d17f3770966999a6bde4da7f294db5d5b40c3dec16d4cbbb69',
        command: ['solr-precreate', 'redbox'],
        environment: { SOLR_HEAP: '384m' },
        healthcheck: {
          test: ['CMD', 'curl', '-f', 'http://localhost:8983'],
          interval: '5s',
          timeout: '10s',
          retries: 15,
        },
      },
      portal: {
        build: '.',
        depends_on: { mongodb: { condition: 'service_healthy' }, solr: { condition: 'service_healthy' } },
        working_dir: portal,
        entrypoint,
        volumes: [{ type: 'bind', source: script, target: portal + '/record-runtime.cjs', read_only: true }],
        logging: { driver: 'none' },
        environment: {
          NODE_ENV: 'production',
          LOAD_DEFAULT_FORMS: 'false',
          NODE_PATH: portal + '/node_modules:' + portal + '/node_modules/@researchdatabox/redbox-core/node_modules',
          sails_redbox__apiKey: 'disposable',
          sails_brandingConfigurationDefaults__auth__local__default__token: 'disposable',
          sails_datastores__mongodb__url: 'mongodb://mongodb:27017/redbox-portal',
          sails_datastores__redboxStorage__url: 'mongodb://mongodb:27017/redbox-storage',
        },
      },
    },
  };
  fs.writeFileSync(compose, JSON.stringify(spec), { flag: 'wx', mode: 0o600 });
  function docker(args: string[], input?: string) {
    const result = spawnSync('docker', ['compose', '-p', project, '-f', compose, ...args], {
      cwd: build,
      input,
      timeout: args[0] === 'build' ? 600000 : 240000,
      stdio: ['pipe', input ? 'pipe' : 'ignore', 'ignore'],
      maxBuffer: 8 * 1024 * 1024,
    });
    if (args[0] === 'run' && result.status === 43) {
      const lines = result.stdout.toString().split('\n').filter(line => line.startsWith('REDBOX_DRIFT '));
      let fields: string[] = [];
      try {
        if (lines.length === 1) fields = z.array(field).parse(JSON.parse(lines[0].slice(13)));
      } catch {
        // Never forward arbitrary container output.
      }
      throw new Blocked(['RECORD_METADATA_DRIFT', ...fields].join(' '));
    }
    if (args[0] === 'run' && result.status === 42) throw new Blocked('RECORD_NO_BLOCKING_VALIDATOR');
    if (result.status !== 0) throw new Blocked('RECORD_PORTAL_' + args[0].toUpperCase() + '_FAILED');
    if (input && samples.diagnosticShadow) {
      try {
        const lines = result.stdout
          .toString()
          .split('\n')
          .filter(line => line.startsWith('REDBOX_SHADOW '));
        if (lines.length !== 1) throw Error();
        const allowed = new Set(['create', 'update', ...samples.cases.map(c => c.operation)]);
        return z
          .array(
            z.strictObject({
              operation: z.string().refine(op => allowed.has(op)),
              rule: z.enum([
                'required',
                'pattern',
                'minLength',
                'maxLength',
                'email',
                'regex',
                'blocking-validator',
                'unresolved',
                'uncovered',
              ]),
              count: z.number().int().positive(),
            })
          )
          .parse(JSON.parse(lines[0].slice(14)));
      } catch {
        throw new Blocked('SHADOW_REPORT_INVALID');
      }
    }
  }
  try {
    docker(['build', 'portal']);
    return docker(['run', '--rm', '-T', 'portal'], JSON.stringify(samples));
  } finally {
    docker(['down', '-v', '--remove-orphans', '--rmi', 'local']);
  }
}

// Buttons identify the source step. The linked destination form owns the
// validation policy. Check both so a missing button cannot hide an operation.
export function missingOperations(
  type: string,
  steps: Record<string, any>,
  forms: Record<string, any>,
  typeOperations: Record<string, any>,
  cases: RuntimeSamples['cases'],
  transitions?: Record<string, Record<string, unknown>>
) {
  const probes = cases.filter(c => c.type === type);
  const missing = new Set<string>();
  function requireProbe(from: string | undefined, operation: string | undefined, to?: string) {
    if (!probes.some(c => (!from || c.from === from) && c.to === to && c.operation === operation))
      missing.add(JSON.stringify([type, from, operation, to]));
  }
  function buttons(value: any, from: string) {
    if (!value || typeof value !== 'object') return;
    if (value.class === 'SaveButtonComponent' && (value.config?.operation || value.config?.targetStep))
      requireProbe(from, value.config.operation || undefined, value.config.targetStep || undefined);
    for (const child of Object.values(value)) buttons(child, from);
  }
  for (const [from, targets] of Object.entries(transitions ?? {}))
    for (const to of Object.keys(targets)) requireProbe(from, undefined, to);
  const declared = new Set<string>();
  for (const [step, stage] of Object.entries(steps)) {
    const form = forms[stage.config?.form];
    buttons(form?.componentDefinitions, step);
    const policies = [form?.validationOperations, stage.config?.recordValidation?.operations];
    for (const policy of policies)
      for (const [operation, rule] of Object.entries<any>(policy ?? {})) {
        declared.add(operation);
        // Target restrictions only apply when the caller supplies a target.
        requireProbe(step, operation);
        for (const target of rule.allowedTargetSteps ?? []) requireProbe(undefined, operation, target);
      }
  }
  for (const [operation, rule] of Object.entries(typeOperations ?? {})) {
    if (rule.allowedTargetSteps?.length)
      for (const target of rule.allowedTargetSteps) requireProbe(undefined, operation, target);
    if (!declared.has(operation)) for (const step of Object.keys(steps)) requireProbe(step, operation);
  }
  return [...missing];
}
