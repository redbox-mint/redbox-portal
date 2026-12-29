import { types } from 'node:util';
import type { z } from 'zod';
import type { RedboxExtension, RedboxExtensionV2 } from '../extensions/contract';

// Portal assembly also supplies a projection that omits package and API metadata.
type ConfigurationProvider =
  | {
      readonly name: string;
      readonly root: string;
      readonly declaration: RedboxExtension | RedboxExtensionV2;
    }
  | {
      readonly name: string;
      readonly root?: never;
      readonly declaration: Pick<RedboxExtension, 'config' | 'workflows' | 'jobs'> & { readonly apiVersion?: never };
    };

export interface ConfigurationExtensions {
  readonly providers: readonly ConfigurationProvider[];
}

export class ConfigurationError extends Error {
  public constructor(
    public readonly source: string,
    public readonly path: string,
    reason: string
  ) {
    super(`Configuration ${safe(source)} at ${safe(path)}: ${reason}.`);
    this.name = 'ConfigurationError';
    this.source = safe(source);
    this.path = safe(path);
  }
}
function safe(value: string): string {
  return typeof value === 'string' && /^[A-Za-z0-9_:@./ -]{1,240}$/.test(value) ? value : '[redacted identifier]';
}
export interface ConfigurationLayer {
  readonly source: string;
  readonly values: Readonly<Record<string, unknown>>;
}
export interface ConfigurationInput {
  readonly path: readonly string[];
  /** Parsing errors are replaced with a value-free diagnostic. */
  parse(value: string): unknown;
}
export interface StartupConfigurationOptions<T extends Record<string, unknown>> {
  readonly schema: z.ZodType<T>;
  readonly core: ConfigurationLayer;
  readonly extensions?: ConfigurationExtensions;
  readonly application?: ConfigurationLayer;
  readonly environment?: ConfigurationLayer;
  readonly local?: ConfigurationLayer;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly argv?: readonly string[];
  readonly environmentInputs?: Readonly<Record<string, ConfigurationInput>>;
  readonly commandLineInputs?: Readonly<Record<string, ConfigurationInput>>;
  /** Exact dot paths, with * for one map key; only typed executable positions belong here. */
  readonly executablePaths?: readonly string[];
}

