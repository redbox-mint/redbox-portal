import type { Response } from 'express';
import { retainHttpCallback, runHttpRequestHandler, trackHttpRequestWork } from './middleware/requestLifetime';
import * as _ from 'lodash';
import path from 'path';
import { resolveSiteTitle, resolveTranslation } from './responses/siteTitle';
import { sendTerminalErrorFallback } from './responses/terminalErrorFallback';
import { resolveHookViewFile } from './hooks/hookResources';
import type { ResolvedHookFile } from './hooks/hookResources';
import {
  BuildResponseType,
  RawJsonResponseMediaTypes,
  APIErrorResponse,
  ApiVersion,
  ApiVersionStrings,
  RBValidationError,
  ErrorResponseItemV2,
} from './model';
import {
  RequestChronicleHelper,
  RequestChronicleLimits,
  safeChronicleText,
  toChronicleError,
  toChronicleLogRecord,
} from './utilities/RequestChronicle';
import { CoreBase } from './CoreBase';

// Transitional Sails boundary. Remove with this controller when the comparison host retires.
interface SailsViewHost {
  sails: { config: unknown };
  BrandingService: {
    getRootContext(): string;
    getBrandAndPortalPath(req: Sails.Req): string;
    getBrandNameFromReq(req: Sails.Req): string;
    getBrand(name: string): unknown;
    hasActiveCustomTypeface(name: string): boolean;
  };
  TranslationService: { t(key: string, context?: Record<string, unknown>): unknown };
  CacheService: { getNgAppFileHash(app: string, prefix: string, before?: string, after?: string, evenEmpty?: boolean): string };
}

// Resolve services lazily. Error views and JSON fallbacks can run during startup.
const sailsHost: SailsViewHost = {
  get sails() { return sails; },
  get BrandingService() { return BrandingService; },
  get TranslationService() { return TranslationService; },
  get CacheService() { return CacheService; },
};

function sailsViewPage(req: Sails.Req, host: SailsViewHost) {
  const translator = req.options?.locals?.TranslationService as SailsViewHost['TranslationService'] | undefined;
  return {
    sailsView: true,
    get root() { return host.BrandingService.getRootContext(); },
    get base() { return host.BrandingService.getBrandAndPortalPath(req); },
    get brand() { return host.BrandingService.getBrand(host.BrandingService.getBrandNameFromReq(req)); },
    get reportBrand() {
      const name = req.session?.branding;
      if (typeof name !== 'string' || !name.trim()) throw new Error('Missing report session brand');
      return host.BrandingService.getBrand(name);
    },
    get typeface() { return host.BrandingService.hasActiveCustomTypeface(host.BrandingService.getBrandNameFromReq(req)); },
    get config() { return host.sails.config; },
    t: (key: string, context?: Record<string, unknown>) => (translator ?? host.TranslationService).t(key, context),
    param: (name: string) => req.param(name),
    bundleHash: (app: string, prefix: string, before?: string, after?: string, evenEmpty?: boolean) =>
      host.CacheService.getNgAppFileHash(app, prefix, before, after, evenEmpty),
  };
}

type ViewHelper = (...args: unknown[]) => unknown;
type HelperName = 'superPartial' | 'displayValue' | 'hasAdminRole' | 'hasRole';

// EJS includes receive a shallow copy of locals. Bind the partial renderer from
// functions.ejs through this render's closure, never through process globals.
export function sailsViewLocals(req: Sails.Req, host: SailsViewHost = sailsHost) {
  let helpers: Record<HelperName, ViewHelper>;
  const forward = (name: HelperName) => (...args: unknown[]) => helpers[name](...args);
  return {
    page: sailsViewPage(req, host),
    registerSailsHelpers: (value: Record<HelperName, ViewHelper>) => { helpers = value; },
    superPartial: forward('superPartial'),
    displayValue: forward('displayValue'),
    hasAdminRole: forward('hasAdminRole'),
    hasRole: forward('hasRole'),
  };
}

export namespace Controllers.Core {
  type ResolvedViewFile = ResolvedHookFile;

  /**
   * Core controller which defines common logic between controllers.
   *
   * Workflow details:
   * - First, the "_handleRequest" method must be called. It ensures common stuff happens, and bind some data into the option object.
   * - It calls a magic method such as "__beforeIndex" if the request was coming from an "index" method.
   * - If it doesn't find any specific magic method to call, it calls directly the "__beforeEach" method.
   * - If it does find a custom magic method, then the "__beforeIndex" will automatically call the "__beforeEach" once it is done.
   * - Once all the "__before" magic methods have been called, the caller's callback function is called.
   *
   * The options object contains specific stuff that belongs to the controllers logic, I could have use the req but I prefer not.
   *
   * The public methods such as index/show/etc. are defined but send by default a 404 response if they are not overridden in the child class.
   * They exists just to bind by default all these methods without take care if they exists or not in order to speed up development.
   *
   * @extensionPoint Hook controllers extend this class, retain inherited `_exportedMethods`, and export replacements under the same controller registry name.
   * @remarks Use `sendResp` for responses so API versioning and the standard response envelope remain consistent.
   * @see https://github.com/redbox-mint/redbox-portal/wiki/Redbox-Loader
   */
  export class Controller extends CoreBase {
    /**
     * Overrides for the settings in `config/controllers.js`
     * (specific to the controller where it's defined)
     * Specific to sails. Don't rename.
     */
    protected _config: Record<string, unknown> = {};

