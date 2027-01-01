import type { RedboxExtensionV2 } from '@researchdatabox/redbox-core/extensions';
import { Services } from './api/services/PDF.js';
import { PDFGEN_CONFIG_MODEL } from './api/configmodels/PDFGenConfig.js';
import { agendaQueue } from './config/agendaQueue.js';
import { pdfgen } from './config/pdfgen.js';
import type { PDFDependencies } from './dependencies.js';
export type { PDFDependencies } from './dependencies.js';
export function registerRedboxExtension(): RedboxExtensionV2 {
  return {
    apiVersion: 2,
    config: { pdfgen },
    configModels: [{ name: 'pdfgen', definition: PDFGEN_CONFIG_MODEL }],
    modules: [{ name: 'pdf', requires: ['storage'], create: (input: PDFDependencies) => new Services.PDF(input) }],
    jobs: agendaQueue.jobs,
  };
}
export { Services } from './api/services/PDF.js';