export function isConfigurationObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !types.isProxy(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function unsafe(key: string): boolean {
  return ['__proto__', 'prototype', 'constructor'].includes(key);
}

/** @internal Never invoke inherited setters when creating a configuration property. */
export function defineData(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
}

export function inputKeys(values: object, source: string): string[] {
  if (!values || typeof values !== 'object' || types.isProxy(values))
    throw new ConfigurationError(source, 'root', 'invalid inputs');
  const keys = Reflect.ownKeys(values);
  if (keys.some(key => typeof key !== 'string' || unsafe(key)))
    throw new ConfigurationError(source, 'root', 'unsafe input');
  return keys as string[];
}

export function own(target: object, key: string, source: string): unknown {
  if (!target || types.isProxy(target)) throw new ConfigurationError(source, 'root', 'expected plain data');
  const property = Object.getOwnPropertyDescriptor(target, key);
  if (!property) return undefined;
  if (!Object.hasOwn(property, 'value')) throw new ConfigurationError(source, key, 'expected a data property');
  return property.value;
}

/** Read option bags without evaluating accessors or inheriting undeclared inputs. */
export function ownOptions<T extends object>(options: T, source: string): T {
  const result = Object.create(null);
  for (const key of inputKeys(options, source)) defineData(result, key, own(options, key, source));
  return result;
}

function jobs(value: unknown, source: string): Record<string, unknown> {
  if (!Array.isArray(value)) {
    if (!isConfigurationObject(value)) throw new ConfigurationError(source, 'agendaQueue.jobs', 'expected named jobs');
    if (Object.keys(value).some(name => !name.trim() || name.includes('\0')))
      throw new ConfigurationError(source, 'agendaQueue.jobs', 'expected a non-empty job name');
    return value;
  }
  const result: Record<string, unknown> = {};
  for (const job of value) {
    if (
      !isConfigurationObject(job) ||
      !Object.hasOwn(job, 'name') ||
      typeof job.name !== 'string' ||
      !job.name.trim() ||
      job.name.includes('\0') ||
      unsafe(job.name)
    )
      throw new ConfigurationError(source, 'agendaQueue.jobs', 'expected a non-empty job name');
    if (Object.hasOwn(result, job.name)) throw new ConfigurationError(source, 'agendaQueue.jobs', 'duplicate job name');
    const { name, ...definition } = job;
    defineData(result, name, definition);
  }
  return result;
}

/** Own the snapshot without JSON cloning, mutating declarations, or freezing caller objects. */
export function copy(
  value: unknown,
  source: string,
  path: string[],
  executable: readonly string[],
  ancestors = new Set<object>()
): unknown {
  if (types.isProxy(value) || (typeof value === 'number' && !Number.isFinite(value)))
    throw new ConfigurationError(source, path.join('.'), 'expected plain configuration data');
  if (typeof value === 'function') {
    if (
      !executable.some(
        pattern =>
          pattern.split('.').length === path.length &&
          pattern.split('.').every((part, i) => part === '*' || part === path[i])
      )
    )
      throw new ConfigurationError(source, path.join('.'), 'executable value is not supported here');
    return value;
  }
  if (value === null || value === undefined || ['string', 'number', 'boolean'].includes(typeof value)) return value;
  if (!Array.isArray(value) && !isConfigurationObject(value))
    throw new ConfigurationError(source, path.join('.'), 'expected plain configuration data');
  if (ancestors.has(value)) throw new ConfigurationError(source, path.join('.'), 'cyclic configuration');
  ancestors.add(value);
  const result: Record<string, unknown> | unknown[] = Array.isArray(value) ? [] : {};
  const keys = Reflect.ownKeys(value);
  if (Array.isArray(value) && keys.length !== value.length + 1)
    throw new ConfigurationError(source, path.join('.'), 'expected a dense array');
  for (const key of keys) {
    if (Array.isArray(value) && key === 'length') continue;
    if (typeof key !== 'string' || unsafe(key) || !Object.prototype.propertyIsEnumerable.call(value, key))
      throw new ConfigurationError(source, path.join('.'), 'unsafe configuration key');
    if (
      Array.isArray(value) &&
      (String(Number(key)) !== key || !Number.isInteger(Number(key)) || Number(key) < 0 || Number(key) >= value.length)
    )
      throw new ConfigurationError(source, path.join('.'), 'invalid array index');
    defineData(result, key, copy(own(value, key, source), source, [...path, key], executable, ancestors));
  }
  ancestors.delete(value);
  return result;
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

/** Pure ordered resolution. No file discovery, repositories, asset writes or workers. */
export function resolveStartupConfiguration<T extends Record<string, unknown>>(
  options: StartupConfigurationOptions<T>
): Readonly<T> {
  options = ownOptions(options, 'startup');
  const result: Record<string, unknown> = {};
  const merge = (
    target: Record<string, unknown>,
    values: Record<string, unknown>,
    source: string,
    path: string[] = []
  ) => {
    for (const [key, raw] of Object.entries(values)) {
      if (raw === undefined) continue; // undefined contributes no override; null remains an explicit value.
      const location = [...path, key];
      const value = path.length === 1 && path[0] === 'agendaQueue' && key === 'jobs' ? jobs(raw, source) : raw;
      if (isConfigurationObject(value)) {
        const existing = own(target, key, source);
        const changesDiskDriver =
          path.length === 2 &&
          path[0] === 'storage' &&
          path[1] === 'disks' &&
          typeof own(value, 'driver', source) === 'string' &&
          isConfigurationObject(existing) &&
          value.driver !== own(existing, 'driver', source);
        // Disk configs belong to their driver; filesystem roots cannot leak into GridFS or S3.
        const child = isConfigurationObject(existing) && !changesDiskDriver ? existing : {};
        defineData(target, key, child);
        merge(child, value, source, location);
      } else defineData(target, key, value); // All ordinary arrays replace, including branding defaults.
    }
  };
  const layers = [
    options.core,
    ...(options.extensions?.providers ?? []).flatMap(input => {
      const provider = ownOptions(input, 'extension');
      const declaration = own(provider, 'declaration', 'extension');
      if (!isConfigurationObject(declaration))
        throw new ConfigurationError(provider.name, 'root', 'invalid declaration');
      const config = own(declaration, 'config', provider.name);
      const workflows = own(declaration, 'workflows', provider.name);
      const jobs = own(declaration, 'jobs', provider.name);
      return [
        { source: provider.name, values: config ?? {} },
        ...(workflows ? [{ source: provider.name, values: { workflow: workflows } }] : []),
        ...(jobs ? [{ source: provider.name, values: { agendaQueue: { jobs } } }] : []),
      ];
    }),
    options.application,
    options.environment,
    options.local,
  ].filter((layer): layer is ConfigurationLayer => !!layer);
  const inputs = (
    values: Readonly<Record<string, string | undefined>>,
    bindings: Readonly<Record<string, ConfigurationInput>>,
    source: string
  ) => {
    for (const name of inputKeys(values, source)) {
      if (source === 'environment inputs' && !/^(REDBOX_|sails_)/i.test(name)) continue;
      const value = own(values, name, source);
      if (value === undefined) continue;
      const binding = own(bindings, name, source);
      if (!binding || typeof binding !== 'object' || typeof value !== 'string')
        throw new ConfigurationError(source, name, 'unsupported input; convert to the documented ReDBox interface');
      const path = copy(own(binding, 'path', source), source, [name], []);
      const parse = own(binding, 'parse', source);
      if (
        !Array.isArray(path) ||
        !path.length ||
        typeof parse !== 'function' ||
        path.some(key => typeof key !== 'string' || !key.trim() || key.includes('\0') || unsafe(key))
      )
        throw new ConfigurationError(source, name, 'invalid input binding');
      let parsed: unknown;
      try {
        parsed = parse.call(binding, value);
      } catch {
        throw new ConfigurationError(source, path.join('.'), 'invalid input');
      }
      let contribution: Record<string, unknown> = { [path[path.length - 1]]: parsed };
      for (let index = path.length - 2; index >= 0; index--) contribution = { [path[index]]: contribution };
      layers.push({ source, values: contribution });
    }
  };
  inputs(options.env ?? {}, options.environmentInputs ?? {}, 'environment inputs');
  const cli: Record<string, string> = {};
  const args = copy(options.argv ?? [], 'command line', ['arguments'], []);
  if (!Array.isArray(args)) throw new ConfigurationError('command line', 'arguments', 'invalid arguments');
  for (const argument of args) {
    const match = typeof argument === 'string' && /^--([^=\s\0]+)=(.*)$/s.exec(argument);
    if (!match || unsafe(match[1]) || Object.hasOwn(cli, match[1]))
      throw new ConfigurationError('command line', 'arguments', 'expected unique --name=value inputs');
    defineData(cli, match[1], match[2]);
  }
  inputs(cli, options.commandLineInputs ?? {}, 'command line');
  const validate = (source: string) => {
    let parsed: z.ZodSafeParseResult<T>;
    try {
      parsed = options.schema.safeParse(result);
    } catch {
      throw new ConfigurationError(source, 'root', 'configuration validation failed');
    }
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const location = issue.path.map(String);
      if (issue.code === 'unrecognized_keys') location.push(issue.keys[0]);
      throw new ConfigurationError(source, location.join('.') || 'root', `invalid configuration (${issue.code})`);
    }
    return parsed.data;
  };
  let validated: T | undefined;
  for (const input of layers) {
    const source = own(input, 'source', 'layer');
    if (typeof source !== 'string') throw new ConfigurationError('layer', 'source', 'expected a source name');
    const values = copy(own(input, 'values', source), source, [], options.executablePaths ?? []);
    if (!isConfigurationObject(values)) throw new ConfigurationError(source, 'root', 'expected an object');
    merge(result, values, source);
    validated = validate(source);
  }
  if (!validated) throw new ConfigurationError('core', 'root', 'expected an object');
  return freeze(copy(validated, 'schema', [], options.executablePaths ?? []) as T);
}
