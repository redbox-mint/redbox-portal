import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { merge } from 'lodash';
import { Blocked } from './bootstrap';
import { brandedSettings, configDestinations, configMoves } from './config-moves';
import type { Report } from './discovery';
import { Input, safePath } from './files';
import { Config, credentialPath, credentialUrl, lookup, object } from './static-config';

export interface Assignment { file: string; name: string; value: string; arg: boolean }
const development = /(^|[./_-])(?:dev|development|tests?|testing)(?:[./_-]|$)/i;
// Core reads appUrl directly. Sails consumes environment and forwards the
// listen address and numeric port string to Node's HTTP server.
function runtimeScalar(keys: string[], value: string) {
  if (keys.length !== 1) return false;
  if (keys[0] === 'port') return /^\d+$/.test(value) && Number(value) <= 65535;
  return ['appUrl', 'environment', 'explicitHost', 'host'].includes(keys[0]);
}

const prefix = /^sails_/i;
const safeValue = /^[\w./:@%+,=-]+$/;
const safePart = (key: string) => /^\w+$/.test(key) && !['__proto__', 'prototype', 'constructor'].includes(key);

// Values stay in the in-memory review. Only names and source files go in the plan.
export function environmentInputs(root: string, inputs: Input[], report: Report) {
  const assignments: Assignment[] = [];
  const developmentFiles: string[] = [];
  const composeFiles: string[] = [];
  for (const input of inputs) {
    const file = input.file;
    const docker = /(^|\/)Dockerfile(?:\..*)?$/i.test(file);
    const compose = /(^|\/)(?:docker-)?compose(?:[.-].*)?\.ya?ml$/i.test(file);
    if (!docker && !compose && !/(^|\/|\.)env(?:\..*)?$/i.test(file)) continue;
    if (!input.hash && input.excluded !== 'private input') continue;
    const location = safePath(path.join(root, file));
    if (!fs.lstatSync(location).isFile()) { report(file, 'ENV_REVIEW'); continue; }
    const source = fs.readFileSync(location, 'utf8');
    if (!/sails_/i.test(source) && !(compose && /env_file\s*:/.test(source))) continue;
    if (development.test(file)) {
      developmentFiles.push(file);
      continue;
    }
    const fail = (line = 1) => report(file, 'ENV_REVIEW', line, undefined, []);
    function add(name: string, raw: unknown, line: number, arg = false) {
      if (!prefix.test(name)) return;
      const keys = name.slice(6).split('__');
      if (!['string', 'number', 'boolean'].includes(typeof raw)) return fail(line);
      const value = String(raw);
      if (!keys.every(safePart) || (keys.length === 1 && !runtimeScalar(keys, value))) return fail(line);
      if (credentialPath(keys, value) || credentialUrl(value)) return report(file, 'SECRET_REVIEW', line);
      if (!safeValue.test(value)) return fail(line);
      assignments.push({ file, name: 'sails_' + name.slice(6), value, arg });
    }
    if (compose) {
      try {
        const load = createRequire(require.resolve('@researchdatabox/redbox-core'));
        const doc = load('yaml').parse(source);
        const before = assignments.length;
        let referenced = false;
        for (const service of Object.values(doc?.services ?? {}) as Config[]) {
          const refs = service?.env_file;
          for (const ref of Array.isArray(refs) ? refs : refs ? [refs] : []) {
            if (typeof ref !== 'string') { fail(); continue; }
            const name = path.posix.join(path.posix.dirname(file), ref);
            if (development.test(name) || !inputs.some(item => item.file === name) || !/(^|\/|\.)env(?:\..*)?$/i.test(name)) fail();
            else referenced = true;
          }
          const env = service?.environment;
          if (object(env)) for (const [name, value] of Object.entries(env)) add(name, value, 1);
          else if (Array.isArray(env)) for (const entry of env) {
            if (typeof entry !== 'string') continue;
            const [name, ...tail] = entry.split('=');
            add(name, tail.join('='), 1);
          }
        }
        if (before === assignments.length && !referenced) fail();
        if (referenced) composeFiles.push(file);
      } catch { fail(); }
      continue;
    }
    const lines = source.replace(/\\\r?\n/g, ' ').split(/\r?\n/);
    const lastStage = lines.reduce((last, line, i) => /^\s*FROM\s/i.test(line) ? i : last, -1);
    lines.forEach((line, i) => {
      if (/^\s*#/.test(line) || !/sails_/i.test(line)) return;
      if (!docker) {
        const match = /^\s*(?:export\s+)?(sails_\w+)\s*=\s*(.*?)\s*(?:\s+#.*)?$/i.exec(line);
        if (match) add(match[1], match[2].replace(/^(["'])(.*)\1$/, '$2'), i + 1);
        else fail(i + 1);
        return;
      }
      const instruction = /^\s*(ENV|ARG)\s+(.+)$/i.exec(line);
      if (!instruction || i < lastStage || file !== 'Dockerfile') return fail(i + 1);
      const arg = instruction[1].toUpperCase() === 'ARG';
      const body = instruction[2].trim().replace(/^(sails_\w+)\s+/i, '$1=');
      for (const token of body.split(/\s+/)) {
        if (!token.includes('=')) return fail(i + 1);
        if (!/sails_/i.test(token)) continue;
        const match = /^(sails_\w+)=(.*)$/i.exec(token);
        if (!match) return fail(i + 1);
        const value = match[2].replace(/^(["'])(.*)\1$/, '$2');
        if (!arg && (value === '$' + match[1] || value === '${' + match[1] + '}') &&
            assignments.some(a => a.arg && a.name === match[1])) continue;
        add(match[1], value, i + 1, arg);
      }
    });
  }
  return { assignments, composeFiles, developmentFiles };
}

export function legacyEnvironment(inputs: Assignment[]): Config {
  return require('rc/lib/utils').env('sails_', Object.fromEntries(inputs.map(a => [a.name, a.value])));
}

// Project coupled groups first, then keep deployment leaves exclusively in
// the image. Remove only containers emptied by this operation.
export function omitImageLeaves(projected: Config, inputs: Assignment[]) {
  for (const { name } of inputs) {
    const parts = name.slice(6).split('__');
    for (let i = parts.length - 1; i >= 0; i--) {
      const parent = lookup(projected, parts.slice(0, i));
      if (!object(parent) || !Object.hasOwn(parent, parts[i])) break;
      delete parent[parts[i]];
      if (Object.keys(parent).length) break;
    }
  }
}

export function imageSettings(starter: string, inputs: Assignment[], merged: Config) {
  const lines: string[] = [];
  const expected = new Map<string, string>();
  for (const { name, value, arg } of inputs) {
    const keys = name.slice(6).split('__');
    const move = Object.entries(configMoves).find(([source]) =>
      source.split('.').every((part, i) => keys[i] === part));
    if (move?.[1] === null || Object.hasOwn(brandedSettings, keys[0])) throw new Blocked('NO_V5_READER ' + name);
    if (move?.[0] === 'views.engine' && value !== 'ejs') throw new Blocked('VIEW_ENGINE_REVIEW');
    const destinations = move ? configDestinations(move[1], () => {
      const disk = lookup(merged, ['storage', 'stagingDisk']);
      if (typeof disk !== 'string' || lookup(merged, ['storage', 'disks', disk, 'driver']) !== 'fs')
        throw new Blocked('STAGING_DISK_REVIEW');
      return disk;
    }).map(parts => [...parts, ...keys.slice(move[0].split('.').length)]) : [keys];
    if (arg) lines.push('ARG ' + name + '=' + value);
    for (const parts of destinations) {
      const target = 'sails_' + parts.join('__');
      const current = lookup(merged, parts);
      // rc never coerces a deployment string to a boolean or number.
      // Let the TUS constructor validate upload limits below the config merge.
      const upload = ['record.maxUploadSize', 'record.attachments.maxChunkSize'].includes(parts.join('.'));
      const compression = parts.join('.') === 'http.compression.enabled' && ['true', 'false'].includes(value);
      if (!parts.every(safePart) || (!runtimeScalar(parts, value) && !compression && !upload && typeof current !== 'string' &&
          !(current === undefined && move && keys.length === move[0].split('.').length)))
        throw new Blocked('ENV_REVIEW ' + name);
      if (expected.has(target) && expected.get(target) !== value) throw new Blocked('ENV_CONFLICT ' + target);
      expected.set(target, value);
      lines.push('ENV ' + target + '=' + (arg ? '${' + name + '}' : value));
    }
  }
  // Replay the generated instructions through the portal's rc environment parser.
  const args = new Map<string, string>();
  const env: Record<string, string> = {};
  for (const line of lines) {
    const [kind, entry] = line.split(' ');
    const split = entry.indexOf('=');
    const name = entry.slice(0, split), value = entry.slice(split + 1);
    if (kind === 'ARG') args.set(name, value);
    else env[name] = value.startsWith('${') ? args.get(value.slice(2, -1))! : value;
  }
  const overrides = require('rc/lib/utils').env('sails_', env);
  const effective = merge({}, Object.fromEntries(Object.keys(overrides).map(key => [key, merged[key]])), overrides);
  for (const [name, value] of expected) if (lookup(effective, name.slice(6).split('__')) !== value)
    throw new Blocked('ENV_REVIEW ' + name);
  const dockerfile = lines.length ? starter.trimEnd() + '\n\n' + lines.join('\n') + '\n' : starter;
  return { dockerfile, overrides, effective };
}