    /**
     * Theme used by the controller by default.
     * Could be overridden by the user theme. (One day, when the feature will be done...)
     */
    protected _theme: string = 'default';

    /**
     * Layout used by the controller by default.
     */
    protected _layout: string = 'default';

    /**
     * Relative path to a layout from a view.
     */
    protected _layoutRelativePath: string = '../_layouts/';

    /**
     * Default exported methods.
     * These methods will be accessible.
     */
    private _defaultExportedMethods: string[] = [
      // Sails controller custom config.
      '_config',
    ];

    protected _loggerNamespaceSuffix: string = 'Controller';

    /**
     **************************************************************************************************
     **************************************** Public methods ******************************************
     **************************************************************************************************
     */

    /**
     * Returns an object that contains all exported methods of the controller.
     * These methods must be defined in either the "_defaultExportedMethods" or "_exportedMethods" arrays.
     *
     * @returns {*}
     */
    public exports(): Record<string, unknown> {
      // Merge default array and custom array from child.
      const methods = this._defaultExportedMethods.concat(this._exportedMethods);
      const exportedMethods: Record<string, unknown> = {};
      const controller = this as Record<string, unknown>;

      for (let i = 0; i < methods.length; i++) {
        const methodName = methods[i];
        const member = controller[methodName];
        // Check if the method exists.
        if (typeof member !== 'undefined') {
          // Check that the method shouldn't be private. (Exception for _config, which is a sails config)
          if (methodName[0] !== '_' || methodName === '_config') {
            if (_.isFunction(member)) {
              const bound = (member as (...args: unknown[]) => unknown).bind(this);
              const invoke = (args: unknown[]) => runHttpRequestHandler(args[0], () => bound(...args));
              // Sails catches rejected action promises only for AsyncFunction.
              exportedMethods[methodName] = bound.constructor.name === 'AsyncFunction'
                ? async (...args: unknown[]) => invoke(args)
                : (...args: unknown[]) => invoke(args);
            } else {
              exportedMethods[methodName] = member;
            }
          } else {
            this.logger.error(
              `The controller method "${methodName}" is not public and cannot be exported from ${this.constructor?.name}`
            );
          }
        } else {
          this.logger.error(`The controller method "${methodName}" does not exist on ${this.constructor?.name}`);
        }
      }

      return exportedMethods;
    }

    /**
     **************************************************************************************************
     **************************************** Protected methods ******************************************
     **************************************************************************************************
     */

    /**
     * Acts as a requests workflow handler to automatically call magic methods such as "__before".
     * Used to call magic methods before the targeted methods is called.
     * Bind some data as well, like the current controller and action name.
     *
     * @param req       Request.
     * @param res       Response.
     * @param callback  Function to execute.
     * @param options   Object that contains options.
     *          controller  Controller      Child controller class. (static)
     *
     */
    protected _handleRequest(
      req: Sails.Req,
      res: Sails.Res,
      callback: (req: Sails.Req, res: Sails.Res, options: Record<string, unknown>) => void,
      options: Record<string, unknown> = {}
    ): void {
      callback(req, res, options);
    }

    /**
     **************************************************************************************************
     **************************************** Controller basic methods ********************************
     **************************************************************************************************
     */

    /**
     * Displays the global content, displays several resources.
     * This method is just to return a 404 error and explain the role.
     *
     * @param req       Request.
     * @param res       Response.
     * @param callback  Function to execute.
     * @param options   Object that contains options.
     */
    public index(req: Sails.Req, res: Sails.Res, callback: unknown, _options: Record<string, unknown> = {}): void {
      res.notFound();
    }

    private getCoreViewRoot(): string {
      return path.resolve(sails.config.appPath, 'views');
    }

    private resolveCoreViewFile(viewPath: string): ResolvedViewFile | null {
      return resolveHookViewFile(sails.config.appPath, viewPath, {
        roots: [this.getCoreViewRoot()],
        extension: '.ejs',
      });
    }

    private resolveViewCandidate(viewPath: string): ResolvedViewFile | null {
      return resolveHookViewFile(sails.config.appPath, viewPath) ?? this.resolveCoreViewFile(viewPath);
    }

    private resolveViewFile(branding: string, portal: string, view: string): ResolvedViewFile | null {
      const candidates = [
        `${branding}/${portal}/${view}`,
        `default/${portal}/${view}`,
        `default/default/${view}`,
        view,
      ];

      for (const candidate of candidates) {
        const resolvedView = this.resolveViewCandidate(candidate);
        if (resolvedView) {
          return resolvedView;
        }
      }

      return null;
    }

