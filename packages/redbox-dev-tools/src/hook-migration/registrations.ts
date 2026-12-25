import { isEqual } from 'lodash';
import type { Provider } from './code';
import type { Runtime } from './convert';
import { Blocked } from './bootstrap';

import { maps, providerCollisions, collisionCode } from './provider-names';

export function registrations(providers: Provider[], pkg: string) {
  const options: string[] = [],
    extra: string[] = [],
    declarations: string[] = [],
    tests: string[] = [];
  const flags: Record<string, boolean> = {};
  const load = (p: Provider) => 'require(' + JSON.stringify('./' + p.target.slice(4, -3)) + ').default';
  const controllers = providers.some(p => p.kind.endsWith('Controllers'));
  for (const kind of Object.keys(maps) as (keyof typeof maps)[]) {
    const entries = providers.filter(p => p.kind === kind);
    if (!entries.length && !(controllers && kind.endsWith('Controllers'))) continue;
    flags['has' + (kind.endsWith('Controllers') ? 'Controllers' : kind)] = true;
    const name = maps[kind];
    declarations.push(
      'const ' + name + ' = {',
      ...entries.map(p => '  get ' + p.name + '() { return ' + load(p) + '; },'),
      '};'
    );
    const fn = 'registerRedbox' + kind;
    const value =
      kind === 'Policies'
        ? JSON.stringify(Object.fromEntries(entries.map(p => [p.name, { module: pkg, exportName: p.name }])))
        : name;
    (kind === 'Policies' || kind === 'Models' ? extra : options).push(fn + ': () => (' + value + ')');
    if (kind === 'Services' || kind === 'Policies') extra.push(name);
    tests.push(
      '    assert.deepEqual(Object.keys(hook.' + fn + '()), ' + JSON.stringify(entries.map(p => p.name)) + ');'
    );
    for (const p of entries) {
      const ref = 'hook.' + fn + '().' + p.name;
      if (kind === 'Policies') tests.push('    assert.equal(typeof hook.Policies.' + p.name + ", 'function');");
      if (kind === 'Services') tests.push('    assert.equal(hook.ServiceExports.' + p.name + ', ' + ref + ');');
      for (const method of p.methods) tests.push('    assert.equal(typeof ' + ref + '.' + method + ", 'function');");
    }
  }
  const bootstrap = providers.find(p => p.kind === 'Bootstrap');
  if (bootstrap) {
    flags.hasBootstrap = true;
    declarations.push('import bootstrap from ' + JSON.stringify('./' + bootstrap.target.slice(4, -3)) + ';');
    extra.push('registerRedboxBootstrap: (): (() => Promise<void>) => bootstrap');
    tests.push("    assert.equal(typeof hook.registerRedboxBootstrap(), 'function');");
  }
  const init = providers.find(p => p.kind === 'Initialize');
  if (init) {
    declarations.push('import initializePort from ' + JSON.stringify('./' + init.target.slice(4, -3)) + ';');
    options.push(
      'initialize: async (sails) => { await new Promise<void>(resolve => sails.after(' +
        JSON.stringify(init.events) +
        ', resolve)); const started: Promise<void> = initializePort(sails); await started; }'
    );
  }
  return { options, extra, declarations, flags, tests };
}

// Planning/apply can prove method names, never execute hook code. Verification
// replaces that evidence with the actual compiled exports used by loader shims.
export function withProviders(core: Runtime, providers: Provider[], hook?: any, pkg?: any): Runtime {
  if (!providers.length && !hook) return core;
  const result = Object.create(core);
  const compiled: Provider[] = [];
  const owners = new Map<object, string>();
  for (const kind of Object.keys(maps) as (keyof typeof maps)[]) {
    const key = maps[kind];
    const entries = providers.filter(p => p.kind === kind);
    const enabled =
      entries.length > 0 || (kind.endsWith('Controllers') && providers.some(p => p.kind.endsWith('Controllers')));
    const fn = 'registerRedbox' + kind;
    const flag = 'has' + (kind.endsWith('Controllers') ? 'Controllers' : kind);
    if (hook && (!!pkg.sails[flag] !== enabled || (typeof hook[fn] === 'function') !== enabled))
      throw new Blocked('CAPABILITY_MISMATCH ' + fn);
    if (!enabled) continue;
    const names = entries.map(p => p.name);
    const actual = hook?.[fn]();
    if (
      hook &&
      (!isEqual(Object.keys(actual), names) ||
        (['Services', 'Policies'].includes(kind) && !isEqual(Object.keys(hook[key]), names)))
    )
      throw new Blocked('REGISTRATION_MISMATCH ' + fn);
    const registry = Object.create(core[key]);
    const descriptors = Object.getOwnPropertyDescriptors(core[key]);
    Object.defineProperties(registry, descriptors);
    Object.defineProperty(result, key, { value: registry });
    for (const p of entries) {
      if (Object.keys(registry).some(name => name.toLowerCase() === p.name.toLowerCase()))
        throw new Blocked('CORE_OVERRIDE_REVIEW ' + p.file);
      let value: any = kind === 'Policies' ? () => {} : Object.fromEntries(p.methods.map(m => [m, () => {}]));
      if (hook) {
        value = actual[p.name];
        if (kind === 'Policies') {
          if (!isEqual(value, { module: pkg.name, exportName: p.name }) || typeof hook.Policies[p.name] !== 'function')
            throw new Blocked('POLICY_EXPORT_MISMATCH');
          value = hook.Policies[p.name];
        } else if (
          !value ||
          !Object.keys(value).length ||
          p.methods.some(m => !Object.hasOwn(value, m) || typeof value[m] !== 'function') ||
          (kind === 'Services' && hook.ServiceExports[p.name] !== value)
        )
          throw new Blocked('PROVIDER_MISMATCH ' + p.name);
      }
      if (hook) {
        // Different ports can still re-export the same object or policy function.
        const previous = owners.get(value);
        if (previous) throw new Blocked('SHARED_PROVIDER_EXPORT ' + previous + ' ' + p.file);
        owners.set(value, p.file);
        compiled.push({ ...p, serviceIdentity: value });
      }
      Object.defineProperty(registry, p.name, { value, enumerable: true });
    }
  }
  for (const p of providerCollisions(compiled, core)) throw new Blocked(collisionCode(p) + ' ' + p.file);
  if (hook) {
    const enabled = providers.some(p => p.kind === 'Bootstrap');
    const fn = enabled && hook.registerRedboxBootstrap?.();
    if (
      !!pkg.sails.hasBootstrap !== enabled ||
      !!hook.registerRedboxBootstrap !== enabled ||
      (enabled && (typeof fn !== 'function' || fn.length !== 0 || fn.constructor.name !== 'AsyncFunction'))
    )
      throw new Blocked('BOOTSTRAP_MISMATCH');
  }
  return result;
}
