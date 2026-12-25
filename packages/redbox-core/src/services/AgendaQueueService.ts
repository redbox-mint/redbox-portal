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

import { mongoDatabase, mongoResourceDatabase, registerPersistenceResource } from '../persistence/runtime';
import { drainHttpRequests, hasActiveHttpRequest } from '../middleware/requestLifetime';
import { Services as services } from '../CoreService';

import * as _ from 'lodash';
import type { AgendaJobDefinition, AgendaQueueOptions } from '../config/agendaQueue.config';
import type { AgendaBackend } from 'agenda';
import type { Db } from 'mongodb';
import { AgendaQueue as Engine, QueueDrainingError, type AgendaJobHandler } from '../queues/AgendaQueue';
import { inspectAgendaIndexes } from '../queues/indexes';
export { AgendaQueueUnsupportedFeatureError } from '../queues/AgendaQueue';

class QueueShim extends services.Core.Service {
  constructor(queue: Engine, methods: string[]) {
    super();
    this._exportedMethods = methods;
    // Core.Service also exports inherited functions to the integration harness.
    if (process.env.sails_redbox__mochaTesting === 'true') {
      const all = new Set(methods);
      for (
        let proto = Object.getPrototypeOf(queue);
        proto && proto !== Object.prototype;
        proto = Object.getPrototypeOf(proto)
      ) {
        for (const key of Object.getOwnPropertyNames(proto))
          if (
            key !== 'constructor' &&
            key !== 'exports' &&
            typeof Object.getOwnPropertyDescriptor(proto, key)?.value === 'function'
          )
            all.add(key);
      }
      methods = [...all];
    }
    for (const key of methods) Reflect.set(this, key, Reflect.get(queue, key).bind(queue));
  }
}

