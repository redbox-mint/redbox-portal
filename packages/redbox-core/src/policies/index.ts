/**
 * Sails Policies
 *
 * This module exports all policies for use in Sails applications.
 * These policies are middleware functions that run before controller actions.
 */

export { emailTemplateAdmin } from './emailTemplateAdmin';
export { figshareAdminSession } from './figshareAdminSession';
export { generationModelAdmin } from './generationModelAdmin';
export { brandingAndPortal } from './brandingAndPortal';
export { checkAuth, checkRecordSchemaAuth } from './checkAuth';
export { checkRecordGraphqlAuth } from './checkRecordGraphqlAuth';
export { checkBrandingValid } from './checkBrandingValid';
export { companionAttachmentUploadAuth } from './companionAttachmentUploadAuth';
export { contentSecurityPolicy } from './contentSecurityPolicy';
export { disallowedHeadRequestHandler } from './disallowedHeadRequestHandler';
export { i18nLanguages } from './i18nLanguages';
export { isAuthenticated } from './isAuthenticated';
export { isWebServiceAuthenticated } from './isWebServiceAuthenticated';
export { menuResolver } from './menuResolver';
export { namedQueryMutationCsrf } from './namedQueryMutationCsrf';
export { noCache } from './noCache';
export { prepWs } from './prepWs';
export { sessionAuth } from './sessionAuth';
export { setLang } from './setLang';
export { validateApiContractRequest } from './validateApiContractRequest';

// Re-export as a namespace for convenient access
import { emailTemplateAdmin } from './emailTemplateAdmin';
import { figshareAdminSession } from './figshareAdminSession';
import { generationModelAdmin } from './generationModelAdmin';
import { brandingAndPortal } from './brandingAndPortal';
import { checkAuth, checkRecordSchemaAuth } from './checkAuth';
import { checkRecordGraphqlAuth } from './checkRecordGraphqlAuth';
import { checkBrandingValid } from './checkBrandingValid';
import { companionAttachmentUploadAuth } from './companionAttachmentUploadAuth';
import { contentSecurityPolicy } from './contentSecurityPolicy';
import { disallowedHeadRequestHandler } from './disallowedHeadRequestHandler';
import { i18nLanguages } from './i18nLanguages';
import { isAuthenticated } from './isAuthenticated';
import { isWebServiceAuthenticated } from './isWebServiceAuthenticated';
import { menuResolver } from './menuResolver';
import { namedQueryMutationCsrf } from './namedQueryMutationCsrf';
import { noCache } from './noCache';
import { prepWs } from './prepWs';
import { sessionAuth } from './sessionAuth';
import { setLang } from './setLang';
import { validateApiContractRequest } from './validateApiContractRequest';

export const Policies = {
  emailTemplateAdmin,
  figshareAdminSession,
  generationModelAdmin,
  brandingAndPortal,
  checkAuth,
  checkRecordSchemaAuth,
  checkRecordGraphqlAuth,
  checkBrandingValid,
  companionAttachmentUploadAuth,
  contentSecurityPolicy,
  disallowedHeadRequestHandler,
  i18nLanguages,
  isAuthenticated,
  isWebServiceAuthenticated,
  menuResolver,
  namedQueryMutationCsrf,
  noCache,
  prepWs,
  sessionAuth,
  setLang,
  validateApiContractRequest,
};

export default Policies;
