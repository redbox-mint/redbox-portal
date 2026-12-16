import { inject, Injectable } from '@angular/core';
import { map, of } from 'rxjs';
import { FigshareAdminApiService } from './figshare-admin-api.service';
import { FigshareCorrection } from '@researchdatabox/portal-ng-common';

export interface PendingCorrection {
  actor: string;
  action: FigshareCorrection;
  previewId: string;
}

// Survive panel teardown, never a page reload. The server still authorises every outcome lookup.
@Injectable({ providedIn: 'root' })
export class FigshareAdminPendingService {
  private readonly api = inject(FigshareAdminApiService);
  private readonly records = new Map<string, Map<string, PendingCorrection>>();

  remember(portal: string, oid: string, pending: PendingCorrection) {
    const key = JSON.stringify([portal, oid]);
    const actors = this.records.get(key) ?? new Map<string, PendingCorrection>();
    actors.set(pending.actor, pending);
    this.records.set(key, actors);
  }

  lookup(portal: string, oid: string) {
    const actors = this.records.get(JSON.stringify([portal, oid]));
    // The review actor is the server's username. Re-establish it only on returning
    // to a record with a pending write, before disclosing or sending a reference.
    return actors ? this.api.currentUsername().pipe(map(actor => actors.get(actor))) : of(undefined);
  }

  finish(portal: string, oid: string, pending: PendingCorrection) {
    const key = JSON.stringify([portal, oid]);
    const actors = this.records.get(key);
    if (actors?.get(pending.actor) !== pending) return;
    actors.delete(pending.actor);
    if (!actors.size) this.records.delete(key);
  }
}