    private resolveLayoutFile(branding: string, portal: string): ResolvedViewFile | null {
      const candidates = [
        `${branding}/${portal}/${this._layoutRelativePath}${this._layout}`,
        `default/${portal}/${this._layoutRelativePath}${this._layout}`,
        `default/default/${this._layoutRelativePath}${this._layout}`,
        `${branding}/${portal}/layout/layout`,
        `default/${portal}/layout`,
        'default/default/layout',
      ];

      for (const candidate of candidates) {
        const resolvedLayout = this.resolveViewCandidate(candidate);
        if (resolvedLayout) {
          return resolvedLayout;
        }
      }

      return null;
    }

    private getSailsViewPath(resolvedFile: ResolvedViewFile): string {
      return resolvedFile.relativePath.endsWith('.ejs')
        ? resolvedFile.relativePath.slice(0, -'.ejs'.length)
        : resolvedFile.relativePath;
    }

    private getRenderViewPath(resolvedFile: ResolvedViewFile): string {
      const sailsViewPath = this.getSailsViewPath(resolvedFile);
      if (resolvedFile.rootPath === this.getCoreViewRoot()) {
        return sailsViewPath;
      }
      return resolvedFile.absolutePath.endsWith('.ejs')
        ? resolvedFile.absolutePath.slice(0, -'.ejs'.length)
        : resolvedFile.absolutePath;
    }

    private getCoreMirrorDirectory(resolvedFile: ResolvedViewFile): string {
      return path.resolve(this.getCoreViewRoot(), path.dirname(resolvedFile.relativePath));
    }

    private addRequestBrandingAndPortal(req: Sails.Req, locals: Record<string, unknown>): void {
      const stringValue = (value: unknown): string | undefined => {
        return typeof value === 'string' && value.trim() ? value.trim() : undefined;
      };
      const requestParam = (name: string): string | undefined => {
        if (typeof req.param === 'function') {
          return stringValue(req.param(name));
        }
        return stringValue(req.params?.[name]);
      };

      let branding = stringValue(locals.branding) ?? requestParam('branding');
      let portal = stringValue(locals.portal) ?? requestParam('portal');

      // A route-level 404 has already run brandingAndPortal, but an unmatched
      // branded URL has no route parameters or policies. Recover its context
      // from the first two path segments so it receives the same theme.
      if (!branding || !portal) {
        const requestPath = stringValue(req.originalUrl) ?? stringValue(req.url);
        const segments = requestPath?.split('?')[0].split('/').filter(Boolean) ?? [];
        const rootContext = stringValue(sails.config.http?.rootContext);
        if (rootContext && segments[0] === rootContext) {
          segments.shift();
        }
        if (segments.length >= 2) {
          branding ??= segments[0];
          portal ??= segments[1];
        }
      }

      branding ??= stringValue(req.session?.branding) ?? stringValue(sails.config.auth?.defaultBrand) ?? 'default';
      portal ??= stringValue(req.session?.portal) ?? stringValue(sails.config.auth?.defaultPortal) ?? 'default';
      locals.branding = branding;
      locals.portal = portal;
    }

    public _getResolvedView(branding: string, portal: string, view: string): string | null {
      const resolvedView = this.resolveViewFile(branding, portal, view);
      return resolvedView ? this.getSailsViewPath(resolvedView) : null;
    }

    public _getResolvedLayout(branding: string, portal: string): string | null {
      const resolvedLayout = this.resolveLayoutFile(branding, portal);
      return resolvedLayout ? this.getSailsViewPath(resolvedLayout) : null;
    }

    public sendView(req: Sails.Req, res: Sails.Res, view: string, locals: Record<string, unknown> = {}): void {
      if (!req.options) {
        req.options = {};
      }
      if (req.options.locals == null) {
        req.options.locals = {};
      }
      const mergedLocal: Record<string, unknown> = Object.assign(
        {},
        req.options.locals as Record<string, unknown>,
        locals
      );
      this.addRequestBrandingAndPortal(req, mergedLocal);

      const branding = mergedLocal['branding'] as string;
      const portal = mergedLocal['portal'] as string;

      const resolvedView = this.resolveViewFile(branding, portal, view);
      const resolvedLayout = this.resolveLayoutFile(branding, portal);

      // Do not re-enter res.notFound here: the missing view may itself be the
      // 404 template. Preserve an existing error status and terminate safely.
      if (resolvedView === null) {
        sendTerminalErrorFallback(res);
        return;
      }

      // If we can resolve a layout set it explicitly for ejs-locals. Sails' built-in
      // layout calculation assumes one app views root, but hook views live elsewhere.
      if (resolvedLayout !== null && mergedLocal['layout'] !== false) {
        mergedLocal['_layoutFile'] = path.relative(
          path.dirname(resolvedView.absolutePath),
          resolvedLayout.absolutePath
        );
        mergedLocal['layout'] = false;
        mergedLocal['layoutDirectoryLocation'] = `${path.dirname(resolvedLayout.absolutePath)}${path.sep}`;
      }

      // Add some properties blueprints usually adds
      // TODO: Doesn't seem to be binding properly. Investigate
      mergedLocal.view = {};
      const sailsViewPath = this.getSailsViewPath(resolvedView);
      (mergedLocal.view as Record<string, string>).pathFromApp = sailsViewPath;
      (mergedLocal.view as Record<string, string>).ext = 'ejs';
      // merge with ng2 app...
      _.merge(mergedLocal, this.getNg2Apps(view));
      mergedLocal['templateDirectoryLocation'] = `${path.dirname(resolvedView.absolutePath)}${path.sep}`;
      mergedLocal['__dirname'] = resolvedView.absolutePath;
      mergedLocal['views'] = Array.from(
        new Set([
          this.getCoreMirrorDirectory(resolvedView),
          ...(resolvedLayout ? [this.getCoreMirrorDirectory(resolvedLayout)] : []),
        ])
      );

      // The merged locals are too large to record; the view path identifies what was rendered.
      this.updateChronicle(req, { view: sailsViewPath });

      Object.assign(mergedLocal, sailsViewLocals(req));
      res.view(this.getRenderViewPath(resolvedView), mergedLocal);
    }

