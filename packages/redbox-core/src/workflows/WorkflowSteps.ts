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

import { type Observable, firstValueFrom, from, of } from 'rxjs';
import {
  collapseDuplicateDefinitions,
  createRefreshManagedDefinition,
  reviseIfChanged,
} from '../persistence/reference/DefinitionRefresh.js';
import { defer } from 'rxjs';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { ReferenceRepositories } from '../persistence/reference/ReferenceRepositories.js';
import type { WorkflowDefinition } from '../persistence/reference/ReferenceRepositories.js';
import type { RecordTypeModel } from '../model/storage/RecordTypeModel.js';
import type { WorkflowStepModel } from '../model/storage/WorkflowStepModel.js';

type RecordTypeLike = Partial<RecordTypeModel> & { id?: string; name?: string; branding?: string | { id?: string } };

export interface WorkflowStepsInput {
  readonly references: Pick<ReferenceRepositories, 'workflows'>;
  readonly config: {
    appmode: { bootstrapAlways?: boolean; refreshConfiguredDefinitions?: boolean };
    recordtype?: Readonly<Record<string, unknown>>;
    workflow: import('../config/workflow.config.js').WorkflowConfig;
  };
  readonly log: ILogger;
  readonly initialiseDashboardSettings: (type: RecordTypeLike) => Promise<void>;
}

export namespace Services {
  /**
   * WorkflowSteps related functions...
   *
   * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
   *
   */
  export class WorkflowSteps {
    public constructor(protected readonly input: WorkflowStepsInput) {}

    public async bootstrap(recordTypes: RecordTypeLike[]): Promise<WorkflowDefinition[]> {
      const store = this.input.references.workflows;
      const { appmode, workflow, recordtype } = this.input.config;
      const refresh = appmode.refreshConfiguredDefinitions;
      const ids = new Set(recordTypes.flatMap(type => (type.id ? [type.id] : [])));
      if (!ids.size) return [];
      let rows = (await Promise.all([...ids].map(id => store.listForRecordType(id)))).flat();
      const key = (row: Pick<WorkflowDefinition, 'name' | 'recordType'>) => JSON.stringify([row.recordType, row.name]);
      if (refresh) {
        rows = await collapseDuplicateDefinitions(rows, key, store.consolidate.bind(store));
      } else if (appmode.bootstrapAlways) {
        await store.removeAllForBootstrap();
        rows = [];
      } else if (rows.length) return rows;

      const existing = new Map(rows.map(row => [key(row), row]));
      const result: WorkflowDefinition[] = [];
      const startingTypes = new Set<string>();
      for (const type of recordTypes) {
        if (!type.id || !type.name || (refresh && recordtype && !Object.hasOwn(recordtype, type.name))) continue;
        const recordType = type.id;
        for (const [name, stage] of Object.entries(workflow[type.name] ?? {})) {
          const config = { ...stage.config, form: stage.config.form || 'generated-view-only' };
          const starting = stage.starting === true;
          const hidden = stage.hidden === true;
          if (starting) startingTypes.add(recordType);
          const identity = key({ recordType, name });
          const row = existing.get(identity);
          if (row) {
            result.push(await reviseIfChanged(row, { config, starting, hidden }, store.reviseDefinition.bind(store)));
            existing.delete(identity);
          } else if (refresh) {
            result.push(
              await createRefreshManagedDefinition(
                'workflowstep',
                recordType,
                name,
                { recordType, config, starting, hidden },
                store.createDefinition.bind(store),
                () => store.findByName(recordType, name)
              )
            );
          } else {
            result.push(await firstValueFrom(this.create(type, name, config, starting, hidden)));
          }
        }
      }
      for (const step of existing.values()) {
        result.push(
          step.starting && step.recordType && startingTypes.has(step.recordType)
            ? await reviseIfChanged(step, { starting: false }, store.reviseDefinition.bind(store))
            : step
        );
      }
      return result;
    }

    public create(
      recordType: RecordTypeLike,
      name: string,
      workflowConf: unknown,
      starting: boolean,
      hidden: boolean = false
    ) {
      const recordTypeId = recordType.id as string;
      return from(
        this.input.references.workflows
          .createDefinition({
            name: name,
            config: workflowConf,
            recordType: recordTypeId,
            starting: starting,
            hidden: hidden,
          })
          .then(async created => {
            await this.initialiseDashboardSettings(recordType);
            return created;
          })
      );
    }

    /**
     * Give a newly created stage its own dashboard settings once dashboard
     * configuration is initialised. During bootstrap the post-bootstrap pass
     * initialises every stage instead.
     */
    private async initialiseDashboardSettings(recordType: RecordTypeLike): Promise<void> {
      try {
        await this.input.initialiseDashboardSettings(recordType);
      } catch (_error) {
        this.input.log.error('Could not initialise dashboard settings for a new workflow stage');
      }
    }

    public get(recordType: RecordTypeLike, name: string) {
      return defer(() => this.input.references.workflows.findByName(recordType.id as string, name));
    }

    public getAllForRecordType(recordType?: RecordTypeLike | null): Observable<WorkflowStepModel[]> {
      if (!recordType?.id) {
        this.input.log.warn('this.input.workflowSteps.getAllForRecordType called without a valid record type id');
        return of([] as WorkflowStepModel[]);
      }
      return defer(
        async () =>
          (await this.input.references.workflows.listForRecordType(
            recordType.id as string,
            false
          )) as unknown as WorkflowStepModel[]
      );
    }

    /**
     * All stages including hidden ones. For administration and migration only;
     * ordinary dashboards keep using getAllForRecordType.
     */
    public getAllForRecordTypeIncludingHidden(recordType?: RecordTypeLike | null): Observable<WorkflowStepModel[]> {
      if (!recordType?.id) {
        return of([] as WorkflowStepModel[]);
      }
      return defer(
        async () =>
          (await this.input.references.workflows.listForRecordType(
            recordType.id as string
          )) as unknown as WorkflowStepModel[]
      );
    }

    public getFirst(recordType: RecordTypeLike) {
      return defer(() => this.input.references.workflows.findStarting(recordType.id as string));
    }
  }
}
