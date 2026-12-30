import type { AgendaQueue } from '../../queues/AgendaQueue.js';
import type { FigshareJobData, UserModel } from './types.js';

export async function scheduleFigshareDelivery(
  queue: Pick<AgendaQueue, 'scheduleUnique'>,
  oid: string,
  brandId: string,
  schedule: string | Date = new Date()
): Promise<void> {
  if (!oid || !brandId) throw new Error('Figshare deliveries require both record and brand identifiers.');
  await queue.scheduleUnique('Figshare-SyncRecord', schedule, { oid, brandId }, JSON.stringify([brandId, oid]));
}

export function buildPublishAfterUploadsMessage(
  oid: string,
  articleId: string,
  user: UserModel,
  brandId: string
): FigshareJobData {
  return { oid, articleId, user, brandId };
}

export function buildDeleteFilesMessage(
  oid: string,
  user: UserModel,
  brandId: string,
  articleId: string
): FigshareJobData {
  return { oid, user, brandId, articleId };
}
