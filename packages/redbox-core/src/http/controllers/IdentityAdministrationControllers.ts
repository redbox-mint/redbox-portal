import { administerUsers, type AdminUserInput } from '../actions/adminUsers';
import { translateAdministration, translationFailure, type TranslationAdminInput } from '../actions/translationAdmin';
import { administerGeneration, modelFailure, type GenerationAdminInput } from '../actions/generationModels';
import { jsonResult, referenceErrors, type ReferenceRequest } from '../actions/reference';
import { requestPathname } from '../fastify/router';
import * as mutations from './MutationControllers';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { defineController } from '../controllers';
import { readAction } from '../fastify/readActions';
import { resolvedRequestContract } from '../fastify/validation';
import * as users from '../actions/identityAdministration';
import * as links from '../actions/identityLinks';
import * as admin from '../actions/administration';
import { ApiSiemReadController, apiSiemReadController, type ApiSiemReadControllerInput } from './ReadControllers';

export type ApiUserManagementControllerInput = users.IdentityAdministrationInput & links.IdentityLinksInput;
export class ApiUserManagementController {
  constructor(protected readonly input: ApiUserManagementControllerInput) {}
  createUser(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.createUser(this.input, facts, contract),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error),
      true
    );
  }
  updateUser(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.updateUser(this.input, facts, contract),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error),
      true
    );
  }
  disableUser(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.disableUser(this.input, facts, contract),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error),
      true
    );
  }
  enableUser(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.enableUser(this.input, facts, contract),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error),
      true
    );
  }
  generateAPIToken(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.generateAPIToken(this.input, facts, contract),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error),
      true
    );
  }
  revokeAPIToken(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.revokeAPIToken(this.input, facts, contract),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error),
      true
    );
  }
  listSystemRoles(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.listSystemRoles(this.input, facts, contract),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error),
      true
    );
  }
  createSystemRole(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.createSystemRole(this.input, facts, contract),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error),
      true
    );
  }
  listUsers(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => links.listUsers(this.input, facts, contract),
      (facts, error) => links.identityLinkFailure(this.input, facts, error),
      true
    );
  }
  getUser(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => links.getUser(this.input, facts, contract),
      (facts, error) => links.identityLinkFailure(this.input, facts, error),
      true
    );
  }
  searchLinkCandidates(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => links.searchLinkCandidates(this.input, facts, contract),
      (facts, error) => links.identityLinkFailure(this.input, facts, error),
      true
    );
  }
  getUserLinks(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => links.getUserLinks(this.input, facts, contract),
      (facts, error) => links.identityLinkFailure(this.input, facts, error),
      true
    );
  }
  getUserAudit(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => links.getUserAudit(this.input, facts, contract),
      (facts, error) => links.identityLinkFailure(this.input, facts, error),
      true
    );
  }
  linkAccounts(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => links.linkAccounts(this.input, facts, contract),
      (facts, error) => links.identityLinkFailure(this.input, facts, error),
      true
    );
  }
}
export const apiUserManagementController = defineController({
  name: 'webservice/UserManagementController',
  actions: [
    'createUser',
    'updateUser',
    'disableUser',
    'enableUser',
    'generateAPIToken',
    'revokeAPIToken',
    'listSystemRoles',
    'createSystemRole',
    'listUsers',
    'getUser',
    'searchLinkCandidates',
    'getUserLinks',
    'getUserAudit',
    'linkAccounts',
  ],
  create: (input: ApiUserManagementControllerInput) => new ApiUserManagementController(input),
});

export type AdminIdentityControllerInput = users.IdentityAdministrationInput & links.IdentityLinksInput &
  AdminUserInput & {
    readonly rootContext: string;
    sessionActor: import('../fastify/adminPolicies').NativeAdminInput['sessionActor'];
  };
