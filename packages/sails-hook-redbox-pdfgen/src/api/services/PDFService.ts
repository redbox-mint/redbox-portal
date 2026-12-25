import { of } from 'rxjs';

import { launch, type HTTPRequest, type Page, type PDFOptions as PuppeteerPDFOptions } from 'puppeteer';
import { DateTime } from 'luxon';
import * as fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'path';
import {
  Services as services,
  Datastream,
  DatastreamService,
  recordRepresentationRevision,
  type RecordsService,
  claimRecordRenditionJob,
  getRecordRenditionJob,
  recordRenditionJobKey,
  registerRecordRenditionJob,
  type QueueService,
  type RecordRenditionJobKey,
} from '@researchdatabox/redbox-core';
import { PDF_PREFIX_PATTERN, PDF_RENDITION_WORKER, pdfRendition } from './record-pdf-status';
import { PDF_RENDITION_DISPATCH_JOB } from '../../config/agendaQueue';
import type { BrandingModel } from '@researchdatabox/redbox-core';
import { Cause, Duration, Effect, Fiber } from 'effect';
import type { PdfgenConfig, PdfgenPDFOptions } from '../../config/pdfgen';
import {
  BrowserError,
  DatastreamSaveError,
  InvalidReadinessOptionError,
  MissingBrandError,
  MissingTokenError,
  PDFError,
  PDFRenderError,
  SupersededPdfError
} from './PDFErrors';
import {
  completePdfAudit,
  failPdfAudit,
  IntegrationAuditContext,
  PdfIntegrationAuditAction,
  PdfIntegrationAuditName,
  startPdfAudit
} from './PDFAudit';

type RenditionLease = NonNullable<Awaited<ReturnType<typeof claimRecordRenditionJob>>>;

type PDFGenerationResult =
  | {
      outcome: 'generated';
      fileId: string;
      pdfBufferSize: number;
    }
  | {
      outcome: 'duplicateSuppressed';
    };

type PdfRecord = Record<string, unknown> & {
  oid?: string;
  metaMetadata?: {
    brandId?: string;
  };
};

type PdfOptions = Record<string, unknown> & {
  triggerSource?: string;
};

type PdfgenRuntimePDFOptions = PdfgenPDFOptions & {
  path?: string;
};

type SailsLower = (...args: unknown[]) => void;

function getAuditBrandId(record: PdfRecord): string | undefined {
  const brandId = record.metaMetadata?.brandId;
  return brandId == null ? undefined : String(brandId);
}

function createShutdownInterruptionError(oid: string): Error {
  const error = new Error(`PDF generation interrupted during service shutdown for ${oid}`);
  error.name = 'PDFGenerationInterruptedError';
  return error;
}


export namespace Services {
  /**
   * WorkflowSteps related functions...
   *
   * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
   *
   */
  export class PDF extends services.Core.Service {

    private processMap: Set<string> = new Set<string>();
    private retryTasks: Map<string, {
      token: symbol;
      fiber?: Fiber.RuntimeFiber<void, never>;
      interruptReason?: 'shutdown' | 'superseded';
    }> = new Map();
    private generationTasks: Set<Fiber.RuntimeFiber<void, never>> = new Set();
    private shutdownCoordinatorInstalled = false;
    private DatastreamService!: DatastreamService;
    protected override _exportedMethods: string[] = [
      'queueSavedVersionPdf',
      'processSavedVersionPdf',
      'createPDF',
      'init'
    ];

    public init() {
      this.registerSailsHook('after', ['hook:redbox:storage:ready', 'hook:redbox:datastream:ready', 'ready'], () => {
        const datastreamServiceName = sails.config.record.datastreamService;
        sails.log.verbose(`PDFService Webservice ready, using datastream service: ${datastreamServiceName}`);
        if (datastreamServiceName != undefined) {
          this.DatastreamService = sails.services[datastreamServiceName] as unknown as DatastreamService;
        }
      });
      this.installShutdownCoordinator();
    }

    private installShutdownCoordinator(): void {
      if (this.shutdownCoordinatorInstalled) {
        return;
      }
      const sailsWithLower = sails as Sails.Application & { lower?: SailsLower };
      if (typeof sailsWithLower.lower !== 'function') {
        return;
      }
      const lower = sailsWithLower.lower.bind(sailsWithLower);
      let shutdownPromise: Promise<void> | undefined;

      sailsWithLower.lower = (...args: unknown[]): void => {
        if (shutdownPromise != null) {
          return;
        }
        shutdownPromise = this.shutdownPDFRetries();
        void (async () => {
          try {
            await shutdownPromise;
          } catch (error) {
            sails.log.warn('PDFService::Failed to complete PDF cleanup before Sails shutdown.', error);
          }
          lower(...args);
        })();
      };
      this.shutdownCoordinatorInstalled = true;
    }

