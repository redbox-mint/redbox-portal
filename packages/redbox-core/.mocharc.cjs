module.exports = {
  extension: ['js'],
  spec: ['dist-test/redbox-core/test/**/*.test.js'],
  // These real-Mongo fixtures use isolated commands with required URLs; see test:*:mongo.
  // Real-service suites require the dedicated commands and disposable database URLs.
  ignore: [
    'dist-test/redbox-core/test/extensions/HookExampleMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/securityMongo.test.js',
    ...(!process.env.HTTP_PILOT_TEST_MONGO_URL || !process.env.HTTP_READ_SOLR_PORT
      ? [
          'dist-test/redbox-core/test/http/fastify/securityInventoryDifferential.test.js',
          'dist-test/redbox-core/test/http/fastify/BrowserSaveWarningsMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/RvaVersionMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/NotificationOptionsMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/RetirementRecordContractsMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/RetirementContextMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/RetirementAuthorizationMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/RetirementDenialsMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/RetirementProgressAuthorizationMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/RetirementActionAuthorizationMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/RetirementBoundaryPolicyMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/RetirementSessionAdmissionMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/RetirementProviderPolicyMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/RetirementRecordBoundaryMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/RetirementTargetIsolationMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/RetirementCredentialsMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/RetirementLatePolicyMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/RetirementRequestPolicyMongo.test.js',
          'dist-test/redbox-core/test/http/fastify/AuthenticationInputsMongo.test.js',
        ]
      : []),
    'dist-test/redbox-core/test/http/fastify/rawSocketMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/companionMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/CompanionRetirementPolicyMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/rawRouteReplacementsMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/PilotMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/G2Mongo.test.js',
    'dist-test/redbox-core/test/http/fastify/G3Mongo.test.js',
    'dist-test/redbox-core/test/http/fastify/GeneratedExtensionMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/BundledHooksMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/PageDifferentialMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/BrowserDifferentialMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/AssetDifferentialMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/BrandingFontDeliveryMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/G3BrunoMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/MetadataDifferentialMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/ReferenceDifferentialMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/ReadDifferentialMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/IdentityAdministrationDifferentialMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/MutationDifferentialMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/AdminDeletedRecordsAjax.test.js',
    'dist-test/redbox-core/test/http/fastify/AdminUsersRolesMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/EmailTemplateAdminMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/FigshareAdminMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/FigshareSourceUpdateMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/FormSaveMetadataMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/NamedQueryEditorMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/PartyImportMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/RelatedRecordsMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/SavedGridMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/IntegrationDifferentialMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/TranslationAdminApi.test.js',
    'dist-test/redbox-core/test/http/fastify/PreparedRequestDifferentialMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/IntegrationBrunoMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/IntegrationLifecycleMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/MutationLifecycleMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/ReadStreamsMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/DatastreamDifferentialMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/UploadDifferentialMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/ProgressDifferentialMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/RawShutdownMongo.test.js',
    'dist-test/redbox-core/test/http/fastify/RawObservationsMongo.test.js',
    'dist-test/redbox-core/test/http/CompanionLifecycleProbe.test.js',
    'dist-test/redbox-core/test/http/RecordCreateAuthorizationMongo.test.js',
    'dist-test/redbox-core/test/http/IdentityMongo.test.js',
    'dist-test/redbox-core/test/queues/QueueMongo.test.js',
    'dist-test/redbox-core/test/application/InitializationMongo.test.js',
    'dist-test/redbox-core/test/application/ApplicationMongo.test.js',
    'dist-test/redbox-core/test/recordTypes/RecordTypesMongo.test.js',
    'dist-test/redbox-core/test/recordTypes/CompiledRecordTypesMongo.test.js',
  ],
  require: ['chai', 'dist-test/redbox-core/test/setup.js'],
  'fail-zero': true,
  'node-option': ['enable-source-maps'],
  timeout: 5000,
};

if (process.env.CI === 'true') {
  console.log('Mocha running in CI.');
  // (For CI) Run mocha and write results to a junit format file:
  module.exports['reporter'] = 'xunit';
  module.exports['reporter-option'] = 'output=support/junit/mocha.xml';
} else {
  console.log('Mocha running in local dev.');
  // (For development) Run mocha and show the results on stdout:
  module.exports['reporter'] = 'spec';
}
