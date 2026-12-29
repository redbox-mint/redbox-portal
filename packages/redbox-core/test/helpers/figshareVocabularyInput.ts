import { getVocabularyRepositories } from '../../src/persistence/vocabulary/runtime';
import type { Services } from '../../src/vocabulary/FigshareVocabulary';

type Input = ConstructorParameters<typeof Services.FigshareVocabularyService>[0];

export function figshareVocabularyInput(environment: {
  log: Input['log'];
  config: { bootstrap?: { bootstrapDataPath?: string }; vocab?: { bootstrapFigshareImports?: boolean } };
  configuration?: Input['configuration'];
  collaborators: {
    brandingservice?: { getDefault(): { id: string } };
    appconfigservice?: { getAppConfigurationForBrand: Input['appConfiguration'] };
  };
}): Input {
  const owner = { config: environment.config, log: { warn: (message: string) => environment.log.warn(message) } };
  return {
    get repository() { return getVocabularyRepositories(owner); },
    get log() { return environment.log; },
    claims: {
      async create() { throw new Error('Unexpected source claim'); },
      async releaseSourceClaim() { throw new Error('Unexpected claim release'); },
    },
    brandName: id => id,
    defaultBrandId: () => environment.collaborators.brandingservice?.getDefault().id ?? '',
    configuration: name => environment.configuration?.(name) ?? null,
    appConfiguration: name => environment.collaborators.appconfigservice?.getAppConfigurationForBrand(name),
    get bootstrapDataPath() { return environment.config.bootstrap?.bootstrapDataPath; },
    get bootstrapFigshareImports() { return environment.config.vocab?.bootstrapFigshareImports; },
  };
}
