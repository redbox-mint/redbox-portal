import { ownedService } from './ownedService';
import { Services as Domain, type WorkspaceTypesInput } from '../workspaces/WorkspaceTypes';
import { getReferenceRepositories } from '../persistence/runtime';
import type { Observable } from 'rxjs';
const Service = ownedService(Domain.WorkspaceTypes, (): WorkspaceTypesInput => ({
  get log() { return sails.log; },
  get references() { return getReferenceRepositories(); },
  get config() { return sails.config; },
  get bootstrapProviders() {
    const names = sails.config.workspacetype_services;
    return Array.isArray(names) ? names.map(name => () => sails.services[name].bootstrap() as Observable<unknown>) : [];
  },
}));

export namespace Services {
  export class WorkspaceTypes extends Service {
    protected override _exportedMethods: string[] = [
      'bootstrap',
      'create',
      'get',
      'getOne'
    ];
  }
}

declare global {
  let WorkspaceTypesService: Services.WorkspaceTypes;
}
