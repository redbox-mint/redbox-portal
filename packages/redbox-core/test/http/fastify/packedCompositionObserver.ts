import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import type { SinonSpy } from 'sinon';

const exportsByModule = new Map([
  ['application/portal/application.js', ['createPortalFastifyApplication']],
  ['application/portal/host.js', ['createPortalFastifyHost']],
  ['extensions/v2.js', ['loadInstalledExtensionProvidersV2', 'resolveExtensionsV2']],
  ['http/fastify/routes.js', ['apiRouteRegistrations', 'composeRoutes']],
  ['http/fastify/registration.js', ['composeControllers']],
  ['http/fastify/hooks.js', ['composeHttpHooks']],
  ['http/fastify/fallbacks.js', ['composeHttpFallbacks']],
  ['http/fastify/registry.js', ['HttpRouteRegistry']],
  ['http/fastify/composition.js', ['createControllerHost']],
  ['http/fastify/FastifyHost.js', ['FastifyHost']],
  ['http/fastify/policies.js', ['createNativePolicies', 'bindNativeRouteSecurity']],
  ['http/fastify/csrf.js', ['createNativeCsrf']],
  ['http/fastify/parsers.js', ['prepareNativeParsers']],
  ['http/fastify/responses.js', ['installSafeHttpErrors']],
  ['http/fastify/session.js', ['prepareNativeSessions']],
  ['http/fastify/authentication.js', ['prepareNativeAuthentication', 'installNativeAuthenticationRoutes']],
  ['http/fastify/identityProviders.js', ['prepareNativeIdentityProviders']],
]);

type Call = Pick<ReturnType<SinonSpy['getCall']>, 'args' | 'returnValue'>;
let active: Map<string, Call[]> | undefined;

export function capturePackedComposition() {
  assert(!active, 'Packed composition capture is already active');
  const calls = new Map<string, Call[]>();
  active = calls;
  return {
    calls(name: string) {
      return calls.get(name) ?? [];
    },
    stop() {
      active = undefined;
      calls.clear();
    },
  };
}

export function observePackedExport<T extends Function>(name: string, target: T): T {
  function invoke<Result>(args: Call['args'], call: () => Result): Result {
    if (!active) return call();
    const calls = active.get(name) ?? [];
    const entry: Call = { args, returnValue: undefined };
    calls.push(entry);
    active.set(name, calls);
    const result = call();
    entry.returnValue = result;
    return result;
  }
  return new Proxy(target, {
    apply(fn, receiver, args) {
      return invoke(args, () => Reflect.apply(fn, receiver, args));
    },
    construct(fn, args, newTarget) {
      return invoke(args, () => Reflect.construct(fn, args, newTarget));
    },
  });
}

/** Wrap just this installed copy at load time. Native ESM bindings remain immutable,
 * and every observed call still runs the packed implementation with its original inputs. */
export function instrumentPackedComposition(directory: string) {
  const dist = realpathSync(join(directory, 'node_modules/@researchdatabox/redbox-core/dist'));
  const root = pathToFileURL(dist + sep).href;
  return registerHooks({
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      const names = url.startsWith(root) ? exportsByModule.get(url.slice(root.length)) : undefined;
      if (!names) return loaded;
      assert.equal(loaded.format, 'module');
      assert(loaded.source != null, url);
      const original = typeof loaded.source === 'string' ? loaded.source : new TextDecoder().decode(loaded.source);
      const file = ts.createSourceFile(url, original, ts.ScriptTarget.ESNext, false, ts.ScriptKind.JS);
      const declarations = file.statements
        .filter(statement => ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement))
        .filter(statement => statement.name && names.includes(statement.name.text));
      assert.equal(declarations.length, names.length, url);
      let source = original;
      for (const declaration of declarations.toReversed()) {
        const start = declaration.getStart(file);
        const name = declaration.name!.text;
        const exported = original.slice(start, declaration.end);
        assert.match(exported, /^export (?:async function|function|class) /);
        const definition = exported.slice('export '.length);
        source =
          source.slice(0, start) +
          `export const ${name} = observePackedExport(${JSON.stringify(name)}, ${definition});` +
          source.slice(declaration.end);
      }
      return {
        ...loaded,
        source: `import { observePackedExport } from ${JSON.stringify(import.meta.url)};\n${source}`,
      };
    },
  });
}
