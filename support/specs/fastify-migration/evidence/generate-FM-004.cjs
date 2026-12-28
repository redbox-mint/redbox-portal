'use strict';

// Source audit only: no host, module, provider or resource factory is invoked.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { relativeDependency, collectInventory, checkInventory } = require('./generate-FM-002.cjs');
const root = path.resolve(__dirname, '../../../..');
const ts = require(path.join(root, 'node_modules/typescript'));
const prefix = 'packages/redbox-core/src/';
const http = prefix + 'http/express/';
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const sha256 = value => createHash('sha256').update(value).digest('hex');

// Annotations describe action preludes, after the production prefix and the
// row's effective policies/CSRF. Branch details remain in the source operation
// index, with conditions, callback/function scopes and exact source positions.
const profiles = {
  adminUserRoutes: [
    'mountAdminUsers',
    'context -> current brand/session binding -> session and actor Admin role -> read/write path grant -> raw mutation or list validation -> scoped identity operation',
  ],
  reportingRoutes: [
    'mountReporting',
    'context -> browser session or verified bearer and matching user -> brand/portal binding -> positive read grant -> query/media/schema validation -> reporting operation',
  ],
  figshareRecordRoutes: [
    'mountFigshareRecords',
    'after verified session and admin chain -> POST JSON parser -> context/principal -> full query and action input checks -> domain operation and response schema',
  ],
  translationAdminRoutes: [
    'mountTranslationAdmin',
    'after translationadmin session, role and path guard -> context -> action-specific input validation -> translation read, mutation or import/export',
  ],
  queryExplorerRoutes: [
    'mountQueryExplorer',
    'context -> positive read grant -> request validation (strict POST) -> POST create grant -> saved exploration or promotion preparation',
  ],
  queryAssistanceRoutes: [
    'mountQueryAssistance',
    'context -> actor and bearer check if supplied -> verified caller -> positive read grant -> request validation -> draft budget -> scoped assistance operation',
  ],
  generationLaunchRoutes: [
    'mountGenerationLaunch',
    'connection and selected draining checks -> cancellation hooks -> action identifiers -> authorization service -> action-specific input/document handling and generation operation',
  ],
  generationModelAdminRoutes: [
    'mountGenerationModels',
    'after generationmodeladmin -> connection check -> cancellation hooks -> brand/actor -> model service and action-specific identifier/input checks',
  ],
  generationProfileAdminRoutes: [
    'mountGenerationModels',
    'registered when input.profiles supplied by portal -> after generationmodeladmin -> connection check -> cancellation hooks -> brand/actor -> profile service and action-specific identifier/input checks',
  ],
  exportJobRoutes: [
    'mountExportJobs',
    'after policies BEFORE non-GET protect: connection -> actor/browser session -> brand role (Admin for cancellation) -> after CSRF: context -> selected job operation',
  ],
  bulkDeletedRecordsRoute: [
    'mountBulkDeletedRecords',
    'context -> browser administrator -> batch schema -> per-item record identity/brand/state -> entity tag precondition -> mutation and per-item outcome',
  ],
  partyImportRoutes: [
    'mountRecordActions',
    'context -> browser session -> party administrator -> JSON object -> CSV byte ceiling -> strip _csrf -> strict validation -> inspect, preview with ticket or checked ticket apply',
  ],
  relatedRoutes: [
    'mountRecordActions',
    'context -> actor -> POST browser session and body byte bound -> schema -> related metadata and configuration checks -> scoped operation',
  ],
  recordGraphqlRoutes: [
    'mountRecordGraphqlRoutes',
    'response headers -> context -> verified query caller -> positive read grant -> request validation -> GraphQL execution',
  ],
  savedGridRoutes: [
    'mountSavedGrids',
    'gridadmin verifies browser session and brand Admin, namedquerymutationcsrf protects unsafe methods BEFORE checkauth -> context -> positive read/write path grant -> scoped grid operation',
  ],
  emailTemplateRoutes: [
    'mountEmailTemplates',
    'emailtemplateadmin in policy chain -> non-GET protect -> headers -> context and actor -> brand/portal caller and author -> selected schema, editor, preview or frame operation',
  ],
  recordTypeApiRoutes: [
    'mountRecordTypeRoutes',
    'Zod request -> brand context -> record-type lookup -> discovery/response',
  ],
  metadataReadRoutes: [
    'mountMetadataReadRoutes',
    'Zod if declared -> context -> action scalar/target validation -> tenant-qualified metadata/dashboard domain operation',
  ],
  configurationReadRoutes: [
    'mountConfigurationReadRoutes',
    'wildcard join -> Zod -> context -> tenant-qualified configuration/translation/form operation',
  ],
  appConfigFormReadRoute: [
    'mountConfigurationReadRoutes',
    'context -> nonempty appConfigId -> tenant-qualified form lookup',
  ],
  configurationWriteRoutes: [
    'mountConfigurationWriteRoutes',
    'wildcard join -> retired-operation denial if selected -> body shape -> Zod if declared -> context -> action scalar/target checks -> configuration/dashboard domain operation',
  ],
  formDeliveryRoutes: [
    'mountFormDeliveryRoutes',
    'context -> scalar query checks -> deliverForm (no OID: starting form lookup; OID: record existence, view/edit and brand checks, authoritative form/mismatch, form lookup) -> form projection/fingerprint before release',
  ],
  queryReadRoutes: [
    'mountQueryReadRoutes',
    'Zod if declared -> RecordAudit scalar/pagination checks if selected -> context/actor -> action scalar/pagination/date checks -> tenant/object-authorized query/report/audit operation',
  ],
  queryWriteRoutes: [
    'mountQueryWriteRoutes',
    'context -> actor -> brand Admin -> Zod -> reserved/consistent definition name -> tenant-qualified mutation -> audit',
  ],
  recordReadRoutes: [
    'mountRecordReadRoutes',
    'Zod if declared -> context/actor -> action inputs -> record lookup/brand/view authorization for object reads; list/search/download branches retain their own filters and checks',
  ],
  recordMutationRoutes: [
    'mountRecordMutationRoutes',
    'context -> actor -> brand membership -> body shape -> Zod if declared -> operation/concurrency/schema-header checks -> create: type lookup, metadata/ACL body checks and create domain operation; existing record: lookup/brand/edit authorization, type lookup, selected ACL/body checks and domain operation -> domain preconditions/validation/save',
  ],
  harvestMutationRoutes: [
    'mountHarvestMutationRoutes',
    'context -> actor -> brand membership -> Zod -> record-type existence -> tracked harvest rejects updateMode if supplied -> tracked/legacy/compatibility harvest domain validation and create authorization',
  ],
  portalIdentityAdministrationRoutes: [
    'mountIdentityAdministrationRoutes',
    'context -> actor -> brand membership -> Admin unless UserController self operation -> body shape -> Zod if declared -> brand roles -> browser create/update details shape -> create username scalar/lookup and existing-browser-account refusal OR selected user identifier -> target-brand/shared-account checks -> remaining action payload/role checks -> identity mutation/audit; list/create role actions branch after brand roles',
  ],
  portalIdentityLinkRoutes: [
    'mountIdentityLinkRoutes',
    'context -> actor -> brand Admin -> Zod if declared -> body shape -> action inputs -> target identifier/brand checks where required -> identity operation',
  ],
  vocabularyIntegrationRoutes: [
    'mountVocabularyIntegrationRoutes',
    'context -> requireAdministrator -> optional browser sync body normalization -> Zod -> RVA/version checks -> existing vocabulary brand check for sync -> provider operation/audit',
  ],
  vocabularyAdministrationRoutes: [
    'mountVocabularyAdministrationRoutes',
    'context -> actor -> brand Admin -> Zod -> vocabulary lookup/brand check if id -> entry sanitization -> action payload/pagination checks -> vocabulary operation/audit',
  ],
  siemWriteRoutes: [
    'mountSiemWriteRoutes',
    'context -> requireAdministrator -> Zod -> selected SIEM configuration/test operation -> audit',
  ],
  adminOperationRoutes: [
    'mountAdminOperationRoutes',
    'if HEAD: 405/Allow GET; otherwise context -> requireAdministrator -> Zod -> selected administration operation/audit',
  ],
  brandingOperationRoutes: [
    'mountBrandingOperationRoutes',
    'context -> requireAdministrator -> preview alias reads current draft revision if applicable -> Zod -> branding domain checks/operation -> audit on writes',
  ],
  brandingUploadRoutes: [
    'mountBrandingUploadRoutes',
    'context -> requireAdministrator -> multipart staging -> single expected file/face byte limit -> file schema -> field request Zod -> staged bytes -> branding domain operation/audit -> staging cleanup',
  ],
  figshareAdministrationRoutes: [
    'mountFigshareAdministrationRoutes',
    'context -> requireAdministrator -> source update additionally requires Passport session matching actor and no Authorization header -> Zod -> resource identifier/pagination/revision checks -> selected vocabulary/provider operation with brandId/userId context -> audit',
  ],
  integrationOperationRoutes: [
    'mountIntegrationOperationRoutes',
    'context -> requireAdministrator -> Zod -> index record-brand check or notification recipient/template checks -> selected operation/audit',
  ],
  datastreamReadRoutes: [
    'mountDatastreamReadRoutes',
    'attachment HEAD next() after policies -> context -> oid scalar -> actor -> record existence/brand -> view authorization -> datastream/filename validation -> attachment membership -> storage read -> response/pipeline',
  ],
  datastreamWriteRoutes: [
    'mountDatastreamWriteRoutes',
    'context -> actor -> brand membership -> request Zod with empty body -> concurrency/schema-header checks -> record existence/brand/edit authorization -> multipart staging -> file validation -> repeat record authorization -> updateMeta -> datastream finalization -> staging cleanup',
  ],
  authenticationRoutes: [
    'mountAuthenticationRoutes',
    'action-specific authentication prelude; see authenticationOrder',
  ],
  csrfTokenRoute: [
    'mountCsrfTokenRoute',
    'canonical-origin/fetch-site check -> generate token -> await session save -> no-store response',
  ],
  pageRoutes: [
    'mountPageRoutes',
    'Express request context -> browserPage (Figshare requires actor, page action sets no-store and checks brand Admin except email guarded by emailtemplateadmin) -> actor brand, scalar query, oid and actor checks -> preparePageRendering (session scope, language, CSRF token, framing/CSP before locals) -> legacy redirect or record brand and view/edit access -> selected page operation including create authorization or finalise grants -> renderPageShell (standalone API reference or layout)',
  ],
  pageRootRoute: [
    'mountPageRoot',
    'deployment redirect target validated at mount -> no-store headers -> redirect; no route access/CSRF/context check',
  ],
  formVocabularyRoutes: [
    'mountFormVocabularyRoutes',
    'context -> actor -> brand membership -> body shape -> action scalar/numeric/options checks -> tenant-qualified vocabulary/lookup operation',
  ],
  configuredActionRoutes: [
    'mountConfiguredActionRoutes',
    'context -> actor -> brand membership -> configured action existence -> body shape -> action.authorize -> action.execute -> audit',
  ],
  resumableUploadRoutes: [
    'mountResumableUploadRoutes',
    'uploads.handle -> closing gate -> context -> actor -> brand membership -> attachId validation -> pending-create or record existence/brand/edit authorization -> disk-space check -> TUS protocol and stored actor/brand/record ownership -> audit',
  ],
  progressOperationRoutes: [
    'mountProgressOperationRoutes',
    'context -> actor -> brand membership -> retired subscribe/unsubscribe 410 before body checks -> body/query/room validation -> room/object authorization -> progress operation/audit',
  ],
  progressSocketGrantRoute: [
    'mountProgressOperationRoutes',
    'context -> actor -> brand membership -> issue bounded expiring credential-bound grant; no body validation',
  ],
  brandingDeliveryRoutes: [
    'mountBrandingDeliveryRoutes',
    'delivery action -> method-specific brand/preview-token/asset containment checks -> bytes/conditional response; no common requireAdministrator prelude',
  ],
  fontDeliveryRoute: [
    'mountBrandingDeliveryRoutes',
    'renderFont -> scalar brand/hash/file checks -> verified/cached font bytes -> conditional 304 or HEAD metadata-only 200 or bytes; no route policy context',
  ],
  dynamicAssetRoutes: [
    'mountDynamicPageAssets',
    'after brand/portal defaults and policies -> request context -> deliverDynamicAsset persists brand/portal -> client configuration allowlist or scalar query checks -> selected report/dashboard templates or actor and record brand/view/edit/create checks before form templates -> client mapping and script rendering',
  ],
};

