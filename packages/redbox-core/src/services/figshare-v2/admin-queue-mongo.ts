import * as domain from './owned-queue-mongo';
export * from './owned-queue-mongo';

const access: domain.QueueAccess = {
  hasViewAccess: (...args) => RecordsService.hasViewAccess(...args),
  hasEditAccess: (...args) => RecordsService.hasEditAccess(...args),
};

export function queueRecordAllowed(request: domain.QueueRead, record: Parameters<typeof domain.queueRecordAllowed>[1]) {
  return domain.queueRecordAllowed(request, record, access);
}

export function mongoQueueRecords(...args: Parameters<typeof domain.mongoQueueRecords>) {
  return domain.mongoQueueRecords(args[0], args[1], args[2], access);
}
