import { ownedService } from './ownedService';
import { Services as Domain, type SolrInput } from '../queries/Solr';
import type { QueueService } from '../QueueService';
import { retainHttpRequestFollowup } from '../middleware/requestLifetime';
const Service = ownedService(Domain.SolrSearchService, (): SolrInput => ({
  get log() { return sails.log; },
  get config() { return sails.config.solr; },
  hasEditAccess: (...args) => RecordsService.hasEditAccess(...args),
  retainFollowup: work => retainHttpRequestFollowup(sails, work.then(() => undefined)),
}));

export namespace Services {
  export class SolrSearchService extends Service {
    protected override _exportedMethods: string[] = [
      'index',
      'remove',
      'searchFuzzy',
      'searchReportingText',
      'solrAddOrUpdate',
      'solrDelete',
      'searchAdvanced',
      'preIndex',
      'init'
    ]
    public override async init() {
      // preLiftSetup awaits init; bootstrap record saves run before Sails ready.
      const configuredSearch = sails.config.search?.serviceName?.toLowerCase();
      if (!configuredSearch || configuredSearch === 'solrsearchservice') {
        await this.initialize();
      }
      this.registerSailsHook('on', 'ready', () => {
        this.queueService = sails.services[sails.config.queue.serviceName] as unknown as QueueService;
      });
    }

  }
}

declare global {
  let SolrSearchService: Services.SolrSearchService;
}