    public async shutdownPDFRetries(): Promise<void> {
      const generationTasks = Array.from(this.generationTasks);
      await Promise.all(generationTasks.map(async (fiber) => {
        try {
          await Effect.runPromise(Fiber.interrupt(fiber));
        } catch (error) {
          sails.log.warn('PDFService::Failed to interrupt background PDF generation during shutdown.', error);
        }
      }));

      const tasks = Array.from(this.retryTasks.values());
      await Promise.all(tasks.map(async (task) => {
        task.interruptReason = 'shutdown';
        if (task.fiber == null) {
          return;
        }
        try {
          await Effect.runPromise(Fiber.interrupt(task.fiber));
        } catch (error) {
          sails.log.warn('PDFService::Failed to interrupt PDF retry task during shutdown.', error);
        }
      }));
    }

    private cancelPendingRetry(currentURL: string): void {
      const task = this.retryTasks.get(currentURL);
      if (task == null) {
        return;
      }
      task.interruptReason = 'superseded';
      if (task.fiber != null) {
        Effect.runPromise(Fiber.interrupt(task.fiber)).catch((error) => {
          sails.log.warn('PDFService::Failed to interrupt superseded PDF retry task.', error);
        });
      }
    }

    private logWarn(message: string, ...args: Array<unknown>) {
      return Effect.sync(() => sails.log.warn(message, ...args)).pipe(Effect.zipRight(Effect.logWarning(message)));
    }

    private logError(message: string, ...args: Array<unknown>) {
      return Effect.sync(() => sails.log.error(message, ...args)).pipe(Effect.zipRight(Effect.logError(message)));
    }

    private logDebug(message: string, ...args: Array<unknown>) {
      return Effect.sync(() => sails.log.debug(message, ...args)).pipe(Effect.zipRight(Effect.logDebug(message)));
    }

    private isRetryable(error: PDFError): boolean {
      return error._tag === 'BrowserError'
        || error._tag === 'PDFRenderError'
        || error._tag === 'DatastreamSaveError';
    }

    protected launchBrowser(options: Parameters<typeof launch>[0]) {
      return launch(options);
    }

    private async waitForPageReady(page: Page, brand: BrandingModel, options: PdfOptions, readinessStrategy: string): Promise<void> {
      const timeout = this.getOption(brand, options, 'readinessTimeout', 60000);

      switch (readinessStrategy) {
        case 'networkIdle':
          await page.waitForNetworkIdle({
            idleTime: this.getOption(brand, options, 'networkIdleTime', 2000),
            timeout
          });
          break;
        case 'selector':
          await page.waitForSelector(
            this.getOption<string>(brand, options, 'waitForSelector') ?? '', { timeout }
          );
          break;
        case 'jsFlag':
          await page.waitForFunction(
            this.getOption<string>(brand, options, 'waitForFunction') ?? '',
            { timeout, polling: 500 }
          );
          break;
        case 'networkIdle+selector':
          await page.waitForNetworkIdle({
            idleTime: this.getOption(brand, options, 'networkIdleTime', 2000),
            timeout
          });
          await page.waitForSelector(
            this.getOption<string>(brand, options, 'waitForSelector') ?? '', { timeout }
          );
          break;
        default:
          sails.log.warn(`PDFService::Unknown readinessStrategy '${readinessStrategy}', falling back to networkIdle`);
          await page.waitForNetworkIdle({
            idleTime: this.getOption(brand, options, 'networkIdleTime', 2000),
            timeout
          });
          break;
      }
      if (this.getOption<boolean>(brand, options, 'waitForRelatedData', false)) {
        await page.waitForFunction(`(() => {
          const forms = Array.from(document.querySelectorAll('redbox-form[data-rb-related-state]'));
          if (!forms.length) return false;
          if (forms.some(form => form.getAttribute('data-rb-related-state') === 'error')) {
            throw new Error('Required related data unavailable');
          }
          return forms.every(form => form.getAttribute('data-rb-related-state') === 'ready');
        })()`, { timeout, polling: 100 });
      }
    }

