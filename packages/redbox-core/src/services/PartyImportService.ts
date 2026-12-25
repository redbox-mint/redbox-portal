import { ownedService } from './ownedService';
import { Services as Domain } from '../records/PartyImport';
export * from '../records/PartyImport';

export namespace Services {
  export class PartyImport extends ownedService(Domain.PartyImport, () => ({
    get records() { return RecordsService; },
    get types() { return RecordTypesService; },
  })) {
    protected override _exportedMethods = ['inspect', 'preview', 'apply'];
  }
}
declare global { const PartyImportService: ReturnType<Services.PartyImport['exports']> & Services.PartyImport; }