export class AdminIdentityController {
  constructor(protected readonly input: AdminIdentityControllerInput) {}
  disableUser(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.disableUser(this.input, facts, contract, true),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error),
      true
    );
  }
  enableUser(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.enableUser(this.input, facts, contract, true),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error),
      true
    );
  }
  generateUserKey(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.generateAPIToken(this.input, facts, contract, true),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error),
      true
    );
  }
  revokeUserKey(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.revokeAPIToken(this.input, facts, contract, true),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error),
      true
    );
  }
  addLocalUser(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.createUser(this.input, facts, contract, true),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error),
      true
    );
  }
  updateUserDetails(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.updateUser(this.input, facts, contract, true),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error),
      true
    );
  }
  private administer(request: FastifyRequest, reply: FastifyReply, action: string, method: 'get' | 'post') {
    const contract = resolvedRequestContract(request);
    return readAction(request, reply, facts => {
      const actor = facts.context.actor;
      // adminusersession requires a hydrated session and rejects Authorization.
      // iswebserviceauthenticated selects that same principal, then brandactor scopes its roles.
      const session = this.input.sessionActor(request);
      const browser = !!actor && session?.id === actor.id && session.username === actor.username &&
        request.headers.authorization === undefined &&
        request.session?.get('passport')?.user === actor.id && request.session.get('authenticationVersion') === 6;
      return administerUsers(this.input, facts, {
        browser, roles: session?.roles,
        branding: request.session?.get('branding'), portal: request.session?.get('portal'),
        path: (requestPathname(request.raw.url ?? '/') ?? '/').slice(this.input.rootContext.length) || '/',
        json: request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() === 'application/json',
      }, contract, action, method);
    }, facts => referenceErrors(facts, 500, [{ detail: 'Administration request failed' }]), true);
  }
  getUsers(request: FastifyRequest, reply: FastifyReply) {
    return this.administer(request, reply, 'getUsers', 'get');
  }
  getUserOptions(request: FastifyRequest, reply: FastifyReply) {
    return this.administer(request, reply, 'getUserOptions', 'get');
  }
  getBrandRoles(request: FastifyRequest, reply: FastifyReply) {
    return this.administer(request, reply, 'getBrandRoles', 'get');
  }
  updateRoleDescription(request: FastifyRequest, reply: FastifyReply) {
    return this.administer(request, reply, 'updateRoleDescription', 'post');
  }
  removeRoleMember(request: FastifyRequest, reply: FastifyReply) {
    return this.administer(request, reply, 'removeRoleMember', 'post');
  }
  updateUserRoles(request: FastifyRequest, reply: FastifyReply) {
    return this.administer(request, reply, 'updateUserRoles', 'post');
  }
  searchLinkCandidates(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => links.searchLinkCandidates(this.input, facts, contract),
      (facts, error) => links.identityLinkFailure(this.input, facts, error),
      true
    );
  }
  getUserLinks(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => links.getUserLinks(this.input, facts, contract),
      (facts, error) => links.identityLinkFailure(this.input, facts, error),
      true
    );
  }
  getUserAudit(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => links.getUserAudit(this.input, facts, contract),
      (facts, error) => links.identityLinkFailure(this.input, facts, error),
      true
    );
  }
  linkAccounts(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => links.linkAccounts(this.input, facts, contract),
      (facts, error) => links.identityLinkFailure(this.input, facts, error),
      true
    );
  }
}
export const adminIdentityController = defineController({
  name: 'AdminController',
  actions: [
    'disableUser',
    'enableUser',
    'generateUserKey',
    'revokeUserKey',
    'addLocalUser',
    'updateUserDetails',
    'getUsers',
    'getUserOptions',
    'getBrandRoles',
    'updateRoleDescription',
    'removeRoleMember',
    'updateUserRoles',
    'searchLinkCandidates',
    'getUserLinks',
    'getUserAudit',
    'linkAccounts',
  ],
  create: (input: AdminIdentityControllerInput) => new AdminIdentityController(input),
});

export type UserIdentityControllerInput = users.IdentityAdministrationInput;
export class UserIdentityController {
  constructor(protected readonly input: UserIdentityControllerInput) {}
  generateUserKey(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.generateAPIToken(this.input, facts, contract, true, true),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error),
      true
    );
  }
  revokeUserKey(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.revokeAPIToken(this.input, facts, contract, true, true),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error),
      true
    );
  }
  update(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => users.updateUser(this.input, facts, contract, true, true),
      (facts, error) => users.identityAdministrationFailure(this.input, facts, error, true),
      true
    );
  }
}
export const userIdentityController = defineController({
  name: 'UserController',
  actions: ['generateUserKey', 'revokeUserKey', 'update'],
  create: (input: UserIdentityControllerInput) => new UserIdentityController(input),
});

export type ApiAdminOperationsControllerInput = admin.AdminOperationsInput;
export class ApiAdminOperationsController {
  constructor(protected readonly input: ApiAdminOperationsControllerInput) {}
  getAppConfig(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => admin.getAppConfig(this.input, facts, contract),
      (facts, error) => admin.adminOperationFailure(this.input, facts, error),
      true
    );
  }
  refreshCachedResources(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => admin.refreshCachedResources(this.input, facts, contract),
      (facts, error) => admin.adminOperationFailure(this.input, facts, error),
      true
    );
  }
  setAppConfig(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => admin.setAppConfig(this.input, facts, contract),
      (facts, error) => admin.adminOperationFailure(this.input, facts, error),
      true
    );
  }
}
export const apiAdminOperationsController = defineController({
  name: 'webservice/AdminController',
  actions: ['getAppConfig', 'refreshCachedResources', 'setAppConfig'],
  create: (input: ApiAdminOperationsControllerInput) => new ApiAdminOperationsController(input),
});

