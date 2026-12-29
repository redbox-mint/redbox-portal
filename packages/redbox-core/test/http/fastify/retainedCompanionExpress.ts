import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import ts from 'typescript';

// Frozen F5 sources, independent of the installed F6 adapters.
const sources: Record<string, string> = {
  'http/express/companion.ts': `import type { Request, Router, RequestHandler } from 'express';
import { CompanionUploads } from '../integrations/companion/uploads';
export { CompanionUploads, type CompanionInput } from '../integrations/companion/uploads';
import { bindHttpPolicies, pilotPolicyChain, requestContext, resolveEffectivePolicies } from './policies';
import type { PoliciesConfig } from '../../config/policies.config';
import type { createHttpCsrf } from './csrf';
import { httpAction, httpBodyParser } from './middleware';
import type { AuthenticatedActor } from './identity';
import { companionRequestPrelude, companionDispatch } from '../integrations/companion/actions';

/** Preserve the unbranded provider URL using trusted session/deployment brand selection. */
export function mountCompanionRoutes(
  router: Router,
  input: {
    uploads: Pick<CompanionUploads, 'handle'>;
    path: string;
    /** Canonical browser destination supplied by the application, never request headers. */
    appUrl?: string;
    context(req: Request): { branding: string; portal: string } | undefined;
    policies: Readonly<Record<string, RequestHandler>>;
    policyConfiguration: PoliciesConfig;
    csrf: Pick<ReturnType<typeof createHttpCsrf>, 'apiProtect'>;
    audit(actor: AuthenticatedActor, action: string, context: { brandId: string; method: string }): Promise<unknown>;
  }
): void {
  const policies = bindHttpPolicies(
    [
      ...pilotPolicyChain.map(name => name.toLowerCase()),
      ...resolveEffectivePolicies({ controller: 'CompanionController', action: 'handle' }, input.policyConfiguration),
    ],
    input.policies
  );
  router.all(
    [input.path, input.path + '/{*companionPath}'],
    (req, res, next) => {
      const context = input.context(req);
      if (!context) {
        res.status(403).end();
        return;
      }
      Object.assign(req.params, context);
      next();
    },
    httpBodyParser(undefined, false),
    ...policies,
    (req, res, next) => {
      if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) next();
      else input.csrf.apiProtect(req, res, next);
    },
    httpAction(async (req, res, next) => {
      if (!companionRequestPrelude(req, res, input.path)) return;
      const popup = await companionDispatch(req, {
        ...input,
        appUrl: input.appUrl,
        context: () => requestContext(req),
      });
      if (popup) {
        res.set(popup.headers).type('html').send(popup.html);
        return;
      }
      input.uploads.handle(req, res, next);
    })
  );
}
`,
  'http/integrations/companion/uploads.ts': `import { EventEmitter } from 'node:events';
import type { Server, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { mkdir, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import type { Request, Response, NextFunction } from 'express';
import type * as Companion from '@uppy/companion';
import type { PersistenceOwner } from '../../../persistence/owner';
import { registerPersistenceResource } from '../../../persistence/runtime';
import { beginHttpRequest, retainHttpCallback, trackHttpRequestWork } from '../../../middleware/requestLifetime';
import { HttpFailure, writeHttpError } from '../../fastify/errorBoundary';
import { loadCompanionWithSafeLogging } from './companionLogging';
import type { CompanionConfig } from '../../../config/companionDefaults';

/** The same explicit deployment selection feeds both hosts. Vendor optional
 * values stay undefined; the pinned provider owns their documented defaults. */
export function companionOptions(config: CompanionConfig, rootContext: string): CompanionInput['options'] {
  return {
    secret: config.secret,
    filePath: config.filePath,
    server: { ...config.server, implicitPath: rootContext },
    providerOptions: { drive: config.providerOptions.drive, onedrive: config.providerOptions.onedrive },
    uploadUrls: config.uploadUrls,
    tusDeferredUploadLength: config.tusDeferredUploadLength,
    uploadHeaders: config.uploadHeaders,
    metrics: config.metrics,
    enableUrlEndpoint: config.enableUrlEndpoint,
    allowLocalUrls: config.allowLocalUrls,
    streamingUpload: config.streamingUpload,
    chunkSize: config.chunkSize,
    clientSocketConnectTimeout: config.clientSocketConnectTimeout,
  };
}

type ProviderOptions = Parameters<typeof Companion.app>[0];
type Provider = ReturnType<typeof Companion.app>;
const processOwner = Symbol.for('@researchdatabox/redbox-core/companion-process-owner/v1');
const pathPattern = /^(?:\\/[A-Za-z0-9_-]+)+$/;
export interface CompanionInput {
  owner: PersistenceOwner;
  /** Called only from host.prepare/application initialize, never from a request. */
  options: Omit<ProviderOptions, 'metrics' | 'redisUrl' | 'redisOptions' | 'periodicPingUrls'> & { metrics: boolean };
  /** Mount relative to rootContext; options.server describes the canonical external URL. */
  path: string;
  origins: readonly string[];
  isReady(): boolean;
}

/** One process-wide provider, owned by its application. Uses Companion's public app/socket/emitter APIs and a pinned bounded logger. */
export class CompanionUploads {
  private initializing?: Promise<void>;
  private server?: Server;
  private bridge?: EventEmitter;
  private provider?: Provider;
  private closing = false;
  private closed = false;
  private terminated = false;
  private readonly requests = new Map<Promise<void>, Duplex>();
  private readonly sockets = new Map<Duplex, Promise<void>>();
  private readonly transfers = new Map<string, { finish(): void; start(): void }>();
  private readonly socketPath: string;

  constructor(private readonly input: CompanionInput) {
    const { options } = input;
    if (!pathPattern.test(input.path) || !pathPattern.test(options.server.path ?? ''))
      throw new TypeError('Companion requires normalized explicit mount and server paths.');
    this.socketPath = (options.server.implicitPath ?? '') + options.server.path;
    if (!pathPattern.test(this.socketPath) || typeof options.metrics !== 'boolean')
      throw new TypeError('Companion requires an explicit metrics setting and normalized external path.');
    if (
      options.secret.length < 32 ||
      !input.origins.length ||
      input.origins.some(origin => URL.parse(origin)?.origin !== origin)
    )
      throw new TypeError('Companion requires a secret of at least 32 characters and canonical origins.');
    if (!input.options.uploadUrls?.length)
      throw new TypeError('Companion requires an explicit nonempty upload destination allowlist.');
    // These optional process-wide services expose no public close handle in 7.3.0.
    if (
      Reflect.get(options, 'redisUrl') ||
      Reflect.get(options, 'redisOptions') ||
      Reflect.get(options, 'periodicPingUrls')?.length
    )
      throw new TypeError('Owned Companion does not support Redis or periodic pings.');
  }

  initialize(server: Server, options: { borrowedLifecycle?: boolean } = {}): Promise<void> {
    if (this.server && this.server !== server)
      return Promise.reject(new Error('Companion already attached to another host.'));
    if (this.closing) return Promise.reject(new Error('Companion has stopped; start a fresh process.'));
    if (this.initializing) return this.initializing;
    this.server = server;
    // Production module composition already registers its consumer/dependency
    // frontier. Standalone callers retain the original direct resource owner.
    if (!options.borrowedLifecycle) registerPersistenceResource(this.input.owner, 'companion-uploads', this);
    return (this.initializing = this.prepare(server));
  }

  private async prepare(server: Server): Promise<void> {
    await mkdir(this.input.options.filePath, { recursive: true });
    await access(this.input.options.filePath, constants.R_OK | constants.W_OK);
    if (this.closing) throw new Error('Companion stopped during initialization.');
    if (Reflect.get(globalThis, processOwner))
      throw new Error(
        'Only one Companion app() is supported per process. Start a separate process for another application.'
      );
    // Never reset this guard: the provider keeps shared emitter and cleanup timer after close.
    Reflect.set(globalThis, processOwner, this);
    const companion = await loadCompanionWithSafeLogging();
    if (this.closing) throw new Error('Companion stopped during initialization.');
    const options = { ...this.input.options, corsOrigins: [...this.input.origins] };
    // The development credentials endpoint passes credentials to the provider logger.
    if (Reflect.get(options, 'testDynamicOauthCredentials'))
      throw new TypeError('Owned Companion does not support the dynamic credentials test endpoint.');
    this.provider = companion.app(options);
    this.provider.emitter.on('upload-start', this.started);
    // Companion 7.3.0/socket and ws 8 use only the server event API here.
    // Forward only admitted upgrades; no second HTTP Server/parser/listener.
    this.bridge = new EventEmitter();
    companion.socket(this.bridge as Server, this.input.options);
    server.on('upgrade', this.upgrade);
  }

  private readonly upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const path = URL.parse(req.url ?? '', 'http://companion.invalid')?.pathname;
    if (!path?.toLowerCase().startsWith(this.socketPath.toLowerCase() + '/')) return;
    const relative = path.slice(this.socketPath.length);
    const upload = /^\\/api\\/([^/]+)$/.exec(relative);
    const callback = /^\\/api2\\/auth-callback\\/token\\/[A-Za-z0-9_-]{16,256}$/.test(relative);
    const allowed = (upload && this.transfers.has(upload[1]!)) || callback;
    if (
      this.closing ||
      !this.input.isReady() ||
      !allowed ||
      typeof req.headers.origin !== 'string' ||
      !this.input.origins.includes(req.headers.origin)
    ) {
      writeHttpError(new HttpFailure(403), { socket: socket as import('node:net').Socket });
      return;
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    this.sockets.set(socket, promise);
    socket.once('close', () => {
      this.sockets.delete(socket);
      resolve();
    });
    socket.on('error', () => {});
    // The provider's router uses a literal prefix and the raw URL (including its
    // query). Normalize only the already-authorized base/path, leaving tokens exact.
    const original = req.url;
    req.url = this.socketPath + relative;
    try {
      this.bridge!.emit('upgrade', req, socket, head);
    } catch (error) {
      writeHttpError(error, { socket: socket as import('node:net').Socket });
    } finally {
      req.url = original;
    }
  };

  handle(req: Request, res: Response, next: NextFunction): void {
    if (this.closing || !this.provider || !this.input.isReady()) {
      res.status(503).end();
      return;
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    this.requests.set(promise, req.socket);
    beginHttpRequest(
      req,
      res,
      () => {
        this.requests.delete(promise);
        resolve();
      },
      this.input.owner
    );
    retainHttpCallback(req);
    // Companion forks transfers before returning { token }. Retain that request's
    // existing completion scope until its public terminal event or the stop deadline.
    const json = res.json;
    res.json = (body: unknown) => {
      const token = body && typeof body === 'object' ? Reflect.get(body, 'token') : undefined;
      if (
        req.method === 'POST' &&
        /\\/get(?:\\/[^/]+)?$/.test(req.path) &&
        res.statusCode < 400 &&
        typeof token === 'string'
      )
        this.retainTransfer(req, token);
      return json.call(res, body);
    };
    const original = req.url;
    req.url = req.url.slice(this.input.path.length) || '/';
    this.provider.app(req, res, error => {
      req.url = original;
      next(error);
    });
  }

  private retainTransfer(req: Request, token: string): void {
    // A provider callback can return after its transport was destroyed at the
    // deadline. It must not acquire another completion scope or timer then.
    if (this.terminated || this.transfers.has(token)) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    // awaitReady times out without a terminal upload event when no client connects.
    const connectTimeout = setTimeout(() => finish(), this.input.options.clientSocketConnectTimeout ?? 60_000);
    const terminal = (...args: unknown[]) => {
      const event = args[0];
      if (event && typeof event === 'object' && ['success', 'error'].includes(String(Reflect.get(event, 'action'))))
        finish();
    };
    const finish = () => {
      clearTimeout(connectTimeout);
      this.provider!.emitter.removeListener(token, terminal);
      this.transfers.delete(token);
      resolve();
    };
    this.transfers.set(token, { finish, start: () => clearTimeout(connectTimeout) });
    this.provider!.emitter.on(token, terminal);
    trackHttpRequestWork(req, promise);
  }

  private readonly started = (...args: unknown[]): void => {
    const event = args[0];
    const token = event && typeof event === 'object' ? Reflect.get(event, 'token') : undefined;
    if (typeof token === 'string') this.transfers.get(token)?.start();
  };

  quiesce(): void {
    this.closing = true;
  }

  async drain(options: { deadline?: number } = {}): Promise<void> {
    this.quiesce();
    const deadline = options.deadline ?? Date.now() + 30_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<void>(resolve => {
      timer = setTimeout(
        () => {
          this.terminate();
          resolve();
        },
        Math.max(0, deadline - Date.now())
      );
    });
    try {
      while (this.requests.size || this.sockets.size) {
        await Promise.race([expired, ...this.requests.keys(), ...this.sockets.values()]);
        if (Date.now() >= deadline) break;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private terminate(): void {
    this.terminated = true;
    for (const socket of this.sockets.keys()) socket.destroy();
    for (const socket of this.requests.values()) socket.destroy();
    for (const transfer of this.transfers.values()) transfer.finish();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.quiesce();
    this.terminate();
    this.provider?.emitter.removeListener('upload-start', this.started);
    this.server?.off('upgrade', this.upgrade);
    // Every accepted socket has been terminated. Dropping this event-only
    // boundary releases the provider's WS dispatcher; it never owns host close.
    this.bridge?.removeAllListeners();
    this.closed = true;
  }
}
`,
  'http/integrations/companion/actions.ts': `import type { ActionReply } from '../../actions/actionReply';
import type { HttpRequestContext, AuthenticatedActor } from '../../context';
import { buildCompanionSendTokenHtml } from './companionSendToken';

interface CompanionRequest {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}
export function companionRequestPrelude(
  req: CompanionRequest,
  res: Pick<ActionReply, 'status' | 'json'>,
  path: string
) {
  if (
    req.method === 'POST' &&
    [path + '/url/meta', path + '/url/get'].includes(req.path) &&
    (!req.body || typeof req.body !== 'object' || typeof Reflect.get(req.body, 'url') !== 'string')
  ) {
    res.status(400).json({ message: 'Invalid URL request' });
    return false;
  }
  return true;
}

/** Shared authorization-adjacent guards, canonical popup and audit ordering. */
export async function companionDispatch(
  req: CompanionRequest,
  input: {
    readonly path: string;
    readonly appUrl: string | undefined;
    context(): HttpRequestContext;
    audit(actor: AuthenticatedActor, action: string, context: { brandId: string; method: string }): Promise<unknown>;
  }
) {
  const relative = req.path.slice(input.path.length).split('/').filter(Boolean);
  if (req.method === 'GET' && input.appUrl && relative.length === 2 && relative[1] === 'send-token')
    return {
      headers: {
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        Pragma: 'no-cache',
        Expires: '0',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; style-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      },
      html: buildCompanionSendTokenHtml(input.appUrl, relative[0]!),
    };
  const { actor, brand } = input.context();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method))
    await input.audit(actor!, 'companion-request', { brandId: brand.id, method: req.method });
}
`,
  'http/integrations/companion/companionSendToken.ts': `import { escapeHtmlText } from '@researchdatabox/sails-ng-common';

interface CompanionSendTokenConfig {
  targetOrigin: string;
  provider: string;
  secureCookie: boolean;
}

function normalizeCompanionTargetOrigin(appUrl: string): string {
  const trimmedAppUrl = String(appUrl ?? '').trim();
  if (!trimmedAppUrl) {
    return '';
  }
  try {
    return new URL(trimmedAppUrl).origin;
  } catch (_err) {
    return trimmedAppUrl;
  }
}

function sanitizeCompanionProvider(provider: string): string {
  const trimmedProvider = String(provider ?? '')
    .trim()
    .toLowerCase();
  if (trimmedProvider === 'drive' || trimmedProvider === 'googledrive' || trimmedProvider === 'onedrive') {
    return trimmedProvider;
  }
  return '';
}

export function buildCompanionSendTokenConfig(appUrl: string, provider: string): CompanionSendTokenConfig {
  const targetOrigin = normalizeCompanionTargetOrigin(appUrl);
  return {
    targetOrigin,
    provider: sanitizeCompanionProvider(provider),
    secureCookie: targetOrigin.startsWith('https://'),
  };
}

export function buildCompanionSendTokenHtml(appUrl: string, provider: string): string {
  const configJson = escapeHtmlText(JSON.stringify(buildCompanionSendTokenConfig(appUrl, provider)));
  return \`<!DOCTYPE html><html><head><meta charset="utf-8" /></head><body><div hidden id="companion-send-token-config">\${configJson}</div><script>(function(){'use strict';var configElement=document.getElementById('companion-send-token-config');var config={targetOrigin:'',provider:'',secureCookie:false};try{config=JSON.parse(configElement&&configElement.textContent?configElement.textContent:'{}');}catch(_e){}var origin=typeof config.targetOrigin==='string'?config.targetOrigin:'';var provider=typeof config.provider==='string'?config.provider:'';var query=new URLSearchParams(window.location.search);var hashRaw=window.location.hash&&window.location.hash.charAt(0)==='#'?window.location.hash.slice(1):'';var hash=new URLSearchParams(hashRaw);var token=(query.get('uppyAuthToken')||hash.get('uppyAuthToken')||'').trim();if(!origin||!token){if(origin){window.location.replace(origin);}return;}if(provider){var storageKey='companion-'+provider+'-auth-token';var cookieName='uppyAuthToken--'+provider;if(provider==='drive'||provider==='googledrive'){storageKey='companion-GoogleDrive-auth-token';cookieName='uppyAuthToken--googledrive';}if(provider==='onedrive'){storageKey='companion-OneDrive-auth-token';}try{window.localStorage.setItem(storageKey,token);}catch(_e){}document.cookie=cookieName+'='+encodeURIComponent(token)+'; Path=/; Max-Age=34560000; SameSite=Lax'+(config.secureCookie?'; Secure':'');}var data={token:token};var openerRef=null;try{openerRef=window.opener||null;}catch(_e){}if(!openerRef){window.location.replace(origin);return;}var attempts=0;var send=function(){attempts+=1;try{openerRef.postMessage(data,origin);}catch(_e){}if(attempts<5){setTimeout(send,150);return;}setTimeout(function(){try{window.close();}catch(_e){}},300);};send();})();</script>Completing sign in...</body></html>\`;
}
`,
};
const expected: Record<string, string> = {
  'http/express/companion.ts': '0b442c13b2fb9b30da55a7e32b2b64f7f915e914061180404117a655c92eb0ff',
  'http/integrations/companion/uploads.ts': '6bfa028a992d59baac5426bbc3adc9504d658c972d880b11fdb69bca069270e7',
  'http/integrations/companion/actions.ts': 'ba833386dd007739ce75a4f95ef4b68148ce938c4bfe4a4b216d08242540a303',
  'http/integrations/companion/companionSendToken.ts': 'b5c45e3ccae28a18b62fec00cd951543f84c36540c8456252afcd6dfd73bc9bb',
};

