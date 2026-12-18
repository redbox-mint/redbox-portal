import { ownedService } from './ownedService';
import { Services as Domain, type WorkspaceAsyncInput } from '../workspaces/WorkspaceAsync';
import { getProgressRepositories } from '../persistence/runtime';
import type { Observable } from 'rxjs';
const Service = ownedService(Domain.WorkspaceAsyncService, (): WorkspaceAsyncInput => ({
  get log() { return sails.log; },
  get repository() { return getProgressRepositories().workspaces; },
  resolveOperation(name) {
    const [service, method] = name.split('.');
    return args => sails.services[service][method](args) as Observable<unknown>;
  },
  runWork: work => work(),
}));

export namespace Services {
  export class WorkspaceAsyncService extends Service {
    protected override _exportedMethods: string[] = ['start', 'update', 'pending', 'loop', 'status', 'drain', 'init'];
    private shutdownRegistered = false;

    public override async init(): Promise<void> {
      if (this.shutdownRegistered) return;
      this.shutdownRegistered = true;
      const previous = sails.config.beforeShutdown;
      sails.config.beforeShutdown = callback => {
        void this.drain().then(() => {
          try {
            if (previous) previous(callback);
            else callback();
          } catch (error) {
            callback(error);
          }
        }, callback);
      };
    }

  }
}

declare global {
  let WorkspaceAsyncService: Services.WorkspaceAsyncService;
}