// These branches interleave lookups/authorization and validation differently
// from their collection's default. Key by collection AND action: e.g. the two
// search actions have different pagination, and subscribe also names a grant.
const actionOrders = {
  configurationReadRoutes: {
    getForm:
      'wildcard join -> Zod -> context -> tenant-qualified form lookup/existence -> optional OID record lookup/brand check (failure leaves operations empty) -> validation-operation discovery -> public form projection',
  },
  queryReadRoutes: {
    executeNamedQuery:
      'Zod (pagination strings only) -> context/actor -> queryName scalar -> tenant-qualified named-query configuration lookup -> missing query 400 -> numeric start/rows validation -> performNamedQueryFromConfig',
    search:
      'search query extractor/normalization -> Zod -> context/actor -> type scalar -> optional record-type lookup/searchCore check OR core scalar -> normalize search inputs -> workflow/searchStr scalars -> exact/facet field checks -> searchFuzzy',
    getAuditData:
      'all query scalar checks -> page/pageSize numeric checks -> context/actor -> OID scalar -> RecordAuditViews.audit: record existence/brand/view authorization -> form label lookup -> audit date/range checks -> audit read/diffs/filter/response',
    getIntegrationAuditData:
      'all query scalar checks -> page/pageSize numeric checks -> context/actor -> OID scalar -> RecordAuditViews.integrationAudit: OID nonempty -> brand Admin -> record existence/brand -> date/range/status checks -> integration trace read',
  },
  recordReadRoutes: {
    getDeletedRecordList:
      'context -> browser administrator -> raw start/rows checks -> request validation -> scoped deleted record listing',
    search:
      'context/actor -> type scalar -> record-type lookup/existence -> normalize search inputs -> rows/page numeric checks and maximum -> core/workflow/searchStr scalars -> exact/facet field checks -> searchFuzzy',
    getRecordAudit:
      'Zod -> context/actor -> OID scalar -> record existence/brand/view authorization -> dateFrom/dateTo scalar/date/range checks -> record audit read',
    getMeta:
      'Zod if declared -> context/actor -> OID scalar -> record existence/brand/view authorization -> browser form/client or API consumerView projection if selected -> include/includeRelationships scalars -> optional relationship scalar/depth checks -> relationship graph read/filter -> API schema discovery if selected -> response',
    getRelatedRecords:
      'context/actor -> OID scalar -> record existence/brand/view authorization -> relationship scalar/depth checks -> relationship graph read/filter -> response',
  },
  portalIdentityLinkRoutes: {
    searchLinkCandidates:
      'context -> actor -> brand Admin -> Zod if declared -> body shape -> primaryUserId text/identifier -> target lookup/brand membership -> search query text checks -> searchLinkCandidates',
    listUsers:
      'context -> actor -> brand Admin -> Zod -> body shape -> search field/query text and allowlist checks -> brand users read -> link/disabled-state enrichment -> user filtering/sanitization -> numeric page/pageSize checks -> page slice/response',
  },
  datastreamReadRoutes: {
    getAttachments:
      'context -> OID scalar -> actor -> record existence/brand -> view authorization -> attachment list read -> JSON; no datastream identifier/filename validation',
    listDatastreams:
      'context -> OID scalar -> actor -> record existence/brand -> view authorization -> attachment list read -> paged JSON envelope; no datastream identifier/filename validation',
  },
  progressOperationRoutes: {
    start:
      'context -> actor -> brand membership -> body shape -> relatedRecordId shape/room-object authorization -> progress field checks -> progress.start -> socket emit -> audit',
    update:
      'context -> actor -> brand membership -> body shape -> progress identifier -> existing progress lookup -> started_by and stored related-record authorization -> proposed related-record authorization -> unchanged record ownership -> progress field checks -> progress.update -> socket emit -> audit',
    stop: 'context -> actor -> brand membership -> body shape -> progress identifier -> existing progress lookup -> started_by and stored related-record authorization -> proposed related-record authorization -> unchanged record ownership -> progress field checks -> progress.finish -> socket emit -> audit',
    progress:
      'context -> actor -> brand membership -> body shape -> fq parse/shape/allowed scalar fields -> brand-filtered progress read -> per-row related-record authorization/filter -> response',
    subscribe: 'context -> actor -> brand membership -> retired operation 410; no body/room validation',
    unsubscribe: 'context -> actor -> brand membership -> retired operation 410; no body/room validation',
  },
};

