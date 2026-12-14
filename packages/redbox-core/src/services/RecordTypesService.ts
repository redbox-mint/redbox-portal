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
import { recordTypeKey, RecordTypeWLDef } from '../waterline-models/RecordType';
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

const recordTypeSettingNames = new Set(Object.keys(RecordTypeWLDef.attributes).filter(key => !recordTypeIdentity.has(key)));

export namespace Services {
  /**
   * WorkflowSteps related functions...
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
      let recordTypes = ((await RecordType.find({ branding })) ?? []) as unknown as PersistedRecordType[];
      const { bootstrapAlways, refreshConfiguredDefinitions } = sails.config.appmode;
      if (bootstrapAlways || refreshConfiguredDefinitions || !recordTypes.length) {
        const definitions = Object.entries(sails.config.recordtype).map(([name, config]) =>
          [name, this.configuredValues(name, config as unknown as RecordTypeModel)] as const
        );
        this.assertStrictStorageCapabilities(definitions.map(([, values]) => values));
        if (bootstrapAlways && !refreshConfiguredDefinitions) {
          await RecordType.destroy({ branding });
          recordTypes = [];
        }
        if (refreshConfiguredDefinitions) {
          recordTypes = await collapseDuplicateDefinitions(RecordType, recordTypes, row => row.name, async (kept, removedIds) => {
            await WorkflowStep.update({ recordType: { in: removedIds } }).set({ recordType: kept.id });
          });
          // Repair a legacy winner after its duplicate releases the canonical key.
          // Check every survivor so an interrupted repair can finish on the next lift.
          for (const row of recordTypes) {
            const key = recordTypeKey(branding, row.name);
            if (row.key === key) continue;
            const updated = await RecordType.updateOne({ id: row.id }).set({ key });
            if (!updated) throw new Error(`Record type '${row.name}' disappeared during key repair.`);
            row.key = key;
          }
        }
        const existing = new Map(recordTypes.map(row => [row.name, row]));
        const refreshed: PersistedRecordType[] = [];
        for (const [name, values] of definitions) {
          const row = existing.get(name);
          if (row) {
            // Clear declared settings removed from config while preserving identity and associations.
            const changes = Object.fromEntries(
              Object.keys(row).filter(key => recordTypeSettingNames.has(key)).map(key => [
                key, RecordTypeWLDef.attributes[key].type === 'string' ? '' : null,
              ])
            );
            Object.assign(changes, values);
            const updated = Object.entries(changes).some(([key, value]) => !isDeepStrictEqual(Reflect.get(row, key), value))
              ? await RecordType.updateOne({ id: row.id }).set(changes)
              : row;
            if (!updated) throw new Error(`Record type '${name}' disappeared during bootstrap.`);
            refreshed.push(updated as PersistedRecordType);
            existing.delete(name);
          } else {
            const created = refreshConfiguredDefinitions
              ? await createRefreshManagedDefinition(RecordType, { branding, name }, values)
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
      const fields: Record<string, unknown> = {};
      const definitionSettings = { ...config.definitionSettings };
      for (const [key, value] of Object.entries(config)) {
        if (recordTypeIdentity.has(key) || value === undefined) continue;
        if (recordTypeSettingNames.has(key)) fields[key] = value;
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
      return super.getObservable(
        RecordType.create({ ...this.configuredValues(name, config), name, branding: brand.id }).fetch()
      );
    }

    public get(brand: BrandingModel, name: string, fields: string[] | null = null): Observable<RecordTypeModel> {
      const rows = super.getObservable<RecordTypeModel>(RecordType.findOne({ where: { branding: brand.id, name } }));
      return fields ? rows.pipe(map(row => this.project(row, fields))) : rows;
    }

    public getAll(brand: BrandingModel, fields: string[] | null = null): Observable<RecordTypeModel[]> {
      const rows = super.getObservable<RecordTypeModel[]>(RecordType.find({ where: { branding: brand.id } }));
      return fields ? rows.pipe(map(types => types.map(row => this.project(row, fields)))) : rows;
    }

    private project(row: RecordTypeModel, fields: readonly string[]): RecordTypeModel {
      // Waterline disables select on schemaless models, which retain persisted hook attributes.
      if (!row) return row;
      // Waterline's ['*'] selects every attribute.
      if (fields.length === 1 && fields[0] === '*') return row;
      const selected = new Set(['id', ...fields]);
      return Object.fromEntries(Object.entries(row).filter(([name]) => selected.has(name))) as RecordTypeModel;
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
