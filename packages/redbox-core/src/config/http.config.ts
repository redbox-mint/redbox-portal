/**
 * HTTP Config
 * (sails.config.http)
 *
 * Configuration for the underlying HTTP server in Sails.
 * Only applies to HTTP requests (not WebSockets)
 */

import { RequestHandler, Request, Response, NextFunction, json } from 'express';
import { AsyncResource } from 'node:async_hooks';
import * as _ from 'lodash';
import * as fs from 'fs';
import * as path from 'path';
import { escapeHtmlText } from '@researchdatabox/sails-ng-common';
const skipper = require('skipper');
const compression = require('compression');
import { redboxSession as redboxSessionMiddleware } from '../middleware/redboxSession';
import { redboxSession as redboxSessionConfigValue } from './redboxSession.config';
import type { CustomConfig } from './custom.config';
import * as BrandingServiceModule from '../services/BrandingService';
import * as PathRulesServiceModule from '../services/PathRulesService';
import { resolveHookAssetFile } from '../hooks/hookResources';
import { requestChronicle } from '../middleware/requestChronicle';
import { RequestChronicleHelper } from '../utilities/RequestChronicle';
import { figshareAdminApiRoutes } from '../api-routes/groups/figshare-admin';

// Declare Sails and its config structure
declare const sails: Sails.Application;

declare const BrandingService: BrandingServiceModule.Services.Branding;
declare const PathRulesService: PathRulesServiceModule.Services.PathRules;

/**
 * Middleware function signature
 */
export type MiddlewareFunction = (req: Sails.Req, res: Sails.Res, next: Sails.NextFunction) => void;

/**
 * Middleware configuration object
 */
export interface HttpMiddlewareConfig {
    /** Order of middleware execution */
    order: string[];

    /** Middleware functions by name */
    redboxSession?: MiddlewareFunction;
    passportInit?: RequestHandler;
    passportSession?: RequestHandler;
    brandingAndPortalAwareStaticRouter?: MiddlewareFunction;
    translate?: MiddlewareFunction;
    myBodyParser?: MiddlewareFunction;
    companion?: MiddlewareFunction;
    poweredBy?: MiddlewareFunction;
    redirectNoCacheHeaders?: MiddlewareFunction;
    cacheControl?: MiddlewareFunction;
    hookStaticAssets?: MiddlewareFunction;
    cookieParser?: RequestHandler;
    router?: RequestHandler;
    www?: RequestHandler;
    favicon?: RequestHandler;
    requestChronicle?: MiddlewareFunction;

    /** Allow additional custom middleware */
    [key: string]: MiddlewareFunction | RequestHandler | string[] | undefined;
}

/**
 * HTTP configuration interface for sails.config.http
 */
export interface HttpConfig {
    /** Root context path for the application */
    rootContext: string;

    /** Off in production: nginx is expected to compress. On in development (including docker).
     * Set true when deploying without a compressing proxy; Sails config/env overrides apply. */
    compression: { enabled: boolean };

    /** Middleware configuration */
    middleware: HttpMiddlewareConfig;

    /** Number of seconds to cache flat files on disk */
    cache?: number;
}

// Global variable to cache the initialized session middleware, matching original logic
// (Using a module-level variable instead of global._redboxSessionMiddleware for cleaner scope,
//  but since this module is cached by Node, it works similarly)
let _lazyRedboxSessionMiddleware: RequestHandler | null = null;
let _lazyCompanionMiddleware: RequestHandler | null = null;
let _lazyCompanionMountPath = '/companion';
let _lazyCompanionSocketWired = false;
let _cachedBodyParserSkipPathConfig: CustomConfig['bodyParser']['skipPaths'] | undefined;
let _cachedBodyParserSkipPathMatchers: RegExp[] = [];

function isStaticAssetPath(reqPath: string): boolean {
    // Branded locales are dynamic TranslationController routes. Only the direct
    // locale files and root metadata below belong to the static asset namespace.
    return /^\/(?:[^/]+\/[^/]+\/)?(?:js|styles|images|fonts|angular|icons)\//.test(reqPath) ||
        /^\/locales\//.test(reqPath) ||
        /^\/(?:android-chrome-|apple-touch-icon|favicon-|site\.webmanifest)/.test(reqPath) ||
        /^\/(?:favicon\.ico|robots\.txt)$/.test(reqPath);
}