/** Immutable preceding Companion implementation inside the actual Express portal. */
export async function retainedCompanionExpress() {
  const directory = await mkdtemp(path.join(tmpdir(), 'fm021-express-reference-'));
  const root = path.resolve(__dirname, '../../../../..');
  const revision = 'a24fe7a99';
  const files = Object.keys(sources);
  const hashes: Record<string, string> = {};
  try {
    for (const file of files) {
      const relative = 'packages/redbox-core/src/' + file;
      const source = sources[file]!;
      hashes[file] = createHash('sha256').update(source).digest('hex');
      if (hashes[file] !== expected[file]) throw new Error('F5 source mismatch: ' + file);
      const relocated = source.replace(/(['"])(\.\.?\/[^'"]+)\1/g, (_match, quote, specifier) => {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier + '.ts'));
        return (
          quote +
          (files.includes(target)
            ? path.join(directory, path.basename(target, '.ts') + '.cjs')
            : path.resolve(root, path.dirname(relative), specifier)) +
          quote
        );
      });
      const localRequire = createRequire(path.join(root, relative));
      const output = ts
        .transpileModule(relocated, {
          compilerOptions: { target: ts.ScriptTarget.ES2024, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
        })
        .outputText.replace(
          /require\((['"])([^'"]+)\1\)/g,
          (_match, quote, specifier) =>
            'require(' +
            quote +
            (specifier.startsWith(directory) ? specifier : localRequire.resolve(specifier)) +
            quote +
            ')'
        );
      await writeFile(path.join(directory, path.basename(file, '.ts') + '.cjs'), output);
    }
    return {
      ...require(path.join(directory, 'companion.cjs')),
      revision,
      sha256: hashes['http/express/companion.ts'],
      hashes,
      close: () => rm(directory, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
