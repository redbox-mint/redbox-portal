import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { merge } from 'lodash';
import { Blocked } from './bootstrap';
import { brandedSettings, configDestinations, configMoves } from './config-moves';
import type { Report } from './discovery';
import { Input, safePath } from './files';
import { Config, credentialPath, credentialUrl, lookup, object } from './static-config';

export interface Assignment { file: string; name: string; value: string }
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

const composeName = /(^|\/)(?:docker-)?compose(?:[.-].*)?\.ya?ml$/i;
const dockerName = /(^|\/)Dockerfile(?:\..*)?$/i;
const envName = /(^|\/|\.)env(?:\..*)?$/i;

// Values stay in the in-memory review. Only names and source files go in the plan.
export function environmentInputs(root: string, inputs: Input[], report: Report) {
  const assignments: Assignment[] = [];
  const developmentFiles: string[] = [];
  const developmentRefs = new Set<string>();
  const referenced = new Set<string>();
  const deploymentFiles = new Set<string>();
  const available = inputs.filter(input => input.hash || input.excluded === 'private input');
  function read(file: string) {
    const location = safePath(path.join(root, file));
    if (!fs.lstatSync(location).isFile()) {
      fail(file, 'Expected a regular deployment file');
      return '';
    }
    return fs.readFileSync(location, 'utf8');
  }
  const fail = (file: string, reason: string, line = 1) => report(file, 'ENV_REVIEW', line, reason, []);
  function add(file: string, name: string, raw: unknown, line = 1) {
    if (!prefix.test(name)) {
      if (/sails_/i.test(name + String(raw))) fail(file, 'Unsupported Sails reference', line);
      return;
    }
    const keys = name.slice(6).split('__');
    const value = String(raw);
    if (credentialPath(keys, value) || credentialUrl(value)) return report(file, 'SECRET_REVIEW', line);
    if (!['string', 'number', 'boolean'].includes(typeof raw) || !safeValue.test(value) ||
        !keys.every(safePart) || (keys.length === 1 && !runtimeScalar(keys, value)))
      return fail(file, 'Expected a supported Sails key and literal value without interpolation', line);
    assignments.push({ file, name: 'sails_' + name.slice(6), value });
  }
  function literal(file: string, entry: string, line: number) {
    const match = /^([A-Za-z_]\w*)=(.*)$/.exec(entry);
    if (!match) return fail(file, 'Expected a literal KEY=VALUE assignment', line);
    add(file, match[1], match[2].replace(/^(["'])(.*)\1$/, '$2'), line);
  }

  // Resolve env_file first, independently of inventory ordering or filename.
  const compose = available.filter(({ file }) => composeName.test(file));
  const multiple = compose.filter(({ file }) => !development.test(file)).length > 1;
  for (const { file } of compose) {
    const dev = development.test(file);
    const source = read(file);
    if (!dev && !/sails_|env_file/i.test(source.replace(/^\s*#.*$/gm, ''))) continue;
    if (!dev && multiple) fail(file, 'Multiple Compose files require manual precedence review');
    try {
      const yaml = createRequire(require.resolve('@researchdatabox/redbox-core'))('yaml');
      const document = yaml.parseDocument(source);
      if (document.errors.length || document.warnings.length) throw Error();
      let indirect = false;
      yaml.visit(document, (_: unknown, node: { anchor?: string; key?: { value?: unknown } } | null) => {
        if (node?.anchor || yaml.isAlias(node) || node?.key?.value === '<<') indirect = true;
      });
      if (!dev && indirect) {
        fail(file, 'Compose anchors, aliases and merge keys require manual review');
        continue;
      }
      const doc = document.toJS();
      if (!object(doc?.services)) throw Error();
      for (const service of Object.values(doc.services) as Config[]) {
        if (dev) {
          // A development Compose file can refer to a neutrally named file.
          // Resolve literal paths for classification only, without evaluating
          // development settings or overriding a production reference.
          const refs = service?.env_file;
          for (const ref of Array.isArray(refs) ? refs : [refs]) {
            const value = object(ref) ? ref.path : ref;
            if (typeof value === 'string' && !path.isAbsolute(value) && !value.includes('$'))
              developmentRefs.add(path.posix.join(path.posix.dirname(file), value));
          }
          continue;
        }
        if (!object(service)) throw Error();
        const { env_file: refs, environment: env } = service;
        for (const ref of Array.isArray(refs) ? refs : refs === undefined ? [] : [refs]) {
          if (typeof ref !== 'string' || !/^[\w./-]+$/.test(ref) || path.isAbsolute(ref)) throw Error();
          const name = path.posix.join(path.posix.dirname(file), ref);
          if (development.test(name) || !available.some(input => input.file === name) ||
              dockerName.test(name) || composeName.test(name)) throw Error();
          referenced.add(name);
        }
        if (object(env)) for (const [key, value] of Object.entries(env)) add(file, key, value);
        else if (Array.isArray(env)) for (const entry of env) {
          if (typeof entry !== 'string') throw Error();
          if (/sails_/i.test(entry)) literal(file, entry, 1);
        }
        else if (env !== undefined) throw Error();
        delete service.environment;
        delete service.env_file;
      }
      if (!dev && /sails_|env_file/i.test(JSON.stringify(doc)))
        fail(file, 'Sails settings outside service environment or env_file, including build.args, require manual review');
    } catch {
      if (!dev) fail(file, 'Expected literal Compose environment maps, lists and local env_file paths');
    }
  }
  for (const { file } of available) {
    const docker = dockerName.test(file);
    const devRef = developmentRefs.has(file) && !referenced.has(file) && !docker && !composeName.test(file);
    if (!docker && !envName.test(file) && !referenced.has(file) && !composeName.test(file) && !devRef) continue;
    deploymentFiles.add(file);
    if (development.test(file) || devRef) {
      developmentFiles.push(file);
      continue;
    }
    if (composeName.test(file)) continue;
    const source = read(file);
    const lines = source.split(/\r?\n/);
    const lastStage = lines.reduce((last, line, i) => /^\s*FROM\s/i.test(line) ? i : last, -1);
    lines.forEach((raw, i) => {
      const line = raw.trim();
      if (!line || line.startsWith('#')) return;
      if (referenced.has(file)) return literal(file, line, i + 1);
      if (!/sails_/i.test(line)) return;
      if (!docker) return fail(file, 'Sails env files must be referenced by Compose env_file', i + 1);
      const match = /^ENV\s+(sails_\w+=\S+)$/i.exec(line);
      if (!match || i < lastStage || file !== 'Dockerfile' || (i && lines[i - 1].trimEnd().endsWith('\\')))
        return fail(file, 'Expected literal final-stage ENV key=value without ARG or interpolation', i + 1);
      literal(file, match[1], i + 1);
    });
  }
  return { assignments, developmentFiles, deploymentFiles };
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
  for (const { name, value } of inputs) {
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
      lines.push('ENV ' + target + '=' + value);
    }
  }
  // Replay the generated instructions through the portal's rc environment parser.
  const env: Record<string, string> = {};
  for (const line of lines) {
    const split = line.indexOf('=');
    env[line.slice(4, split)] = line.slice(split + 1);
  }
  const overrides = require('rc/lib/utils').env('sails_', env);
  const effective = merge({}, Object.fromEntries(Object.keys(overrides).map(key => [key, merged[key]])), overrides);
  for (const [name, value] of expected) if (lookup(effective, name.slice(6).split('__')) !== value)
    throw new Blocked('ENV_REVIEW ' + name);
  const dockerfile = lines.length ? starter.trimEnd() + '\n\n' + lines.join('\n') + '\n' : starter;
  return { dockerfile, overrides, effective };
}
