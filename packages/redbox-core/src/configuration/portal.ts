import {
  generation,
  generationSchema,
  validateGenerationConfig,
  generationEnvironmentInputs,
} from '../config/generation.config.js';
import zod = require('zod');
import z = zod.z;
import ajv = require('ajv');
import luxon = require('luxon');
import DateTime = luxon.DateTime;
import domainSchema from './portal-domains.schema.json' with { type: 'json' };
import type { PortalDomainConfiguration } from './PortalDomainConfiguration.js';
import { appmode } from '../config/appmode.config.js';
import { api } from '../config/api.config.js';
import { record } from '../config/record.config.js';
import { recordValidation } from '../config/recordValidation.config.js';
import { reporting, reportingLimitsSchema } from '../config/reporting.config.js';
import { recordGraphql } from '../config/recordGraphql.config.js';
import { recordSchema } from '../config/recordSchema.config.js';
import { recordtype } from '../config/recordtype.config.js';
import { workflow } from '../config/workflow.config.js';
import { dashboardtype } from '../config/dashboardtype.config.js';
import { adminDashboard } from '../config/adminDashboard.config.js';
import { dashboardview } from '../config/dashboardview.config.js';
import { workspacetype } from '../config/workspacetype.config.js';
import { i18n } from '../config/i18n.config.js';
import { vocab } from '../config/vocab.config.js';
import { solr } from '../config/solr.config.js';
import { search } from '../config/search.config.js';
import { namedQuery } from '../config/namedQuery.config.js';
import { action } from '../config/action.config.js';
import { jsonld } from '../config/jsonld.config.js';
import { emailnotification } from '../config/emailnotification.config.js';
import { appConfigSecrets } from '../config/appConfigSecrets.config.js';
import { branding } from '../config/branding.config.js';
import { brandingConfigurationDefaults } from '../config/brandingConfigurationDefaults.config.js';
import { auth } from '../config/auth.config.js';
import { csp } from '../config/csp.config.js';
import { dompurify } from '../config/dompurify.config.js';
import { reusableFormDefinitions } from '../config/reusableFormDefinitions.config.js';
import { custom } from '../config/custom.config.js';
import { custom_cache } from '../config/custom_cache.config.js';
import { static_assets } from '../config/static_assets.config.js';
import { ng2 } from '../config/ng2.config.js';
import { harvestRuns } from '../config/harvestRuns.config.js';
import { resolveCompanionConfiguration } from '../config/companionDefaults.js';
import { orcid } from '../config/orcid.config.js';
import { mint } from '../config/mint.config.js';
import { peopleSearch } from '../config/peopleSearch.config.js';
import { figshareDev } from '../config/figshareDev.config.js';
import { agendaQueueDefaultJobs, generationQueueJobs } from '../config/agendaQueueJobs.js';
import {
  deploymentDefaults,
  deploymentSchema,
  deploymentSessionInput,
  deploymentEnvironmentInputs,
  deploymentCommandLineInputs,
} from './deployment.js';
import { loadStartupConfiguration } from './loading.js';
import {
  ConfigurationError,
  resolveStartupConfiguration,
  type ConfigurationLayer,
  type ConfigurationInput,
} from './resolution.js';
import type { ConfigurationExtensions } from './resolution.js';

const positive = z.number().int().positive();
const nonnegative = z.number().int().nonnegative();
const strings = z.array(z.string());
const data = z.record(z.string(), z.json());
const definitions = z.record(z.string(), data);
const validationMode = z.enum(['shadow', 'enforce']);
const uriExpression = z
  .object({
    source: z.string().max(4096),
    flags: z
      .string()
      .regex(/^[dimsuv]*$/)
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    try {
      new RegExp(value.source, value.flags);
    } catch {
      context.addIssue({ code: 'custom', message: 'Invalid URI expression' });
    }
  });
const profile = z
  .object({ ALLOWED_URI_REGEXP: uriExpression.optional() })
  .catchall(z.union([z.boolean(), strings, z.record(z.string(), z.boolean())]));