    protected getSiteTitle(locals?: Record<string, unknown>): string {
      return resolveSiteTitle('Site', locals);
    }

    protected formatDocumentTitle(pageTitle?: unknown, locals?: Record<string, unknown>): string {
      const siteTitle = this.getSiteTitle(locals);
      const resolvedPageTitle = String(pageTitle ?? '').trim();

      if (!resolvedPageTitle || resolvedPageTitle === siteTitle) {
        return siteTitle;
      }

      return `${resolvedPageTitle} | ${siteTitle}`;
    }

    protected translate(key: string, locals?: Record<string, unknown>): string {
      return resolveTranslation(key, locals);
    }

    protected resolvePageTitleFromLocals(locals?: Record<string, unknown>): string | undefined {
      if (!locals) {
        return undefined;
      }

      if (typeof locals.pageTitle === 'string') {
        const literalPageTitle = locals.pageTitle.trim();
        if (literalPageTitle) {
          return literalPageTitle;
        }
      }

      const pageTitleKey = typeof locals.pageTitleKey === 'string' ? locals.pageTitleKey.trim() : '';
      if (!pageTitleKey) {
        return undefined;
      }

      const translatedTitle = resolveTranslation(pageTitleKey, locals);
      return translatedTitle || undefined;
    }

    /**
     * @deprecated Use `sendResp` instead.
     */
    public respond(
      req: Sails.Req,
      res: Sails.Res,
      ajaxCb: (req: Sails.Req, res: Sails.Res) => unknown,
      normalCb: (req: Sails.Req, res: Sails.Res) => unknown,
      _forceAjax = false
    ): unknown {
      if (this.isAjax(req) || _forceAjax === true) {
        return ajaxCb(req, res);
      } else {
        return normalCb(req, res);
      }
    }

    protected isAjax(req: Sails.Req): boolean {
      return req.headers['x-source'] === 'jsclient';
    }

    /**
     * @deprecated Use `sendResp` instead.
     */
    protected ajaxOk(req: Sails.Req, res: Sails.Res, msg = '', data: unknown = null, _forceAjax = false): Response {
      const payload = data ?? { status: true, message: msg };
      return this.sendResp(req, res, { data: payload, headers: this.getNoCacheHeaders() });
    }

    /**
     * @deprecated Use `sendResp` instead.
     */
    protected ajaxFail(req: Sails.Req, res: Sails.Res, msg = '', data: unknown = null, _forceAjax = false): Response {
      const payload = data ?? { status: false, message: msg };
      return this.sendResp(req, res, { data: payload, headers: this.getNoCacheHeaders() });
    }

    /**
     * @deprecated Use `sendResp` instead.
     */
    protected apiFail(req: Sails.Req, res: Sails.Res, statusCode = 500, errorResponse?: APIErrorResponse): Response {
      const displayErrors = [
        {
          title: errorResponse?.message ?? 'An error has occurred',
          detail: errorResponse?.details,
        },
      ];
      return this.sendResp(req, res, { status: statusCode, displayErrors, headers: this.getNoCacheHeaders() });
    }

    /**
     * @deprecated Use `sendResp` instead.
     */
    protected apiSuccess(req: Sails.Req, res: Sails.Res, jsonObj: unknown = null, statusCode = 200): Response {
      return this.sendResp(req, res, { data: jsonObj, status: statusCode, headers: this.getNoCacheHeaders() });
    }

    /**
     * @deprecated Use `sendResp` instead.
     */
    protected apiRespond(req: Sails.Req, res: Sails.Res, jsonObj: unknown = null, statusCode = 200): Response {
      return this.sendResp(req, res, { data: jsonObj, status: statusCode, headers: this.getNoCacheHeaders() });
    }

    /**
     * @deprecated Use `sendResp` instead.
     */
    protected ajaxRespond(req: Sails.Req, res: Sails.Res, jsonObj: unknown = null, _forceAjax?: boolean): Response {
      return this.sendResp(req, res, { data: jsonObj, headers: this.getNoCacheHeaders() });
    }

    protected getNg2Apps(viewPath: string): { ng2_apps: unknown[] } {
      if (sails.config.ng2.use_bundled && sails.config.ng2.apps[viewPath]) {
        const ng2Apps = sails.config.ng2.apps[viewPath];
        return { ng2_apps: Array.isArray(ng2Apps) ? ng2Apps : [] };
      } else {
        return { ng2_apps: [] };
      }
    }

