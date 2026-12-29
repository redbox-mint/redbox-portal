import { firstValueFrom } from 'rxjs';
import type { PortalConfiguration } from '../../configuration/portal';
import { BackgroundExports, type ExportAgendaJob } from '../../exports/BackgroundExports';
import type { UserModel } from '../../model/storage/UserModel';
import { getExportJobRepository } from '../../persistence/export-job/runtime';
import type { PersistenceOwner } from '../../persistence/owner';
import { runAcceptedPersistenceWork } from '../../persistence/runtime';
import type { AgendaJobHandler } from '../../queues/AgendaQueue';
import type { portalDataPlan } from './data';

type Data = ReturnType<typeof portalDataPlan>;

export function portalExports(owner: PersistenceOwner, config: Pick<PortalConfiguration, 'record'>,
  data: Pick<Data, 'users' | 'reference' | 'records' | 'queue' | 'disks'>) {
  const accepted = <T>(operation: () => Promise<T>) => runAcceptedPersistenceWork(owner, operation);
  const service = new BackgroundExports({
    accepted,
    repository: () => getExportJobRepository(owner),
    settings: () => config.record.export.background,
    disks: () => data.disks.get(),
    brand: id => data.reference.branding.get().getBrandById(id),
    async user(id) {
      // A missing ID must never fall back to another account with that username.
      const users = data.users.get();
      const account = await firstValueFrom(users.getUserWithId(id));
      if (!account || String(account.id) !== String(id) || account.loginDisabled) return null;
      const user = await firstValueFrom(users.getEffectiveUser(account));
      if (!user || !Array.isArray(user.roles) || typeof user.username !== 'string' || !user.id ||
          String(user.id) !== String(account.linkedPrimaryUserId || account.id)) return null;
      return user as UserModel;
    },
    canRead(path, brand, roles) {
      const canonical = data.reference.branding.get().getBrandById(brand.id);
      if (!canonical || canonical.name !== brand.name) return false;
      const rules = data.reference.pathRules.getRulesFromPath(path, canonical);
      return rules ? data.reference.pathRules.canRead(rules, roles, canonical.name) : null;
    },
    recordType: (brand, name) => firstValueFrom(data.reference.types.get().get(brand, name)),
    enqueue: (name, payload) => data.queue.get().now(name, payload),
    produce: (...args) => data.records.get().exportAllPlans(...args),
    report: () => owner.log.warn('Background export operation failed. Check export configuration and persistence.'),
  });
  // Keep the original Job as receiver for touch. The queue owns the delivery,
  // and each timer and late completion has an independent accepted lifetime.
  // Agenda persists the rejection message as failReason. Never forward the
  // original error, its cause or any delivery data across that boundary.
  const deliver = async (operation: () => Promise<void>) => {
    try {
      await accepted(operation);
    } catch {
      throw new Error('Background export worker failed.');
    }
  };
  const jobs = {
    'exportservice.generateCsvJob': async job => {
      await deliver(() => service.generateCsvJob(job as ExportAgendaJob));
    },
    'exportservice.maintenanceJob': async job => {
      await deliver(() => service.maintenanceJob(job as ExportAgendaJob));
    },
  } satisfies Record<string, AgendaJobHandler>;
  return { service, jobs };
}
