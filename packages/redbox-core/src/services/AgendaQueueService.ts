import { mongoDatabase, mongoResourceDatabase } from '../persistence/runtime';
import { registerPersistenceResource } from '../persistence/runtime';
import { PersistenceError } from '../persistence/errors';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { drainHttpRequests, hasActiveHttpRequest } from '../middleware/requestLifetime';
// Copyright (c) 2020 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
//
// GNU GENERAL PUBLIC LICENSE
//    Version 2, June 1991
//
// This program is free software; you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation; either version 2 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License along
// with this program; if not, write to the Free Software Foundation, Inc.,
// 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.

// Copyright (c) 2020 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
//
// GNU GENERAL PUBLIC LICENSE
//    Version 2, June 1991
//
// This program is free software; you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation; either version 2 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License along
// with this program; if not, write to the Free Software Foundation, Inc.,
// 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.

import { Services as services } from '../CoreService';
import { QueueService } from '../QueueService';
import type { AgendaJobConfig, AgendaJobDefinition, AgendaJobsConfig, AgendaQueueBackend, AgendaQueueOptions } from '../config/agendaQueue.config';
import type { Agenda, AgendaBackend, Job, JobParameters, JobRepository, JobsQueryOptions, JobsResult } from 'agenda';
import type { Db } from '@agendajs/mongo-backend';

type AgendaJobHandler = (job: Job) => Promise<void>;
type AgendaMap = Partial<Record<AgendaQueueBackend, Agenda>>;
type LegacyAgendaJobsQuery = {
  name?: string | { $in?: string[] };
};
type AgendaQueueMongoCollection = {
  find: (filter: Record<string, unknown>) => { toArray: () => Promise<Record<string, unknown>[]> };
  replaceOne: (
    filter: Record<string, unknown>,
    doc: Record<string, unknown>,
    options: { upsert: boolean }
  ) => Promise<unknown>;
  deleteOne: (filter: Record<string, unknown>) => Promise<unknown>;
  deleteMany: (filter: Record<string, unknown>) => Promise<unknown>;
};
type AgendaQueueMongoManager = {
  collection: (name: string) => AgendaQueueMongoCollection;
};

export class AgendaQueueUnsupportedFeatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgendaQueueUnsupportedFeatureError';
  }
}

export namespace Services {
  const EXTERNAL_SCHEDULER_GUIDANCE = 'Use an external scheduler for SQS-backed recurring jobs.';

  /**
   * Service class for queuing using Agenda: https://github.com/agenda/agenda
   *
   */
  export class AgendaQueue extends services.Core.Service implements QueueService {
    protected override _exportedMethods: string[] = [
      'every',
      'schedule',
      'scheduleUnique',
      'now',
      'jobs',
      'sampleFunctionToDemonstrateHowToDefineAJobFunction',
      'defineJob',
      'moveCompletedJobsToHistory',
      'init',
    ];

    protected agenda?: Agenda;
    protected agendas: AgendaMap = {};
    protected defaultBackend: AgendaQueueBackend = 'mongodb';
    protected jobBackendByName = new Map<string, AgendaQueueBackend>();
    private readyInitPromise?: Promise<void>;
    private queueInitialized = false;
    private resourceRegistered = false;
    private shutdownRegistered = false;
    private closing = false;
    private startupFailed = false;
    private queueInitPromise?: Promise<void>;
    private readySeen = false;
    private completedStartupSchedules = new Set<string>();
    private pending = new Set<Promise<unknown>>();
    private backendResources = new Set<AgendaBackend>();
    private workerContext = new AsyncLocalStorage<{ active: boolean }>();
    private workers = new Set<Promise<void>>();
    private jobCompletions = new Map<Job, { promise: Promise<void>; resolve: () => void }>();
    private backendOperations = new Set<Promise<unknown>>();
    private claimReleases = new Map<JobRepository, () => Promise<void>>();
    private workerDrain?: Promise<void>;
    private startedAgendas = new Set<Agenda>();
    private agendaDrains = new Map<Agenda, Promise<void>>();
    private agendaStarts = new Set<Promise<void>>();
    private startingAgendas = new Map<Agenda, Promise<void>>();
    private application?: Sails.Application;
    private completionAdmission = true;
    private completionDeadline?: ReturnType<typeof setTimeout>;
    private drainTimeoutMs = 30_000;

    private hasCompletionAdmission(): boolean {
      return this.completionAdmission && !!(this.workerContext.getStore()?.active ||
        (this.application && hasActiveHttpRequest(this.application)));
    }

    private accepting(completion = false, recovery = false): void {
      const scopedCompletion = completion && this.hasCompletionAdmission();
      if (this.closing && !scopedCompletion)
        throw new Error('AgendaQueue is draining; restart before queuing work.');
      if (this.startupFailed && !scopedCompletion && !recovery)
        throw new Error('AgendaQueue startup failed; recover with now() or finish cleanup before retrying.');
    }

    private acceptedJob(handler: AgendaJobHandler): AgendaJobHandler {
      return job => {
        const context = { active: true };
        const pending = this.workerContext.run(context, async () => {
          try {
            return await handler(job);
          } finally {
            // Detached descendants cannot keep admission after the handler settles.
            context.active = false;
          }
        });
        // Agenda's lock watchdog can finish before the actual handler. Its
        // processor count alone cannot authorize closing the handler's resources.
        this.workers.add(pending);
        void pending.then(() => this.workers.delete(pending), () => this.workers.delete(pending));
        return pending;
      };
    }

    private async drainWorkers(): Promise<void> {
      if (!this.closing) {
        // A failed stop/unlock must not revoke accepted completion work early,
        // or extend its original admission deadline when cleanup is retried.
        this.completionDeadline = setTimeout(() => { this.completionAdmission = false; }, this.drainTimeoutMs);
        this.completionDeadline.unref();
      }
      this.closing = true;
      if (!this.workerDrain) {
        const draining = (async () => {
          const requests = this.application ? drainHttpRequests(this.application) : Promise.resolve();
          const processors = (async () => {
            const started = new Set([...Object.values(this.agendas).filter((agenda): agenda is Agenda => !!agenda && !this.startingAgendas.has(agenda)), ...this.startedAgendas]);
            const early = Promise.all(Array.from(started, agenda => this.drainAgenda(agenda)));
            void early.catch(() => {});
            try { await this.queueInitPromise; } catch { /* preserve initialization failure */ }
            try { await this.readyInitPromise; } catch { /* preserve startup failure */ }
            while (this.agendaStarts.size) await Promise.allSettled(this.agendaStarts);
            // A backend finishing start during shutdown quiesces itself below.
            await Promise.all([early, ...Object.values(this.agendas)
              .filter((agenda): agenda is Agenda => !!agenda && !started.has(agenda)).map(agenda => this.drainAgenda(agenda))]);
          })();
          await Promise.all([requests, processors]);
          do {
            while (this.workers.size || this.pending.size || this.jobCompletions.size || this.backendOperations.size)
              await Promise.allSettled([...this.workers, ...this.pending,
                ...Array.from(this.jobCompletions.values(), completion => completion.promise), ...this.backendOperations]);
            for (const release of this.claimReleases.values()) await release();
          } while (this.workers.size || this.pending.size || this.jobCompletions.size || this.backendOperations.size);
          this.completionAdmission = false;
          clearTimeout(this.completionDeadline);
          this.completionDeadline = undefined;
        })();
        this.workerDrain = draining;
        void draining.catch(() => {
          if (this.workerDrain === draining) this.workerDrain = undefined;
        });
      }
      await this.withDrainDeadline(this.workerDrain);
    }

