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
import { Observable, firstValueFrom, map } from 'rxjs';
import {
  resolveRecordConcurrentModificationConfig,
  type RecordConcurrentModificationConfig,
  type RecordConcurrentModificationMode,
} from '@researchdatabox/sails-ng-common';
import { Services as services } from '../CoreService';
import { BrandingModel } from '../model/storage/BrandingModel';
import { RecordTypeModel } from '../model/storage/RecordTypeModel';
import { collapseDuplicateDefinitions, createRefreshManagedDefinition } from './createRefreshManagedDefinition';
import { assertStorageConcurrencyCapabilityForMode, type StorageCapabilityProvider } from '../RecordStorageConcurrency';
import {
  isRecordSchemaEnabled,
  validateRecordTypeRecordSchemaConfig,
  type RecordSchemaConfigurationProblem,
} from '../config/recordSchema.config';

export class RecordTypeRecordSchemaConfigurationError extends TypeError {
  public readonly problems: readonly RecordSchemaConfigurationProblem[];

  public constructor(problems: readonly RecordSchemaConfigurationProblem[]) {
    const first = problems[0];
    super(
      first
        ? `Invalid record-type record schema configuration at ${first.path}: ${first.reason}.`
        : 'Invalid record-type record schema configuration.'
    );
    this.name = 'RecordTypeRecordSchemaConfigurationError';
    this.problems = Object.freeze([...problems]);
  }
}

type PersistedRecordType = RecordTypeModel & { id: string; name: string; key?: string };
const recordTypeIdentity = new Set(['id', '_id', 'name', 'key', 'branding', 'createdAt', 'updatedAt', 'workflowSteps', 'refreshManaged', 'definitionSettings']);

// Keep physical persistence modules out of the core entry point until definitions are processed.
function recordTypeFields() {
  const { referenceFields }: typeof import('../persistence/reference/physical') = require('../persistence/reference/physical');
  return referenceFields.recordtype;
}

export namespace Services {
  /**
   * Record type definitions and concurrency policy.
   *
   * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
   *
   */
  export class RecordTypes extends services.Core.Service {
    protected override _exportedMethods: string[] = [
      'bootstrap',
      'create',
      'get',
      'getAll',
      'getAllCache',
      'assertConcurrentModificationCapability',
      'resolveConcurrentModificationMode',
      'resolveConcurrentModificationPolicy',
    ];

    protected recordTypes!: RecordTypeModel[];

    public async bootstrap(defBrand: BrandingModel): Promise<RecordTypeModel[]> {
      const branding = defBrand.id;
      const { recordTypes: repository, workflows } = getReferenceRepositories();
      let recordTypes = ((await repository.listForBrand(branding)) ?? []) as unknown as PersistedRecordType[];
      const { bootstrapAlways, refreshConfiguredDefinitions } = sails.config.appmode;
      if (bootstrapAlways || refreshConfiguredDefinitions || !recordTypes.length) {
        const definitions = Object.entries(sails.config.recordtype).map(([name, config]) =>
          [name, this.configuredValues(name, config as unknown as RecordTypeModel)] as const
        );
        this.assertStrictStorageCapabilities(definitions.map(([, values]) => values));
        if (bootstrapAlways && !refreshConfiguredDefinitions) {
          await repository.removeForBrand(branding);
          recordTypes = [];
        }
        if (refreshConfiguredDefinitions) {
          recordTypes = await collapseDuplicateDefinitions(repository, recordTypes, row => row.name, async (kept, removedIds) => {
            // Moving first could violate the partial unique index on managed steps.
            const steps = await workflows.listForRecordTypes([kept.id, ...removedIds]);
            const survivors = await collapseDuplicateDefinitions(workflows, steps, step => step.name);
            for (const step of survivors) {
              if (step.recordType !== kept.id && !await workflows.reviseDefinition(step.id, { recordType: kept.id })) {
                throw new Error('Workflow step disappeared during record type repair.');
              }
            }
          });
          // Repair a legacy winner after its duplicate releases the canonical key.
          // Check every survivor so an interrupted repair can finish on the next lift.
          for (const row of recordTypes) {
            const key = `${branding}_${row.name}`;
            if (row.key === key) continue;
            const updated = await repository.reviseDefinition(row.id, { key });
            if (!updated) throw new Error(`Record type '${row.name}' disappeared during key repair.`);
            Object.assign(row, updated);
          }
        }
        const existing = new Map(recordTypes.map(row => [row.name, row]));
        const refreshed: PersistedRecordType[] = [];
        for (const [name, values] of definitions) {
          const row = existing.get(name);
          if (row) {
            // Clear declared settings removed from config while preserving identity and associations.
            const declared = recordTypeFields();
            const changes = Object.fromEntries(
              Object.keys(row).filter(key => !recordTypeIdentity.has(key) && Object.hasOwn(declared, key)).map(key => [
                key, declared[key].type === 'string' ? '' : null,
              ])
            );
            Object.assign(changes, values);
            const updated = Object.entries(changes).some(([key, value]) => !isDeepStrictEqual(Reflect.get(row, key), value))
              ? await repository.reviseDefinition(row.id, changes)
              : row;
            if (!updated) throw new Error(`Record type '${name}' disappeared during bootstrap.`);
            refreshed.push(updated as PersistedRecordType);
            existing.delete(name);
          } else {
            const created = refreshConfiguredDefinitions
              ? await createRefreshManagedDefinition(repository, { branding, name }, values, () => repository.findByName(branding, name))
              : await firstValueFrom(this.create(defBrand, name, values));
            refreshed.push(created as unknown as PersistedRecordType);
          }
        }
        recordTypes = refreshConfiguredDefinitions ? [...refreshed, ...existing.values()] : refreshed;
      }
      this.assertRecordSchemaConfigs(recordTypes);
      this.assertStrictStorageCapabilities(recordTypes);
      this.recordTypes = recordTypes;
      return recordTypes;
    }