    private attemptPDFGeneration(
      oid: string,
      record: PdfRecord,
      options: PdfOptions,
      brand: BrandingModel,
      attempt: number,
      parentAuditCtx?: IntegrationAuditContext | null,
      savedVersion?: RecordRenditionJobKey,
      lease?: RenditionLease
    ): Effect.Effect<PDFGenerationResult, PDFError> {
      // Resolve URL / option metadata up-front so that the audit `requestSummary`
      // describes what we're about to attempt regardless of whether the browser
      // launch ever succeeds.
      const sourceUrlBase = this.getSourceUrlBase(brand, options);
      const pdfgenAppUrlOverride = this.getOption(brand, options, 'appUrlOverride');
      const baseUrl = pdfgenAppUrlOverride || sails.config.appUrl;
      const currentURL = `${baseUrl}${sourceUrlBase}/${oid}`;
      const processKey = savedVersion ? `${currentURL}#revision=${savedVersion.revision}&rendition=${savedVersion.rendition}` : currentURL;
      const readinessStrategy = this.getOption<string>(brand, options, 'readinessStrategy', 'networkIdle');
      const pdfPrefix = this.getOption(brand, options, 'pdfPrefix', 'pdf');

      const work = Effect.scoped(Effect.gen(this, function* () {
        if (readinessStrategy === 'selector' || readinessStrategy === 'networkIdle+selector') {
          const waitForSelector = this.getOption(brand, options, 'waitForSelector');
          if (typeof waitForSelector !== 'string' || waitForSelector.trim() === '') {
            return yield* Effect.fail(new InvalidReadinessOptionError(oid, readinessStrategy, 'waitForSelector'));
          }
        }

        if (readinessStrategy === 'jsFlag') {
          const waitForFunction = this.getOption(brand, options, 'waitForFunction');
          if (typeof waitForFunction !== 'string' || waitForFunction.trim() === '') {
            return yield* Effect.fail(new InvalidReadinessOptionError(oid, readinessStrategy, 'waitForFunction'));
          }
        }

        yield* Effect.sync(() => sails.log.verbose(`PDFService::Creating PDF for: ${oid} (Attempt ${attempt})`));

        const token = this.getOption(brand, options, 'token');
        if (!token) {
          yield* this.logWarn(`PDFService::API token for PDF generation is not set. Skipping generation: ${oid}`);
          return yield* Effect.fail(new MissingTokenError(oid));
        }

        const claimedRequest = yield* Effect.acquireRelease(
          Effect.sync(() => {
            if (this.processMap.has(processKey)) {
              return false;
            }
            this.processMap.add(processKey);
            return true;
          }),
          (claimed) => claimed
            ? Effect.sync(() => {
                this.processMap.delete(processKey);
              })
            : Effect.void
        );

        if (!claimedRequest) {
          yield* this.logWarn(`PDFService::PDF generation already in progress for ${currentURL}, skipping duplicate request.`);
          return {
            outcome: 'duplicateSuppressed' as const
          };
        }

        const tmpUserDataDir = yield* Effect.acquireRelease(
          Effect.tryPromise({
            try: () => fs.mkdtemp(path.join(os.tmpdir(), 'pdfgen')),
            catch: (cause) => new BrowserError(oid, '', cause)
          }),
          (dir) => Effect.promise(() => fs.rm(dir, { recursive: true, force: true })).pipe(Effect.catchAll(() => Effect.void))
        );

        const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH
          || ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome-stable'].find(candidate => existsSync(candidate));

        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise({
            try: () => this.launchBrowser({
              headless: true,
              executablePath,
              args: ['--no-sandbox', `--user-data-dir=${tmpUserDataDir}`]
            }),
            catch: (cause) => new BrowserError(oid, '', cause)
          }),
          (instance) => Effect.promise(async () => {
            try {
              await instance.close();
            } catch {
              // ignore close failures, process kill below handles the hard stop
            }
            const proc = instance.process?.();
            if (proc) {
              proc.kill('SIGTERM');
            }
          }).pipe(Effect.catchAll(() => Effect.void))
        );

        const page = yield* Effect.acquireRelease(
          Effect.tryPromise({
            try: () => browser.newPage(),
            catch: (cause) => new BrowserError(oid, '', cause)
          }),
          (instance) => Effect.promise(() => instance.close()).pipe(Effect.catchAll(() => Effect.void))
        );

        const expectedUrl = yield* Effect.try({
          try: () => new URL(currentURL),
          catch: (cause) => new BrowserError(oid, currentURL, cause)
        });
        const isRecordUrl = (url: string): boolean => {
          try {
            const candidate = new URL(url);
            return candidate.origin === expectedUrl.origin && candidate.pathname === expectedUrl.pathname
              && candidate.search === expectedUrl.search;
          } catch {
            return false;
          }
        };
        const loginPath = `/${(sails.config.auth?.loginPath || 'user/login').replace(/^\/+|\/+$/g, '')}`;
        const isAuthenticationRedirect = (url: URL): boolean => {
          const pathname = url.pathname.replace(/\/+$/, '');
          return pathname === loginPath || pathname.endsWith(loginPath)
            || /^\/user\/(?:login(?:_[^/]*)?|begin_oidc)$/.test(pathname);
        };
        let blockedNavigationUrl: string | undefined;
        let latestNavigationRequest: HTTPRequest | undefined;

        // A page-wide Authorization header follows redirects and can reach other
        // origins. Attach the token only to requests for this portal instead.
        yield* Effect.tryPromise({
          try: async () => {
            page.on('request', (request) => {
              const requestUrl = new URL(request.url());
              if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
                latestNavigationRequest = request;
                if (requestUrl.origin !== expectedUrl.origin) {
                  blockedNavigationUrl = request.url();
                  void request.abort('blockedbyclient').catch((error: unknown) => {
                    sails.log.warn('PDFService::Failed to block off-origin navigation.', error);
                  });
                  return;
                }
              }

              const headers = request.headers();
              for (const name of Object.keys(headers)) {
                if (name.toLowerCase() === 'authorization') {
                  delete headers[name];
                }
              }
              if (requestUrl.origin === expectedUrl.origin) {
                headers['Authorization'] = `Bearer ${token}`;
              }
              void request.continue({ headers }).catch((error: unknown) => {
                sails.log.warn('PDFService::Failed to continue PDF page request.', error);
              });
            });
            await page.setRequestInterception(true);
          },
          catch: (cause) => new BrowserError(oid, currentURL, cause)
        });

        const enableLogging = this.getOption(brand, options, 'enableChromeLogging');
        if (enableLogging === true || enableLogging === 'true') {
          yield* Effect.sync(() => {
            page.on('console', (msg) => {
              sails.log.verbose(`PDFService::Chrome Console:${msg.text()}`);
            });
            page.on('pageerror', (error) => {
              sails.log.error(`PDFService::Chrome Page Error: ${error instanceof Error ? error.message : String(error)}`);
            });
            page.on('response', (response) => {
              sails.log.verbose(`PDFService::Chrome Response: ${response.status()}, URL:${response.url()}`);
            });
            page.on('requestfailed', (request) => {
              sails.log.error(`PDFService::Chrome Error: ${request.failure()?.errorText}, URL: ${request.url()}`);
            });
          });
        }

        yield* Effect.sync(() => {
          sails.log.verbose(`PDFService::sourceUrlBase ${sourceUrlBase}`);
          sails.log.verbose(`PDFService::sails.config.pdfgen.appUrlOverride ${pdfgenAppUrlOverride}`);
        });

        // Prepare responsive canvases in print layout before navigation/readiness.
        yield* Effect.tryPromise({
          try: () => page.emulateMediaType('print'),
          catch: (cause) => new BrowserError(oid, currentURL, cause)
        });

        yield* this.logDebug(`PDFService::Chromium loading page: ${currentURL}`);

        const initialNavigationResponse = yield* Effect.tryPromise({
          try: () => page.goto(currentURL, { waitUntil: 'domcontentloaded' }),
          catch: (cause) => new BrowserError(oid, currentURL, blockedNavigationUrl
            ? new Error(`Blocked navigation outside the portal: ${blockedNavigationUrl}`)
            : cause)
        }).pipe(Effect.withSpan('navigatePage', { attributes: { oid, attempt, url: currentURL } }));

        const validateNavigation = () => {
          if (blockedNavigationUrl) {
            throw new Error(`Blocked navigation outside the portal: ${blockedNavigationUrl}`);
          }
          // A reload can replace the document without changing its URL. A pending
          // navigation must not fall back to an earlier successful response.
          const navigationResponse = latestNavigationRequest
            ? latestNavigationRequest.response()
            : initialNavigationResponse;
          if (navigationResponse == null) {
            throw new Error('Record navigation returned no response');
          }
          if (navigationResponse.status() < 200 || navigationResponse.status() >= 300) {
            throw new Error(`Record navigation returned HTTP ${navigationResponse.status()}`);
          }
          const redirectUrls = navigationResponse.request().redirectChain().map(request => request.url());
          for (const url of redirectUrls) {
            let redirectUrl: URL;
            try {
              redirectUrl = new URL(url);
            } catch (cause) {
              throw new Error(`Record navigation contained an invalid redirect URL: ${url}`, { cause });
            }
            if (redirectUrl.origin !== expectedUrl.origin) {
              throw new Error(`Record navigation left the portal origin: ${url}`);
            }
            if (isAuthenticationRedirect(redirectUrl)) {
              throw new Error(`Record navigation redirected through authentication: ${url}`);
            }
          }
          for (const url of [navigationResponse.url(), page.url()]) {
            if (!isRecordUrl(url)) {
              throw new Error(`Record navigation left the expected record route: ${url}`);
            }
          }
        };

        yield* Effect.try({
          try: validateNavigation,
          catch: (cause) => new BrowserError(oid, currentURL, cause)
        });

        yield* Effect.tryPromise({
          try: () => this.waitForPageReady(page, brand, options, readinessStrategy),
          catch: (cause) => new BrowserError(oid, currentURL, cause)
        }).pipe(Effect.withSpan('waitForPageReady', {
          attributes: {
            oid,
            attempt,
            strategy: readinessStrategy
          }
        }));

        // The page can navigate again while the readiness strategy is waiting.
        yield* Effect.try({
          try: validateNavigation,
          catch: (cause) => new BrowserError(oid, currentURL, cause)
        });

        const verifyRenderedVersion = Effect.tryPromise({
          try: () => this.verifyRenderedVersion(page, savedVersion!),
          catch: cause => cause instanceof SupersededPdfError ? cause : new BrowserError(oid, currentURL, cause)
        });
        if (savedVersion) yield* verifyRenderedVersion;

        yield* Effect.sync(() => sails.log.verbose(`PDFService::Page ready: ${currentURL}, generating PDF...`));

        const date = DateTime.now().toMillis();
        const suffix = savedVersion ? `${date}-${randomUUID()}` : String(date);
        const fileId = `${pdfPrefix ? `${pdfPrefix}-` : ''}${oid}-${suffix}.pdf`;

        const rawPdfOptions = this.getOption<PdfgenRuntimePDFOptions>(brand, options, 'PDFOptions') || {};
        const { path: _ignoredPath, ...pdfOptions } = rawPdfOptions;

        const defaultPDFOptions: PuppeteerPDFOptions = {
          printBackground: true,
          ...pdfOptions,
          ...(pdfOptions.format === undefined && pdfOptions.width === undefined && pdfOptions.height === undefined
            ? { format: 'A4' as const }
            : {})
        };

        const pdfBuffer = yield* Effect.tryPromise({
          try: () => page.pdf(defaultPDFOptions),
          catch: (cause) => new PDFRenderError(oid, cause)
        }).pipe(Effect.withSpan('renderPDFBuffer', { attributes: { oid, attempt } }));

        if (savedVersion) yield* verifyRenderedVersion;
        yield* this.logDebug(`PDFService::Generated PDF buffer`);
        yield* Effect.sync(() => sails.log.verbose(`PDFService::Saving PDF: ${oid}`));

        if (typeof StorageManagerService === 'undefined' || StorageManagerService == null) {
          return yield* Effect.fail(new DatastreamSaveError(oid, new Error('StorageManagerService global is not available')));
        }
        if (lease && !(yield* Effect.promise(() => lease.reserveArtifact(fileId)))) {
          return { outcome: 'duplicateSuppressed' as const };
        }
        const stagingDisk = StorageManagerService.stagingDisk();
        const datastream = new Datastream({ fileId, name: fileId });
        const promoted = yield* Effect.tryPromise({
          try: async () => {
            let promoted = false;
            try {
              await stagingDisk.put(fileId, pdfBuffer);
              if (lease && !await lease.renew()) return false;
              await this.DatastreamService.addDatastream(oid, datastream, stagingDisk);
              if (savedVersion && !(await this.DatastreamService.listDatastreams(oid, fileId)).length) {
                throw new Error('The generated PDF is not available in the record datastream.');
              }
              promoted = true;
              return true;
            } finally {
              // The UUID belongs to this attempt, so even a stale worker can
              // clean up its own staging file without touching its successor.
              if (!promoted) await stagingDisk.delete(fileId).catch(() => undefined);
            }
          },
          catch: cause => new DatastreamSaveError(oid, cause)
        }).pipe(Effect.withSpan('saveToDatastream', { attributes: { oid, attempt, fileId } }));
        if (!promoted) return { outcome: 'duplicateSuppressed' as const };

        yield* this.logDebug(`PDFService::Saved PDF to storage: ${oid}`);

        return {
          outcome: 'generated' as const,
          fileId,
          pdfBufferSize: (pdfBuffer as Buffer | Uint8Array | { length?: number })?.length ?? 0
        };
      })).pipe(Effect.withSpan('generatePDF', { attributes: { oid, attempt, brand: brand.name } }));