    /**
     * Get the API version from the request.
     * Defaults to v1.
     * @param req The sails request.
     * @return The API version string.
     * @protected
     */
    protected getApiVersion(req: Sails.Req): ApiVersionStrings {
      const defaultVersion = ApiVersion.VERSION_1_0;

      const qs = req.query;
      const qsKey = 'apiVersion';
      const qsKeyLower = qsKey.toLowerCase();

      const headers = req.headers;
      const headerKey = 'X-ReDBox-Api-Version';
      const headerKeyLower = headerKey.toLowerCase();

      const qsValue = (_.get(qs, qsKey) ?? _.get(qs, qsKeyLower))?.toString()?.trim()?.toLowerCase();
      const headerValue = (_.get(headers, headerKey) ?? _.get(headers, headerKeyLower))
        ?.toString()
        ?.trim()
        ?.toLowerCase();

      if (qsValue && headerValue && qsValue !== headerValue) {
        sails.log.error(
          `If API version is provided in querystring (${qsValue}) and HTTP header (${headerValue}), they must match. ` +
            `Using default API version (${defaultVersion}).`
        );
        return defaultVersion;
      }

      // Use the HTTP header value first, then the query string value, then the default.
      const version = headerValue ?? qsValue ?? defaultVersion;

      const available: string[] = Object.values(ApiVersion);
      if (!available.includes(version)) {
        sails.log.error(
          `The provided API version (${version}) must be one of the known API versions: ${available.join(', ')}. ` +
            `Using default API version (${defaultVersion}).`
        );
        return defaultVersion;
      }

      sails.log.verbose(`Using API version '${version}' for url '${req.url}'.`);
      return version as ApiVersionStrings;
    }

    /**
     * Send a response built from the properties.
     *
     * Defaults / Conventions:
     * - The default response format is 'json'.
     * - If only 'data' is provided, the 'status' will be 200.
     * - If there are any 'errors', the 'status' will default to 500.
     * - If there are no displayErrors, a generic one will be added.
     * - Errors are never used as display errors, to avoid revealing implementation details.
     * - If there are any displayErrors:
     *   - the top-level status will be 500 if any status starts with 5, or
     *   - the top-level status will be 400 if any status starts with 4 and no statuses start with a 5, or
     *   - the top-level status will be 500 if none of the display errors has a status, and the top-level status is not already 4xx or 5xx.
     * - The response will be in the format matching the request kind (e.g. API, ajax).
     * - If there is no displayError.title and no displayError.detail, and displayError.code is set,
     *   the displayError.code will be used as a translation message identifier for displayError.title.
     * - Both displayError.title and displayError.detail will be treated as translation message identifiers.
     * - API v1 will return 'v1' if it is set.
     * - API v1 will return 'data' as the body on 'status' 200, if no 'v1' is supplied.
     *
     * @param req The sails request.
     * @param res The sails response.
     * @param buildResponse Build the response from these properties.
     * @protected
     */
    protected sendResp(req: Sails.Req, res: Sails.Res, buildResponse?: BuildResponseType): Response {
      const apiVersion = this.getApiVersion(req);
      // Destructure build response properties and set defaults.
      const {
        format = 'json',
        data: suppliedData,
        headers = {},
        errors = [],
        displayErrors = [],
        meta = {},
        prehydrate = undefined,
        v1 = null,
        chronicle = {},
      } = buildResponse ?? {};
      const data = suppliedData === undefined ? {} : suppliedData;
      // Response status defaults to 200.
      let { status = 200 } = buildResponse ?? {};

      // Collect and process the errors recursively
      const chronicleRunning = RequestChronicleHelper.existing(req)?.isRunning === true;
      const { collectedErrors, collectedDisplayErrors } = this.collectAndLogErrors(
        errors,
        displayErrors,
        !chronicleRunning
      );
      this.ensureDisplayErrors(collectedErrors, collectedDisplayErrors);
      status = this.resolveResponseStatus(status, collectedDisplayErrors);

      this.applyResponseHeaders(res, headers);
      this.applyResponseStatus(res, status);

      // Record the errors in the request chronicle, which is logged when the request finishes.
      this.updateChronicle(
        req,
        {
          ...chronicle,
          ...(collectedDisplayErrors.length > 0
            ? {
                // Slice before mapping, as the array may be large; the count is kept.
                displayErrorCount: collectedDisplayErrors.length,
                displayErrors: collectedDisplayErrors
                  .slice(0, RequestChronicleLimits.maxArrayItems)
                  .map(({ status, code, title, detail }) => ({
                    status,
                    code,
                    title,
                    detail,
                  })),
              }
            : {}),
        },
        chronicleRunning ? collectedErrors : []
      );
      if (status === 304) {
        sails.log.verbose('Send bodyless 304 response.');
        return res.end();
      }

      if (format === 'raw-json') {
        return this.sendRawJsonResponse(res, buildResponse?.mediaType, suppliedData);
      }

      // Delegate full version-specific responses (success + errors) to wrapper handlers.
      if (apiVersion === ApiVersion.VERSION_1_0) {
        return this.handleV1Response(res, format, status, collectedErrors, collectedDisplayErrors, v1, data, meta);
      }

      if (apiVersion === ApiVersion.VERSION_2_0) {
        return this.handleV2Response(
          res,
          format,
          status,
          collectedErrors,
          collectedDisplayErrors,
          data,
          meta,
          prehydrate
        );
      }

      const unknownSituation = {
        apiVersion,
        request: {
          method: req?.method,
          path: req?.path ?? req?.originalUrl,
        },
        response: {
          format,
          status,
          headers,
          meta,
          v1,
        },
        errors: {
          collectedErrors,
          collectedDisplayErrors,
        },
      };
      sails.log.error('Unknown API version in sendResp', unknownSituation);
      return res.status(500).json({ errors: [{ detail: 'Check server logs.' }], meta: {} });
    }

