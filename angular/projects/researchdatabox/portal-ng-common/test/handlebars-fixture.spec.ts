import type { handlebarsPrecompile } from '@researchdatabox/sails-ng-common';

/** Reproduce how the build loads a precompiled Handlebars spec for the runtime. */
export function loadHandlebarsFixture(
  source: ReturnType<typeof handlebarsPrecompile>
): ReturnType<typeof handlebarsPrecompile> {
  if (typeof source !== 'string') throw new Error('Expected precompiled Handlebars source');
  // Only evaluate compiler output from the fixed templates in these browser tests.
  // oxlint-disable-next-line typescript/no-implied-eval
  return new Function(`return (${source})`)();
}
