import assert from 'node:assert/strict';
import { createFigshareConfiguration, type FigshareConfigurationInput } from '../../src/integrations/figshare/config';

export function publishingFor(config: {
  figshareDev: FigshareConfigurationInput['development'];
  brandingConfigurationDefaults: unknown;
}, environment = 'production') {
  return createFigshareConfiguration({
    environment, development: config.figshareDev,
    configuration(name) {
      assert.equal(name, 'default');
      return config.brandingConfigurationDefaults;
    },
    brandById: () => undefined,
    brandByName: () => undefined,
    log: { warn: () => {} },
  });
}