export namespace Services {
  export class AgendaQueue extends Engine {
    protected override readonly compatibility = true;
    protected override readonly jobsPath = 'sails.config.agendaQueue.jobs';
    private resourceRegistered = false;
    private shutdownRegistered = false;
    private readySeen = false;
    private readonly capture: { app?: Sails.Application };
    constructor() {
      const capture: { app?: Sails.Application } = {};
      const app = () => capture.app ?? sails;
      super({
        get owner() {
          return app();
        },
        get config() {
          return app().config.agendaQueue;
        },
        get log() {
          return app().log;
        },
        handler: name => _.get(app().services, name) as unknown as AgendaJobHandler | undefined,
        hasAcceptedRequest: () => !!capture.app && hasActiveHttpRequest(capture.app),
        drainRequests: () => (capture.app ? drainHttpRequests(capture.app) : Promise.resolve()),
        runAcceptedWork: work => work(),
      });
      this.capture = capture;
    }
    public exports() {
      return new QueueShim(this, this._exportedMethods).exports();
    }
    protected _exportedMethods: string[] = [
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
    public async init() {
      if (this.resourceRegistered && (this.closing || this.startupFailed))
        throw new Error('Finish AgendaQueue cleanup before initialization.');
      this.closing = false;
      this.startupFailed = false;
      this.completionAdmission = true;

      if (typeof sails === 'undefined' || typeof sails.on !== 'function') return;
      const app = sails;
      app.on('ready', async () => {
        try {
          await this.handleReady();
        } catch (error) {
          // Sails emits ready without awaiting async listeners.
          if (!(error instanceof QueueDrainingError && this.closing))
            app.log.error('AgendaQueue:: Failed to initialize queue at Sails ready:');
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

      await this.startProcessors();
      await this.runConfiguredStartupSchedules(this.normalizeJobDefinitions(this.input.config.jobs));
    }

    protected override beforeNow() {
      if (
        this.readySeen &&
        !this.closing &&
        !(this.startupFailed && this.hasCompletionAdmission()) &&
        process.env.REDBOX_FIGSHARE_ADMIN !== 'true'
      ) {
        return this.handleReady();
      }
      return undefined;
    }
    protected override registerOwner() {
      if (!this.resourceRegistered) {
        const app = sails;

        this.capture.app = app;
        const resource = {
          drain: () => this.drainWorkers(),
          close: async () => {
            await this.close();
            this.capture.app = undefined;
            this.resourceRegistered = false;
          },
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
                if (previous) previous(error => (error ? reject(error) : resolve()));
                else resolve();
              });
            })();
            void this.withDrainDeadline(shutdown).then(() => callback(), callback);
          };
          this.shutdownRegistered = true;
        }
        this.resourceRegistered = true;
      }
    }
    protected override missingHandler(job: AgendaJobDefinition) {
      this.input.log.error(
        `AgendaQueue:: Job name: ${job.name.slice(0, 128)}'s service function not found: ${job.fnName?.slice(0, 128)}`
      );
    }
    protected override database() {
      return mongoDatabase(this.input.owner, 'mongodb');
    }
    protected override async prepareBackends(dbManager: Db | undefined, queueOptions: AgendaQueueOptions) {
      if (this.agendas.mongodb && dbManager) {
        try {
          await this.createMongoIndexes(dbManager, queueOptions);
        } catch {
          this.input.owner.log.warn('AgendaQueue:: Auxiliary index setup failed; queue remains available:');
        }
      }
    }
    protected override async createMongoBackend(dbManager: Db, options: AgendaQueueOptions): Promise<AgendaBackend> {
      const { MongoBackend } = await import('@agendajs/mongo-backend');
      // All queue addresses borrow app-owned transport; history retains
      // its established application-database routing.
      const datastoreUrl = _.get(this.input.owner.config, 'datastores.mongodb.url');
      const address = options.db || (typeof datastoreUrl === 'string' ? datastoreUrl : undefined);
      const queueDb = address
        ? await mongoResourceDatabase(this.input.owner, 'agenda', {
            mongoUrl: address,
            mongoOptions: {
              socketTimeoutMS: 30000,
              waitQueueTimeoutMS: 30000,
              ...options.mongoOptions,
              serverSelectionTimeoutMS: this.getConnectionTimeoutMs(options),
              connectTimeoutMS: this.getConnectionTimeoutMs(options),
            },
          })
        : dbManager;
      // Use the same borrowed database and collection as the backend. A failed DDL
      // attempt must not allocate an Agenda instance or retain a release callback.
      const collectionName = options.collection || 'agendaJobs';

      // Existing installations may have registered equivalent constraints under local names.
      const reports = await inspectAgendaIndexes(queueDb, collectionName);
      if (
        reports.some(
          r => r.index === 'conflicting' && ['agenda_pending_delivery', 'agenda_registered_single'].includes(r.name)
        )
      )
        throw new Error('AgendaQueue:: Conflicting queue uniqueness constraints.');
      const pending = reports.find(r => r.name === 'agenda_pending_delivery');
      if (pending?.physicalName) this.pendingIndex = pending.physicalName;
      else {
        await queueDb.collection(collectionName).createIndex(
          { name: 1, 'data.deliveryKey': 1 },
          {
            name: 'agenda_pending_delivery',
            unique: true,
            timeoutMS: 0,
            maxTimeMS: 0,
            partialFilterExpression: { 'data.deliveryKey': { $type: 'string' }, nextRunAt: { $type: 'date' } },
          }
        );

        this.pendingIndex = 'agenda_pending_delivery';
      }
      if (!reports.some(r => r.name === 'agenda_registered_single' && r.physicalName))
        // Older backends could insert several single jobs for one name. Only
        // constrain new inserts so those rows never block queue startup.
        await queueDb.collection(collectionName).createIndex(
          { name: 1, type: 1 },
          {
            name: 'agenda_registered_single',
            unique: true,
            timeoutMS: 0,
            maxTimeMS: 0,
            partialFilterExpression: { type: 'single', redboxRegistered: true },
          }
        );

      return new MongoBackend({
        mongo: queueDb,
        collection: collectionName,
        ensureIndex: !reports.some(r => r.name === 'findAndLockNextJobIndex' && r.physicalName),
      });
    }
    private async createMongoIndexes(db: Db, options: AgendaQueueOptions) {
      const collection = options.collection || 'agendaJobs';
      const reports = await inspectAgendaIndexes(db, collection);
      const indexBuildOptions = { timeoutMS: 0, socketTimeoutMS: 0, maxTimeMS: 0 };
      // A canonical create on an equivalent alias fails with IndexOptionsConflict
      // and would prevent the other auxiliary index from being installed.
      for (const direction of [1, -1] as const) {
        const name = `name_${direction}_disabled_${direction}_lockedAt_${direction}_nextRunAt_${direction}`;
        if (reports.some(r => r.name === name && r.physicalName)) continue;
        await db
          .collection(collection)
          .createIndex(
            { name: direction, disabled: direction, lockedAt: direction, nextRunAt: direction },
            indexBuildOptions
          );
      }
    }
  }
}

declare global {
  let AgendaQueueService: Services.AgendaQueue;
}
