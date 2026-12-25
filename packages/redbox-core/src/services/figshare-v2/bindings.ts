import { createFigshareBindings, type CrosswalkResolver } from '../../integrations/figshare/bindings';

export type { CrosswalkBindingResult } from '../../integrations/figshare/bindings';
export const { validateHandlebarsTemplate, resolveCrosswalkBinding, evaluateBinding } = createFigshareBindings({
  get crosswalk(): CrosswalkResolver {
    return typeof FigshareVocabularyService === 'undefined' ? {} : FigshareVocabularyService;
  },
  get log() { return sails.log; },
});
