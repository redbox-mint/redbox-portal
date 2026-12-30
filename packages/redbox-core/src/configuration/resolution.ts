import { isDeepStrictEqual } from 'node:util';
import type { z } from 'zod';
import type { ExtensionData } from '../extensions/contract.js';

/** Configuration depends only on version-independent data contributions. */
export interface ConfigurationExtensions {
  readonly providers: readonly {
    readonly name: string;
    readonly declaration: Pick<ExtensionData, 'config' | 'workflows' | 'jobs'>;
  }[];
}

export class ConfigurationError extends Error {
  public constructor(
    public readonly source: string,
    public readonly path: string,
    reason: string
  ) {
    super(`Configuration ${safe(source)} at ${safe(path)}: ${reason}.`);
    this.name = 'ConfigurationError';
  }
}
function safe(value: string): string {
  return /^[A-Za-z0-9_:@./ -]{1,240}$/.test(value) ? value : '[redacted identifier]';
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
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function jobs(value: unknown, source: string): Record<string, unknown> {
  if (!Array.isArray(value)) {
    if (!isConfigurationObject(value)) throw new ConfigurationError(source, 'agendaQueue.jobs', 'expected named jobs');
    return value;
  }
  const result: Record<string, unknown> = {};
  for (const job of value) {
    if (
      !isConfigurationObject(job) ||
      typeof job.name !== 'string' ||
      !job.name.trim() ||
      job.name.includes('\0') ||
      ['__proto__', 'constructor', 'prototype'].includes(job.name)
    )
      throw new ConfigurationError(source, 'agendaQueue.jobs', 'expected a non-empty job name');
    if (Object.hasOwn(result, job.name)) throw new ConfigurationError(source, 'agendaQueue.jobs', 'duplicate job name');
    const { name, ...definition } = job;
    result[name] = definition;
  }
  return result;
}

/** Own the snapshot without JSON cloning, mutating declarations, or freezing caller objects. */
function copy(
  value: unknown,
  source: string,
  path: string[],
  executable: readonly string[],
  ancestors = new Set<object>()
): unknown {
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
  for (const [key, entry] of Object.entries(value)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key))
      throw new ConfigurationError(source, path.join('.'), 'unsafe configuration key');
    Reflect.set(result, key, copy(entry, source, [...path, key], executable, ancestors));
  }
  ancestors.delete(value);
  return result;
}
// Ordinary arrays replace wholesale, so their entries never pass through merge().
// Remove nested directives from the owned copy before validating it.
function stripReplacementMarkers(value: unknown): void {
  if (!Array.isArray(value) && !isConfigurationObject(value)) return;
  if (isConfigurationObject(value)) delete value._dontMerge;
  for (const entry of Object.values(value)) stripReplacementMarkers(entry);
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
  // Track provenance by container. Replacing an object also drops its old field sources.
  const sources = new WeakMap<object, Map<string, string>>();
  const result: Record<string, unknown> = {};
  const merge = (
    target: Record<string, unknown>,
    values: Record<string, unknown>,
    source: string,
    path: string[] = [],
    extension = false
  ) => {
    const replacements = Array.isArray(values._dontMerge) ? values._dontMerge : [];
    const fields = sources.get(target) ?? new Map<string, string>();
    sources.set(target, fields);
    for (const [key, raw] of Object.entries(values)) {
      if (key === '_dontMerge') continue;
      if (raw === undefined) continue; // undefined contributes no override; null remains an explicit value.
      const location = [...path, key];
      const value = path.length === 1 && path[0] === 'agendaQueue' && key === 'jobs' ? jobs(raw, source) : raw;
      fields.set(key, source);
      // Merge only the owned snapshot. A configuration key always defines a data property.
      const existing = Object.hasOwn(target, key) ? target[key] : undefined;
      let merged: unknown = value;
      if (isConfigurationObject(value)) {
        const changesDiskDriver =
          path.length === 2 &&
          path[0] === 'storage' &&
          path[1] === 'disks' &&
          typeof value.driver === 'string' &&
          isConfigurationObject(existing) &&
          value.driver !== existing.driver;
        // Disk configs belong to their driver; filesystem roots cannot leak into GridFS or S3.
        const nested =
          isConfigurationObject(existing) && !changesDiskDriver && !replacements.includes(key) ? existing : {};
        merge(nested, value, source, location, extension);
        merged = nested;
      } else {
        if (Array.isArray(value)) stripReplacementMarkers(value);
        // Hooks contribute independent bootstrap grants, never array-index patches.
        // The application's own policy layers retain their replacement semantics.
        if (
          extension &&
          path.length === 1 &&
          path[0] === 'auth' &&
          key === 'rules' &&
          Array.isArray(value) &&
          !replacements.includes(key)
        ) {
          const rules = [...(Array.isArray(existing) ? existing : []), ...value];
          merged = rules.filter((rule, i) => rules.findIndex(candidate => isDeepStrictEqual(candidate, rule)) === i);
        }
      }
      Object.defineProperty(target, key, { value: merged, enumerable: true, writable: true, configurable: true });
    }
  };
  const extensionLayers: ConfigurationLayer[] = (options.extensions?.providers ?? []).flatMap(provider => {
    const declaration = provider.declaration;
    return [
      { source: provider.name, values: declaration.config ?? {} },
      ...(declaration.workflows ? [{ source: provider.name, values: { workflow: declaration.workflows } }] : []),
      ...(declaration.jobs ? [{ source: provider.name, values: { agendaQueue: { jobs: declaration.jobs } } }] : []),
    ];
  });
  const layers = [options.core, ...extensionLayers, options.application, options.environment, options.local].filter(
    (layer): layer is ConfigurationLayer => !!layer
  );
  const inputs = (
    values: Readonly<Record<string, string | undefined>>,
    bindings: Readonly<Record<string, ConfigurationInput>>,
    source: string
  ) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) continue;
      const binding = bindings[name];
      if (!binding)
        throw new ConfigurationError(source, name, 'unsupported input; convert to the documented ReDBox interface');
      let parsed: unknown;
      try {
        parsed = binding.parse(value);
      } catch {
        throw new ConfigurationError(source, binding.path.join('.'), 'invalid input');
      }
      const contribution: Record<string, unknown> = {};
      let position = contribution;
      for (const key of binding.path.slice(0, -1)) {
        position[key] = {};
        position = position[key] as Record<string, unknown>;
      }
      position[binding.path.at(-1)!] = parsed;
      layers.push({ source, values: contribution });
    }
  };
  // Only the documented namespace is owned; unrelated process environment is ignored.
  inputs(
    Object.fromEntries(Object.entries(options.env ?? {}).filter(([name]) => /^(REDBOX_|sails_)/i.test(name))),
    options.environmentInputs ?? {},
    'environment inputs'
  );
  const cli: Record<string, string> = {};
  for (const argument of options.argv ?? []) {
    const match = /^--([^=]+)=(.*)$/s.exec(argument);
    if (!match || Object.hasOwn(cli, match[1]))
      throw new ConfigurationError('command line', 'arguments', 'expected unique --name=value inputs');
    cli[match[1]] = match[2];
  }
  inputs(cli, options.commandLineInputs ?? {}, 'command line');
  const validate = () => {
    const parsed = options.schema.safeParse(result);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const location = issue.path.map(String);
      if (issue.code === 'unrecognized_keys') location.push(issue.keys[0]);
      let source: string | undefined;
      let container: unknown = result;
      for (const key of location) {
        if (!isConfigurationObject(container)) break;
        source = sources.get(container)?.get(key) ?? source;
        container = container[key];
      }
      throw new ConfigurationError(
        source ?? options.core.source,
        location.join('.') || 'root',
        `invalid configuration (${issue.code})`
      );
    }
    return parsed.data;
  };
  for (const layer of layers) {
    const values = copy(layer.values, layer.source, [], options.executablePaths ?? []);
    if (!isConfigurationObject(values)) throw new ConfigurationError(layer.source, 'root', 'expected an object');
    merge(result, values, layer.source, [], extensionLayers.includes(layer));
    validate();
  }
  return freeze(validate());
}