    private configuredValues(name: string, config: Partial<RecordTypeModel>) {
      this.assertRecordSchemaConfig(name, config.recordSchema);
      const declared = recordTypeFields();
      const fields: Record<string, unknown> = {};
      const definitionSettings = { ...config.definitionSettings };
      for (const [key, value] of Object.entries(config)) {
        if (recordTypeIdentity.has(key) || value === undefined) continue;
        if (Object.hasOwn(declared, key)) fields[key] = value;
        else definitionSettings[key] = value;
      }
      return {
        packageType: '',
        searchCore: 'default',
        searchable: true,
        ...fields,
        definitionSettings,
        concurrentModification: resolveRecordConcurrentModificationConfig(config.concurrentModification),
        recordSchema: config.recordSchema ?? {},
      };
    }

    public create(brand: BrandingModel, name: string, config: Partial<RecordTypeModel> & { dashboard?: unknown }): Observable<RecordTypeModel> {
      const values = this.configuredValues(name, config);
      return super.getObservable(
        () => getReferenceRepositories().recordTypes.createDefinition({ ...values, name, branding: brand.id })
      );
    }

    public get(brand: BrandingModel, name: string, fields: string[] | null = null): Observable<RecordTypeModel> {
      return super.getObservable(() => getReferenceRepositories().recordTypes.findByName(brand.id, name, fields));
    }

    public getAll(brand: BrandingModel, fields: string[] | null = null): Observable<RecordTypeModel[]> {
      return super.getObservable(() => getReferenceRepositories().recordTypes.listForBrand(brand.id, fields));
    }

    public getAllCache(): RecordTypeModel[] {
      return this.recordTypes;
    }

    private configuredStorageService(): StorageCapabilityProvider | undefined {
      const serviceName = String((sails.config.storage as { serviceName?: string } | undefined)?.serviceName ?? '');
      return serviceName ? (sails.services?.[serviceName] as StorageCapabilityProvider | undefined) : undefined;
    }

    private assertRecordSchemaConfig(name: string, value: unknown): void {
      if (!isRecordSchemaEnabled(sails.config.recordSchema) || value === undefined) return;
      const pathName = /^[A-Za-z0-9_-]{1,100}$/.test(name) ? name : 'unknown';
      const problems = validateRecordTypeRecordSchemaConfig(value, `recordtype.${pathName}.recordSchema`);
      if (problems.length > 0) {
        throw new RecordTypeRecordSchemaConfigurationError(problems);
      }
    }

    private assertRecordSchemaConfigs(recordTypes: readonly RecordTypeModel[]): void {
      for (const [index, recordType] of recordTypes.entries()) {
        const runtimeRecordType: { readonly name?: unknown; readonly recordSchema?: unknown } = recordType;
        const name = typeof runtimeRecordType.name === 'string' ? runtimeRecordType.name : `index-${index}`;
        this.assertRecordSchemaConfig(name, runtimeRecordType.recordSchema ?? undefined);
      }
    }

    private assertStrictStorageCapabilities(recordTypes: readonly Pick<RecordTypeModel, 'concurrentModification'>[]): void {
      for (const recordType of recordTypes) {
        const policy = resolveRecordConcurrentModificationConfig(recordType.concurrentModification);
        this.assertConcurrentModificationCapability(policy.mode);
      }
    }

    /** Used both at startup and again when a mutation resolves current policy. */
    public assertConcurrentModificationCapability(mode: RecordConcurrentModificationMode): void {
      assertStorageConcurrencyCapabilityForMode(mode, this.configuredStorageService());
    }

    /**
     * Resolve concurrency policy from the authoritative stored record type.
     *
     * This reads storage on every call, so an administrator's policy change
     * applies to existing records the next time one of their requests resolves
     * policy.  Request bodies, headers, and save candidates never reach this
     * boundary, and an unresolvable or malformed policy fails closed rather
     * than silently degrading to last-write-wins.
     */
    public resolveConcurrentModificationPolicy(
      brand: BrandingModel,
      name: string
    ): Observable<RecordConcurrentModificationConfig> {
      return this.get(brand, name, ['concurrentModification']).pipe(
        map(recordType => {
          if (!recordType) {
            throw new Error(`Record type '${name}' could not be resolved for concurrency policy.`);
          }
          const policy = resolveRecordConcurrentModificationConfig(recordType.concurrentModification);
          this.assertConcurrentModificationCapability(policy.mode);
          return policy;
        })
      );
    }

    public resolveConcurrentModificationMode(
      brand: BrandingModel,
      name: string
    ): Observable<RecordConcurrentModificationMode> {
      return this.resolveConcurrentModificationPolicy(brand, name).pipe(map(policy => policy.mode));
    }
  }
}

declare global {
  let RecordTypesService: Services.RecordTypes;
}
