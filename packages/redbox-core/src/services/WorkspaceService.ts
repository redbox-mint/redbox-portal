import { ownedService } from './ownedService';
import { Services as Domain, type WorkspaceInput } from '../workspaces/Workspaces';
import { getIdentityRepositories } from '../persistence/runtime';
const Service = ownedService(Domain.WorkspaceService, (): WorkspaceInput => ({
  get log() { return sails.log; },
  get identities() { return getIdentityRepositories(); },
  get records() { return RecordsService; },
}));

export namespace Services {
  export class WorkspaceService extends Service {
    protected override _exportedMethods: string[] = [
      'createWorkspaceRecord',
      'getRecordMeta',
      'updateRecordMeta',
      'userInfo',
      'provisionerUser',
      'infoFormUserId',
      'createWorkspaceInfo',
      'updateWorkspaceInfo',
      'workspaceAppFromUserId',
      'removeAppFromUserId',
      'mapToRecord',
      'addWorkspaceToRecord',
      'removeWorkspaceFromRecord',
      'getWorkspaces'
    ];
  }
}

declare global {
  let WorkspaceService: Services.WorkspaceService;
}