    /**
     * Add details and errors to the request chronicle, which is logged when the request finishes.
     * Values are sanitised and size-bounded, but prefer identifiers, counts, and codes over whole objects.
     * @param req The sails request.
     * @param info The details to add.
     * @param errors The errors to add.
     * @protected
     */
    protected updateChronicle(req: Sails.Req, info?: Record<string, unknown>, errors?: (Error | unknown)[]): void {
      try {
        const rc = RequestChronicleHelper.existing(req);
        if (rc === undefined) {
          // No request chronicle (e.g. socket or virtual requests): ignore the details, but don't lose errors.
          for (const error of errors ?? []) {
            sails.log.error(
              toChronicleLogRecord({ error: toChronicleError(error) }),
              'Error recorded without a request chronicle.'
            );
          }
          return;
        }
        rc.addInfo(info ?? {});
        (errors ?? []).forEach(error => rc.addError(error));
      } catch {
        try {
          sails.log.warn('Could not update the request chronicle.');
        } catch {
          // Recording details must never break the request.
        }
      }
    }

    /** Retain a callback response after an async action's own promise settles. */
    protected retainRequestCallback(req: Sails.Req): void {
      retainHttpCallback(req);
    }

    /**
     * Record the result of work that is not awaited before the response is sent, such as an audit event.
     * If the work finishes after the response, its result is logged separately with the request id,
     * so failures are never discarded.
     * @param req The sails request.
     * @param operation A short name for the operation, used as the request chronicle key.
     * @param work The work.
     * @protected
     */
    protected recordBackgroundOperation(req: Sails.Req, operation: string, work: PromiseLike<unknown>): void {
      trackHttpRequestWork(req, work);
      // Capture the helper now, in case the request options change before the work finishes.
      const rc = RequestChronicleHelper.existing(req);
      const onResult = (error?: unknown) => {
        try {
          if (rc !== undefined) {
            rc.addOperationResult(operation, error);
          } else if (error !== undefined) {
            const name = safeChronicleText(operation, 100);
            sails.log.error(
              toChronicleLogRecord({ operation: name, error: toChronicleError(error) }),
              `Operation '${name}' failed.`
            );
          }
        } catch {
          try {
            sails.log.warn('Could not record the result of a background operation.');
          } catch {
            // Recording the result must never cause an unhandled rejection.
          }
        }
      };
      try {
        Promise.resolve(work).then(
          () => onResult(),
          (error: unknown) => onResult(error ?? new Error('Background operation failed'))
        );
      } catch (error) {
        onResult(error);
      }
    }

    private collectAndLogErrors(errors: (Error | unknown)[], displayErrors: ErrorResponseItemV2[], logErrors: boolean) {
      const { errors: collectedErrors, displayErrors: collectedDisplayErrors } = RBValidationError.collectErrors(
        errors,
        displayErrors
      );

      if (logErrors) {
        // Without a running request chronicle, log the errors immediately so they are not lost.
        for (const error of collectedErrors) {
          sails.log.error(`Collected error in sendResp:`, error);
        }
      }
      return { collectedErrors, collectedDisplayErrors };
    }

    private ensureDisplayErrors(collectedErrors: Error[], collectedDisplayErrors: ErrorResponseItemV2[]) {
      if (collectedErrors.length > 0 && collectedDisplayErrors.length === 0) {
        // If there are any errors, there must be at least one display error to show the user.
        collectedDisplayErrors.push({ code: 'server-error', status: '500' });
      }

      const errorsMsg = `${collectedErrors.length} ${collectedErrors.length === 1 ? 'error' : 'errors'}`;
      const displayErrorsMsg = `display ${collectedDisplayErrors.length} ${collectedDisplayErrors.length === 1 ? 'error' : 'errors'}`;
      sails.log.verbose(`Collected ${errorsMsg} and ${displayErrorsMsg} in sendResp.`);
    }