function authenticationOrder(row) {
  if (row.action === 'disallowedHeadRequestHandler') return '405; shared session/version/Passport work has already run';
  if (row.action === 'logout' && row.method === 'get')
    return '405/Allow POST; shared session/version/Passport work has already run';
  if (row.action === 'info') return 'fresh session identity -> branded context/membership if branded -> profile';
  if (row.action === 'logout')
    return 'selected brand/portal -> fresh session identity/brand membership -> allowed logout destination -> await logout/destroy -> audit -> clear cookie/redirect';
  if (row.action === 'beginOidc')
    return 'selected brand/portal -> session context/safe redirect -> bounded provider id -> provider state/PKCE/session persistence/redirect';
  assert(['localLogin', 'aafLogin', 'openidConnectLogin'].includes(row.action), `Unknown authentication action ${row.action}`);
  return `${row.action === 'aafLogin' ? 'assertion string/size check -> ' : ''}selected context (${row.action === 'openidConnectLogin' ? 'saved OIDC brand/portal' : 'path/body/query/session/default'}) -> local credential bounds if local -> provider authentication -> fresh identity/brand membership -> profile -> await login rotation/save -> audit effective actor -> recordSuccessfulLogin with original provider result -> response; rotation/save/audit/record failure destroys session then clears cookie and observes failure; rejected credentials may render branded failure`;
}

// Binding order in bindMcpHttp differs from the extension declaration and FM-002 display order.
const mcpBindings = [
  ...['post', 'options', 'head', 'get', 'put', 'patch', 'delete'].map(method =>
    ['mcpResource_' + method, method, '/:branding/mcp', 'mcpResource']),
  ...['options', 'get'].map(method =>
    ['mcpMetadata_' + method, method, '/.well-known/oauth-protected-resource/:branding/mcp', 'mcpResource']),
  ['mcpSetup', 'get', '/:branding/:portal/admin/mcp', 'mcpSetup'],
  ['mcpStatus', 'get', '/:branding/:portal/admin/mcp/status', 'mcpStatus'],
];

const pdfRoot = 'packages/sails-hook-redbox-pdfgen/src/';
const portalApplication = prefix + 'application/portal/application.ts';