    private drainAgenda(agenda: Agenda): Promise<void> {
      let draining = this.agendaDrains.get(agenda);
      if (!draining) {
        // stop(false) stops claims immediately and releases prefetched locks.
        // Application ownership below awaits handlers AND final backend writes;
        // Agenda's drain can forget handlers after its lock watchdog expires.
        draining = Promise.resolve().then(() => agenda.stop(false));
        this.agendaDrains.set(agenda, draining);
        const current = draining;
        void draining.catch(() => {
          if (this.agendaDrains.get(agenda) === current) this.agendaDrains.delete(agenda);
        });
      }
      return draining;
    }

    private async withDrainDeadline(work: Promise<void>): Promise<void> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          work,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              this.completionAdmission = false;
              reject(new PersistenceError('agenda-drain-deadline', `Agenda drain deadline exceeded (${this.workers.size} handlers, ${this.jobCompletions.size} job completions, ${this.pending.size} enqueues, ${this.backendOperations.size} backend operations pending). Resources remain owned; stop users and retry cleanup.`));
            }, this.drainTimeoutMs);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    private track<T>(pending: Promise<T>): Promise<T> {
      this.pending.add(pending);
      void pending.then(() => this.pending.delete(pending), () => this.pending.delete(pending));
      return pending;
    }

    private ownBackendOperation<T>(pending: Promise<T>): Promise<T> {
      this.backendOperations.add(pending);
      void pending.then(() => this.backendOperations.delete(pending), () => this.backendOperations.delete(pending));
      return pending;
    }

    private ownAgendaRepository(repository: JobRepository, release: (claim: JobParameters) => Promise<void>,
      claimKey = (claim: JobParameters) => JSON.stringify([String(claim._id), claim.lastModifiedBy]),
      claimEnded = (_error: unknown) => false): JobRepository {
      type Claim = { attrs: JobParameters; tail: Promise<void>; releasing?: Promise<void> };
      const claims = new Map<string, Claim>();
      const sequence = <T>(claim: Claim, work: () => Promise<T>): Promise<T> => {
        const pending = claim.tail.then(work);
        claim.tail = pending.then(() => {}, () => {});
        return pending;
      };
      const releaseClaim = (key: string): Promise<void> => {
        const claim = claims.get(key);
        if (!claim) return Promise.resolve();
        if (claim.releasing) return claim.releasing;
        // A release follows every submitted state save for this delivery. It
        // cannot race a renewal or forget another delivery of the same job.
        const releasing = sequence(claim, async () => {
          if (claims.get(key) !== claim) return;
          await release(claim.attrs);
          claims.delete(key);
        });
        claim.releasing = releasing;
        void releasing.then(() => { claim.releasing = undefined; }, () => { claim.releasing = undefined; });
        return releasing;
      };
      this.claimReleases.set(repository, async () => {
        for (const key of claims.keys()) await releaseClaim(key);
      });
      return new Proxy(repository, {
        get: (target, property) => {
          const method = Reflect.get(target, property, target);
          if (typeof method !== 'function') return method;
          return (...args: unknown[]) => {
            const operation = (async () => {
              const acquiring = property === 'getNextJobToRun' || property === 'lockJob';
              if (acquiring && this.closing) return undefined;
              if (property === 'unlockJob') return releaseClaim(claimKey(args[0] as JobParameters));
              if (property === 'unlockJobs') {
                const ids = new Set((args[0] as Parameters<JobRepository['unlockJobs']>[0]).map(String));
                for (const [key, claim] of claims) {
                  if (ids.has(String(claim.attrs._id))) await releaseClaim(key);
                }
                return;
              }
              const savingState = property === 'saveJobState';
              if (savingState || property === 'saveJob') {
                // Job.touch/run mutate attrs in place. Snapshot at admission,
                // before waiting for another write, and retain no job payload.
                const attrs = { ...args[0] as JobParameters, ...(savingState ? { data: undefined } : {}) };
                const key = claimKey(attrs), claim = claims.get(key);
                if (!claim) {
                  if (!savingState) return Reflect.apply(method, target, args);
                  throw new Error('AgendaQueue claim is no longer owned.');
                }
                const options = { ...args[1] as object, lastModifiedBy: claim.attrs.lastModifiedBy };
                return sequence(claim, async () => {
                  if (claims.get(key) !== claim) throw new Error('AgendaQueue claim is no longer owned.');
                  try {
                    const result = await Reflect.apply(method, target, [attrs, options]);
                    if (savingState && !attrs.lockedAt) claims.delete(key);
                    return result;
                  } catch (error) {
                    // Confirmed ended receipts/claims convey no ownership.
                    // Ambiguous failures stay owned for the single release path.
                    if (claimEnded(error)) claims.delete(key);
                    throw error;
                  }
                });
              }
              if (acquiring) {
                // Mongo uses lastModifiedBy as the persisted delivery identity.
                // A later claim by this same Agenda instance gets a new owner,
                // even if both lock timestamps are identical.
                const owner = `redbox-claim-${randomUUID()}`;
                const optionIndex = property === 'lockJob' ? 1 : 4;
                args[optionIndex] = { ...args[optionIndex] as object, lastModifiedBy: owner };
                const result = await Reflect.apply(method, target, args) as JobParameters | undefined;
                if (!result) return result;
                result.lastModifiedBy = owner;
                const key = claimKey(result);
                // Retain just one compact record per live backend delivery.
                if (!claims.has(key)) claims.set(key, { attrs: { ...result, data: undefined }, tail: Promise.resolve() });
                if (this.closing) {
                  await releaseClaim(key);
                  return undefined;
                }
                return result;
              }
              return Reflect.apply(method, target, args);
            })();
            return this.ownBackendOperation(operation);
          };
        },
      });
    }

    constructor() {
      super();
    }

    /**
     * Looks `sails.config.agendaQueue` to init and fill the jobs collection
     *
     * @author <a target='_' href='https://github.com/shilob'>Shilo Banihit</a>
     * @return
     */
    public override async init() {
      if (this.resourceRegistered && (this.closing || this.startupFailed))
        throw new Error('Finish AgendaQueue cleanup before initialization.');
      this.closing = false;
      this.startupFailed = false;
      this.completionAdmission = true;
      const that = this;
      this.registerSailsHook('on', 'ready', async function () {
        try {
          await that.handleReady();
        } catch (error) {
          // Sails emits ready without awaiting async listeners.
          sails.log.error('AgendaQueue:: Failed to initialize queue at Sails ready:', error);
        }
      });
    }

    protected async handleReady() {
      this.readySeen = true;
      this.accepting(false, true);
      this.readyInitPromise ??= this.handleReadyInternal().catch(error => {
        // Keep successful backends/processors owned and retry only the failed work.
        this.readyInitPromise = undefined;
        this.startupFailed = true;
        throw error;
      });
      await this.readyInitPromise;
    }

    private async handleReadyInternal() {
      if (process.env.REDBOX_FIGSHARE_ADMIN === 'true') return;
      await this.ensureQueueInitialized();
      this.accepting(false, true);
      const activeAgendas = Object.values(this.agendas).filter((agenda): agenda is Agenda => !!agenda);
      // Reject promptly, but retain every concurrent start for the single drain owner.
      await Promise.all(activeAgendas.map(agenda => {
        if (this.startedAgendas.has(agenda)) return;
        const pending = this.startingAgendas.get(agenda);
        if (pending) return pending;
        const starting = (async () => {
          await agenda.start();
          this.startedAgendas.add(agenda);
          if (this.closing) {
            await this.drainAgenda(agenda);
            this.accepting(false, true);
          }
        })();
        this.agendaStarts.add(starting);
        this.startingAgendas.set(agenda, starting);
        const settled = () => { this.agendaStarts.delete(starting); this.startingAgendas.delete(agenda); };
        void starting.then(settled, settled);
        return starting;
      }));
      this.accepting(false, true);
      this.startupFailed = false;
      await this.runConfiguredStartupSchedules(this.normalizeJobDefinitions(sails.config.agendaQueue.jobs));
    }

    private async initializeQueue() {
      const queueConfig = sails.config.agendaQueue;
      const queueOptions = queueConfig.options ?? {};
      this.drainTimeoutMs = queueOptions.drainTimeoutMs ?? 30_000;
      if (!Number.isSafeInteger(this.drainTimeoutMs) || this.drainTimeoutMs <= 0 || this.drainTimeoutMs > 2_147_483_647)
        throw new Error('AgendaQueue options.drainTimeoutMs must be a positive timer interval in milliseconds (maximum 2147483647).');
      const jobs = this.normalizeJobDefinitions(queueConfig.jobs);
      if (!this.resourceRegistered) {
        const app = sails;
        this.application = app;
        const resource = {
          drain: () => this.drainWorkers(),
          close: async () => {
            // stop(false) clears Agenda's processor without disconnecting.
            // Keep backend ownership separately, including
            // backends acquired by a partial start. Borrowed Mongo DBs stay open.
            for (const backend of this.backendResources) {
              await backend.disconnect();
              this.backendResources.delete(backend);
            }
            this.queueInitialized = false;
            this.readyInitPromise = undefined;
            this.queueInitPromise = undefined;
            this.completedStartupSchedules.clear();
            this.resourceRegistered = false;
            this.agendas = {};
            this.agenda = undefined;
            this.jobBackendByName.clear();
            this.workerDrain = undefined;
            this.startedAgendas.clear();
            this.agendaDrains.clear();
            this.agendaStarts.clear();
            this.startingAgendas.clear();
            this.claimReleases.clear();
            this.application = undefined;
          }
        };
        // This owner replaces the lower hook: drain initialization, processors and
        // accepted completions before disconnecting backends or shared transports.
        registerPersistenceResource(app, 'agenda', resource);
        if (!this.shutdownRegistered) {
          const previous = app.config.beforeShutdown;
          // Accepted jobs still need repositories for completion/checkpoint writes.
          // Stop and drain producers before the foundation refuses new operations.
          app.config.beforeShutdown = callback => {
            // One attempt also bounds the later producer/session hooks. A
            // timed-out hook retains its own work; never call Sails back twice
            // if that original hook eventually finishes.
            const shutdown = (async () => {
              await resource.drain();
              await new Promise<void>((resolve, reject) => {
                if (previous) previous(error => error ? reject(error) : resolve());
                else resolve();
              });
            })();
            void this.withDrainDeadline(shutdown).then(() => callback(), callback);
          };
          this.shutdownRegistered = true;
        }
        this.resourceRegistered = true;
      }
      this.defaultBackend = this.getDefaultBackend(queueOptions);

      const requiredBackends = new Set<AgendaQueueBackend>();
      this.jobBackendByName = new Map<string, AgendaQueueBackend>();
      _.each(jobs, (job: AgendaJobDefinition) => {
        const backend = this.getBackendForJob(job);
        if (job.name === 'Figshare-SyncRecord' && backend !== 'mongodb') {
          throw new AgendaQueueUnsupportedFeatureError("AgendaQueue:: Figshare-SyncRecord requires backend 'mongodb' to bound pending deliveries. Other jobs can use SQS.");
        }
        this.jobBackendByName.set(job.name, backend);
        requiredBackends.add(backend);
      });
      if (requiredBackends.size === 0) {
        requiredBackends.add(this.defaultBackend);
      }
      const dbManager = requiredBackends.has('mongodb') ? await mongoDatabase(sails, 'mongodb') : undefined;
      // Preserve each successfully initialized backend when another needs a retry.
      if (requiredBackends.has('mongodb') && !this.agendas.mongodb) {
        this.agendas.mongodb = await this.createAgendaForBackend('mongodb', queueOptions, dbManager);
        this.registerAgendaEvents(this.agendas.mongodb, 'mongodb');
      }
      if (requiredBackends.has('sqs') && !this.agendas.sqs) {
        this.agendas.sqs = await this.createAgendaForBackend('sqs', queueOptions, dbManager);
        this.registerAgendaEvents(this.agendas.sqs, 'sqs');
      }
      this.accepting(false, true);
      this.agenda = this.agendas.mongodb ?? this.agendas[this.defaultBackend] ?? this.agendas.sqs;
      this.defineJobs(jobs, this);
      sails.log.verbose('AgendaQueue:: All jobs defined.');
      if (this.agendas.mongodb && dbManager) {
        try {
          await this.createMongoIndexes(dbManager, queueOptions);
        } catch (error) {
          sails.log.warn('AgendaQueue:: Auxiliary index setup failed; queue remains available:', error);
        }
      }
      this.accepting(false, true);
      this.queueInitialized = true;
    }

    private async ensureQueueInitialized() {
      this.accepting(true, true);
      if (this.queueInitialized) return;
      // Routes alone are not readiness; all producers share backend preparation.
      this.queueInitPromise ??= this.initializeQueue().catch(error => {
        this.queueInitPromise = undefined;
        throw error;
      });
      await this.queueInitPromise;
    }

    private normalizeJobDefinitions(jobs: AgendaJobsConfig | AgendaJobDefinition[] | undefined): AgendaJobDefinition[] {
      if (_.isNil(jobs)) {
        return [];
      }
      if (Array.isArray(jobs)) {
        return jobs;
      }
      return Object.entries(jobs).map(([name, jobConfig]: [string, AgendaJobConfig]) => ({
        name,
        ...jobConfig,
      }));
    }

    /*
     define the jobs... structure is a map keyed by job name:
     {
       "jobName": {
         options: {}, // optional, see https://github.com/agenda/agenda#defining-job-processors
         fnName: "Fully qualified path to service function name", // e.g. "AgendaQueueService.sampleFunctionToDemonstrateHowToDefineAJobFunction"
         // optional, if you want to in-line schedule a job, based on https://github.com/agenda/agenda#creating-jobs
         schedule: {
           method: 'every',
           when: '1 minute',
           data: 'sample log string',
           // options: optional, see: https://github.com/agenda/agenda#repeateveryinterval-options
         }
       }
     }
     */
    public defineJobs(jobs: AgendaJobDefinition[], ref: AgendaQueue = this): void {
      _.each(jobs, (job: AgendaJobDefinition) => {
        const serviceFn = _.get(sails.services, job.fnName) as unknown as AgendaJobHandler | undefined;
        if (_.isUndefined(serviceFn)) {
          sails.log.error(`AgendaQueue:: Job name: ${job.name}'s service function not found: ${job.fnName}`);
          sails.log.error(JSON.stringify(job));
        } else {
          const agenda = ref.getAgendaForBackend(ref.getBackendForJob(job));
          const handler = ref.acceptedJob(serviceFn);
          if (_.isEmpty(job.options)) {
            agenda.define(job.name, handler);
          } else {
            agenda.define(job.name, handler, job.options as Parameters<Agenda['define']>[2]);
          }
          sails.log.verbose(`AgendaQueue:: Defined job:`);
          sails.log.verbose(JSON.stringify(job));
        }
      });
    }

    public defineJob(name: string, options: unknown, serviceFn: AgendaJobHandler) {
      this.accepting();
      const backend = this.jobBackendByName.get(name) ?? this.defaultBackend;
      const agenda = this.agendas[backend] ?? this.agenda;
      if (!agenda) {
        sails.log.error(`AgendaQueue:: defineJob called before init for job: ${name}`);
        return;
      }
      this.jobBackendByName.set(name, backend);
      const handler = this.acceptedJob(serviceFn);
      if (_.isEmpty(options)) {
        agenda.define(name, handler);
      } else {
        agenda.define(name, handler, options as Parameters<Agenda['define']>[2]);
      }
      sails.log.verbose(`AgendaQueue:: Defined job: ${name}`);
    }

    /**
     *
     * There are significant slowdowns with Agenda when the jobs collection grows large. This function moves all completed jobs to a history collection so we still have the data but it doesn't affect the peformance of the job processor.
     *
     * @param job
     */
    public async moveCompletedJobsToHistory(_job: Job) {
      this.accepting();
      return this.track(this.moveHistory());
    }

    private async moveHistory(): Promise<void> {
      const historyRetentionHours = sails.config.agendaQueue.options?.historyRetentionHours ?? 25;
      const historyRetentionMs = historyRetentionHours * 60 * 60 * 1000;
      const dbManager = await mongoDatabase(sails, 'mongodb') as unknown as AgendaQueueMongoManager;
      const collectionName = String(_.get(sails.config.agendaQueue, 'options.collection', 'agendaJobs'));
      const jobsCollection = dbManager.collection(collectionName);
      const historyCollection = dbManager.collection(`${collectionName}History`);
      const finishedFilter = {
        nextRunAt: null,
        lockedAt: null,
        disabled: { $ne: true },
        lastFinishedAt: { $type: 'date' },
      };
      const completedJobs = await jobsCollection.find(finishedFilter).toArray();

      for (const doc of completedJobs) {
        await historyCollection.replaceOne({ _id: (doc as { _id?: unknown })._id }, doc, { upsert: true });
        await jobsCollection.deleteOne({
          ...finishedFilter,
          _id: (doc as { _id?: unknown })._id,
          lastFinishedAt: doc['lastFinishedAt'],
        });
      }

      const historyCutoff = new Date(Date.now() - historyRetentionMs);
      await historyCollection.deleteMany({ lastFinishedAt: { $lt: historyCutoff } });

      sails.log.verbose(
        `moveCompletedJobsToHistory:: Moved completed jobs to history and removed history older than ${historyRetentionHours} hours`
      );
    }

    private getDefaultBackend(options: AgendaQueueOptions): AgendaQueueBackend {
      return options.backend ?? 'mongodb';
    }

    private getBackendForJob(job: Pick<AgendaJobDefinition, 'backend'>): AgendaQueueBackend {
      if (job.backend === 'mongodb' || job.backend === 'sqs') {
        return job.backend;
      }
      return this.defaultBackend;
    }

    private getBackendForJobName(jobName: string): AgendaQueueBackend {
      const backend = this.jobBackendByName.get(jobName);
      if (_.isNil(backend)) {
        throw new Error(
          `AgendaQueue:: Unknown job '${jobName}'. Define it in sails.config.agendaQueue.jobs before queuing it.`
        );
      }
      return backend;
    }

    private getAgendaForBackend(backend: AgendaQueueBackend): Agenda {
      const agenda = this.agendas[backend];
      if (_.isNil(agenda)) {
        throw new Error(`AgendaQueue:: No Agenda instance is configured for backend '${backend}'.`);
      }
      return agenda;
    }

    private getAgendaForJobName(jobName: string): Agenda {
      return this.getAgendaForBackend(this.getBackendForJobName(jobName));
    }

    private ensureRecurringScheduleSupported(jobName: string) {
      if (this.getBackendForJobName(jobName) === 'sqs') {
        throw new AgendaQueueUnsupportedFeatureError(
          `AgendaQueue:: every() is not supported for SQS-backed job '${jobName}'. ${EXTERNAL_SCHEDULER_GUIDANCE}`
        );
      }
    }

    private toSerializableJobData(value: unknown, seen = new WeakSet<object>()): unknown {
      if (_.isNil(value) || typeof value !== 'object') {
        return value;
      }
      if (value instanceof Date || Buffer.isBuffer(value)) {
        return value;
      }

      const bsonLikeValue = value as { _bsontype?: unknown; toHexString?: () => string; toJSON?: () => unknown };
      if (_.isString(bsonLikeValue._bsontype)) {
        if (typeof bsonLikeValue.toHexString === 'function') {
          return bsonLikeValue.toHexString();
        }
        if (typeof bsonLikeValue.toJSON === 'function') {
          return this.toSerializableJobData(bsonLikeValue.toJSON(), seen);
        }
      }

      if (seen.has(value)) {
        return undefined;
      }
      seen.add(value);

      if (Array.isArray(value)) {
        return value.map(item => this.toSerializableJobData(item, seen));
      }

      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .map(([key, item]) => [key, this.toSerializableJobData(item, seen)])
          .filter(([, item]) => !_.isUndefined(item))
      );
    }

    private applyCommonAgendaOptions(
      agendaOptions: {
        backend: unknown;
        defaultLockLifetime?: number;
        processEvery?: string;
      },
      options: AgendaQueueOptions
    ) {
      if (!_.isNil(options.defaultLockLifetime)) {
        agendaOptions.defaultLockLifetime = options.defaultLockLifetime;
      }
      if (!_.isNil(options.processEvery)) {
        agendaOptions.processEvery = options.processEvery;
      }
    }

    private async createAgendaForBackend(backendName: AgendaQueueBackend, options: AgendaQueueOptions, dbManager: unknown): Promise<Agenda> {
      const agendaOptions: {
        backend: unknown;
        name: string;
        defaultLockLifetime?: number;
        processEvery?: string;
      } = {
        backend: undefined,
        name: `redbox-${randomUUID()}`,
      };
      this.applyCommonAgendaOptions(agendaOptions, options);
      const own = async (backend: AgendaBackend, release = (claim: JobParameters) => backend.repository.unlockJob(claim),
        claimKey?: (claim: JobParameters) => string, claimEnded?: (error: unknown) => boolean): Promise<Agenda> => {
        const ownedBackend = {
          name: backend.name,
          repository: this.ownAgendaRepository(backend.repository, release, claimKey, claimEnded),
          notificationChannel: backend.notificationChannel,
          logger: backend.logger,
          ownsConnection: false,
          connect: async () => {},
          disconnect: async () => {},
        } satisfies AgendaBackend;
        try {
          return await this.createConnectedAgenda(backend, { ...agendaOptions, backend: ownedBackend }, options);
        } catch (error) {
          // No processor has started. Disconnect ownership stays with createConnectedAgenda
          // until cleanup succeeds, but there can be no claims for this failed attempt.
          this.claimReleases.delete(backend.repository);
          throw error;
        }
      };

      if (backendName === 'mongodb') {
        const { MongoBackend, MongoJobRepository, ObjectId } = await import('@agendajs/mongo-backend');
        const { toJobId } = await import('agenda');
        // All queue addresses borrow app-owned transport; history retains
        // its established application-database routing.
        const datastoreUrl = _.get(sails.config, 'datastores.mongodb.url');
        const address = options.db || (typeof datastoreUrl === 'string' ? datastoreUrl : undefined);
        const queueDb = address
          ? await mongoResourceDatabase(sails, 'agenda', {
              mongoUrl: address,
              mongoOptions: {
                socketTimeoutMS: 30000,
                waitQueueTimeoutMS: 30000,
                ...options.mongoOptions,
                serverSelectionTimeoutMS: this.getConnectionTimeoutMs(options),
                connectTimeoutMS: this.getConnectionTimeoutMs(options),
              },
            })
          : dbManager as Db;
        // Use the same borrowed database and collection as the backend. A failed DDL
        // attempt must not allocate an Agenda instance or retain a release callback.
        const collectionName = options.collection || 'agendaJobs';
        await queueDb.collection(collectionName).createIndex({ name: 1, 'data.deliveryKey': 1 }, {
          name: 'agenda_pending_delivery', unique: true,
          timeoutMS: 0, maxTimeMS: 0,
          partialFilterExpression: { 'data.deliveryKey': { $type: 'string' }, nextRunAt: { $type: 'date' } }
        });
        // Older backends could insert several single jobs for one name. Only
        // constrain new inserts so those rows never block queue startup.
        await queueDb.collection(collectionName).createIndex({ name: 1, type: 1 }, {
          name: 'agenda_registered_single', unique: true, timeoutMS: 0, maxTimeMS: 0,
          partialFilterExpression: { type: 'single', redboxRegistered: true },
        });
        const backend = new MongoBackend({ mongo: queueDb, collection: collectionName });
        const repository = backend.repository;
        if (!(repository instanceof MongoJobRepository)) throw new AgendaQueueUnsupportedFeatureError('AgendaQueue:: Pending delivery uniqueness requires MongoJobRepository.');
        const lostClaim = () => Object.assign(new Error('AgendaQueue Mongo claim is no longer owned.'), { name: 'AgendaClaimLostError' });
        const collection = () => repository.getDb().collection(collectionName);
        const owned = (claim: JobParameters) => ({
          _id: new ObjectId(String(claim._id)), name: claim.name,
          lastModifiedBy: claim.lastModifiedBy, lockedAt: { $type: 'date' },
        });
        // The pinned Agenda state save matches only the job ID/name. Fence it
        // to the same delivery as release, so an expired handler cannot clear a
        // successor's lock or replace its retry state.
        repository.saveJobState = async claim => {
          const result = await collection().updateOne(owned(claim), { $set: {
            lockedAt: claim.lockedAt ? new Date(claim.lockedAt) : null,
            nextRunAt: claim.nextRunAt ? new Date(claim.nextRunAt) : null,
            lastRunAt: claim.lastRunAt ? new Date(claim.lastRunAt) : null,
            progress: claim.progress ?? null, failReason: claim.failReason ?? null,
            failCount: claim.failCount ?? null,
            failedAt: claim.failedAt ? new Date(claim.failedAt) : null,
            lastFinishedAt: claim.lastFinishedAt ? new Date(claim.lastFinishedAt) : null,
            lastModifiedBy: claim.lastModifiedBy,
          } });
          if (!result.acknowledged) throw new Error('AgendaQueue Mongo state save was not acknowledged.');
          if (result.matchedCount !== 1) throw lostClaim();
        };
        const processorFields = ['lockedAt', 'lastRunAt', 'lastFinishedAt', 'failedAt', 'failCount', 'failReason', 'progress', 'lastModifiedBy'] as const;
        const saveJob = repository.saveJob.bind(repository);
        repository.saveJob = async (claim, saveOptions) => {
          if (!saveOptions?.lastModifiedBy?.startsWith('redbox-claim-')) {
            if (claim.lastModifiedBy?.startsWith('redbox-claim-')) throw lostClaim();
            if (!claim._id && claim.type === 'single') {
              // every() can run on another worker between acquisition and Job.run,
              // or during a heartbeat. Choose the modifier inside the upsert so
              // registration can never take ownership from a locked delivery.
              const { name, type, _id, unique: _unique, uniqueOpts: _uniqueOpts, nextRunAt, ...fields } = claim;
              for (const key of processorFields)
                delete fields[key];
              // Mirror MongoJobRepository's insert defaults and protection of
              // already scheduled jobs when every() requests an immediate run.
              const defaults = {
                lockedAt: null, lastRunAt: null, lastFinishedAt: null, failedAt: null,
                failCount: null, failReason: null, progress: null, repeatTimezone: null,
                repeatInterval: null, repeatAt: null, disabled: null, debounceStartedAt: null,
                fork: null, startDate: null, endDate: null, skipDays: null,
              };
              const immediate = nextRunAt && nextRunAt <= new Date();
              const config = Object.fromEntries(Object.entries(fields).map(([key, value]) =>
                [key, Object.hasOwn(defaults, key) ? value ?? null : value]));
              // Match legacy jobs too. Only an upsert without an existing _id
              // joins the unique index, never a re-registration of a legacy row.
              const saved = await collection().findOneAndUpdate({ name, type }, [
                { $replaceWith: { $mergeObjects: [
                  { $cond: [
                    { $eq: [{ $type: '$_id' }, 'missing'] },
                    { $literal: { ...defaults, redboxRegistered: true, ...(immediate ? { nextRunAt } : {}) } }, {},
                  ] },
                  '$$ROOT',
                  { $literal: immediate ? config : { ...config, nextRunAt } },
                  { lastModifiedBy: { $cond: [
                    { $eq: [{ $type: '$lockedAt' }, 'date'] }, '$lastModifiedBy',
                    { $literal: saveOptions?.lastModifiedBy ?? null },
                  ] } },
                ] } },
              ], { upsert: true, returnDocument: 'after' });
              if (!saved) throw new Error('AgendaQueue recurring registration returned no job.');
              return { ...claim, _id: toJobId(saved._id.toHexString()), nextRunAt: saved.nextRunAt, debounceStartedAt: saved.debounceStartedAt };
            }
            return saveJob(claim, saveOptions);
          }
          // Job.save() excludes processor fields, but the pinned repository
          // fills those omitted fields with null and changes lastModifiedBy.
          // An active delivery must keep its lock/owner until its final state
          // save; update only the submitted user/scheduling fields under that
          // same ownership predicate.
          const { _id, unique: _unique, uniqueOpts: _uniqueOpts, ...values } = claim;
          for (const field of processorFields)
            delete values[field];
          const saved = await collection().findOneAndUpdate(owned(claim), { $set: values }, { returnDocument: 'after' });
          if (!saved) throw lostClaim();
          return { ...claim, nextRunAt: saved.nextRunAt, debounceStartedAt: saved.debounceStartedAt };
        };
        return own(backend, async claim => {
          const jobs = collection();
          const owner = owned(claim);
          const recoveryAt = new Date();
          for (;;) {
            try {
              // An applied final save (including a lost acknowledgement) no longer
              // has our lock. Never revive it or overwrite a subsequent claim.
              const restored = await jobs.updateOne(owner, [
                { $set: { nextRunAt: { $ifNull: ['$nextRunAt', recoveryAt] } } },
                { $unset: 'lockedAt' },
              ]);
              if (!restored.acknowledged) throw new Error('AgendaQueue Mongo release was not acknowledged.');
              return;
            } catch (error) {
              if (!(error instanceof Error && 'code' in error && error.code === 11000 &&
                error.message.match(/\bindex: (\S+) dup key:/)?.[1] === 'agenda_pending_delivery')) throw error;

              // Claims deliberately retain no payload. Recover the exact key from
              // the still-owned document, never from the duplicate-key message.
              const original = await jobs.findOne(owner, {
                projection: { 'data.deliveryKey': 1 }, readPreference: 'primary',
              });
              if (!original) return;
              const key = original.data?.deliveryKey;
              if (typeof key !== 'string') throw error;
              const successor = await jobs.updateOne({
                _id: { $ne: owner._id }, name: claim.name, 'data.deliveryKey': key,
                nextRunAt: { $type: 'date' },
              }, { $min: { nextRunAt: recoveryAt } });
              if (!successor.acknowledged) throw new Error('AgendaQueue Mongo recovery was not acknowledged.');
              // A successor that already started cannot cover the recovery. Retry
              // the fenced restore against the current partial-index membership.
              if (!successor.matchedCount) continue;

              // Only retire this lock once a pending wake-up has been confirmed.
              const retired = await jobs.updateOne(owner, { $unset: { lockedAt: '' } });
              if (!retired.acknowledged) throw new Error('AgendaQueue Mongo unlock was not acknowledged.');
              return;
            }
          }
        }, undefined, error => error instanceof Error && error.name === 'AgendaClaimLostError');
      }

      const sqsOptions = options.sqs;
      if (_.isNil(sqsOptions) || _.isEmpty(sqsOptions.queueUrl)) {
        throw new Error('AgendaQueue:: SQS backend requires agendaQueue.options.sqs.queueUrl.');
      }

      const { SqsBackend, SQS_METADATA } = await import('@researchdatabox/agenda-sqs-backend');
      const backend = new SqsBackend({
        queueUrl: sqsOptions.queueUrl,
        region: sqsOptions.region,
        waitTimeSeconds: sqsOptions.waitTimeSeconds,
        receiveBatchSize: sqsOptions.maxMessagesPerPoll,
        visibilityTimeoutSeconds: sqsOptions.visibilityTimeout,
        fifo:
          sqsOptions.queueType === 'fifo'
            ? {
                enabled: true,
                messageGroupId: sqsOptions.fifoMessageGroupId,
                deduplicationIdStrategy: 'job-id',
              }
            : undefined,
      });
      const receiptEnded = (error: unknown) => error instanceof Error &&
        (error.name === 'MessageNotInflight' || error.name === 'ReceiptHandleIsInvalid');
      return own(backend, async claim => {
        try {
          await backend.repository.unlockJob(claim);
        } catch (error) {
          // Expired/deleted receipts no longer convey ownership. Retrying them
          // forever would prevent shutdown after the visibility lease ended.
          if (!receiptEnded(error)) throw error;
          this.application?.log.warn('AgendaQueue:: SQS receipt is no longer active; claim release is complete.');
        }
      }, claim => {
        // A redelivery has the same job id but a new receipt. Old final saves
        // and unlocks must never forget or release that newer delivery.
        const metadata = Reflect.get(claim, SQS_METADATA) as import('@researchdatabox/agenda-sqs-backend').SqsRuntimeMetadata | undefined;
        return JSON.stringify([String(claim._id), metadata?.receiptHandle]);
      }, receiptEnded);
    }

    private getConnectionTimeoutMs(options: AgendaQueueOptions): number {
      const configured = Number(options.connectionTimeoutMs);
      return Number.isFinite(configured) && configured > 0 ? Math.ceil(configured) : 30000;
    }

    private async createConnectedAgenda(
      backend: AgendaBackend,
      agendaOptions: { backend: unknown; defaultLockLifetime?: number; processEvery?: string },
      options: AgendaQueueOptions
    ): Promise<Agenda> {
      const { Agenda: AgendaConstructor } = await import('agenda');
      this.backendResources.add(backend);
      let discarded = false;
      let connectionSettled = false;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const connecting = this.ownBackendOperation(Promise.resolve().then(async () => {
        try {
          await backend.connect();
        } finally {
          connectionSettled = true;
          // A timed-out connection may open resources before failing later.
          // Clean up both outcomes once the discarded attempt settles.
          if (discarded) {
            await backend.disconnect();
            this.backendResources.delete(backend);
          }
        }
      }));
      try {
        await Promise.race([
          connecting,
          new Promise<never>((_resolve, reject) => {
            deadline = setTimeout(
              () => reject(new Error('AgendaQueue:: Backend connection timed out.')),
              this.getConnectionTimeoutMs(options)
            );
          }),
        ]);
        this.accepting(false, true);
        // Agenda 6 starts connect() in its constructor without a rejection handler.
        // Give it the already-successful connection, not another fallible attempt.
        const agenda = new AgendaConstructor(agendaOptions as ConstructorParameters<typeof AgendaConstructor>[0]);
        await agenda.ready;
        this.accepting(false, true);
        return agenda;
      } catch (error) {
        discarded = true;
        void this.ownBackendOperation(Promise.resolve().then(async () => {
          await backend.disconnect();
          // Retain the backend until late connection cleanup has also succeeded.
          if (connectionSettled) this.backendResources.delete(backend);
        })).catch(cleanupError => {
          sails.log.error('AgendaQueue:: Failed to close discarded backend:', cleanupError);
        });
        throw error;
      } finally {
        clearTimeout(deadline);
      }
    }

    private registerAgendaEvents(agenda: Agenda, backend: AgendaQueueBackend) {
      agenda.on('ready', () => {
        sails.log.verbose(`AgendaQueue:: Started ${backend} backend.`);
      });
      agenda.on('error', err => {
        sails.log.error(`AgendaQueue:: ${backend} backend error:`);
        sails.log.error(err instanceof Error ? (err.stack ?? err.message) : JSON.stringify(err));
      });
      agenda.on('start', (job: Job) => {
        // complete precedes removeOnComplete. Own the entire public remove()
        // promise before cancel() yields on ready and reaches the repository.
        const remove = job.remove.bind(job);
        job.remove = () => this.ownBackendOperation(remove());
        let resolve!: () => void;
        const promise = new Promise<void>(done => { resolve = done; });
        this.jobCompletions.set(job, { promise, resolve });
        sails.log.verbose(`AgendaQueue:: [${backend}] Job ${job.attrs.name} starting`);
      });
      agenda.on('complete', (job: Job) => {
        this.jobCompletions.get(job)?.resolve();
        this.jobCompletions.delete(job);
        sails.log.verbose(`AgendaQueue:: [${backend}] Job ${job.attrs.name} finished`);
      });
      agenda.on('fail', (err, job) => {
        sails.log.error(`AgendaQueue:: [${backend}] Job ${job.attrs.name} failed`);
        sails.log.error(err);
      });
    }

    private async createMongoIndexes(
      dbManager: {
        collection: (name: string) => {
          createIndex: (
            query: Record<string, number>,
            options?: { socketTimeoutMS: number; maxTimeMS: number }
          ) => Promise<unknown>;
        };
      },
      options: AgendaQueueOptions
    ) {
      const collectionName = String(options.collection ?? 'agendaJobs');
      const indexBuildOptions = { socketTimeoutMS: 0, maxTimeMS: 0 };
      await dbManager
        .collection(collectionName)
        .createIndex({ name: 1, disabled: 1, lockedAt: 1, nextRunAt: 1 }, indexBuildOptions);
      await dbManager
        .collection(collectionName)
        .createIndex({ name: -1, disabled: -1, lockedAt: -1, nextRunAt: -1 }, indexBuildOptions);
    }

    private async runConfiguredStartupSchedules(jobs: AgendaJobDefinition[]) {
      for (const job of jobs) {
        if (_.isEmpty(job.schedule) || this.completedStartupSchedules.has(job.name)) continue;
        try {
          const { method, intervalOrSchedule, data, opts } = job.schedule!;
          if (method === 'now') {
            // Startup is already inside handleReady; avoid recursively waiting on it.
            await this.submitNow(job.name, data);
          } else if (method === 'every' && intervalOrSchedule) {
            await this.every(job.name, intervalOrSchedule, data, opts);
          } else if (method === 'schedule' && intervalOrSchedule) {
            await this.schedule(job.name, intervalOrSchedule, data);
          } else {
            throw new Error('Incorrect job schedule definition.');
          }
          this.completedStartupSchedules.add(job.name);
        } catch (error) {
          sails.log.error(`AgendaQueue:: Failed to configure startup schedule '${job.name}':`, error);
        }
      }
    }

    private ensureScheduleSupported(jobName: string, schedule: string, data: unknown) {
      if (this.getBackendForJobName(jobName) !== 'sqs') {
        return;
      }

      const agenda = this.getAgendaForJobName(jobName);
      const scheduledJob = agenda.create(jobName, data).schedule(schedule);
      const nextRunAt = scheduledJob.attrs.nextRunAt;
      if (!(nextRunAt instanceof Date) || Number.isNaN(nextRunAt.getTime())) {
        throw new Error(`AgendaQueue:: schedule() received an invalid schedule for SQS-backed job '${jobName}'.`);
      }

      const delayMs = nextRunAt.getTime() - Date.now();
      if (delayMs > 15 * 60 * 1000) {
        throw new AgendaQueueUnsupportedFeatureError(
          `AgendaQueue:: schedule() only supports delays up to 15 minutes for SQS-backed job '${jobName}'.`
        );
      }
    }

    private queryTargetsSqsJobs(query: LegacyAgendaJobsQuery | undefined): boolean {
      if (_.isNil(query) || _.isNil((query as { name?: unknown }).name)) {
        return false;
      }

      const nameQuery = (query as { name?: unknown }).name;
      if (_.isString(nameQuery)) {
        return this.jobBackendByName.get(nameQuery) === 'sqs';
      }

      if (_.isPlainObject(nameQuery)) {
        const structuredNameQuery = nameQuery as { $in?: unknown } & Record<string, unknown>;
        const supportedKeys = ['$in'];
        const nameQueryKeys = Object.keys(structuredNameQuery);
        const hasOnlySupportedKeys =
          nameQueryKeys.length > 0 && nameQueryKeys.every(key => supportedKeys.includes(key));
        if (!hasOnlySupportedKeys) {
          throw new AgendaQueueUnsupportedFeatureError(
            'AgendaQueue:: jobs() only supports name queries using an exact string or $in when SQS-backed jobs are configured.'
          );
        }

        const inNames = structuredNameQuery.$in;
        if (!Array.isArray(inNames) || !inNames.every((name: unknown) => _.isString(name))) {
          throw new AgendaQueueUnsupportedFeatureError(
            'AgendaQueue:: jobs() only supports name queries using an exact string or $in when SQS-backed jobs are configured.'
          );
        }

        return inNames.some((name: string) => this.jobBackendByName.get(name) === 'sqs');
      }

      return false;
    }

    private toJobsQueryOptions(query: LegacyAgendaJobsQuery | undefined): JobsQueryOptions | undefined {
      if (_.isNil(query?.name)) {
        return undefined;
      }

      if (_.isString(query.name)) {
        return { name: query.name };
      }

      return { names: query.name.$in };
    }

    public async sampleFunctionToDemonstrateHowToDefineAJobFunction(job: unknown) {
      sails.log.info(`AgendaQueue:: sample function called by job: `);
      sails.log.info(JSON.stringify(job));
    }

    public every(jobName: string, interval: string, data: unknown = undefined, options: { timezone?: string; skipImmediate?: boolean; forkMode?: boolean } | undefined = undefined) {
      this.accepting();
      this.ensureRecurringScheduleSupported(jobName);
      return this.track(this.getAgendaForJobName(jobName).every(interval, jobName, this.toSerializableJobData(data), options));
    }

    public schedule(jobName: string, schedule: string, data: unknown = undefined) {
      this.accepting(true);
      this.ensureScheduleSupported(jobName, schedule, data);
      return this.track(this.getAgendaForJobName(jobName).schedule(schedule, jobName, this.toSerializableJobData(data)));
    }

    /**
     * MongoDB only: coalesce wake-ups per job name/key at the earliest requested time.
     * Preserve an existing pending job's original payload and lock. Callers must keep
     * changing work in durable state; later data does not replace the pending payload.
     * Running and completed deliveries allow a successor to be queued.
     */
    public async scheduleUnique(jobName: string, schedule: string | Date, data: Record<string, unknown>, deliveryKey: string): Promise<unknown> {
      this.accepting(true, true);
      await this.ensureQueueInitialized();
      this.accepting(true);
      return this.track(this.enqueueUnique(jobName, schedule, data, deliveryKey));
    }

    private async enqueueUnique(jobName: string, schedule: string | Date, data: Record<string, unknown>, deliveryKey: string): Promise<unknown> {
      if (this.getBackendForJobName(jobName) !== 'mongodb') {
        throw new AgendaQueueUnsupportedFeatureError(`AgendaQueue:: scheduleUnique() requires a MongoDB-backed job: '${jobName}'.`);
      }
      const agenda = this.getAgendaForJobName(jobName);
      const { MongoJobRepository } = await import('@agendajs/mongo-backend');
      const repository = agenda.db;
      if (!(repository instanceof MongoJobRepository)) {
        throw new AgendaQueueUnsupportedFeatureError('AgendaQueue:: Pending delivery uniqueness requires MongoJobRepository.');
      }
      const job = agenda.create(jobName, this.toSerializableJobData({ ...data, deliveryKey }))
        .schedule(schedule)
        // One-time Agenda jobs set nextRunAt=null when they start. Matching only pending
        // jobs avoids completed history suppressing future work, or a finishing worker
        // overwriting a reschedule. Never modify the existing pending job's lock or data.
        .unique({ 'data.deliveryKey': deliveryKey, nextRunAt: { $type: 'date' } }, { insertOnly: true });
      // save() replaces nextRunAt with the existing delivery's date, so capture the request first.
      const nextRunAt = job.attrs.nextRunAt;
      let saved: Job | undefined;
      try { saved = await job.save(); }
      catch (error) {
        // Concurrent upserts can race on the partial unique index. Also advance the winner
        // when this request needs an earlier delivery than the competing enqueue.
        if (!(error instanceof Error && 'code' in error && error.code === 11000 && error.message.includes('agenda_pending_delivery'))) throw error;
      }
      if (nextRunAt) {
        // This update cannot postpone work or revive a job that started between save and update.
        // Matching the key also handles an insert race without rewriting the winner's payload or lock.
        await repository.collection.updateOne({ name: jobName, 'data.deliveryKey': deliveryKey, nextRunAt: { $type: 'date', $gt: nextRunAt } }, {
          $min: { nextRunAt }
        });
      }
      return saved;
    }

    public async now(jobName: string, data: unknown = undefined) {
      this.accepting(true, true);
      await this.ensureQueueInitialized();
      if (this.readySeen && !this.closing && !(this.startupFailed && this.hasCompletionAdmission()) &&
        process.env.REDBOX_FIGSHARE_ADMIN !== 'true') {
        await this.handleReady();
      }
      return this.submitNow(jobName, data);
    }

    private async submitNow(jobName: string, data: unknown) {
      this.accepting(true);
      sails.log.verbose(`AgendaQueue:: Starting job: '${jobName}' now!`)
      const queuedJob = this.track(this.getAgendaForJobName(jobName).now(jobName, this.toSerializableJobData(data)));
      queuedJob.catch((e) => {
        sails.log.error(`AgendaQueue:: Failed to start job now: ${jobName}`);
        sails.log.error(e);
      });
      return await queuedJob;
    }

    public async jobs(query?: LegacyAgendaJobsQuery): Promise<JobsResult> {
      this.accepting();
      if (_.isNil(this.agendas.mongodb)) {
        throw new AgendaQueueUnsupportedFeatureError(
          'AgendaQueue:: jobs() is only supported when a MongoDB-backed agenda is configured.'
        );
      }
      if (this.queryTargetsSqsJobs(query)) {
        throw new AgendaQueueUnsupportedFeatureError('AgendaQueue:: jobs() is not supported for SQS-backed jobs.');
      }
      return await this.track(this.agendas.mongodb.queryJobs(this.toJobsQueryOptions(query)));
    }
  }
}

declare global {
  let AgendaQueueService: Services.AgendaQueue;
}