    private resolveResponseStatus(status: number, collectedDisplayErrors: ErrorResponseItemV2[]): number {
      let resolvedStatus: number | null = status;
      if (collectedDisplayErrors.length > 0) {
        try {
          const statuses: number[] = [];
          if (status !== undefined && status !== null) {
            statuses.push(status);
          }
          statuses.push(
            ...collectedDisplayErrors
              .map(i => (i?.status ? parseInt(i?.status?.toString()) : 0))
              .filter(i => Number.isFinite(i))
          );
          if (statuses.length > 0) {
            // Note that Math.max has a maximum number of parameters, which a very long array (10,000+) could exceed.
            // We don't expect that many statuses. If this becomes an issue, use Array.reduce instead.
            resolvedStatus = Math.max(...statuses);
            if (!Number.isFinite(resolvedStatus)) {
              resolvedStatus = null;
            }
          }
        } catch (error) {
          sails.log.error(`Error in sendResp resolving status ${resolvedStatus}:`, error);
          resolvedStatus = 500;
        }

        // If there are any errors, the status code must be 4xx or 5xx.
        if (resolvedStatus === null || resolvedStatus === undefined || resolvedStatus < 400) {
          resolvedStatus = 500;
        }
      }
      sails.log.verbose(`sendResp status ${resolvedStatus}`);
      return resolvedStatus;
    }

    private applyResponseHeaders(res: Response, headers: Record<string, string>) {
      if (headers) {
        res.set(headers);
      }
    }

    private applyResponseStatus(res: Response, status: number) {
      if (status !== null && status !== undefined && !isNaN(status)) {
        res.status(status);
      } else {
        res.status(500);
      }
    }

    private isApprovedRawJsonMediaType(value: unknown): value is (typeof RawJsonResponseMediaTypes)[number] {
      return RawJsonResponseMediaTypes.some(mediaType => mediaType === value);
    }

    private isJsonSafeValue(value: unknown, ancestors: Set<object>): boolean {
      if (value === null || typeof value === 'string' || typeof value === 'boolean') {
        return true;
      }
      if (typeof value === 'number') {
        return Number.isFinite(value);
      }
      if (typeof value !== 'object') {
        return false;
      }

      if (ancestors.has(value)) {
        return false;
      }
      ancestors.add(value);
      try {
        if (Array.isArray(value)) {
          if (Object.getOwnPropertySymbols(value).length > 0) {
            return false;
          }
          const descriptors = Object.getOwnPropertyDescriptors(value);
          if (Object.keys(descriptors).length !== value.length + 1) {
            return false;
          }
          for (let index = 0; index < value.length; index += 1) {
            const descriptor = descriptors[index];
            if (
              !descriptor ||
              descriptor.enumerable !== true ||
              !('value' in descriptor) ||
              !this.isJsonSafeValue(descriptor.value, ancestors)
            ) {
              return false;
            }
          }
          return true;
        }

        const prototype = Object.getPrototypeOf(value);
        if (prototype !== Object.prototype && prototype !== null) {
          return false;
        }
        if (Object.getOwnPropertySymbols(value).length > 0) {
          return false;
        }

        return Object.values(Object.getOwnPropertyDescriptors(value)).every(
          descriptor =>
            descriptor.enumerable === true && 'value' in descriptor && this.isJsonSafeValue(descriptor.value, ancestors)
        );
      } finally {
        ancestors.delete(value);
      }
    }

    private isRawJsonObject(value: unknown): value is Record<string, unknown> {
      try {
        return (
          value !== null &&
          typeof value === 'object' &&
          !Array.isArray(value) &&
          this.isJsonSafeValue(value, new Set<object>())
        );
      } catch {
        return false;
      }
    }

    private sendRawJsonResponse(res: Response, mediaType: unknown, data: unknown): Response {
      if (!this.isApprovedRawJsonMediaType(mediaType) || !this.isRawJsonObject(data)) {
        sails.log.error('Rejected unsupported raw JSON response in sendResp', {
          mediaType: typeof mediaType === 'string' ? mediaType : typeof mediaType,
          bodyKind: data === null ? 'null' : Array.isArray(data) ? 'array' : typeof data,
        });
        res.set('Content-Type', 'application/json');
        return res.status(500).json({ errors: [{ detail: 'Check server logs.' }], meta: {} });
      }

      res.set('Content-Type', mediaType);
      sails.log.verbose(`Send raw JSON response with media type ${mediaType}.`);
      return res.json(data);
    }

    private shouldSendSuccessJson(
      format: string,
      collectedErrors: Error[],
      collectedDisplayErrors: ErrorResponseItemV2[],
      status: number,
      data: unknown,
      v1: unknown,
      apiVersion: ApiVersionStrings
    ): boolean {
      if (format !== 'json') {
        return false;
      }
      if (collectedErrors.length > 0 || collectedDisplayErrors.length > 0) {
        return false;
      }
      if (status?.toString().startsWith('5') || status?.toString().startsWith('4')) {
        return false;
      }

      return (
        (data !== null && data !== undefined) ||
        (((v1 !== null && v1 !== undefined) || (data !== null && data !== undefined)) &&
          apiVersion === ApiVersion.VERSION_1_0)
      );
    }

    private sendSuccessJson(
      res: Response,
      apiVersion: ApiVersionStrings,
      status: number,
      data: unknown,
      meta: Record<string, unknown>,
      v1: unknown
    ) {
      switch (apiVersion) {
        case ApiVersion.VERSION_2_0:
          sails.log.verbose(`Send response status ${status} api version 2 format json.`);
          return res.json({ data: data, meta: meta });

        case ApiVersion.VERSION_1_0:
        default:
          sails.log.verbose(`Send response status ${status} api version 1 format json.`);
          return res.json(v1 ?? data);
      }
    }

