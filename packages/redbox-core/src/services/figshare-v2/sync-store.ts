import type { FigshareSyncModel, FigshareIntentKind } from '../../model/storage/FigshareSyncModel';
import { FigshareRepairRequired } from './execution';
export type { FigshareSyncRepository as FigshareSyncStore } from '../../persistence/figshare/FigshareSyncRepository';
export class FigshareLeaseLost extends Error {
  constructor() {
    super('Figshare worker lease was lost');
    this.name = 'FigshareLeaseLost';
  }
}
export class FigshareBindingConflict extends FigshareRepairRequired {
  constructor() {
    super('Figshare duplicate key for the API and article. Reconcile the conflicting bindings.');
  }
}

const kinds: FigshareIntentKind[] = ['sync', 'cleanup', 'observe'];
export function nextAction(work: FigshareSyncModel['work']): number | null {
  const times = kinds.map(k => work[k].dueAt).filter((t): t is number => t != null);
  return times.length ? Math.min(...times) : null;
}
