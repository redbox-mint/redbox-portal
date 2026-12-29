import assert from 'node:assert/strict';
import * as adminUsers from '../../../src/http/express/adminUsers';
import * as generationModels from '../../../src/http/express/generationModels';
import * as translationAdmin from '../../../src/http/express/translationAdmin';
import { retainedModules } from './fixtures/retained-f3.cjs';
import { retainedMounts } from './retainedMounts';
import * as identityAdministration from '../../../src/http/express/identityAdministration';
import * as identityLinks from '../../../src/http/express/identityLinks';
import * as adminOperations from '../../../src/http/express/adminOperations';
import * as siemWrites from '../../../src/http/express/siemWrites';

export async function retainedIdentityExpress() {
  const reference = retainedModules();
  return {
    hashes: reference.hashes,
    close: reference.close,
    install: () => retainedMounts(sandbox => {
      const models = reference.owner('generationModels');
      const translations = reference.owner('translationAdmin');
      sandbox.replace(generationModels, 'modelErrors', models.modelErrors);
      sandbox.replace(translationAdmin, 'translationAdminParser', translations.translationAdminParser);
      sandbox.replace(translationAdmin, 'translationAdminErrors', translations.translationAdminErrors);
      return [
        sandbox.stub(adminUsers, 'mountAdminUsers').callsFake(reference.owner('adminUsers').mountAdminUsers),
        sandbox.stub(generationModels, 'modelParser').callsFake(models.modelParser),
        sandbox.stub(generationModels, 'mountGenerationModels').callsFake((router, input) => {
          assert(input.profiles, 'Combined generation routes require the profile owner');
          models.mountGenerationModels(router, input);
        }),
        sandbox.stub(translationAdmin, 'mountTranslationAdmin').callsFake(translations.mountTranslationAdmin),
        sandbox
          .stub(siemWrites, 'mountSiemWriteRoutes')
          .callsFake(reference.mount('siemWrites', 'mountSiemWriteRoutes')),
        sandbox
          .stub(identityAdministration, 'mountIdentityAdministrationRoutes')
          .callsFake((router, input) => {
            assert('composedAdminUsers' in input && input.composedAdminUsers === true, 'Admin role routes require the composed selector');
            reference.owner('identityAdministration').mountIdentityAdministrationRoutes(router, input);
          }),
        sandbox
          .stub(identityLinks, 'mountIdentityLinkRoutes')
          .callsFake((router, input) => {
            assert('composedAdminUsers' in input && input.composedAdminUsers === true, 'Admin user lookup requires the composed selector');
            reference.owner('identityLinks').mountIdentityLinkRoutes(router, input);
          }),
        sandbox
          .stub(adminOperations, 'mountAdminOperationRoutes')
          .callsFake(reference.mount('adminOperations', 'mountAdminOperationRoutes')),
      ];
    }),
  };
}
