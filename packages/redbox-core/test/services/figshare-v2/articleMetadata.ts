import { createFigshareMetadata } from '../../../src/integrations/figshare/metadata';
import { createFigshareBindings, type CrosswalkResolver } from '../../../src/integrations/figshare/bindings';
import { createFigshareContext } from '../../../src/integrations/figshare/context';

export function articleMetadata(crosswalk: CrosswalkResolver) {
  const context = createFigshareContext({
    brandName: () => 'default',
    branding: { getBrand: () => undefined, getBrandById: () => undefined },
  });
  return createFigshareMetadata({
    bindings: createFigshareBindings({ crosswalk, log: console }),
    bindingContext: context.createBindingContext,
    licenseCache: new Map(),
    log: console,
  });
}
