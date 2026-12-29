import { defer } from 'rxjs';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { ReferenceRepositories } from '../persistence/reference/ReferenceRepositories';

export interface WorkflowStepsInput {
  readonly references: Pick<ReferenceRepositories, 'workflows'>;
  readonly config: {
    appmode: Pick<import('../config/appmode.config').AppModeConfig, 'bootstrapAlways' | 'refreshConfiguredDefinitions'>;
    recordtype: Readonly<Record<string, unknown>>;
    workflow: import('../config/workflow.config').WorkflowConfig;
  };
  readonly log: ILogger;
  initialiseDashboardSettings(type: RecordTypeLike): Promise<void>;
}
// Copyright (c) 2017 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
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

import { isDeepStrictEqual } from 'node:util';
import { Observable, firstValueFrom, of } from 'rxjs';

import type { RecordTypeModel } from '../model/storage/RecordTypeModel';
import type { WorkflowStepModel } from '../model/storage/WorkflowStepModel';
import type { WorkflowDefinition } from '../persistence/reference/ReferenceRepositories';
import { collapseDuplicateDefinitions, createRefreshManagedDefinition } from '../services/createRefreshManagedDefinition';

type RecordTypeLike = Partial<RecordTypeModel> & { id?: string; name?: string };

export namespace Services {
  /**
   * WorkflowSteps related functions...
   *
   * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
   *
   */
  export class WorkflowSteps {
    constructor(protected readonly input: WorkflowStepsInput) {}
    protected getObservable<T>(operation: () => Promise<T>): Observable<T> {
      let pending: Promise<T> | undefined;
      return defer(() => (pending ??= Promise.resolve().then(operation)));
    }

    public async bootstrap(recordTypes: RecordTypeLike[]): Promise<unknown[]> {
      const ids = recordTypes.flatMap(type => type.id ? [type.id] : []);
      if (!ids.length) return [];
      const { bootstrapAlways, refreshConfiguredDefinitions } = this.input.config.appmode;
      // Only this brand's record types: form links are reconciled against this brand's forms.
      const { workflows: repository } = this.input.references;
      let workflows = await repository.listForRecordTypes(ids);
      if (bootstrapAlways && !refreshConfiguredDefinitions) {
        await repository.removeAllForBootstrap();
        workflows = [];
      }
      if (!bootstrapAlways && !refreshConfiguredDefinitions && workflows.length) return workflows;
      if (refreshConfiguredDefinitions) {
        // Records hold stage names, so duplicate stages need no repointing.
        workflows = await collapseDuplicateDefinitions(repository, workflows, row => JSON.stringify([String(row.recordType), row.name]));
      }

      const existing = new Map(workflows.map(row => [JSON.stringify([row.recordType, row.name]), row]));
      const refreshed: WorkflowDefinition[] = [];
      const refreshedStartingTypes = new Set<string>();
      for (const type of recordTypes) {
        if (!type.id || !type.name ||
            (refreshConfiguredDefinitions && !Object.hasOwn(this.input.config.recordtype, type.name))) continue;
        for (const [name, definition] of Object.entries(this.input.config.workflow[type.name] ?? {})) {
          const config = { ...definition.config, form: definition.config.form || 'generated-view-only' };
          const starting = definition.starting === true;
          const hidden = definition.hidden === true;
          if (starting) refreshedStartingTypes.add(type.id);
          const recordType = type.id;
          const key = JSON.stringify([recordType, name]);
          const row = existing.get(key);
          const values = { config, starting, hidden };
          if (!row) {
            const created = refreshConfiguredDefinitions
              ? await createRefreshManagedDefinition(repository, { recordType, name }, values, () => repository.findByName(recordType, name))
              : await firstValueFrom(this.create(type, name, config, starting, hidden));
            refreshed.push(created);
            continue;
          }
          const changed = !isDeepStrictEqual(row.config, config) || row.starting !== starting || row.hidden !== hidden;
          const updated = changed ? await repository.reviseDefinition(row.id, values) : row;
          if (!updated) throw new Error(`Workflow stage '${type.name}/${name}' disappeared during bootstrap.`);
          refreshed.push(updated);
          existing.delete(key);
        }
      }
      const historical = [...existing.values()];
      if (refreshConfiguredDefinitions) {
        for (const step of historical) {
          if (step.starting && refreshedStartingTypes.has(String(step.recordType))) {
            // A retired starting step must not compete with its configured successor.
            await repository.reviseDefinition(step.id, { starting: false });
            step.starting = false;
          }
        }
        return [...refreshed, ...historical];
      }
      return refreshed;
    }

    public create(recordType: RecordTypeLike, name: string, workflowConf: unknown, starting: boolean, hidden: boolean = false) {
      const recordTypeId = recordType.id as string;
      return this.getObservable<WorkflowDefinition>(async () => {
        const created = await this.input.references.workflows.createDefinition({
          name: name,
          config: workflowConf,
          recordType: recordTypeId,
          starting: starting,
          hidden: hidden
        });
        await this.initialiseDashboardSettings(recordType);
        return created;
      });
    }

    /**
     * Give a newly created stage its own dashboard settings once dashboard
     * configuration is initialised. During bootstrap the post-bootstrap pass
     * initialises every stage instead.
     */
    private async initialiseDashboardSettings(recordType: RecordTypeLike): Promise<void> {
      try {
        await this.input.initialiseDashboardSettings(recordType);
      } catch {
        this.input.log.error('Could not initialise dashboard settings for a new workflow stage');
      }
    }

    public get(recordType: RecordTypeLike, name: string) {
      return this.getObservable(() => this.input.references.workflows.findByName(recordType.id as string, name));
    }

    public getAllForRecordType(recordType?: RecordTypeLike | null): Observable<WorkflowStepModel[]> {
      if (!recordType?.id) {
        this.input.log.warn('WorkflowStepsService.getAllForRecordType called without a valid record type id');
        return of([] as WorkflowStepModel[]);
      }
      return this.getObservable(() => this.input.references.workflows.listForRecordType(recordType.id as string, false)) as unknown as Observable<WorkflowStepModel[]>;
    }

    /**
     * All stages including hidden ones. For administration and migration only;
     * ordinary dashboards keep using getAllForRecordType.
     */
    public getAllForRecordTypeIncludingHidden(recordType?: RecordTypeLike | null): Observable<WorkflowStepModel[]> {
      if (!recordType?.id) {
        return of([] as WorkflowStepModel[]);
      }
      return this.getObservable(() => this.input.references.workflows.listForRecordType(recordType.id as string)) as unknown as Observable<WorkflowStepModel[]>;
    }

    public getFirst(recordType: RecordTypeLike) {
      return this.getObservable(() => this.input.references.workflows.findStarting(recordType.id as string));
    }
  }
}