export type ApiSiemAdministrationControllerInput = admin.SiemWritesInput & ApiSiemReadControllerInput;
export class ApiSiemAdministrationController extends ApiSiemReadController {
  constructor(protected readonly input: ApiSiemAdministrationControllerInput) {
    super(input);
  }
  saveConfig(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => admin.saveConfig(this.input, facts, contract),
      (facts, error) => admin.siemWriteFailure(this.input, facts, error),
      true
    );
  }
  testDestination(request: FastifyRequest, reply: FastifyReply) {
    const contract = resolvedRequestContract(request);
    return readAction(
      request,
      reply,
      facts => admin.testDestination(this.input, facts, contract),
      (facts, error) => admin.siemWriteFailure(this.input, facts, error, true),
      true
    );
  }
}
export const apiSiemAdministrationController = defineController({
  name: 'webservice/SiemController',
  actions: [...apiSiemReadController.actions, 'saveConfig', 'testDestination'],
  create: (input: ApiSiemAdministrationControllerInput) => new ApiSiemAdministrationController(input),
});

type SettingsInput = mutations.AppConfigMutationControllerInput & admin.BrowserSettingsInput;
export class BrowserSettingsController extends mutations.AppConfigMutationController {
  constructor(protected readonly input: SettingsInput) { super(input); }
  private settings(request: FastifyRequest, reply: FastifyReply, action: string) {
    const contract = resolvedRequestContract(request);
    return readAction(request, reply, facts => admin.browserSettings(this.input, facts, contract, action),
      () => jsonResult({ message: 'Settings operation failed' }, 500, { 'Cache-Control': 'no-store' }), true);
  }
  testAuthorizedEmail(request: FastifyRequest, reply: FastifyReply) {
    return this.settings(request, reply, 'testAuthorizedEmail');
  }
  resetAppConfig(request: FastifyRequest, reply: FastifyReply) {
    return this.settings(request, reply, 'resetAppConfig');
  }
  testConnection(request: FastifyRequest, reply: FastifyReply) {
    return this.settings(request, reply, 'testConnection');
  }
}
export const browserSettingsController = defineController({
  name: 'AppConfigController',
  actions: [...mutations.appConfigMutationController.actions, 'testAuthorizedEmail', 'resetAppConfig', 'testConnection'],
  create: (input: SettingsInput) => new BrowserSettingsController(input),
});

type BrowserAdmin = Pick<import('../fastify/adminPolicies').NativeAdminInput,
  'sessionActor' | 'adminId' | 'rootContext' | 'pathRules'>;
function browserAdmin(input: BrowserAdmin, request: FastifyRequest, facts: ReferenceRequest, translation: boolean) {
  const { actor, brand, portal } = facts.context;
  const session = input.sessionActor(request);
  if (!actor || !session || !brand.name || request.headers.authorization !== undefined ||
      actor.id !== session.id || actor.username !== session.username ||
      request.session?.get('passport')?.user !== actor.id || request.session.get('authenticationVersion') !== 6 ||
      brand.name !== facts.params.branding || portal !== facts.params.portal) return false;
  const id = input.adminId(brand.id, brand.name);
  if (!id || !actor.roles.some(role => role.id === id && role.brandId === brand.id)) return false;
  if (!translation) return true;
  if (request.session.get('branding') !== brand.name || request.session.get('portal') !== portal) return false;
  const path = (requestPathname(request.raw.url ?? '/') ?? '/').slice(input.rootContext.length) || '/';
  const rules = input.pathRules.getRulesFromPath(path, brand);
  return !!rules?.length && (request.method === 'POST'
    ? input.pathRules.canWrite(rules, actor.roles, brand.name)
    : input.pathRules.canRead(rules, actor.roles, brand.name));
}
type TranslationInput = mutations.TranslationMutationControllerInput & TranslationAdminInput & BrowserAdmin;
export class TranslationAdminController extends mutations.TranslationMutationController {
  constructor(protected readonly input: TranslationInput) { super(input); }
  private translate(request: FastifyRequest, reply: FastifyReply, action: string) {
    return readAction(request, reply, async facts =>
      browserAdmin(this.input, request, facts, true)
        ? translateAdministration(this.input, action, facts)
        : translationFailure(403),
      () => translationFailure(500), true);
  }
  updateDisplayName(request: FastifyRequest, reply: FastifyReply) {
    return this.translate(request, reply, 'updateDisplayName');
  }
  languageSummaries(request: FastifyRequest, reply: FastifyReply) {
    return this.translate(request, reply, 'languageSummaries');
  }
  editorEntries(request: FastifyRequest, reply: FastifyReply) {
    return this.translate(request, reply, 'editorEntries');
  }
  revertEntry(request: FastifyRequest, reply: FastifyReply) {
    return this.translate(request, reply, 'revertEntry');
  }
  previewImport(request: FastifyRequest, reply: FastifyReply) {
    return this.translate(request, reply, 'previewImport');
  }
  applyImport(request: FastifyRequest, reply: FastifyReply) {
    return this.translate(request, reply, 'applyImport');
  }
  exportBundle(request: FastifyRequest, reply: FastifyReply) {
    return this.translate(request, reply, 'exportBundle');
  }
}
export const translationAdminController = defineController({
  name: 'TranslationController',
  actions: [...mutations.translationMutationController.actions, 'updateDisplayName', 'languageSummaries', 'editorEntries', 'revertEntry', 'previewImport', 'applyImport', 'exportBundle'],
  create: (input: TranslationInput) => new TranslationAdminController(input),
});