    private buildV1ErrorResponse(collectedDisplayErrors: ErrorResponseItemV2[]): APIErrorResponse {
      const errorResponse = new APIErrorResponse();
      if (collectedDisplayErrors.length === 1) {
        const displayError = collectedDisplayErrors[0] ?? {};
        const title = displayError.title?.toString()?.trim() || displayError.code?.toString()?.trim() || '';
        const detail = displayError.detail?.toString()?.trim() || '';
        if (title || detail) {
          errorResponse.message = title || detail || 'An error occurred';
          if (title && detail) {
            errorResponse.details = detail;
          }
        } else {
          errorResponse.message = RBValidationError.displayMessage({
            t: TranslationService,
            displayErrors: collectedDisplayErrors,
          });
        }
      } else {
        errorResponse.message = RBValidationError.displayMessage({
          t: TranslationService,
          displayErrors: collectedDisplayErrors,
        });
      }
      return errorResponse;
    }

    private formatV2DisplayErrors(collectedDisplayErrors: ErrorResponseItemV2[]): ErrorResponseItemV2[] {
      const t = TranslationService.t;
      return collectedDisplayErrors.map(displayError => {
        const code = displayError.code?.toString()?.trim() || '';
        let title = displayError.title?.toString()?.trim() || '';
        const detail = displayError.detail?.toString()?.trim() || '';

        if (code && !title && !detail) {
          title = code;
        }

        if (title) {
          displayError.title = t(title);
        }
        if (detail) {
          displayError.detail = t(detail);
        }
        return displayError;
      });
    }

    private handleV1Response(
      res: Response,
      format: string,
      status: number,
      collectedErrors: Error[],
      collectedDisplayErrors: ErrorResponseItemV2[],
      v1: unknown,
      data: unknown,
      meta: Record<string, unknown>
    ) {
      // Success path for v1
      if (
        this.shouldSendSuccessJson(
          format,
          collectedErrors,
          collectedDisplayErrors,
          status,
          data,
          v1,
          ApiVersion.VERSION_1_0
        )
      ) {
        return this.sendSuccessJson(res, ApiVersion.VERSION_1_0, status, data, meta, v1);
      }

      // Error path for v1
      if (collectedDisplayErrors.length > 0) {
        const errorResponse = this.buildV1ErrorResponse(collectedDisplayErrors);
        sails.log.verbose(`Send response status ${status} api version 1 errors in format json.`);
        return res.json(errorResponse);
      }

      // If v1 body is provided, return it
      if (v1 !== null && v1 !== undefined) {
        sails.log.verbose(`Send response status ${status} api version 1 format json.`);
        return res.json(v1);
      }

      const unknownSituation = {
        response: {
          format,
          status,
          data,
          meta,
          v1,
        },
        errors: {
          collectedErrors,
          collectedDisplayErrors,
        },
      };
      sails.log.error('Unknown v1 situation in sendResp', unknownSituation);
      return res.status(500).json({ errors: [{ detail: 'Check server logs.' }], meta: meta || {} });
    }

    private handleV2Response(
      res: Response,
      format: string,
      status: number,
      collectedErrors: Error[],
      collectedDisplayErrors: ErrorResponseItemV2[],
      data: unknown,
      meta: Record<string, unknown>,
      prehydrate?: unknown
    ) {
      // Success path for v2
      if (
        this.shouldSendSuccessJson(
          format,
          collectedErrors,
          collectedDisplayErrors,
          status,
          data,
          null,
          ApiVersion.VERSION_2_0
        )
      ) {
        if (prehydrate !== null && prehydrate !== undefined) {
          sails.log.verbose(`Send response status ${status} api version 2 format json with prehydrate.`);
          return res.json({ data: data, meta: meta, prehydrate });
        }
        return this.sendSuccessJson(res, ApiVersion.VERSION_2_0, status, data, meta, null);
      }

      // Error path for v2
      if (collectedDisplayErrors.length > 0) {
        sails.log.verbose(`Send response status ${status} api version 2 format json.`);
        const formattedErrors = this.formatV2DisplayErrors(collectedDisplayErrors);
        sails.log.verbose(`Send response status ${status} api version 2 errors in format json.`);
        return res.json({ errors: formattedErrors, meta: meta });
      }

      const unknownSituation = {
        response: {
          format,
          status,
          data,
          meta,
        },
        errors: {
          collectedErrors,
          collectedDisplayErrors,
        },
      };
      sails.log.error(`Unknown v2 situation in sendResp`, unknownSituation);
      return res.status(500).json({ errors: [{ detail: 'Check server logs.' }], meta: meta || {} });
    }

    protected getNoCacheHeaders(): Record<string, string> {
      return {
        'Cache-control': 'no-cache, private',
        Pragma: 'no-cache',
        Expires: '0',
      };
    }

    private setNoCacheHeaders(_req: Sails.Req, res: Sails.Res): void {
      res.set(this.getNoCacheHeaders());
    }
  }
}