function pdfStatusBinding(inventory, stages, unit) {
  const providers = inventory.bundled.filter(item => item.source === pdfRoot + 'extension.ts');
  assert.equal(providers.length, 1, 'Expected the bundled PDF registration');
  const extensions = stages.filter(item => item.target === 'this.portal.prepareExtensions');
  assert.deepEqual(extensions.map(item => item.arguments[0]), ["'beforeRoutes'", "'afterRoutes'"]);
  const policies = ['nocache', 'brandingandportal', 'iswebserviceauthenticated', 'checkauth'];
  const method = 'get';
  const path = '/:branding/:portal/record/pdfStatus/:oid';
  const rows = inventory.integrations.filter(item => item.name === 'pdfStatus');
  assert.equal(rows.length, 1, 'Expected exactly one pdfStatus integration');
  const [row] = rows;
  assert.equal(row.kind, 'extension-route');
  assert.equal(row.provider, '@researchdatabox/sails-hook-redbox-pdfgen');
  assert.equal(row.source.file, pdfRoot + 'status.ts');
  assert.equal(row.source.export, 'pdfStatus');
  assert.equal(row.method, method);
  assert.equal(row.path, path);
  assert.equal(row.handler, 'pdfStatus');
  assert.equal(row.stage, 'beforeRoutes');
  assert.deepEqual(row.access, policies, 'Unexpected PDF status policy chain');
  assert(Array.isArray(row.testReferences) && row.testReferences.length > 0, 'Missing PDF status coverage reference');
  return {
    productionStage: extensions[0].index,
    condition: 'selectedPdfOwner requires the PDF module, status handler and route, and both job declarations from one provider',
    method, path, handler: 'pdfStatus', policies, csrf: 'none named',
    head: 'implicit Express HEAD runs GET guards and handler, with response body suppressed',
    order: [
      'when selected: shared middleware -> optional MCP browser mount -> beforeRoutes middleware -> bound extension policies',
      'nocache -> brandingandportal (parameter grammar, configured portal and brand lookup) -> iswebserviceauthenticated (session only without Authorization, otherwise bearer authentication, failure 401) -> checkauth (missing rule passes, otherwise require read permission)',
      'retained handler -> API version and no-store -> trimmed nonempty OID, decimal safe revision and prefix pattern (400) -> context actor (401) -> brand identity and path match (404)',
      'record lookup and brand match (404) -> view access (403) -> scoped rendition lookup -> ready file availability or, when record revision permits, previous available rendition then legacy attachments if needed',
      'reload record and recheck brand (404) and view access (403) -> resolve status using latest revision -> versioned JSON',
    ].join(' -> '),
    registrationUnit: unit(pdfRoot + 'extension.ts', 'registerRedboxExtension'),
    ownerUnit: unit(portalApplication, 'selectedPdfOwner'),
    selectionUnit: unit(portalApplication, 'createPortalApplication'),
    dispatchUnit: unit(portalApplication, 'buildPortalApplication'),
    contextUnit: unit(portalApplication, 'pdfContext'),
    handlerUnit: unit(pdfRoot + 'status.ts', 'pdfStatus'),
    resolverUnit: unit(pdfRoot + 'api/services/record-pdf-status.ts', 'resolveRecordPdfStatus'),
    testReferences: row.testReferences,
  };
}

function integrationStages(inventory, stages) {
  const stage = target => {
    const matches = stages.filter(item => item.target === target);
    assert.equal(matches.length, 1, 'Expected one production stage for ' + target);
    return matches[0].index;
  };
  const publicStage = stage('mcp?.mountPublic');
  const sharedStage = stage('http.prepareHttpMiddleware');
  const browserStage = stage('mcp?.mountBrowser');
  assert(publicStage < sharedStage && sharedStage < browserStage);
  const rows = inventory.integrations.filter(row => row.kind === 'mcp');
  const names = mcpBindings.map(([name]) => name);
  assert.deepEqual(rows.map(row => row.name), [...names.slice(9), ...names.slice(0, 9)]);
  const bundled = inventory.bundled.filter(row => row.provider === 'redbox-mcp');
  assert.equal(bundled.length, 1);
  assert.deepEqual(bundled[0].httpContributions, {
    handlers: ['mcpSetup', 'mcpStatus', 'mcpResource'],
    routes: rows.map(row => row.name),
  });
  const reviewed = new Map();
  // Static delivery and the branded fallback are middleware, not FM-002
  // route identities. Preserve their positions around the extension stage.
  const staticStage = stage('http.mountStaticPageArtifacts');
  const fallbackStage = stage('http.mountPageNotFound');
  assert(stage('http.mountBrandingDeliveryRoutes') < stage('http.mountDynamicPageAssets'));
  assert(stage('http.mountDynamicPageAssets') < staticStage);
  assert.equal(stages[staticStage + 1]?.target, 'this.portal.prepareExtensions');
  assert.equal(stages[staticStage + 1].arguments[0], "'afterRoutes'");
  assert.equal(fallbackStage, staticStage + 2);
  for (const [name, index] of [['core-static-artifacts', staticStage], ['core-page-not-found', fallbackStage]]) {
    const row = inventory.integrations.find(item => item.name === name);
    assert(row && stages[index].target === 'http.' + row.source.export, name);
    reviewed.set(name, { productionStage: index });
  }
  for (const [index, [name, method, path, handler]] of mcpBindings.entries()) {
    const row = rows.find(item => item.name === name);
    assert.deepEqual([row.method, row.path, row.handler, row.provider, row.source.file, row.source.export],
      [method, path, handler, '@researchdatabox/redbox-mcp', prefix + 'application/portal/mcpHttp.ts', 'bindMcpHttp'], name);
    const browser = handler !== 'mcpResource';
    const metadata = name.startsWith('mcpMetadata_');
    const order = browser
      ? `optional after Passport before extensions -> nocache/brandingandportal -> context -> abort gate -> exact GET (reject implicit HEAD), brand, portal, raw target and visibility -> reject Authorization -> sign-in or scoped session -> browseractor/checkauth -> host session -> terminal ${handler}`
      : `optional before shared middleware -> empty root and brand grammar -> exact ${method.toUpperCase()} and raw ${path}, unchanged URL -> abort/enabled gates -> no-store -> terminal mcpResource (${metadata ? 'metadata, implicit HEAD rejected' : 'resource, explicit HEAD before GET'}); provider owns authorization`;
    reviewed.set(name, {
      order, productionStage: browser ? browserStage : publicStage, registrationIndex: browser ? index - 9 : index,
      method, path, handler, head: row.head, testReferences: row.testReferences,
    });
  }
  const parser = inventory.integrations.find(row => row.name === 'core-portal-body-parser');
  assert(parser, 'Missing production body parser');
  assert.deepEqual([parser.kind, parser.method, parser.path, parser.source.file, parser.source.export],
    ['parser', 'all', '*', http + 'middleware.ts', 'httpBodyParser']);
  assert.deepEqual(parser.privateParsers, stages.slice(0, sharedStage)
    .filter(item => item.target === 'router.use' && /Parser(?:\(\.\.\.\))?$/.test(item.arguments[0]))
    .map(item => item.arguments[0].split('(')[0]));
  reviewed.set(parser.name, {
    productionStage: sharedStage, method: parser.method, path: parser.path, testReferences: parser.testReferences,
    order: 'after scoped parsers and chronicle selection, before session -> privateRequest bypass (redactRequest alone skips only chronicle) -> exclude enabled Companion exact prefix or slash descendants, case insensitive -> POST matching branded party import inspect/preview/apply selects JSON limit 6 * PARTY_CSV_MAX_BYTES + 4096, otherwise 1mb JSON -> on success extended:true urlencoded 1mb -> next; either parser error becomes HttpBodyParserError (400/413/415 or 500)',
  });
  return reviewed;
}