type GenerationInput = GenerationAdminInput & BrowserAdmin;
class GenerationAdministration {
  constructor(private readonly services: GenerationInput, private readonly controller: string) {}
  protected async run(request: FastifyRequest, reply: FastifyReply, action: string) {
    if (request.raw.aborted || reply.raw.destroyed || reply.raw.writableEnded) return;
    const lifetime = new AbortController();
    const abort = () => lifetime.abort();
    // The owned transport disallows raw listeners. Fastify's reply thenable
    // observes both completion and disconnect, as in nativeGeneration.
    void Promise.resolve(reply).then(abort, abort);
    return await readAction(request, reply, async facts => {
      const { actor, brand } = facts.context;
      if (!actor || !browserAdmin(this.services, request, facts, false)) {
        const prefix = this.controller === 'GenerationProfileAdminController' ? 'ai-profiles-error-' : 'ai-models-provider-error-';
        return jsonResult({ error: { code: 'GENERATION_SOURCE_FORBIDDEN', retryable: false,
          messageKey: prefix + 'generation-source-forbidden' } }, 403, { 'Cache-Control': 'private, no-store' });
      }
      const result = await administerGeneration(this.services, this.controller, action, facts,
        brand.id, actor.id, lifetime.signal, request);
      return jsonResult(result, 200, { 'Cache-Control': 'private, no-store', Pragma: 'no-cache', Expires: '0' });
    }, (_facts, error) => {
      const failure = modelFailure(error, this.controller === 'GenerationProfileAdminController');
      return jsonResult(failure.body, failure.status, { 'Cache-Control': 'private, no-store' });
    }, true);
  }
}
export class GenerationModelAdminController extends GenerationAdministration {
  constructor(input: GenerationInput) { super(input, 'GenerationModelAdminController'); }
  deleteConnection(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'deleteConnection');
  }
  deleteModel(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'deleteModel');
  }
  discardDraft(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'discardDraft');
  }
  overview(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'overview');
  }
  createConnection(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'createConnection');
  }
  updateConnection(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'updateConnection');
  }
  testConnection(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'testConnection');
  }
  createModel(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'createModel');
  }
  newVersion(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'newVersion');
  }
  updateDraft(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'updateDraft');
  }
  publish(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'publish');
  }
  retire(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'retire');
  }
  tryPrompt(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'tryPrompt');
  }
}
export const generationModelAdminController = defineController({
  name: 'GenerationModelAdminController',
  actions: ['deleteConnection', 'deleteModel', 'discardDraft', 'overview', 'createConnection', 'updateConnection', 'testConnection', 'createModel', 'newVersion', 'updateDraft', 'publish', 'retire', 'tryPrompt'],
  create: (input: GenerationInput) => new GenerationModelAdminController(input),
});
export class GenerationProfileAdminController extends GenerationAdministration {
  constructor(input: GenerationInput) { super(input, 'GenerationProfileAdminController'); }
  overview(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'overview');
  }
  create(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'create');
  }
  duplicate(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'duplicate');
  }
  remove(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'remove');
  }
  save(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'save');
  }
  publish(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'publish');
  }
  newVersion(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'newVersion');
  }
  retire(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'retire');
  }
  discard(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'discard');
  }
  runTests(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, 'runTests');
  }
}
export const generationProfileAdminController = defineController({
  name: 'GenerationProfileAdminController',
  actions: ['overview', 'create', 'duplicate', 'remove', 'save', 'publish', 'newVersion', 'retire', 'discard', 'runTests'],
  create: (input: GenerationInput) => new GenerationProfileAdminController(input),
});
