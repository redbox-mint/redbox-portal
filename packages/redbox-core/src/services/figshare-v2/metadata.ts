import { createFigshareMetadata } from '../../integrations/figshare/metadata';
import { createBindingContext } from './context';
import * as bindings from './bindings';

export const { buildMetadataPayload, syncMetadataPhase } = createFigshareMetadata({
  bindings,
  bindingContext: createBindingContext,
  licenseCache: new Map(),
  get log() { return sails.log; },
});