const boundaryOrders = {
  health:
    'host exact GET/HEAD health/readiness -> response before ordinary admission, lifetime, parser/session/authentication',
  'static-assets':
    'ordinary shared prefix -> earlier route fallthrough -> GET/HEAD -> URI decoding and contained manifest lookup with portal/default candidates -> miss continues with no-store on terminal file-shaped 404, hit applies page headers then suppresses present and deferred cookies only for immutable files -> nosniff -> supply missing weak ETag -> await sendPageArtifact callback',
  'core-page-not-found':
    'shared prefix -> earlier routes/static/extensions -> OPTIONS next(route) -> nocache/brand/browseractor/checkauth -> unsafe-method CSRF -> cross-brand actor -> scalar query -> preparePage -> 404',
  'core-unmatched':
    'ordinary admission/lifetime -> router attempt (shared parser/session/authentication if mounted) -> host JSON 404',
  'core-progress-transport':
    'provider client JS is public; Engine.IO handshake: not closing + canonical origin; namespace: consume one-use expiring grant -> fresh identity/actor/brand -> connection; subscribe/emit: fresh identity -> room/object authorization -> live connection/subscription check',
  'conditional-raw-provider':
    'shared prefix except excluded body parser -> trusted session/default context -> scoped JSON/form parser extended:false -> mandatory pilot policies THEN configured chain (duplicates retained) -> unsafe-method apiProtect -> URL body check -> canonical GET send-token response OR unsafe-method audit then provider readiness/closing gate -> retain callback and track transfer through terminal event or deadline',
  'core-companion-upgrade':
    'matching mount/path -> closing/readiness/origin -> tracked upload token OR bounded OAuth callback token -> normalize authorized prefix and strip query for event-only upgrade bridge -> restore URL; no Express router/session/CSRF chain on upgrade',
  'core-authentication-providers':
    'shared session deserialize and route/provider-specific checks; see authentication route rows and identityProviders source',
  'core-multipart-parser':
    'owning route policies/CSRF and action prelude -> multipart bounded staging -> callback validation/finalization -> actual write/abort completion -> staging cleanup (failed deletes retained)',
  'extension-middleware-stages':
    'shared prefix -> beforeRoutes middleware and declared extension routes -> core routes/static -> afterRoutes middleware -> branded fallback; middleware can terminate before later guards',
  'extension-api-metadata': 'contract registration/duplicate validation only; no dispatch or implicit runtime access',
  'extension-http-contract':
    'portal beforeRoutes middleware -> resolved non-MCP routes (defer HEAD for replacements with a separate HEAD owner) -> public OR ordered named policies; csrf maps to apiProtect only when named -> retained handler; domain/validation remain handler-owned',
};

// This is a lexical operation index, NOT an executed or interprocedural trace.
// Including scope and control ancestors prevents a callback definition, catch,
// alternative branch or nested helper from looking like an unconditional step.
function sourceUnit(file, symbol) {
  const ast = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
  let selected;
  const find = node => {
    if (
      (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) ||
        (ts.isVariableDeclaration(node) && ts.isVariableDeclarationList(node.parent) &&
          ts.isVariableStatement(node.parent.parent) && ts.isSourceFile(node.parent.parent.parent))) &&
      node.name?.text === symbol
    )
      selected = node;
    ts.forEachChild(node, find);
  };
  find(ast);
  assert(selected, `Missing source unit ${file}#${symbol}`);
  const line = node => ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
  const compact = node => node.getText(ast).replace(/\s+/g, ' ');
  const operations = [];
  const scopes = [];
  const scopeIds = new Map();
  const operation = (node, kind, expression, under) => {
    const key = JSON.stringify(under);
    if (!scopeIds.has(key)) {
      scopeIds.set(key, scopes.length);
      scopes.push(under);
    }
    operations.push([line(node), kind, expression, scopeIds.get(key)]);
  };
  const visit = (node, under) => {
    let scope = under;
    if (ts.isFunctionLike(node) && node !== selected)
      scope = [...scope, `function@${line(node)} ${node.name ? compact(node.name) : '(callback/helper)'}`];
    if (ts.isIfStatement(node)) {
      visit(node.expression, [...scope, `if-test@${line(node)}`]);
      visit(node.thenStatement, [...scope, `if ${compact(node.expression)}`]);
      if (node.elseStatement) visit(node.elseStatement, [...scope, `else ${compact(node.expression)}`]);
      return;
    }
    if (ts.isConditionalExpression(node)) {
      visit(node.condition, [...scope, `ternary-test@${line(node)}`]);
      visit(node.whenTrue, [...scope, `when ${compact(node.condition)}`]);
      visit(node.whenFalse, [...scope, `otherwise ${compact(node.condition)}`]);
      return;
    }
    if (ts.isCaseClause(node)) scope = [...scope, `case ${compact(node.expression)}`];
    if (ts.isDefaultClause(node)) scope = [...scope, 'default case'];
    if (ts.isCatchClause(node)) scope = [...scope, `catch@${line(node)}`];
    if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isWhileStatement(node))
      scope = [...scope, `loop@${line(node)}`];
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) operation(node, 'call', compact(node.expression), scope);
    if (ts.isThrowStatement(node)) operation(node, 'throw', compact(node.expression), scope);
    ts.forEachChild(node, child => visit(child, scope));
  };
  visit(selected, []);
  return { file, symbol, line: line(selected), sha256: sha256(selected.getText(ast)), scopes, operations };
}

