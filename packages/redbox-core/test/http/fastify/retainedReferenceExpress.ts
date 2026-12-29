import * as recordMutations from '../../../src/http/express/recordMutations';
import { retainedModules } from './fixtures/retained-f3.cjs';
import { retainedMounts } from './retainedMounts';
import * as recordTypes from '../../../src/http/express/recordTypes';
import * as metadata from '../../../src/http/express/metadata';
import * as configuration from '../../../src/http/express/configuration';
import * as formDelivery from '../../../src/http/express/formDelivery';

export async function retainedReferenceExpress() {
  const reference = retainedModules();
  return {
    hashes: reference.hashes,
    close: reference.close,
    install: () => retainedMounts(sandbox => [
      sandbox.stub(recordMutations, 'mountRecordMutationRoutes')
        .callsFake(reference.mount('recordMutations', 'mountRecordMutationRoutes')),
      sandbox
        .stub(recordTypes, 'mountRecordTypeRoutes')
        .callsFake(reference.mount('recordTypes', 'mountRecordTypeRoutes')),
      sandbox
        .stub(metadata, 'mountMetadataReadRoutes')
        .callsFake(reference.mount('metadata', 'mountMetadataReadRoutes')),
      sandbox
        .stub(configuration, 'mountConfigurationReadRoutes')
        .callsFake(reference.mount('configuration', 'mountConfigurationReadRoutes')),
      sandbox
        .stub(formDelivery, 'mountFormDeliveryRoutes')
        .callsFake(reference.mount('formDelivery', 'mountFormDeliveryRoutes')),
    ]),
  };
}
