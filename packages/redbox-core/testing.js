'use strict';

// Test-only access to the same module instances used by compiled services.
// Hook tests can stub repository providers without depending on the dist layout.
module.exports = {
  prepareSelectedPersistenceIndexes: require('./dist/persistence/maintenance').prepareSelectedPersistenceIndexes,
  branding: require('./dist/persistence/branding/runtime'),
  rendition: require('./dist/persistence/rendition-job/runtime'),
  renditionJobOperations: require('./dist/persistence/rendition-job/PrismaRenditionJobRepository').renditionJobOperations,
  EmailTemplateAdmin: require('./dist/services/EmailTemplateAdminService').Services.EmailTemplateAdmin,
  Records: require('./dist/services/RecordsService').Services.Records,
  Roles: require('./dist/services/RolesService').Services.Roles,
};