function responseBoundary(row) {
  if (row.source.export === 'resumableUploadRoutes')
    return 'TUS writes req/res directly; httpAction awaits handle and post-response audit; Express session end wrapper still applies. Port must retain explicit session/completion/error ownership.';
  if (row.source.export === 'datastreamReadRoutes' && !['getAttachments', 'listDatastreams'].includes(row.action))
    return 'Authorized pipeline(readstream,res), or buffered fallback; action awaits stream completion and releases pending streams on disconnect/error. No generic API data envelope for bytes; Express session end still applies.';
  if (row.source.export === 'csrfTokenRoute') return 'Explicit await session.save before token JSON.';
  if (row.source.export === 'authenticationRoutes')
    return 'Successful login and POST logout explicitly await session operations; OIDC begin delegates save-before-redirect to provider; shared session middleware still runs for HEAD/405.';
  if (['fontDeliveryRoute', 'brandingDeliveryRoutes'].includes(row.source.export))
    return 'Custom buffered asset/document/conditional response; selected delivery method owns checks and headers; not a generic API envelope. Express session end still applies.';
  if (row.source.export === 'emailTemplateRoutes' && row.action === 'previewFrame')
    return 'Preview frame sends HTML directly instead of the editor JSON response.';
  if (row.source.export === 'exportJobRoutes' && row.action === 'downloadJob')
    return 'Job download owns stream backpressure, close/error observation and source destruction.';
  if (row.source.export === 'recordGraphqlRoutes')
    return 'GraphQL response headers and authentication failure mapping, including policy failures.';
  if (row.action === 'downloadRecs')
    return 'Awaited pipeline(storage.exportAllPlans(...),res) after format/date checks, using actor/brand/role-filtered export; stream action lifetime and Express session end still apply.';
  if (row.action === 'downloadCSV')
    return 'Buffered CSV attachment response; action lifetime and Express session end still apply.';
  return 'Ordinary retained action and Express response/session completion; custom HTML/JSON/status choices remain in source.';
}

// Extract registration from the real production method, excluding the callbacks
// it passes as collaborators. This is mount precedence, not a request execution
// trace: a prior route/middleware may terminate or fall through.
function productionStages() {
  const file = prefix + 'application/portal/http.ts';
  const ast = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
  const owner = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'PortalHttp');
  const prepare = owner?.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(ast) === 'prepare');
  assert(prepare?.body, 'Missing production PortalHttp.prepare');
  const stages = [];
  const visit = (node, conditions) => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isIfStatement(node)) {
      visit(node.thenStatement, [...conditions, node.expression.getText(ast)]);
      if (node.elseStatement) visit(node.elseStatement, [...conditions, `!(${node.expression.getText(ast)})`]);
      return;
    }
    if (ts.isCallExpression(node)) {
      const target = node.expression.getText(ast);
      if (
        (/^(?:http\.)?mount\w+$/.test(target) || target === 'http.prepareHttpMiddleware') ||
        ['mcp?.mountPublic', 'mcp?.mountBrowser'].includes(target) ||
        ['router.use', 'this.portal.prepareExtensions', 'this.sockets.attach', 'this.companion.initialize'].includes(
          target
        )
      ) {
        stages.push({
          index: stages.length,
          file,
          line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1,
          target,
          arguments: node.arguments.map(argument => {
            if (ts.isCallExpression(argument)) return argument.expression.getText(ast) + '(...)';
            return ts.isObjectLiteralExpression(argument) ? '{...collaborators}' : argument.getText(ast);
          }),
          conditions: target.startsWith('mcp?.') ? [...conditions, 'mcp != null'] : conditions,
        });
        return;
      }
    }
    ts.forEachChild(node, child => visit(child, conditions));
  };
  visit(prepare.body, []);
  const middleware = stages.findIndex(stage => stage.target === 'http.prepareHttpMiddleware');
  assert.equal(stages[0]?.target, 'mcp?.mountPublic');
  assert.deepEqual(stages.slice(1, middleware).map(stage => [stage.target, stage.arguments[0]]), [
    'figshare.visibility', 'http.pageResponseHeaders(...)', 'emailAdminParser(...)', 'exportJobHeaders',
    'savedGridParser', 'reportingParser', 'translationAdminParser', 'explorerParser', 'assistanceParser',
    'generationParser(...)', 'modelParser(...)',
  ].map(name => ['router.use', name]));
  assert.equal(stages[middleware]?.target, 'http.prepareHttpMiddleware');
  assert.equal(stages[middleware + 1]?.target, 'mcp?.mountBrowser');
  assert.equal(stages[middleware + 2]?.target, 'this.portal.prepareExtensions');
  assert.equal(stages.at(-1)?.target, 'router.use');
  assert.equal(stages.at(-1)?.arguments[0], 'http.httpErrorHandler(...)');
  return stages;
}

