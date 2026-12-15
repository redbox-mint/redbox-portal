import { getReferenceRepositories } from '../persistence/runtime';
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
import { Observable, firstValueFrom, from, of, switchMap } from 'rxjs';
import { Services as services } from '../CoreService';
import type { RecordTypeModel } from '../model/storage/RecordTypeModel';
import type { WorkflowStepModel } from '../model/storage/WorkflowStepModel';
import type { WorkflowDefinition } from '../persistence/reference/ReferenceRepositories';
import { collapseDuplicateDefinitions, createRefreshManagedDefinition } from './createRefreshManagedDefinition';


type RecordTypeLike = Partial<RecordTypeModel> & { id?: string; name?: string };

export namespace Services {
  /**
   * WorkflowSteps related functions...
   *
   * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
   *
   */
  export class WorkflowSteps extends services.Core.Service {

    protected override _exportedMethods: string[] = [
      'bootstrap',
      'create',
      'get',
      'getFirst',
      'getAllForRecordType',
      'getAllForRecordTypeIncludingHidden'
    ];

    public async bootstrap(recordTypes: RecordTypeLike[]): Promise<unknown[]> {
      const ids = recordTypes.flatMap(type => type.id ? [type.id] : []);
      if (!ids.length) return [];
      const { bootstrapAlways, refreshConfiguredDefinitions } = sails.config.appmode;
      // Only this brand's record types: form links are reconciled against this brand's forms.
      const { workflows: repository } = getReferenceRepositories();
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
            (refreshConfiguredDefinitions && !Object.hasOwn(sails.config.recordtype, type.name))) continue;
        for (const [name, definition] of Object.entries(sails.config.workflow[type.name] ?? {})) {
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
      return super.getObservable<WorkflowDefinition>(() => getReferenceRepositories().workflows.createDefinition({
        name: name,
        config: workflowConf,
        recordType: recordTypeId,
        starting: starting,
        hidden: hidden
      })).pipe(switchMap((created) => from(this.initialiseDashboardSettings(recordType).then(() => created))));
    }

    /**
     * Give a newly created stage its own dashboard settings once dashboard
     * configuration is initialised. During bootstrap the post-bootstrap pass
     * initialises every stage instead.
     */
    private async initialiseDashboardSettings(recordType: RecordTypeLike): Promise<void> {
      const brandId = (recordType as { branding?: unknown }).branding as string | { id?: string } | undefined;
      const id = typeof brandId === 'object' ? brandId?.id : brandId;
      if (!id || typeof DashboardConfigService === 'undefined' || !DashboardConfigService.isReady?.()) {
        return;
      }
      try {
        await DashboardConfigService.initialiseMissingTargets(BrandingService.getBrandById(String(id)));
      } catch (error) {
        this.logger.error('Could not initialise dashboard settings for a new workflow stage', error);
      }
    }

    public get(recordType: RecordTypeLike, name: string) {
      return super.getObservable(() => getReferenceRepositories().workflows.findByName(recordType.id as string, name));
    }

    public getAllForRecordType(recordType?: RecordTypeLike | null): Observable<WorkflowStepModel[]> {
      if (!recordType?.id) {
        this.logger.warn('WorkflowStepsService.getAllForRecordType called without a valid record type id');
        return of([] as WorkflowStepModel[]);
      }
      return super.getObservable<WorkflowStepModel[]>(() => getReferenceRepositories().workflows.listForRecordType(recordType.id as string, false));
    }

    /**
     * All stages including hidden ones. For administration and migration only;
     * ordinary dashboards keep using getAllForRecordType.
     */
    public getAllForRecordTypeIncludingHidden(recordType?: RecordTypeLike | null): Observable<WorkflowStepModel[]> {
      if (!recordType?.id) {
        return of([] as WorkflowStepModel[]);
      }
      return super.getObservable<WorkflowStepModel[]>(() => getReferenceRepositories().workflows.listForRecordType(recordType.id as string));
    }

    public getFirst(recordType: RecordTypeLike) {
      return super.getObservable(() => getReferenceRepositories().workflows.findStarting(recordType.id as string));
    }
  }
}

declare global {
  let WorkflowStepsService: Services.WorkflowSteps;
}