      // Audit lifecycle wrapper. `startPdfAudit` returns null when the global
      // `IntegrationAuditService` is absent, so the helpers no-op gracefully
      // and PDF generation behaviour is unchanged in non-audit environments.
      return Effect.suspend(() => {
        // Distinguish the initial attempt (treated as the original trigger) from
        // retry attempts. A parent context alone isn't enough — `createPDF` always
        // creates a parent and threads it into attempt 1 so the child links into
        // the trace. The retry signal is `attempt > 1`.
        const childTriggeredBy = attempt > 1 ? 'pdfRetry' : 'createPDF';
        const auditCtx = startPdfAudit(
          oid,
          PdfIntegrationAuditAction.generatePdf,
          {
            integrationName: PdfIntegrationAuditName,
            brandId: getAuditBrandId(record),
            triggeredBy: childTriggeredBy,
            requestSummary: {
              attempt,
              url: currentURL,
              sourceUrlBase,
              readinessStrategy,
              pdfPrefix
            }
          },
          parentAuditCtx
        );
        let auditClosed = false;
        const closeAudit = (close: () => void): void => {
          if (auditClosed) {
            return;
          }
          auditClosed = true;
          close();
        };

        return Effect.matchEffect(work, {
          onSuccess: (result) =>
            Effect.sync(() => {
              if (result?.outcome === 'duplicateSuppressed') {
                closeAudit(() => {
                  completePdfAudit(auditCtx, {
                    message: 'PDF generation skipped because a duplicate request was already in progress.',
                    responseSummary: {
                      outcome: result.outcome,
                      attempt
                    }
                  });
                });
                return;
              }
              closeAudit(() => {
                completePdfAudit(auditCtx, {
                  message: 'PDF generated successfully.',
                  responseSummary: {
                    outcome: result?.outcome,
                    fileId: result?.fileId,
                    pdfBufferSize: result?.pdfBufferSize,
                    attempt
                  }
                });
              });
            }).pipe(Effect.as(result)),
          onFailure: (error: PDFError) =>
            Effect.sync(() => {
              closeAudit(() => {
                failPdfAudit(auditCtx, error, {
                  message: 'PDF generation failed.',
                  responseSummary: {
                    errorTag: error._tag,
                    url: currentURL,
                    cause: (error as { cause?: unknown }).cause instanceof Error
                      ? ((error as { cause?: Error }).cause as Error).message
                      : undefined,
                    attempt
                  }
                });
              });
            }).pipe(Effect.zipRight(Effect.fail(error)))
        }).pipe(
          Effect.onInterrupt(() => Effect.sync(() => {
            const error = createShutdownInterruptionError(oid);
            closeAudit(() => {
              failPdfAudit(auditCtx, error, {
                message: 'PDF generation interrupted during service shutdown.',
                responseSummary: {
                  errorTag: error.name,
                  url: currentURL,
                  attempt
                }
              });
            });
          }))
        );
      });
    }

    private getBrandingEffect(record: PdfRecord): Effect.Effect<BrandingModel, MissingBrandError> {
      return Effect.gen(this, function* () {
        if (typeof BrandingService === 'undefined') {
          return yield* Effect.die(new Error('BrandingService global is not available'));
        }
        const brandId = record.metaMetadata?.brandId;
        const brand = brandId == null ? undefined : BrandingService.getBrandById(String(brandId));
        if (brand == null) {
          return yield* Effect.fail(new MissingBrandError(record.oid ?? '', brandId));
        }
        return brand;
      });
    }

    private getOption<T>(
      branding: BrandingModel,
      option: PdfOptions | undefined,
      key: keyof PdfgenConfig | string,
      defaultValue: T
    ): T;
    private getOption<T = unknown>(
      branding: BrandingModel,
      option: PdfOptions | undefined,
      key: keyof PdfgenConfig | string,
      defaultValue?: T
    ): T | undefined;
    private getOption<T>(
      branding: BrandingModel,
      option: PdfOptions | undefined,
      key: keyof PdfgenConfig | string,
      defaultValue?: T
    ): T | undefined {
      const brandingConfig = sails.config.brandingAware(branding.name) as unknown as Record<string, unknown> & {
        pdfgen?: Record<string, unknown>;
      };
      let value: unknown = brandingConfig.pdfgen?.[key];
      if (option && option[key] !== undefined) {
        value = option[key];
      }
      if (value === undefined) {
        return defaultValue;
      }
      return value as T;
    }

    private getSourceUrlBase(brand: BrandingModel, options: PdfOptions): string {
      const configuredSourceUrlBase = this.getOption<string>(brand, options, 'sourceUrlBase');
      return typeof configuredSourceUrlBase === 'string' && configuredSourceUrlBase.trim() !== ''
        ? configuredSourceUrlBase
        : `/${brand.name}/rdmp/record/view`;
    }

    private async verifyRenderedVersion(page: Page, job: RecordRenditionJobKey): Promise<void> {
      const rendered = await page.$eval('.rb-form-shell__main', element =>
        element.getAttribute('data-rb-record-revision')
      );
      if (rendered === String(job.revision)) return;
      if (rendered !== null && /^\d+$/.test(rendered) && Number(rendered) > job.revision) {
        throw new SupersededPdfError(job.oid);
      }
      throw new Error('The PDF source did not render the requested revision.');
    }

    public async queueSavedVersionPdf(
      oid: string,
      record: PdfRecord,
      options: Record<string, unknown>,
      user: unknown,
      savedRevision?: number
    ) {
      if (savedRevision === undefined || record.revision !== savedRevision) return record;
      if (options.triggerCondition && this.metTriggerCondition(oid, record, options, user) !== 'true') return record;
      const trigger = options.triggerConfiguration as { options?: PdfOptions } | undefined;
      const renderOptions = (options.pdfOptions ?? trigger?.options ?? {}) as PdfOptions;
      const brand = await Effect.runPromise(this.getBrandingEffect(record));
      const prefix = this.getOption(brand, renderOptions, 'pdfPrefix', 'pdf');
      if (typeof prefix !== 'string' || !PDF_PREFIX_PATTERN.test(prefix)) throw new Error('Invalid tracked PDF prefix.');
      const key = recordRenditionJobKey(pdfRendition(prefix), oid, record);
      if (await registerRecordRenditionJob(key, { ...renderOptions, pdfPrefix: prefix })) {
        const queue = sails.services[sails.config.queue.serviceName] as unknown as QueueService;
        try {
          await queue.now(PDF_RENDITION_DISPATCH_JOB, undefined);
        } catch (error) {
          sails.log.warn('PDF rendition wake-up failed. The dispatcher will pick up the saved job.', error);
        }
      }
      return record;
    }

    public async processSavedVersionPdf(): Promise<void> {
      const lease = await claimRecordRenditionJob(PDF_RENDITION_WORKER);
      if (!lease) return;
      const { renderOptions: options } = lease;
      const heartbeat = setInterval(() => {
        void lease.renew().catch(error => sails.log.warn('Could not renew PDF rendition claim.', error));
      }, 30_000);
      try {
        await this.generateSavedVersion(lease, options);
      } finally {
        clearInterval(heartbeat);
      }
    }

    private async generateSavedVersion(lease: RenditionLease, options: PdfOptions): Promise<void> {
      const { key: job, artifactId } = lease;
      const { oid, brandId } = job;
      const brandResult = await Effect.runPromise(Effect.either(this.getBrandingEffect({ oid, metaMetadata: { brandId } })));
      if (brandResult._tag === 'Left') {
        await this.finishUnpublishedRendition(lease, 'failed');
        return;
      }
      const brand = brandResult.right;
      const records = sails.services.recordsservice as unknown as RecordsService;
      const current = await records.getMeta(oid);
      if (!current || String(current.metaMetadata?.brandId) !== brandId) {
        await this.finishUnpublishedRendition(lease, 'superseded');
        return;
      }

      // A worker may have promoted the PDF and stopped before recording
      // readiness. Promotion is only attempted after verifying the rendered
      // revision, so the recorded artifact can be adopted without re-rendering.
      if (artifactId && (await this.DatastreamService.listDatastreams(oid, artifactId)).length) {
        await this.publishRendition(lease, artifactId);
        return;
      }
      if (recordRepresentationRevision(current) !== job.revision) {
        await this.finishUnpublishedRendition(lease, 'superseded');
        return;
      }

      const maxRetries = this.getOption(brand, options, 'maxRetries', 2);
      const attempt = lease.attempts + 1;
      if (attempt > maxRetries + 1) {
        await this.finishUnpublishedRendition(lease, 'failed');
        return;
      }
      if (!await lease.startAttempt()) return;

      const result = await Effect.runPromise(Effect.either(
        this.attemptPDFGeneration(oid, current as unknown as PdfRecord, options, brand, attempt, null, job, lease)
      ));
      if (result._tag === 'Right') {
        if (result.right.outcome === 'generated') await this.publishRendition(lease, result.right.fileId);
        return;
      }
      if (result.left instanceof SupersededPdfError) {
        await this.finishUnpublishedRendition(lease, 'superseded');
      } else if (!this.isRetryable(result.left) || attempt > maxRetries) {
        sails.log.error(`PDF generation failed for ${oid} revision ${job.revision}.`, result.left);
        await this.finishUnpublishedRendition(lease, 'failed');
      } else {
        const delay = this.getOption(brand, options, 'retryDelayMs', 5000);
        const multiplier = this.getOption(brand, options, 'retryBackoffMultiplier', 2);
        await lease.retryAt(Date.now() + delay * Math.pow(multiplier, attempt - 1));
      }
    }

    private async removeRenditionArtifacts(oid: string, fileIds: readonly string[]): Promise<void> {
      for (const fileId of fileIds) {
        await this.DatastreamService.removeDatastream(oid, new Datastream({ fileId }));
      }
    }

    private async publishRendition(lease: RenditionLease, fileId: string): Promise<void> {
      // All retired IDs are from earlier attempts. They can never be selected
      // by another worker once the reservation has changed.
      await this.removeRenditionArtifacts(lease.key.oid, lease.retiredArtifactIds);
      if (await lease.update('ready', fileId)) return;
      const current = await getRecordRenditionJob(lease.key);
      if (current && current.fileId !== fileId && current.artifactId !== fileId) {
        await this.removeRenditionArtifacts(lease.key.oid, [fileId]);
      }
      sails.log.info('PDF rendition lease expired before publication.', lease.key);
    }

    private async finishUnpublishedRendition(
      lease: RenditionLease, status: 'failed' | 'superseded'
    ): Promise<void> {
      if (!await lease.update(status)) return;
      const artifacts = lease.artifactId ? [...lease.retiredArtifactIds, lease.artifactId] : lease.retiredArtifactIds;
      await this.removeRenditionArtifacts(lease.key.oid, artifacts);
    }

    public createPDF(oid: string, record: PdfRecord, options: PdfOptions, _user: unknown) {
      const effect = Effect.gen(this, function* () {
        const brand = yield* this.getBrandingEffect({ ...record, oid });
        const maxRetries = this.getOption(brand, options, 'maxRetries', 2);
        const baseDelayMs = this.getOption(brand, options, 'retryDelayMs', 5000);
        const multiplier = this.getOption(brand, options, 'retryBackoffMultiplier', 2);
        const sourceUrlBase = this.getSourceUrlBase(brand, options);
        const pdfgenAppUrlOverride = this.getOption(brand, options, 'appUrlOverride');
        const baseUrl = pdfgenAppUrlOverride || sails.config.appUrl;
        const currentURL = `${baseUrl}${sourceUrlBase}/${oid}`;
        const triggerSource = (options && typeof options === 'object' && typeof options.triggerSource === 'string')
          ? options.triggerSource
          : 'createPDF';

        // Parent audit span — links every attempt under one trace so a single
        // createPDF lifecycle (initial attempt + any background retries) is
        // visible as one trace in the audit dashboard. Returns null when the
        // global IntegrationAuditService is absent.
        const parentAuditCtx = startPdfAudit(
          oid,
          PdfIntegrationAuditAction.generatePdfTrigger,
          {
            integrationName: PdfIntegrationAuditName,
            brandId: getAuditBrandId(record),
            triggeredBy: triggerSource,
            requestSummary: {
              maxRetries,
              baseDelayMs,
              multiplier,
              triggerSource
            }
          }
        );

        let attemptsRun = 0;
        let parentClosed = false;
        const closeParent = (finalStatus: 'success' | 'failed' | 'skipped' | 'pending', error?: unknown) => {
          if (parentClosed) {
            return;
          }
          parentClosed = true;
          if (finalStatus === 'failed' && error != null) {
            failPdfAudit(parentAuditCtx, error, {
              message: 'PDF generation pipeline failed.',
              responseSummary: { attemptsRun, finalStatus }
            });
            return;
          }
          completePdfAudit(parentAuditCtx, {
            message: finalStatus === 'skipped'
              ? 'PDF generation pipeline skipped.'
              : 'PDF generation pipeline completed.',
            responseSummary: {
              attemptsRun,
              finalStatus,
              ...(error instanceof MissingTokenError ? { errorTag: error._tag } : {})
            }
          });
        };

        const runBackgroundRetries = (retryToken: symbol, remainingRetries: number, nextAttempt: number): Effect.Effect<void, never> =>
          Effect.gen(this, function* () {
              const retryTask = this.retryTasks.get(currentURL);
              if (retryTask?.token !== retryToken) {
                closeParent('skipped');
                return;
              }
              const retryIndex = maxRetries - remainingRetries;
              const delayMs = baseDelayMs * Math.pow(multiplier, retryIndex);
              yield* this.logWarn(`PDFService::Scheduling retry ${nextAttempt - 1} of ${maxRetries} for ${oid} in ${delayMs}ms`);
              yield* Effect.sleep(Duration.millis(delayMs));
              if (this.retryTasks.get(currentURL)?.token !== retryToken) {
                closeParent('skipped');
                return;
              }
              attemptsRun += 1;
              yield* this.attemptPDFGeneration(oid, record, options, brand, nextAttempt, parentAuditCtx).pipe(
                Effect.matchEffect({
                  onSuccess: (result) => Effect.sync(() => closeParent(
                    result.outcome === 'duplicateSuppressed' ? 'skipped' : 'success'
                  )),
                  onFailure: (error: PDFError) => {
                    if (this.isRetryable(error)) {
                      if (remainingRetries === 1) {
                        return this.logError(`PDFService::Max retries exhausted for ${oid} or non-retryable error.`, error)
                          .pipe(Effect.zipRight(Effect.sync(() => closeParent('failed', error))));
                      }
                      return runBackgroundRetries(retryToken, remainingRetries - 1, nextAttempt + 1);
                    }
                    return this.logWarn(`PDFService::non-retryable failure, skipping`, error)
                      .pipe(Effect.zipRight(Effect.sync(() => closeParent('failed', error))));
                  }
                })
              );
            });

        attemptsRun += 1;
        return yield* this.attemptPDFGeneration(oid, record, options, brand, 1, parentAuditCtx).pipe(
          Effect.matchEffect({
            onSuccess: (result) => Effect.sync(() => {
              if (result.outcome === 'duplicateSuppressed') {
                closeParent('skipped');
                return;
              }
              this.cancelPendingRetry(currentURL);
              closeParent('success');
            }),
            onFailure: (error: PDFError) => {
              if (this.isRetryable(error)) {
                if (maxRetries <= 0) {
                  return Effect.sync(() => {
                    sails.log.error(`PDFService::Max retries exhausted for ${oid}, no remaining retries.`, error);
                    closeParent('failed', error);
                  });
                }
                return Effect.gen(this, function* () {
                  yield* this.logWarn(`PDFService::Best-effort generation failed for ${oid}, but not blocking workflow. Retry scheduled: true. Error: ${error?.name} - ${error?.message}`);
                  const retryToken = Symbol(currentURL);
                  this.retryTasks.set(currentURL, { token: retryToken });
                  const retryEffect = runBackgroundRetries(retryToken, maxRetries, 2).pipe(
                    Effect.onInterrupt(() => Effect.sync(() => {
                      const task = this.retryTasks.get(currentURL);
                      if (task?.token !== retryToken) {
                        return;
                      }
                      if (task.interruptReason === 'shutdown') {
                        closeParent('failed', new Error('PDF retry interrupted during service shutdown'));
                        return;
                      }
                      closeParent('skipped');
                    })),
                    Effect.ensuring(Effect.sync(() => {
                      const task = this.retryTasks.get(currentURL);
                      if (task?.token === retryToken) {
                        this.retryTasks.delete(currentURL);
                      }
                    }))
                  );
                  const fiber = yield* Effect.forkDaemon(retryEffect);
                  const retryTask = this.retryTasks.get(currentURL);
                  if (retryTask?.token === retryToken) {
                    retryTask.fiber = fiber;
                  } else {
                    yield* Fiber.interrupt(fiber).pipe(Effect.asVoid);
                  }
                });
              }

              if (error._tag === 'MissingTokenError') {
                return this.logWarn(`PDFService::Best-effort generation failed for ${oid}, but not blocking workflow. Retry scheduled: false. Error: ${error?.name} - ${error?.message}`)
                  .pipe(Effect.zipRight(Effect.sync(() => closeParent('skipped', error))));
              }

              return this.logWarn(`PDFService::Best-effort generation failed for ${oid}, but not blocking workflow. Retry scheduled: false. Error: ${error?.name} - ${error?.message}`)
                .pipe(Effect.zipRight(Effect.sync(() => closeParent('failed', error))));
            }
          }),
          Effect.as(record),
          Effect.withSpan('createPDF', { attributes: { oid, brand: brand.name } }),
          Effect.onInterrupt(() => Effect.sync(() => {
            closeParent('failed', createShutdownInterruptionError(oid));
          }))
        );
      });

      const generationFiber = Effect.runFork(effect.pipe(
        Effect.catchAllCause((cause) =>
          this.logError(`PDFService::Background PDF generation failed for ${oid}.`, Cause.squash(cause))
        ),
        Effect.asVoid
      ));
      this.generationTasks.add(generationFiber);
      void Effect.runPromise(Fiber.await(generationFiber)).then(() => {
        this.generationTasks.delete(generationFiber);
      });

      return of(record);
    }
  }
}