const sanitizer = z
  .object({
    profiles: z.record(z.string(), profile),
    defaultProfile: z.string().min(1),
    hooks: z
      .object({
        afterSanitizeAttributes: z.custom<(node: unknown) => void>(value => typeof value === 'function').optional(),
        beforeSanitizeElements: z.custom<(node: unknown) => void>(value => typeof value === 'function').optional(),
        afterSanitizeElements: z.custom<(node: unknown) => void>(value => typeof value === 'function').optional(),
      })
      .strict(),
    globalSettings: z.record(z.string(), z.boolean()),
  })
  .strict();
const pipeline = z
  .object({
    calendarTimeZone: z.string().trim().min(1).optional(),
    auditing: z
      .object({
        enabled: z.boolean(),
        recordAuditJobName: z.string().min(1),
        recordAuditRecoveryJobName: z.string().trim().min(1).optional(),
        writeTimeoutMs: positive.max(2147483647).optional(),
        maxConcurrentWrites: positive.max(1024).optional(),
        writeAttempts: positive.max(10).optional(),
        retryDelayMs: positive.max(2147483647).optional(),
      })
      .strict(),
    baseUrl: z.object({ redbox: z.string(), mint: z.string() }).strict(),
    maxUploadSize: positive,
    mongodbDisk: z.string(),
    diskSpaceThreshold: nonnegative,
    checkTotalSizeOfFilesInRecordLogLevel: z.string().optional(),
    processRecordCountersLogLevel: z.string().optional(),
    api: z.record(
      z.string(),
      z
        .object({
          method: z.enum(['get', 'post', 'put', 'patch', 'delete', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
          url: z.string(),
          readTimeout: positive.optional(),
        })
        .strict()
    ),
    contextVariables: z.record(
      z.string(),
      z
        .object({
          source: z.enum(['request', 'metadata', 'record']),
          type: z.enum(['session', 'param', 'user', 'header']).optional(),
          field: z.string().optional(),
          parseUrl: z.boolean().optional(),
          searchParams: z.string().optional(),
        })
        .strict()
    ),
    export: z
      .object({
        maxRecords: positive,
        background: z
          .object({
            diskName: z.string().min(1),
            retentionHours: z.number().positive(),
            maxRunMinutes: z
              .number()
              .positive()
              .max(2_147_483_647 / 60_000),
            maxQueueMinutes: z.number().positive(),
          })
          .strict()
          .optional(),
      })
      .strict(),
    transfer: z.object({ maxRecordsPerPage: positive }).strict(),
    search: z.object({ returnFields: strings, maxRecordsPerPage: positive }).strict(),
    attachments: z
      .object({
        path: z.string(),
        maxChunkSize: positive.optional(),
        store: z.enum(['file', 's3']).optional(),
        file: z.object({ directory: z.string() }).strict().optional(),
        s3: z
          .object({
            bucket: z.string(),
            region: z.string(),
            accessKeyId: z.string().optional(),
            secretAccessKey: z.string().optional(),
            endpoint: z.string().optional(),
            partSize: positive.optional(),
          })
          .strict()
          .optional(),
        stageDir: z.string().optional(),
        stagingExpiryMs: positive.optional(),
      })
      .strict(),
    datastreamService: z.string().optional(),
    helpEmail: z.string(),
    form: z
      .object({
        htmlSanitizationMode: z.enum(['sanitize', 'reject']),
        returnMetadataOnSave: z.boolean(),
        svgMaxBytes: positive.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
const authBootstrap = z
  .object({
    roles: z.array(z.object({ name: z.string().min(1) }).catchall(z.json())),
    rules: z.array(
      z
        .object({
          path: z.string().min(1),
          role: z.string().min(1),
          can_read: z.boolean().optional(),
          can_update: z.boolean().optional(),
        })
        .strict()
    ),
    defaultBrand: z.string().min(1),
    defaultPortal: z.string().min(1),
    loginPath: z.string(),
    hiddenRoles: strings,
    hiddenUsers: strings,
    postLogoutRedir: z.string(),
    logoutOrigins: z
      .array(
        z
          .string()
          .url()
          .refine(value => {
            const url = new URL(value);
            return ['http:', 'https:'].includes(url.protocol) && url.origin === value;
          }, 'Expected an HTTP(S) origin without a path or credentials')
      )
      .optional(),
  })
  .strict();
const sessionSchema = deploymentSchema.shape.redboxSession.unwrap();
/** Per-layer structural checks. Stored DSLs also pass their domain's awaited readiness validation. */
export const portalSchema = deploymentSchema
  .extend({
    redboxSession: deploymentSessionInput,
    auth: authBootstrap,
    logging: z.object({ level: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']) }).strict(),
    page: z.object({ landingPath: z.string().regex(/^\/(?!\/)/), noCache: strings }).strict(),
    bootstrap: z.object({ bootstrapDataPath: z.string().min(1) }).strict(),
    angularDev: z.boolean().optional(),
    api: z.object({ max_requests: positive, additionalClientConfig: data.optional() }).strict(),
    form: z
      .object({
        prehydrate: z
          .object({ enabled: z.boolean().optional(), maxVocabSelections: nonnegative.optional() })
          .strict()
          .optional(),
      })
      .strict(),
    appmode: z
      .object({
        bootstrapAlways: z.boolean(),
        refreshConfiguredDefinitions: z
          .union([
            z.boolean(),
            z.string().transform(value => ['true', '1', 'yes'].includes(value.trim().toLowerCase())),
          ])
          .optional(),
        hidePlaceholderPages: z.boolean(),
        features: data.optional(),
        flags: data.optional(),
      })
      .catchall(z.json()),
    record: pipeline,
    recordValidation: z
      .object({
        mode: validationMode,
        timeoutMs: positive,
        operations: z.record(z.string(), z.object({ mode: validationMode.optional() }).strict()).optional(),
        allowedRequestParameters: strings.optional(),
      })
      .strict(),
    mcp: z.strictObject({ enabled: z.boolean() }),
    reporting: z.strictObject({ enabled: z.boolean(), limits: reportingLimitsSchema }),
    recordGraphql: z
      .object({
        enabled: z.boolean(),
        cacheEntries: positive.max(64),
        maxVariants: positive.max(100),
        cursorSecret: z.string().min(32).max(4096).optional(),
        reportExport: z
          .object({ maxRows: positive, maxPages: positive, timeoutMs: positive, maxBytes: positive })
          .strict()
          .optional(),
      })
      .strict(),
    recordSchema: z
      .object({
        enabled: z.boolean(),
        unknownProperties: z.enum(['allow', 'declared']),
        cacheMaxEntries: positive,
        limits: z
          .object({
            maxDepth: positive,
            maxProperties: positive,
            maxDocumentBytes: positive,
            maxDiagnostics: positive,
            contributorTimeoutMs: positive,
          })
          .strict(),
        retention: z.object({ minimumAgeDays: nonnegative }).strict(),
        integrationPins: z
          .array(
            z
              .object({
                digest: z.string().min(1),
                brand: z.string().min(1),
                portal: z.string().min(1),
                schemaKind: z.enum(['create', 'update']),
                recordType: z.string().min(1),
                operation: z.string().min(1),
                owner: z.string().min(1),
                purpose: z.string().min(1),
                expiresAt: z.string().optional(),
              })
              .strict()
          )
          .optional(),
      })
      .strict(),
    schedules: z.array(
      z.object({ name: z.string().min(1), operation: z.string().min(1), interval: z.string().min(1) }).strict()
    ),
    recordtype: definitions,
    workflow: definitions,
    dashboardtype: definitions,
    dashboardview: definitions,
    adminDashboard: definitions,
    dashboardMigrationResolutions: z
      .object({
        captureFingerprints: z.record(z.string(), z.string().min(1)).optional(),
        acceptedFindingIdsByBrand: z.record(z.string(), z.array(z.string().min(1))).optional(),
        replacements: z.array(z.object({ brand: z.string().min(1), target: data, settings: data }).strict()).optional(),
      })
      .strict()
      .optional(),
    workspacetype: definitions,
    i18n: data,
    vocab: data,
    solr: data,
    search: data,
    namedQuery: data,
    action: definitions,
    jsonld: z
      .object({ addJsonLdContext: z.boolean(), contexts: z.record(z.string(), z.record(z.string(), z.string())) })
      .strict(),
    generation: generationSchema,
    emailnotification: z
      .object({
        settings: z
          .object({
            exposedConfigPaths: strings.optional(),
            additionalContextRoots: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).optional(),
            maxSubjectBytes: positive.optional(),
            maxBodyBytes: positive.optional(),
            maxTemplateNesting: positive.optional(),
            maxTemplateExpressions: positive.optional(),
            historyMaxVersions: positive.optional(),
            maxPreviewContextBytes: positive.optional(),
          })
          .catchall(z.json()),
        templates: z.record(
          z.string(),
          z
            .object({
              description: z.string().optional(),
              format: z.enum(['html', 'text']).optional(),
              subject: z.string().optional(),
              template: z
                .string()
                .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/)
                .optional(),
            })
            .catchall(z.json())
        ),
      })
      .catchall(z.json()),
    appConfigSecrets: z
      .object({
        provider: z.enum(['database', 'aws-secrets-manager']),
        layout: z.enum(['per-field', 'brand-json']).optional(),
        region: z.string().optional(),
        namePrefix: z.string().min(1),
        kmsKeyId: z.string().optional(),
      })
      .strict(),
    branding: data,
    brandingConfigurationDefaults: data,
    csp: data,
    dompurify: sanitizer,
    reusableFormDefinitions: data,
    custom: data,
    custom_cache: data,
    static_assets: data,
    ng2: data,
    harvestRuns: data,
    companion: data,
    orcid: data,
    mint: data,
    peopleSearch: data,
    figshareDev: z
      .object({
        enabled: z.boolean(),
        mode: z.enum(['live', 'fixture']),
        fixtures: z
          .object({
            authors: z.array(data).optional(),
            licenses: z.array(data).optional(),
            categories: z.array(data).optional(),
            article: data.optional(),
            articleFiles: z.array(data).optional(),
            publishResult: data.optional(),
          })
          .strict()
          .optional(),
      })
      .strict(),
    pdfgen: z
      .object({
        token: z.string(),
        appUrlOverride: z.string(),
        sourceUrlBase: z.string().optional(),
        pdfPrefix: z.string(),
        readinessStrategy: z.enum(['networkIdle', 'selector', 'jsFlag', 'networkIdle+selector']),
        readinessTimeout: nonnegative,
        waitForRelatedData: z.boolean().optional(),
        networkIdleTime: nonnegative,
        waitForSelector: z.string(),
        waitForFunction: z.string(),
        enableChromeLogging: z.boolean(),
        maxRetries: nonnegative,
        retryDelayMs: nonnegative,
        retryBackoffMultiplier: z.number().min(1),
        PDFOptions: z
          .object({
            scale: z.number().min(0.1).max(2).optional(),
            displayHeaderFooter: z.boolean().optional(),
            headerTemplate: z.string().optional(),
            footerTemplate: z.string().optional(),
            printBackground: z.boolean().optional(),
            landscape: z.boolean().optional(),
            pageRanges: z.string().optional(),
            format: z
              .enum([
                'Letter',
                'Legal',
                'Tabloid',
                'Ledger',
                'A0',
                'A1',
                'A2',
                'A3',
                'A4',
                'A5',
                'A6',
                'letter',
                'legal',
                'tabloid',
                'ledger',
                'a0',
                'a1',
                'a2',
                'a3',
                'a4',
                'a5',
                'a6',
                'LETTER',
                'LEGAL',
                'TABLOID',
                'LEDGER',
              ])
              .optional(),
            width: z.union([z.string(), z.number()]).optional(),
            height: z.union([z.string(), z.number()]).optional(),
            preferCSSPageSize: z.boolean().optional(),
            margin: z
              .object({
                top: z.union([z.string(), z.number()]).optional(),
                bottom: z.union([z.string(), z.number()]).optional(),
                left: z.union([z.string(), z.number()]).optional(),
                right: z.union([z.string(), z.number()]).optional(),
              })
              .strict()
              .optional(),
            omitBackground: z.boolean().optional(),
            tagged: z.boolean().optional(),
            outline: z.boolean().optional(),
            timeout: nonnegative.optional(),
            waitForFonts: z.boolean().optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    redbox: z.object({ apiKey: z.string().optional() }).strict(),
  })
  .strict();
const completePortalSchema = portalSchema.extend({ redboxSession: sessionSchema });
export type PortalConfiguration = z.infer<typeof completePortalSchema> & PortalDomainConfiguration;
const validateDomains = new ajv.default({
  strict: false,
  allErrors: false,
  formats: {
    'date-time': (value: string) =>
      /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/.test(value) &&
      DateTime.fromISO(value, { setZone: true }).isValid,
  },
}).compile<PortalDomainConfiguration>(domainSchema);

/** Only known executable sanitizer hooks survive startup resolution. Validators are owned code, not configuration. */
const executablePaths = [
  'dompurify.hooks.afterSanitizeAttributes',
  'dompurify.hooks.beforeSanitizeElements',
  'dompurify.hooks.afterSanitizeElements',
] as const;

/** Complete core data without importing the legacy config barrel, Pino logger or environment readers. */
export function portalDefaults(environment = 'development'): ConfigurationLayer {
  const deployment = deploymentDefaults(environment);
  const profiles = Object.fromEntries(
    Object.entries(dompurify.profiles)
      .filter((entry): entry is [string, NonNullable<(typeof entry)[1]>] => entry[1] !== undefined)
      .map(([name, value]) => {
        const expression = value.ALLOWED_URI_REGEXP;
        return [
          name,
          {
            ...value,
            ...(expression instanceof RegExp
              ? { ALLOWED_URI_REGEXP: { source: expression.source, flags: expression.flags } }
              : {}),
          },
        ];
      })
  );
  return {
    source: 'core',
    values: {
      ...deployment.values,
      agendaQueue: {
        options: deployment.values.agendaQueue && Reflect.get(deployment.values.agendaQueue, 'options'),
        jobs: agendaQueueDefaultJobs,
      },
      redboxSession: { name: 'redbox.sid', adapter: 'mongo', mongoUrl: 'mongodb://mongodb:27017/sessions' },
      logging: { level: 'info' },
      page: { landingPath: '/default/rdmp/home', noCache: [] },
      bootstrap: { bootstrapDataPath: 'bootstrap-data' },
      redbox: {},
      schedules: [],
      appmode: { ...appmode, bootstrapAlways: false },
      api,
      form: {},
      record,
      recordValidation,
      recordSchema,
      mcp: { enabled: false },
      reporting,
      recordGraphql,
      recordtype,
      workflow,
      dashboardtype,
      dashboardview,
      adminDashboard,
      workspacetype,
      i18n,
      vocab,
      solr,
      search,
      namedQuery,
      action,
      jsonld,
      generation,
      emailnotification,
      appConfigSecrets,
      branding,
      brandingConfigurationDefaults: {
        ...brandingConfigurationDefaults,
        oniPublishing: { ...brandingConfigurationDefaults.oniPublishing },
      },
      auth,
      csp,
      dompurify: { ...dompurify, profiles },
      reusableFormDefinitions,
      custom,
      custom_cache,
      static_assets,
      ng2,
      harvestRuns,
      companion: resolveCompanionConfiguration(),
      orcid,
      mint,
      peopleSearch,
      figshareDev,
    },
  };
}
const text = (path: string[]): ConfigurationInput => ({ path, parse: value => value });
export const portalEnvironmentInputs: Readonly<Record<string, ConfigurationInput>> = {
  ...deploymentEnvironmentInputs,
  ...generationEnvironmentInputs,
  REDBOX_ADMIN_USER: text(['brandingConfigurationDefaults', 'auth', 'local', 'default', 'adminUser']),
  REDBOX_ADMIN_PASSWORD: text(['brandingConfigurationDefaults', 'auth', 'local', 'default', 'adminPw']),
  REDBOX_ADMIN_EMAIL: text(['brandingConfigurationDefaults', 'auth', 'local', 'default', 'email']),
  REDBOX_ADMIN_TOKEN: text(['brandingConfigurationDefaults', 'auth', 'local', 'default', 'token']),
  REDBOX_LOG_LEVEL: text(['logging', 'level']),
  REDBOX_MCP_ENABLED: {
    path: ['mcp', 'enabled'],
    parse: value => value.trim().toLowerCase() === 'true',
  },
  REDBOX_REPORTING_ENABLED: {
    path: ['reporting', 'enabled'],
    parse: value => (value === 'true' ? true : value === 'false' ? false : value),
  },
  REDBOX_RECORD_GRAPHQL_ENABLED: {
    path: ['recordGraphql', 'enabled'],
    parse: value => (value === 'true' ? true : value === 'false' ? false : value),
  },
  REDBOX_RECORD_GRAPHQL_CURSOR_SECRET: text(['recordGraphql', 'cursorSecret']),
  REDBOX_BOOTSTRAP_DATA_PATH: text(['bootstrap', 'bootstrapDataPath']),
  REDBOX_SOLR_HOST: text(['solr', 'cores', 'default', 'options', 'host']),
  REDBOX_SOLR_CORE: text(['solr', 'cores', 'default', 'options', 'core']),
};

/** Explicit files and selected declarations; no generated shims, global rc parser or business bootstrap. */
export async function loadPortalConfiguration(
  options: {
    environment?: string;
    extensions?: ConfigurationExtensions;
    files?: { application?: string; environment?: string; local?: string };
    env?: Readonly<Record<string, string | undefined>>;
    argv?: readonly string[];
  } = {}
): Promise<Readonly<PortalConfiguration>> {
  const snapshot = await loadStartupConfiguration({
    schema: portalSchema,
    core: portalDefaults(options.environment),
    extensions: options.extensions,
    files: options.files,
    // The deployment must opt in even if an extension or configuration file enables MCP.
    env: { ...options.env, REDBOX_MCP_ENABLED: options.env?.REDBOX_MCP_ENABLED ?? 'false' },
    argv: options.argv,
    environmentInputs: portalEnvironmentInputs,
    commandLineInputs: deploymentCommandLineInputs,
    executablePaths,
  });
  // Inputs can fill a session section across layers. Complete validation is still
  // offline, before any client, logger worker, listener or domain construction.
  const configuration = resolveStartupConfiguration({
    schema: completePortalSchema,
    core: { source: 'final portal configuration', values: snapshot },
    ...(snapshot.generation.enabled
      ? {
          application: {
            source: 'generation queue jobs',
            values: { agendaQueue: { jobs: generationQueueJobs(snapshot.generation.queue) } },
          },
        }
      : {}),
    executablePaths,
  });
  try {
    validateGenerationConfig(configuration.generation);
  } catch (error) {
    throw new ConfigurationError(
      'final portal generation configuration',
      '/generation',
      error instanceof Error ? error.message : 'invalid generation data'
    );
  }
  if (!validateDomains(configuration)) {
    const error = validateDomains.errors?.[0];
    throw new ConfigurationError(
      'final portal domain configuration',
      error?.instancePath || '/',
      'invalid domain data'
    );
  }
  return configuration;
}