function collectOrdering() {
  const inventory = collectInventory();
  checkInventory(inventory, path.join(__dirname, 'FM-002.inventory.json'));
  const stages = productionStages();
  const reviewedMounts = new Set([
    ...Object.values(profiles).map(([mount]) => mount),
    'mountCompanionRoutes', 'mountStaticPageArtifacts', 'mountPageNotFound',
  ]);
  for (const stage of stages) {
    const mount = stage.target.replace(/^http\./, '');
    if (mount.startsWith('mount')) assert(reviewedMounts.has(mount), `Unreviewed production mount ${stage.target}`);
  }
  const units = {};
  const unit = (file, symbol) => {
    const key = `${file}#${symbol}`;
    units[key] ??= sourceUnit(file, symbol);
    return key;
  };
  const routes = inventory.routes.map(row => {
    const profile = Object.hasOwn(profiles, row.source.export) && profiles[row.source.export];
    assert(profile, `Unreviewed collection ${row.source.export}`);
    const file = row.implementation.file;
    const schemaRead = file === http + 'recordSchemaReads.ts';
    if (schemaRead) assert.equal(row.source.export, 'recordReadRoutes');
    const symbol = schemaRead ? 'mountRecordSchemaReadRoutes' : profile[0];
    const mounts = stages.filter(stage => stage.target === profile[0] || stage.target === 'http.' + profile[0]);
    assert.equal(mounts.length, 1, `Expected one production mount for ${row.name}: ${profile[0]}`);
    return {
      name: row.name,
      method: row.method,
      path: row.path,
      controller: row.controller,
      action: row.action,
      collection: row.source.export,
      sharedPrefix: 'ordinary-production',
      productionStage: mounts[0].index,
      beforePolicies:
        ({
          dynamicAssetRoutes: 'Fill absent brand/portal from session/default.',
          partyImportRoutes: 'Set private, no-store.',
          relatedRoutes: 'Set private, no-store.',
          recordGraphqlRoutes: 'Install GraphQL policy authentication failure mapping.',
          figshareRecordRoutes: 'After pre-deserialization POST CSRF, verify authenticated user against captured session and path scope.',
          generationLaunchRoutes: row.action === 'getProvenance' ? 'historyOnly' : undefined,
        })[row.source.export] ?? 'None beyond shared prefix and route matching.',
      policies: row.access.effectivePolicies,
      csrf: row.csrf.effective,
      head: row.head,
      actionOrder: schemaRead
        ? 'Zod -> context/actor -> selected schema resolver (create/update authorization or immutable discovery) -> safe problem/conditional response'
        : row.source.export === 'authenticationRoutes'
          ? authenticationOrder(row)
          : Object.hasOwn(actionOrders[row.source.export] ?? {}, row.action)
            ? actionOrders[row.source.export][row.action]
            : profile[1],
      sourceUnit: unit(file, symbol),
      requestSchema: row.original.request ?? null,
      responseBoundary: responseBoundary(row),
      testReferences: row.testReferences,
    };
  });
  for (const [file, symbol] of [
    [http + 'ExpressHost.ts', 'ExpressHost'],
    [prefix + 'application/portal/http.ts', 'PortalHttp'],
    [prefix + 'application/portal/httpPolicies.ts', 'portalHttpPolicies'],
    [prefix + 'application/portal/mcpHttp.ts', 'bindMcpHttp'],
    ['packages/redbox-mcp/src/extension.ts', 'registerRedboxExtension'],
    [http + 'authentication.ts', 'createHttpAuthentication'],
    [http + 'middleware.ts', 'prepareHttpMiddleware'],
    [http + 'middleware.ts', 'httpBodyParser'],
    [http + 'policies.ts', 'bindHttpPolicies'],
    [http + 'figshareRecords.ts', 'createFigshareBoundary'],
    [http + 'figsharePages.ts', 'createFigsharePageAccess'],
    [http + 'exportJobs.ts', 'download'],
    [http + 'generationUpload.ts', 'receiveDocument'],
    [http + 'emailTemplates.ts', 'emailAdminParser'],
    [http + 'emailTemplates.ts', 'emailAdminAccess'],
    [http + 'savedGrids.ts', 'savedGridParser'],
    [http + 'reporting.ts', 'reportingParser'],
    [http + 'translationAdmin.ts', 'translationAdminParser'],
    [http + 'queryExplorer.ts', 'explorerParser'],
    [http + 'queryAssistance.ts', 'assistanceParser'],
    [http + 'generationLaunch.ts', 'generationParser'],
    [http + 'generationModels.ts', 'modelParser'],
    [prefix + 'http/policyConfiguration.ts', 'resolveEffectivePolicies'],
    [prefix + 'http/policyConfiguration.ts', 'pilotPolicyChain'],
    [prefix + 'http/actors.ts', 'userFromActor'],
    [prefix + 'http/apiResponses.ts', 'apiVersion'],
    [prefix + 'http/apiResponses.ts', 'validationApiVersion'],
    [prefix + 'http/apiResponses.ts', 'apiNoCacheHeaders'],
    [prefix + 'http/actions/actionReply.ts', 'actionApiData'],
    [prefix + 'http/actions/actionReply.ts', 'actionApiErrors'],
    [prefix + 'http/actions/progressGrant.ts', 'executeProgressGrant'],
    ...['readRecordMetadata', 'recordMetadataActorPrelude', 'updateRecordMetadata', 'errorResponse', 'invalid',
      'response', 'singleResult'].map(name => [prefix + 'http/actions/recordMetadata.ts', name]),
    ...['datastreamUploadActorPrelude', 'datastreamUploadPreludeContract', 'prepareDatastreamUpload',
      'validateDatastreamUploadBody', 'writeDatastreamUpload', 'respondDatastreamUpload', 'rejectDatastreamUpload',
      'executePreparedDatastreamUpload', 'executeDatastreamUpload'].map(name => [prefix + 'http/actions/datastreamUpload.ts', name]),
    [prefix + 'http/integrations/companion/uploads.ts', 'companionOptions'],
    [prefix + 'http/integrations/companion/actions.ts', 'companionRequestPrelude'],
    [prefix + 'http/integrations/companion/actions.ts', 'companionDispatch'],
    [prefix + 'http/integrations/companion/companionLogging.ts', 'loadCompanionWithSafeLogging'],
    [prefix + 'http/integrations/companion/companionSendToken.ts', 'buildCompanionSendTokenConfig'],
    [prefix + 'http/integrations/companion/companionSendToken.ts', 'buildCompanionSendTokenHtml'],
    [prefix + 'application/portal/httpPlan.ts', 'portalHttpPlan'],
    [prefix + 'application/portal/httpPlan.ts', 'portalHttpSettings'],
    [prefix + 'application/portal/httpPlan.ts', 'portalHostSettings'],
    [prefix + 'authentication/Accounts.ts', 'AuthenticationAccounts'],
    [prefix + 'middleware/requestLifetime.ts', 'beginHttpRequest'],
    [prefix + 'middleware/requestLifetime.ts', 'retainHttpCallback'],
    [prefix + 'middleware/requestLifetime.ts', 'trackHttpRequestWork'],
    [http + 'policies.ts', 'createHttpPolicies'],
    [http + 'csrf.ts', 'createHttpCsrf'],
    [http + 'actors.ts', 'requireAdministrator'],
    [http + 'resumableUploads.ts', 'ResumableUploads'],
    // Express still owns the mounts. The adapter re-exports the shared class.
    [prefix + 'pages/brandingDelivery.ts', 'BrandingDelivery'],
    [http + 'pageAssets.ts', 'sendPageArtifact'],
    [http + 'pageHeaders.ts', 'pageResponseHeaders'],
    [prefix + 'pages/headers.ts', 'applyPageHeaders'],
    [prefix + 'pages/headers.ts', 'isImmutableAssetPath'],
    [prefix + 'pages/dynamicAssets.ts', 'deliverDynamicAsset'],
    [prefix + 'application/portal/pageHttpPlan.ts', 'portalPageRenderingInput'],
    ...['expressPageRequest', 'preparePage', 'sendPageAuthenticationFailure'].map(name => [http + 'pages.ts', name]),
    ...['pageOperation', 'browserPage', 'shellPage', 'editPage', 'dashboardViewPage', 'dashboardPage',
      'appConfigPage', 'reportsPage'].map(name => [prefix + 'pages/browser.ts', name]),
    [prefix + 'pages/rendering.ts', 'preparePageRendering'],
    [prefix + 'pages/rendering.ts', 'renderPageShell'],
    [prefix + 'pages/csp.ts', 'pageCsp'],
    [prefix + 'pages/locals.ts', 'pageLocals'],
    [prefix + 'http/language.ts', 'resolveLanguage'],
    [prefix + 'pages/Artifacts.ts', 'PageArtifacts'],
    [prefix + 'forms/FormDelivery.ts', 'deliverForm'],
  ])
    unit(file, symbol);
  const font = routes.find(row => row.collection === 'fontDeliveryRoute');
  const delivery = units[prefix + 'pages/brandingDelivery.ts#BrandingDelivery'];
  assert.deepEqual(font.head.reference, { file: delivery.file, export: delivery.symbol, line: delivery.line });
  const reviewedStages = integrationStages(inventory, stages);
  for (const route of routes)
    assert(route.productionStage < reviewedStages.get('core-static-artifacts').productionStage,
      'Static delivery must follow owned routes: ' + route.name);
  reviewedStages.set('pdfStatus', pdfStatusBinding(inventory, stages, unit));
  const boundaries = inventory.integrations.map(row => {
    const binding = reviewedStages.get(row.name);
    const order = Object.hasOwn(boundaryOrders, row.name) ? boundaryOrders[row.name]
      : row.kind === 'health' && ['/healthz', '/readyz'].includes(row.path) && row.method === 'get/head'
        ? boundaryOrders.health
        : row.kind === 'static-assets' && row.name === 'core-static-artifacts' ? boundaryOrders['static-assets']
        : row.kind === 'conditional-raw-provider' && /^core-companion-http-[01]$/.test(row.name)
          ? boundaryOrders['conditional-raw-provider']
          : binding?.order;
    assert(order, `Unreviewed integration ${row.name}`);
    return {
      name: row.name,
      kind: row.kind,
      ...binding,
      order,
      source: row.source,
      sourceUnit: unit(row.source.file, row.source.export),
    };
  });
  assert.equal(new Set(boundaries.map(row => row.name)).size, inventory.integrations.length, 'Duplicate integration');
  const inputs = new Set([
    ...Object.keys(inventory.sourceHashes),
    ...Object.values(units).map(value => value.file),
    __filename.slice(root.length + 1),
    'app.express.cjs',
    http + 'hostProbes.ts',
    prefix + 'records/PartyImport.ts',
    prefix + 'application/Application.ts',
    prefix + 'application/portal/application.ts',
    prefix + 'application/portal/host.ts',
    prefix + 'application/portal/data.ts',
    prefix + 'application/portal/providers.ts',
    prefix + 'middleware/requestLifetime.ts',
    prefix + 'persistence/runtime.ts',
    prefix + 'queues/AgendaQueue.ts',
    prefix + 'queues/ScheduledWork.ts',
    prefix + 'pages/Artifacts.ts',
    prefix + 'branding/BrandingLogo.ts',
    prefix + 'extensions/integrationModule.ts',
  ]);
  // Cover implementation dependencies of the additional lifecycle/domain units,
  // including type imports: their concrete operations are part of this audit.
  for (const file of inputs) {
    if (!file.endsWith('.ts')) continue;
    const ast = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
    for (const node of ast.statements) {
      if ((!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) || !node.moduleSpecifier) continue;
      const specifier = node.moduleSpecifier.text;
      if (!specifier.startsWith('.')) continue;
      const dependency = relativeDependency(file, specifier);
      if (dependency) inputs.add(dependency);
    }
  }
  const result = {
    formatVersion: 1,
    generation:
      'node --no-experimental-strip-types support/specs/fastify-migration/evidence/generate-FM-004.cjs [--check]',
    scope:
      'FM-002 identities; default portalHttpPolicies configuration. Static source audit, not full-portal execution or Fastify qualification.',
    operationIndexSemantics:
      'operations tuples are [sourceLine, call-or-throw, expression, scopesIndex], in lexical AST preorder, not runtime/evaluation order. scopes retain branches and function/callback boundaries. Follow the named action branch and helper/domain source; do not execute this data as a pipeline. actionOrder is reviewed explanatory annotation, fingerprinted by --check.',
    sharedPrefixes: {
      'ordinary-production': [
        'ExpressHost exact GET/HEAD health/readiness short-circuit OR ordinary ready admission',
        'beginHttpRequest + runAcceptedPersistenceWork + request AsyncLocalStorage; rootContext router',
        'optional MCP public exact target dispatch before portal middleware; may terminate',
        'Figshare visibility -> pageResponseHeaders -> email admin strict JSON 8388608 bytes unless configured skipPaths -> export job headers',
        'saved grids reject Authorization, require JSON on POST/PUT/DELETE (131072 bytes, no inflation) -> reporting JSON 1mb -> translation JSON 1mb or 5mb import preview/apply, no inflation',
        'explorer (no inflation) then assistance JSON at inputBytes -> generation and model parsers at generation.provider.maxRequestBytes; scoped parsers may terminate',
        'privateRequest skips chronicle AND shared parsers for saved grids, model, generation, email, assistance, explorer, translation, Figshare, reporting and selected GET generation form requests; MCP admin redaction skips chronicle only',
        'otherwise chronicle -> JSON (1mb, except POST party import inspect/preview/apply: 6 * PARTY_CSV_MAX_BYTES + 4096) -> urlencoded extended:true 1mb; Companion prefix excluded, multipart/TUS media not consumed',
        'owned session load -> regenerate authenticated non-v6 session -> Passport initialize -> Figshare scoped session and POST origin/token protect -> Passport deserialize',
        'optional MCP browser setup/status guards before extensions',
        'extension beforeRoutes middleware + explicit extension routes/integrations (may respond)',
        'selected core mount in PortalHttp.prepare order; policies/CSRF/action as recorded on row',
      ],
    },
    counts: {
      routes: routes.length,
      api: inventory.counts.api,
      boundaries: boundaries.length,
      sourceUnits: Object.keys(units).length,
      productionStages: stages.length,
    },
    productionStages: stages,
    sourceHashes: Object.fromEntries([...inputs].sort().map(file => [file, sha256(read(file))])),
    routes,
    boundaries,
    units,
  };
  assert.equal(
    new Set(routes.map(row => row.name)).size,
    inventory.routes.length,
    'Every FM-002 identity must occur once'
  );
  return result;
}

function checkOrdering(value, filename) {
  assert.equal(
    read(path.relative(root, filename)),
    JSON.stringify(value, null, 2) + '\n',
    'FM-004 ordering/source drift: inspect and regenerate deliberately'
  );
}
if (require.main === module) {
  const value = collectOrdering();
  const filename = path.join(__dirname, 'FM-004.ordering.json');
  if (process.argv.includes('--check')) checkOrdering(value, filename);
  else fs.writeFileSync(filename, JSON.stringify(value, null, 2) + '\n');
  console.log(JSON.stringify(value.counts));
  console.log(process.argv.includes('--check') ? 'FM-004 matches source and FM-002 identities.' : 'FM-004 written.');
}
module.exports = { collectOrdering, checkOrdering };