function normalizeBodyParserPath(value: string): string {
    const withoutQuery = String(value ?? '').trim().split('?')[0]?.toLowerCase() ?? '';
    if (!withoutQuery) {
        return '/';
    }
    const normalizedPath = withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`;
    if (normalizedPath.length <= 1) {
        return normalizedPath;
    }

    let endIndex = normalizedPath.length;
    while (endIndex > 1 && normalizedPath.charCodeAt(endIndex - 1) === 47) {
        endIndex -= 1;
    }

    return normalizedPath.slice(0, endIndex) || '/';
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildBodyParserRouteMatcher(routePattern: string): RegExp | null {
    const normalizedRoutePattern = normalizeBodyParserPath(routePattern);

    // Exclude root path '/' from matching to prevent skipping body parser globally
    if (normalizedRoutePattern === '/') {
        return null;
    }

    const matcherParts = normalizedRoutePattern
        .split('/')
        .filter(Boolean)
        .map((segment) => segment.startsWith(':') ? '[^/]+' : escapeRegExp(segment));

    return new RegExp(`^/${matcherParts.join('/')}$`, 'i');
}

const figshareAdminPostPaths = figshareAdminApiRoutes
    .filter(route => route.method === 'post' && route.request?.body?.required)
    .map(route => buildBodyParserRouteMatcher(route.path));

function resolveBodyParserSkipPaths(customConfig?: Partial<CustomConfig>): string[] {
    const configuredSkipPaths = customConfig?.bodyParser?.skipPaths;
    if (Array.isArray(configuredSkipPaths)) {
        return configuredSkipPaths.filter((skipPath): skipPath is string => typeof skipPath === 'string');
    }
    if (configuredSkipPaths && typeof configuredSkipPaths === 'object') {
        return Object.values(configuredSkipPaths).filter((skipPath): skipPath is string => typeof skipPath === 'string');
    }
    return [];
}

function resolveBodyParserSkipMatchers(customConfig?: Partial<CustomConfig>): RegExp[] {
    const configuredSkipPaths = customConfig?.bodyParser?.skipPaths;
    if (_cachedBodyParserSkipPathConfig !== configuredSkipPaths) {
        _cachedBodyParserSkipPathConfig = configuredSkipPaths;
        _cachedBodyParserSkipPathMatchers = resolveBodyParserSkipPaths(customConfig)
            .map((skipPath) => buildBodyParserRouteMatcher(skipPath))
            .filter((matcher): matcher is RegExp => matcher !== null);
    }

    return _cachedBodyParserSkipPathMatchers;
}

type UploadUpstream = { upload: (...args: unknown[]) => unknown };
type UploadRequest = Sails.Req & { file?: (...args: unknown[]) => UploadUpstream };

/** Keep streamed upload completion callbacks in the context where upload() was called. */
function bindMultipartUploadCallbacks(req: Sails.Req): void {
    const uploadRequest = req as UploadRequest;
    const file = uploadRequest.file;
    if (typeof file !== 'function') {
        return;
    }
    const boundUpstreams = new WeakSet<UploadUpstream>();
    uploadRequest.file = function (this: UploadRequest, ...args: unknown[]) {
        const upstream = file.apply(this, args);
        if (upstream && typeof upstream.upload === 'function' && !boundUpstreams.has(upstream)) {
            const upload = upstream.upload;
            upstream.upload = function (this: UploadUpstream, ...uploadArgs: unknown[]) {
                const last = uploadArgs.length - 1;
                const callback = uploadArgs[last];
                if (typeof callback === 'function') {
                    uploadArgs[last] = AsyncResource.bind(callback as (...args: unknown[]) => unknown);
                }
                return upload.apply(this, uploadArgs);
            };
            boundUpstreams.add(upstream);
        }
        return upstream;
    };
}

const bodyParserErrorTypes = [
    'entity.parse.failed',
    'entity.too.large',
    'encoding.unsupported',
    'charset.unsupported',
    'parameters.too.many',
    'request.aborted',
    'request.size.invalid',
    'stream.encoding.set',
    'stream.not.readable',
];

/** Parser errors may contain the entire body in properties, messages, and stacks. */
function sanitizeBodyParserError(error: unknown): unknown {
    if (!error) {
        return error;
    }
    const safeError = new Error('Could not parse request body.');
    safeError.name = 'RequestBodyParserError';
    // Keep transport metadata, without forwarding the original error or its cause.
    if (typeof error === 'object') {
        const source = error as Record<string, unknown>;
        for (const key of ['status', 'statusCode']) {
            const value = source[key];
            if (typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599) {
                Object.assign(safeError, { [key]: value });
            }
        }
        if (typeof source.type === 'string' && bodyParserErrorTypes.includes(source.type)) {
            Object.assign(safeError, { type: source.type });
        }
    }
    return safeError;
}

export function shouldSkipBodyParser(requestPath: string, configuredSkipPaths: string[]): boolean {
    const normalizedRequestPath = normalizeBodyParserPath(requestPath);
    return configuredSkipPaths.some((configuredSkipPath) => {
        const routeMatcher = buildBodyParserRouteMatcher(configuredSkipPath);
        return routeMatcher?.test(normalizedRequestPath) ?? false;
    });
}

export function isImmutableAssetPath(reqPath: string): boolean {
    // Production Angular application builds use [name]-[hash], with esbuild's
    // eight-character uppercase base32 hash. Limit this convention to the known
    // JS/CSS bundle names in Angular browser output directories. This recognizes
    // a build naming convention; it does not verify a hash against file contents.
    const pathname = reqPath.split('?')[0];
    if (/^\/default\/default\/styles\/admin-initial\.[a-f0-9]{12}\.min\.css$/.test(pathname)) return true;
    // Only bundled default fonts carry the checked-in SHA-256 suffix. Uploaded
    // brand typefaces and other stable font URLs keep the existing cache policy.
    if (/^\/(?:[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/)?fonts\/google\/[a-z0-9-]+-[a-f0-9]{12}\.woff2$/.test(pathname)) return true;
    return /^\/(?:[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/)?angular\/[A-Za-z0-9_-]+\/browser\/(?:(?:main|polyfills|scripts|chunk)-[A-Z2-7]{8}\.js|styles-[A-Z2-7]{8}\.css)$/.test(pathname);
}

export interface CompanionAuthorizationDecision {
    isCompanionRequest: boolean;
    allowed: boolean;
    statusCode?: number;
    body?: Record<string, unknown>;
}

function isAuthenticatedRequest(req: Request): boolean {
    return typeof (req as Request & { isAuthenticated?: () => boolean }).isAuthenticated === 'function'
        && Boolean((req as Request & { isAuthenticated: () => boolean }).isAuthenticated());
}

export function authorizeCompanionRequest(req: Request, normalizedRoute: string, requestPath: string): CompanionAuthorizationDecision {
    const isCompanionRequest = requestPath === normalizedRoute || requestPath.startsWith(`${normalizedRoute}/`);
    if (!isCompanionRequest) {
        return { isCompanionRequest: false, allowed: true };
    }

    if (!isAuthenticatedRequest(req)) {
        return {
            isCompanionRequest: true,
            allowed: false,
            statusCode: 401,
            body: { message: 'Authentication required' },
        };
    }

    const reqSessionBranding = String((req as Request & { session?: { branding?: unknown } }).session?.branding ?? '').trim();
    if (!reqSessionBranding) {
        return {
            isCompanionRequest: true,
            allowed: false,
            statusCode: 403,
            body: { message: 'Access Denied' },
        };
    }

    const brand = BrandingService.getBrand(reqSessionBranding);
    if (!brand) {
        return {
            isCompanionRequest: true,
            allowed: false,
            statusCode: 403,
            body: { message: 'Access Denied' },
        };
    }

    const rules = PathRulesService.getRulesFromPath(requestPath, brand);
    if (!rules || rules.length === 0) {
        return {
            isCompanionRequest: true,
            allowed: true,
        };
    }

    const userRoles = (req as Request & { user?: { roles?: unknown[] } }).user?.roles ?? [];
    const canRead = PathRulesService.canRead(rules, userRoles as Parameters<typeof PathRulesService.canRead>[1], brand.name);
    if (!canRead) {
        return {
            isCompanionRequest: true,
            allowed: false,
            statusCode: 403,
            body: { message: 'Access Denied' },
        };
    }

    return {
        isCompanionRequest: true,
        allowed: true,
    };
}

const getCookieValue = (cookieHeader: string | undefined, cookieName: string): string | undefined => {
    if (!cookieHeader) {
        return undefined;
    }
    const segments = cookieHeader.split(';');
    for (const rawSegment of segments) {
        const segment = rawSegment.trim();
        if (!segment.startsWith(`${cookieName}=`)) {
            continue;
        }
        const encodedValue = segment.substring(cookieName.length + 1).trim();
        if (!encodedValue) {
            return undefined;
        }
        try {
            return decodeURIComponent(encodedValue);
        } catch (_err) {
            return encodedValue;
        }
    }
    return undefined;
};

const companionSendTokenCsp = "default-src 'none'; script-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; style-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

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
    const trimmedProvider = String(provider ?? '').trim().toLowerCase();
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
    return `<!DOCTYPE html><html><head><meta charset="utf-8" /></head><body><div hidden id="companion-send-token-config">${configJson}</div><script>(function(){'use strict';var configElement=document.getElementById('companion-send-token-config');var config={targetOrigin:'',provider:'',secureCookie:false};try{config=JSON.parse(configElement&&configElement.textContent?configElement.textContent:'{}');}catch(_e){}var origin=typeof config.targetOrigin==='string'?config.targetOrigin:'';var provider=typeof config.provider==='string'?config.provider:'';var query=new URLSearchParams(window.location.search);var hashRaw=window.location.hash&&window.location.hash.charAt(0)==='#'?window.location.hash.slice(1):'';var hash=new URLSearchParams(hashRaw);var token=(query.get('uppyAuthToken')||hash.get('uppyAuthToken')||'').trim();if(!origin||!token){if(origin){window.location.replace(origin);}return;}if(provider){var storageKey='companion-'+provider+'-auth-token';var cookieName='uppyAuthToken--'+provider;if(provider==='drive'||provider==='googledrive'){storageKey='companion-GoogleDrive-auth-token';cookieName='uppyAuthToken--googledrive';}if(provider==='onedrive'){storageKey='companion-OneDrive-auth-token';}try{window.localStorage.setItem(storageKey,token);}catch(_e){}document.cookie=cookieName+'='+encodeURIComponent(token)+'; Path=/; Max-Age=34560000; SameSite=Lax'+(config.secureCookie?'; Secure':'');}var data={token:token};var openerRef=null;try{openerRef=window.opener||null;}catch(_e){}if(!openerRef){window.location.replace(origin);return;}var attempts=0;var send=function(){attempts+=1;try{openerRef.postMessage(data,origin);}catch(_e){}if(attempts<5){setTimeout(send,150);return;}setTimeout(function(){try{window.close();}catch(_e){}},300);};send();})();</script>Completing sign in...</body></html>`;
}

export function sanitizeStaticSegment(value: string): string | null {
    const decoded = decodeStaticPathPart(value);
    if (!decoded || !/^[A-Za-z0-9_-]+$/.test(decoded)) {
        return null;
    }
    return decoded;
}

export function sanitizeStaticResourcePath(value: string): string | null {
    const withoutQuery = value.split('?')[0];
    if (!withoutQuery || withoutQuery.includes('\0')) {
        return null;
    }

    const sanitizedParts: string[] = [];
    for (const part of withoutQuery.split('/')) {
        const decoded = decodeStaticPathPart(part);
        if (!decoded || decoded === '.' || decoded === '..' || decoded.includes('\0') || decoded.includes('/') || decoded.includes('\\')) {
            return null;
        }
        sanitizedParts.push(decoded);
    }
    return sanitizedParts.join('/');
}

export function resolvePublicAssetPath(basePublicDir: string, ...segments: string[]): string | null {
    const resolvedBase = path.resolve(basePublicDir);
    const resolvedPath = path.resolve(resolvedBase, ...segments);
    if (resolvedPath !== resolvedBase && !resolvedPath.startsWith(`${resolvedBase}${path.sep}`)) {
        return null;
    }
    return resolvedPath;
}

export function resolveHookStaticAssetPath(appPath: string, requestUrl: string): string | null {
    const requestPath = String(requestUrl ?? '').split('?')[0];
    if (!requestPath || !isStaticAssetPath(requestPath)) {
        return null;
    }

    const splitUrl = requestPath.split('/');
    const candidates: string[] = [];

    if (splitUrl.length > 3) {
        const branding = sanitizeStaticSegment(splitUrl[1]);
        const portal = sanitizeStaticSegment(splitUrl[2]);
        const resourceLocation = sanitizeStaticResourcePath(splitUrl.slice(3).join('/'));
        if (branding && portal && resourceLocation) {
            candidates.push(
                `${branding}/${portal}/${resourceLocation}`,
                `default/${portal}/${resourceLocation}`,
                `default/default/${resourceLocation}`
            );
        }
    }

    const directResourceLocation = sanitizeStaticResourcePath(splitUrl.slice(1).join('/'));
    if (directResourceLocation) {
        candidates.push(directResourceLocation);
    }

    const publicBasePath = path.resolve(appPath, '.tmp', 'public');
    for (const candidate of Array.from(new Set(candidates))) {
        const coreAssetPath = resolvePublicAssetPath(publicBasePath, candidate);
        if (coreAssetPath && fs.existsSync(coreAssetPath)) {
            return null;
        }
        const resolvedAsset = resolveHookAssetFile(appPath, candidate);
        if (resolvedAsset) {
            return resolvedAsset.absolutePath;
        }
    }

    return null;
}

function decodeStaticPathPart(value: string): string | null {
    try {
        return decodeURIComponent(value);
    } catch (_err) {
        return null;
    }
}

// The package also honors no-transform, existing Content-Encoding, MIME type,
// response size and Accept-Encoding. Keep latency-sensitive streams and file
// downloads untouched; stream producers can opt out with X-Accel-Buffering: no.
const compressResponse: RequestHandler = compression({
    filter: (req: Request, res: Response) => {
        if (req.headers.range || res.statusCode === 206 ||
            /^text\/event-stream\b/i.test(String(res.getHeader('Content-Type') || '')) ||
            /\battachment\b/i.test(String(res.getHeader('Content-Disposition') || '')) ||
            res.getHeader('X-Accel-Buffering') === 'no') {
            return false;
        }
        return compression.filter(req, res);
    },
});

export const http: HttpConfig = {
    rootContext: '',
    compression: { enabled: process.env.NODE_ENV !== 'production' },

    middleware: {
        compress: function (req: Sails.Req, res: Sails.Res, next: Sails.NextFunction) {
            // app.js uses rc, which leaves nested environment values as strings.
            if (String(sails.config.http.compression?.enabled) !== 'true') return next();
            return compressResponse(req, res, next);
        },
        // Lazy load redboxSession to support async shim generation
        redboxSession: function (req: Sails.Req, res: Sails.Res, next: Sails.NextFunction) {
            if (!_lazyRedboxSessionMiddleware) {
                // Initialize the session middleware with the resolved Sails config so environment overrides apply.
                const resolvedSessionConfig = (sails.config as { redboxSession?: typeof redboxSessionConfigValue }).redboxSession || redboxSessionConfigValue;
                _lazyRedboxSessionMiddleware = redboxSessionMiddleware(resolvedSessionConfig) as unknown as RequestHandler;
            }
            return _lazyRedboxSessionMiddleware(req, res, next);
        },

        // Lazy load passport middleware to use sails.config.passport
        // This ensures we use the same passport instance that has deserializeUser configured
        passportInit: function (req: Request, res: Response, next: NextFunction) {
            if (typeof sails.config.passport.initialize !== 'function') {
                throw new Error(`Passport init failed: sails.config.passport.initialize is not a function.`);
            }
            const middleware = sails.config.passport.initialize() as unknown as RequestHandler;
            return middleware(req, res, next);
        },
        passportSession: function (req: Request, res: Response, next: NextFunction) {
            if (typeof sails.config.passport.session !== 'function') {
              throw new Error(`Passport session failed: sails.config.passport.session is not a function.`);
            }
            const middleware = sails.config.passport.session() as unknown as RequestHandler;
            return middleware(req, res, next);
        },

        companion: function (req: Sails.Req, res: Sails.Res, next: Sails.NextFunction) {
            const companionConfig = sails.config.companion;
            if (!companionConfig?.enabled) {
                return next();
            }

            const companionSecret = String(companionConfig.secret ?? '').trim();
            if (!companionSecret || companionSecret.length < 32) {
                return next(new Error('Companion is enabled but companion.secret is missing or too short. Configure a secret with at least 32 characters.'));
            }

            const route = String(companionConfig.route ?? '/companion').trim();
            const normalizedRoute = route.startsWith('/') ? route : `/${route}`;
            const requestPath = (req.originalUrl ?? req.url).split('?')[0];
            const authorizationDecision = authorizeCompanionRequest(req, normalizedRoute, requestPath);
            if (!authorizationDecision.isCompanionRequest) {
                return next();
            }
            if (!authorizationDecision.allowed) {
                const statusCode = authorizationDecision.statusCode ?? 403;
                return res.status(statusCode).json(authorizationDecision.body ?? { message: 'Access Denied' });
            }

            const relativePath = requestPath.substring(normalizedRoute.length);
            const relativePathParts = relativePath.split('/').filter(Boolean);
            const hasAuthTokenHeader = typeof req.headers?.['uppy-auth-token'] === 'string'
                && req.headers['uppy-auth-token'].trim().length > 0;
            const hasAuthTokenQuery = typeof req.query?.uppyAuthToken === 'string'
                && req.query.uppyAuthToken.trim().length > 0;
            if (!hasAuthTokenHeader && !hasAuthTokenQuery && relativePathParts.length > 0) {
                const providerName = relativePathParts[0];
                const cookieHeader = req.headers?.cookie;
                const cookieToken = getCookieValue(cookieHeader, `uppyAuthToken--${providerName}`)
                    || (providerName === 'drive'
                        ? getCookieValue(cookieHeader, 'uppyAuthToken--googledrive')
                        : undefined);
                if (cookieToken) {
                    req.headers['uppy-auth-token'] = cookieToken;
                    if (req.query && typeof req.query === 'object') {
                        (req.query as Record<string, unknown>).uppyAuthToken = cookieToken;
                    }
                    console.debug(`Companion auth token restored from cookie for provider "${providerName}".`);
                }
            }
            const isSendTokenPath = relativePathParts.length === 2 && relativePathParts[1] === 'send-token';
            if (isSendTokenPath) {
                const appUrl = String((sails.config as { appUrl?: unknown }).appUrl ?? '').trim();
                if (appUrl) {
                    res.setHeader('Content-Type', 'text/html; charset=utf-8');
                    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
                    res.setHeader('Pragma', 'no-cache');
                    res.setHeader('Expires', '0');
                    res.setHeader('Content-Security-Policy', companionSendTokenCsp);
                    return res.send(buildCompanionSendTokenHtml(appUrl, relativePathParts[0] ?? ''));
                }
            }

            if (!_lazyCompanionMiddleware || _lazyCompanionMountPath !== normalizedRoute) {
                const companionFilePath = String(companionConfig.filePath ?? '/tmp/companion').trim();
                try {
                    fs.mkdirSync(companionFilePath, { recursive: true });
                    fs.accessSync(companionFilePath, fs.constants.R_OK | fs.constants.W_OK);
                } catch (err: unknown) {
                    if (err instanceof Error) {
                        return next(new Error(`Companion filePath "${companionFilePath}" is not accessible: ${err.message}`));
                    }
                    return next(new Error(`Companion filePath "${companionFilePath}" is not accessible.`));
                }

                const companionModule = require('@uppy/companion');
                const appFactory = companionModule?.app || companionModule?.companion?.app;
                if (typeof appFactory !== 'function') {
                    console.warn('Companion is enabled but companion module app export is not a function; skipping companion middleware initialization.');
                    return next();
                }

                const providerOptions = { ...(companionConfig.providerOptions || {}) } as Record<string, unknown>;
                if ('google' in providerOptions) {
                    if (!('drive' in providerOptions)) {
                        providerOptions.drive = providerOptions.google;
                    }
                    delete providerOptions.google;
                    console.warn('Companion config key "providerOptions.google" is deprecated and has been remapped to "providerOptions.drive". Update your config to use "drive".');
                }

                const configuredCorsOrigins = companionConfig.corsOrigins;
                const defaultCorsOrigin = String((sails.config as { appUrl?: unknown }).appUrl ?? '').trim();
                const corsOrigins = configuredCorsOrigins ?? (defaultCorsOrigin || undefined);
                const companionUploadHeaders: Record<string, string> = {
                    ...(companionConfig.uploadHeaders || {}),
                };
                const uploadSecretHeader = String(companionConfig.attachmentSecretHeader ?? 'x-companion-secret')
                    .trim() || 'x-companion-secret';
                const uploadSecret = String(companionConfig.attachmentSecret ?? companionConfig.secret ?? '').trim();
                if (uploadSecret) {
                    companionUploadHeaders[uploadSecretHeader] = uploadSecret;
                }

                const companionAppResult = appFactory({
                    providerOptions,
                    filePath: companionFilePath,
                    secret: companionSecret,
                    uploadUrls: companionConfig.uploadUrls || [],
                    tusDeferredUploadLength: companionConfig.tusDeferredUploadLength ?? true,
                    uploadHeaders: companionUploadHeaders,
                    server: companionConfig.server || {},
                    corsOrigins,
                    metrics: companionConfig.metrics || false,
                    debug: companionConfig.debug || false,
                    i18n: companionConfig.i18n || undefined
                });

                const companionMiddleware = typeof companionAppResult === 'function'
                    ? companionAppResult
                    : companionAppResult?.app;
                if (typeof companionMiddleware !== 'function') {
                    console.warn('Companion initialization did not return a callable middleware app; skipping companion middleware initialization.');
                    return next();
                }

                _lazyCompanionMiddleware = companionMiddleware;
                _lazyCompanionMountPath = normalizedRoute;
                _lazyCompanionSocketWired = false;
            }

            if (!_lazyCompanionSocketWired) {
                const companionModule = require('@uppy/companion');
                const socketFactory = companionModule?.socket || companionModule?.companion?.socket;
                const httpServer = sails?.hooks?.http?.server;
                if (typeof socketFactory === 'function' && httpServer) {
                    socketFactory(httpServer);
                }
                _lazyCompanionSocketWired = true;
            }

            if (!_lazyCompanionMiddleware) {
                return next();
            }

            const originalUrl = req.url;
            const originalOriginalUrl = req.originalUrl;
            const restoreUrls = () => {
                req.url = originalUrl;
                if (typeof originalOriginalUrl === 'string') {
                    req.originalUrl = originalOriginalUrl;
                }
            };
            if (req.url.startsWith(_lazyCompanionMountPath)) {
                req.url = req.url.substring(_lazyCompanionMountPath.length) || '/';
            }
            // Keep originalUrl intact so Grant's prefix matching (which uses originalUrl)
            // still sees the configured server.path (e.g. /companion/connect/*).

            try {
                return _lazyCompanionMiddleware(req, res, (err?: unknown) => {
                    restoreUrls();
                    if (err) {
                        return next(err as Error);
                    }
                    return next();
                });
            } catch (err: unknown) {
                restoreUrls();
                if (err instanceof Error) {
                    return next(err);
                }
                return next(new Error(String(err ?? 'Unknown companion middleware error')));
            }
        },

        hookStaticAssets: function (req: Request, res: Response, next: NextFunction) {
            const hookAssetPath = resolveHookStaticAssetPath(sails.config.appPath, req.url);
            if (!hookAssetPath) {
                return next();
            }
            return res.sendFile(hookAssetPath, (err?: Error) => {
                if (err) {
                    return next(err);
                }
            });
        },

        brandingAndPortalAwareStaticRouter: function (req: Sails.Req, res: Sails.Res, next: Sails.NextFunction) {
            const extendedReq = req;
            const existsSync = fs.existsSync;

            // Checks the branding and portal parameters if the resource isn't overidden for the required portal and branding,
            // it routes the request to the default location
            const url = req.url;
            const splitUrl = url.split('/');

            if (splitUrl.length > 3) {
                const branding = sanitizeStaticSegment(splitUrl[1]);
                const portal = sanitizeStaticSegment(splitUrl[2]);
                const resourceLocation = sanitizeStaticResourcePath(splitUrl.slice(3, splitUrl.length).join("/"));
                if (extendedReq.options == null) {
                    extendedReq.options = {};
                }
                if (extendedReq.options.locals == null) {
                    extendedReq.options.locals = {};
                }
                if (branding != null && extendedReq.options.locals.branding == null) {
                    extendedReq.options.locals.branding = branding;
                }
                if (portal != null && extendedReq.options.locals.portal == null) {
                    extendedReq.options.locals.portal = portal;
                }

                let resolvedPath: string | null = null;
                if (branding && portal && resourceLocation) {
                    const publicBasePath = path.resolve(sails.config.appPath, '.tmp', 'public');
                    let locationToTest = resolvePublicAssetPath(publicBasePath, branding, portal, resourceLocation);
                    if (locationToTest && existsSync(locationToTest)) {
                        resolvedPath = "/" + branding + "/" + portal + "/" + resourceLocation;
                    }

                    if (resolvedPath == null) {
                        locationToTest = resolvePublicAssetPath(publicBasePath, 'default', portal, resourceLocation);
                        if (locationToTest && existsSync(locationToTest)) {
                            resolvedPath = "/default/" + portal + "/" + resourceLocation;
                        }
                    }
                    if (resolvedPath == null) {
                        locationToTest = resolvePublicAssetPath(publicBasePath, 'default', 'default', resourceLocation);
                        if (locationToTest && existsSync(locationToTest)) {
                            resolvedPath = "/default/default/" + resourceLocation;
                        }
                    }
                }

                // We found the resource in a location so let's set the url on the request to it so that the static server can serve it
                if (resolvedPath != null) {
                    req.url = resolvedPath;
                }

                RequestChronicleHelper.fromReq(sails.log, req, { settings: sails.config?.log?.requestChronicle }).addInfo({
                    branding: branding ?? extendedReq.options.locals.branding,
                    portal: portal ?? extendedReq.options.locals.portal,
                });
            }
            next();
        },

        translate: function (req: Sails.Req, res: Sails.Res, next: Sails.NextFunction) {
            next();
        },

        order: [
            'requestChronicle',
            'compress',
            'cacheControl',
            'redirectNoCacheHeaders',
            'cookieParser',
            'redboxSession',
            'passportInit',
            'passportSession',
            'companion',
            'myBodyParser',
            'poweredBy',
            'router',
            'translate',
            'hookStaticAssets',
            'brandingAndPortalAwareStaticRouter',
            'www',
            'favicon',
        ],

        myBodyParser: function (req: Sails.Req, res: Sails.Res, next: Sails.NextFunction) {
            const requestPath = req.originalUrl ?? req.url;
            const normalizedRequestPath = normalizeBodyParserPath(requestPath);
            const root = normalizeBodyParserPath(sails.config.http?.rootContext ?? '').replace(/\/$/, '');
            const relativePath = root && normalizedRequestPath.startsWith(`${root}/`)
                ? normalizedRequestPath.slice(root.length) : root ? '' : normalizedRequestPath;
            // Full route structure: root / brand / portal / app / email-templates.
            const emailAdminPath = /^\/[^/]+\/[^/]+\/app\/email-templates(?:\/|$)/i.test(relativePath);
            const aiModelsPath = /^\/[^/]+\/[^/]+\/app\/ai-(?:models|profiles)(?:\/|$)/i.test(relativePath);
            if (aiModelsPath) {
                const parser = json({ limit: sails.config.generation?.provider?.maxRequestBytes ?? 512_000, strict: true });
                return parser(req, res, AsyncResource.bind((error?: unknown) => {
                    if (!error) return next();
                    res.set('Cache-Control', 'no-store');
                    return res.status((error as { type?: string }).type === 'entity.too.large' ? 413 : 400).json({
                        error: { code: 'GENERATION_REQUEST_INVALID', messageKey: relativePath.includes('/ai-profiles') ? 'ai-profiles-error-generation-request-invalid' : 'ai-models-error-generation-request-invalid', retryable: false },
                    });
                }));
            }
            const skipMatchers = resolveBodyParserSkipMatchers(sails.config.custom);
            if (skipMatchers.some((skipMatcher) => skipMatcher.test(normalizedRequestPath))) return next();
            if (emailAdminPath) {
                const parser = json({ limit: 8 * 1024 * 1024, strict: true });
                return parser(req, res, AsyncResource.bind((error?: unknown) => {
                    if (!error) return next();
                    const limit = (error as { type?: string }).type === 'entity.too.large';
                    res.set('Cache-Control', 'no-store');
                    return res.status(limit ? 413 : 400).json({
                        error: { code: limit ? 'LENGTH_LIMIT' : 'INVALID_TEMPLATE', message: limit ? 'Request body exceeds 8388608 bytes.' : 'A valid JSON request body is required.' },
                        diagnostics: [],
                    });
                }));
            }
            // A 2 MiB JSON file is sent as a JSON string in the import envelope;
            // escaped quotes/whitespace can double its transport size. Keep this
            // allowance local to import routes; the controller checks file bytes.
            const translationImport = /^\/[^/]+\/[^/]+\/admin\/translation\/[^/]+\/[^/]+\/import\/(preview|apply)$/.test(normalizedRequestPath);
            const partyImport = /^\/[^/]+\/[^/]+\/admin\/parties\/import\/(inspect|preview|apply)$/.test(normalizedRequestPath);
            const skipperMiddleware = skipper(translationImport || partyImport ? { limit: 5 * 1024 * 1024 } : {});
            // Multipart parser events originate outside the request's async context.
            return skipperMiddleware(req, res, AsyncResource.bind((error?: unknown) => {
                bindMultipartUploadCallbacks(req);
                // A reverse proxy may already have stripped the configured root context.
                if (error && req.method === 'POST' && figshareAdminPostPaths.some(pattern =>
                    pattern?.test(relativePath) || pattern?.test(normalizedRequestPath))) {
                    // Discard any partial input. Let the route check feature visibility,
                    // session and CSRF before its required-body schema returns a safe 400.
                    req.body = undefined;
                    return next();
                }
                if ((translationImport || partyImport) && error) {
                    const status = (error as { status?: number }).status === 413 ? 413 : 400;
                    res.status(status).json({ message: status === 413 ? 'Import request exceeds the transport limit' : 'Invalid JSON request' });
                    return;
                }
                next(sanitizeBodyParserError(error));
            }));
        },

        poweredBy: function (req: Sails.Req, res: Sails.Res, next: Sails.NextFunction) {
            res.set('X-Powered-By', "QCIF");
            return next();
        },

        redirectNoCacheHeaders: function (req: Sails.Req, res: Sails.Res, next: Sails.NextFunction) {
            const originalRedirect = res.redirect;

            // Patch the redirect function so that it sets the no-cache headers
            res.redirect = function (this: Response, urlOrStatus: string | number, statusOrUrl?: number | string) {
                res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
                res.set('Pragma', 'no-cache');
                res.set('Expires', '0');

                const redirect = originalRedirect as unknown as (...args: unknown[]) => Response;
                if (typeof urlOrStatus === 'number') {
                    return redirect.call(this, urlOrStatus, statusOrUrl as string | undefined);
                }
                if (typeof statusOrUrl === 'number') {
                    return redirect.call(this, statusOrUrl, urlOrStatus);
                }
                return redirect.call(this, urlOrStatus);
            };

            return next();
        },

        cacheControl: function (req: Sails.Req, res: Sails.Res, next: Sails.NextFunction) {
            const sessionTimeoutSeconds = sails.config.session === false || sails.config.session.cookie?.maxAge === undefined ? 31536000 : sails.config.session.cookie.maxAge / 1000;
            let cacheControlHeaderVal: string | null = null;
            let expiresHeaderVal: string | null = null;
            const rootContext = String(sails.config.http?.rootContext || '').replace(/^\/+|\/+$/g, '');
            const contextPrefix = rootContext ? `/${rootContext}` : '';
            const requestPath = contextPrefix && req.path.startsWith(`${contextPrefix}/`)
                ? req.path.slice(contextPrefix.length)
                : req.path;
            const noCachePaths = sails.config.custom?.cacheControl?.noCache || [];
            const hasNoStoreOverride = _.some(noCachePaths, suffix => _.endsWith(req.path, suffix));
            const isImmutableAsset = isImmutableAssetPath(requestPath) && !hasNoStoreOverride;
            if (isImmutableAsset) {
                cacheControlHeaderVal = 'public, max-age=31536000, immutable';
                expiresHeaderVal = new Date(new Date().getTime() + (31536000 * 1000)).toUTCString();
                const originalSetHeader = res.setHeader.bind(res);
                res.setHeader = function (name: string, value: number | string | readonly string[]) {
                    if (name.toLowerCase() === 'set-cookie') {
                        return res;
                    }
                    return originalSetHeader(name, value);
                } as typeof res.setHeader;
            } else if (isStaticAssetPath(requestPath)) {
                // Stable asset URLs can change between deployments. Pragma alone
                // does not override a positive Cache-Control max-age in browsers.
                cacheControlHeaderVal = hasNoStoreOverride
                    ? 'no-cache, no-store'
                    : 'no-cache';
                expiresHeaderVal = new Date(0).toUTCString();
            } else if (sessionTimeoutSeconds > 0) {
                // Warning: sails.config.custom might differ at runtime verify structure
                const isMatch = _.find(noCachePaths, (path => {
                    return _.endsWith(req.path, path);
                }));
                if (!_.isEmpty(isMatch)) {
                    cacheControlHeaderVal = 'no-cache, no-store';
                    expiresHeaderVal = new Date(0).toUTCString();
                } else {
                    cacheControlHeaderVal = 'max-age=' + sessionTimeoutSeconds + ', private';
                    const expiresMilli = new Date().getTime() + (sessionTimeoutSeconds * 1000);
                    expiresHeaderVal = new Date(expiresMilli).toUTCString();
                }
            } else {
                // when session expiry isn't set, defaults to one year for everything...
                cacheControlHeaderVal = 'max-age=' + 31536000 + ', private';
                expiresHeaderVal = new Date(new Date().getTime() + (31536000 * 1000)).toUTCString();
            }
            if (!_.isEmpty(cacheControlHeaderVal) && cacheControlHeaderVal) {
                res.set('Cache-Control', cacheControlHeaderVal);
            }
            if (!_.isEmpty(expiresHeaderVal) && expiresHeaderVal) {
                res.set('Expires', expiresHeaderVal);
            }
            // Required for OAuth popup flows (e.g. Uppy Companion providers)
            // so window.opener/window.closed checks are not blocked by COOP.
            res.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
            if (isImmutableAsset) {
                res.removeHeader('Pragma');
            } else {
                res.set('Pragma', 'no-cache');
            }
            return next();
        },

        requestChronicle: requestChronicle,
    },
};
