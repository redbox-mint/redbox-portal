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
import type { ReferenceRepositories } from '../persistence/reference/ReferenceRepositories';
import { defer, firstValueFrom, map, Observable } from 'rxjs';
import {
  type RecordConcurrentModificationConfig,
  type RecordConcurrentModificationMode,
  resolveRecordConcurrentModificationConfig,
} from '@researchdatabox/sails-ng-common';
import type { RecordTypeDefinition } from '../config/recordtype.config';
import type { RecordTypeRepository } from '../persistence/reference/ReferenceRepositories';
import type { BrandingModel } from '../model/storage/BrandingModel';
import type { RecordTypeModel } from '../model/storage/RecordTypeModel';
import { assertStorageConcurrencyCapabilityForMode, type StorageCapabilityProvider } from '../RecordStorageConcurrency';
import {
  isRecordSchemaEnabled,
  type RecordSchemaConfigurationProblem,
  validateRecordTypeRecordSchemaConfig,
} from '../config/recordSchema.config';

export class RecordTypeRecordSchemaConfigurationError extends TypeError {
  public readonly problems: readonly RecordSchemaConfigurationProblem[];

  public constructor(problems: readonly RecordSchemaConfigurationProblem[]) {
    const first = problems[0];
    super(
      first
        ? `Invalid record-type record schema configuration at ${first.path}: ${first.reason}.`
        : 'Invalid record-type record schema configuration.',
    );
    this.name = 'RecordTypeRecordSchemaConfigurationError';
    this.problems = Object.freeze([...problems]);
  }
}

type PersistedRecordType = RecordTypeModel & { id: string; name: string; key?: string };
const recordTypeIdentity = new Set([
  'id',
  '_id',
  'name',
  'key',
  'branding',
  'createdAt',
  'updatedAt',
  'workflowSteps',
  'refreshManaged',
  'definitionSettings',
]);

// Keep physical persistence modules out of the core entry point until definitions are processed.
function recordTypeFields() {
  const { referenceFields }: typeof import('../persistence/reference/physical') = require(
    '../persistence/reference/physical',
  );
  return referenceFields.recordtype;
}

export type RecordTypeConfiguration =
  | (RecordTypeDefinition & { searchCore?: string })
  | (RecordTypeModel & { dashboard?: unknown });

export interface RecordTypesConfiguration {
  readonly appmode: { readonly bootstrapAlways?: boolean; readonly refreshConfiguredDefinitions?: boolean };
  readonly recordtype: Readonly<Record<string, RecordTypeConfiguration>>;
  readonly recordSchema?: unknown;
}

export interface RecordTypesDependencies {
  readonly dispatch?: Pick<
    RecordTypes,
    'create' | 'get' | 'assertConcurrentModificationCapability' | 'resolveConcurrentModificationPolicy'
  >;
  readonly workflows?: ReferenceRepositories['workflows'];
  readonly repository:
    & Pick<
      RecordTypeRepository,
      'listForBrand' | 'findByName' | 'createDefinition' | 'removeForBrand'
    >
    & Partial<RecordTypeRepository>;
  readonly config: RecordTypesConfiguration;
  readonly log: { debug(message: string): void; verbose(message: string): void };
  readonly storageCapability: () => StorageCapabilityProvider | undefined;
}

/** Record-type operations shared by standalone composition and the temporary legacy adapter. */
export class RecordTypes {
  private initializing?: Promise<void>;

  public constructor(private readonly dependencies: RecordTypesDependencies) {}

  /** Explicit, joined startup; bootstrap remains available for deliberate reloads. */
  public initialize(brand: Pick<BrandingModel, 'id'>): Promise<void> {
    return (this.initializing ??= this.bootstrap(brand).then(() => {}));
  }

  public async close(): Promise<void> {
    this.recordTypes = undefined;
  }

  /** Same lazy, single-result/error semantics as CoreService's repository wrapper. */
  private observe<T>(operation: () => Promise<unknown>): Observable<T> {
    let pending: Promise<T> | undefined;
    return defer(() => (pending ??= Promise.resolve().then(operation) as Promise<T>));
  }

  protected recordTypes: RecordTypeModel[] | undefined;

  public async bootstrap(defBrand: Pick<BrandingModel, 'id'>): Promise<RecordTypeModel[]> {
    const branding = defBrand.id;
    const repository = this.dependencies.repository;
    const workflows = this.dependencies.workflows;
    let recordTypes = ((await repository.listForBrand(branding)) ?? []) as unknown as PersistedRecordType[];
    const { bootstrapAlways, refreshConfiguredDefinitions } = this.dependencies.config.appmode;
    if (bootstrapAlways || refreshConfiguredDefinitions || !recordTypes.length) {
      const definitions = Object.entries(this.dependencies.config.recordtype).map(([name, config]) =>
        [name, this.configuredValues(name, config as unknown as RecordTypeModel)] as const
      );
      this.assertStrictStorageCapabilities(definitions.map(([, values]) => values));
      if (bootstrapAlways && !refreshConfiguredDefinitions) {
        await repository.removeForBrand(branding);
        recordTypes = [];
      }
      const refresh = refreshConfiguredDefinitions
        ? require('../services/createRefreshManagedDefinition') as typeof import('../services/createRefreshManagedDefinition')
        : undefined;
      if (refresh) {
        if (!repository.reviseDefinition) throw new Error('Record type refresh requires revision support.');
        recordTypes = await refresh.collapseDuplicateDefinitions(
          {
            removeDuplicate(id) {
              if (!repository.removeDuplicate) throw new Error('Record type duplicate removal is unavailable.');
              return repository.removeDuplicate(id);
            },
          },
          recordTypes,
          (row) => row.name,
          async (kept, removedIds) => {
            if (!workflows) throw new Error('Record type duplicate repair requires workflow support.');
            // Moving first could violate the partial unique index on managed steps.
            const steps = await workflows.listForRecordTypes([kept.id, ...removedIds]);
            const survivors = await refresh.collapseDuplicateDefinitions(workflows, steps, (step) => step.name);
            for (const step of survivors) {
              if (step.recordType !== kept.id && !await workflows.reviseDefinition(step.id, { recordType: kept.id })) {
                throw new Error('Workflow step disappeared during record type repair.');
              }
            }
          },
        );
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
      const existing = new Map(recordTypes.map((row) => [row.name, row]));
      const refreshed: PersistedRecordType[] = [];
      for (const [name, values] of definitions) {
        const row = existing.get(name);
        if (row) {
          if (!repository.reviseDefinition) throw new Error('Record type refresh requires revision support.');
          // Clear declared settings removed from config while preserving identity and associations.
          const declared = recordTypeFields();
          const changes = Object.fromEntries(
            Object.keys(row).filter((key) => !recordTypeIdentity.has(key) && Object.hasOwn(declared, key)).map(
              (key) => [
                key,
                declared[key].type === 'string' ? '' : null,
              ],
            ),
          );
          Object.assign(changes, values);
          const updated = Object.entries(changes).some(([key, value]) =>
              !isDeepStrictEqual(Reflect.get(row, key), value)
            )
            ? await repository.reviseDefinition(row.id, changes)
            : row;
          if (!updated) throw new Error(`Record type '${name}' disappeared during bootstrap.`);
          refreshed.push(updated as PersistedRecordType);
          existing.delete(name);
        } else {
          const created = refresh
            ? await refresh.createRefreshManagedDefinition(
              repository,
              { branding, name },
              values,
              () => repository.findByName(branding, name),
            )
            : await firstValueFrom((this.dependencies.dispatch ?? this).create(defBrand, name, values));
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

  public create(
    brand: Pick<BrandingModel, 'id'>,
    name: string,
    config: RecordTypeConfiguration | Partial<RecordTypeModel>,
  ): Observable<RecordTypeModel> {
    const values = this.configuredValues(name, config as Partial<RecordTypeModel>);
    return this.observe(
      () => this.dependencies.repository.createDefinition({ ...values, name, branding: brand.id }),
    );
  }

  public get(
    brand: Pick<BrandingModel, 'id'>,
    name: string,
    fields: string[] | null = null,
  ): Observable<RecordTypeModel> {
    return this.observe(() => this.dependencies.repository.findByName(brand.id, name, fields));
  }

  public getAll(brand: Pick<BrandingModel, 'id'>, fields: string[] | null = null): Observable<RecordTypeModel[]> {
    return this.observe(() => this.dependencies.repository.listForBrand(brand.id, fields));
  }

  public getAllCache(): RecordTypeModel[] | undefined {
    return this.recordTypes;
  }

  private assertRecordSchemaConfig(name: string, value: unknown): void {
    if (!isRecordSchemaEnabled(this.dependencies.config.recordSchema) || value === undefined) return;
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
      // Prisma's optional JSON decoder represents an absent stored override as null,
      // as does the record-validation boundary. Explicit config still validates above.
      this.assertRecordSchemaConfig(name, runtimeRecordType.recordSchema ?? undefined);
    }
  }

  private assertStrictStorageCapabilities(
    recordTypes: readonly Pick<RecordTypeModel, 'concurrentModification'>[],
  ): void {
    for (const recordType of recordTypes) {
      const policy = resolveRecordConcurrentModificationConfig(recordType.concurrentModification);
      (this.dependencies.dispatch ?? this).assertConcurrentModificationCapability(policy.mode);
    }
  }

  /** Used both at startup and again when a mutation resolves current policy. */
  public assertConcurrentModificationCapability(mode: RecordConcurrentModificationMode): void {
    assertStorageConcurrencyCapabilityForMode(mode, this.dependencies.storageCapability());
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
    brand: Pick<BrandingModel, 'id'>,
    name: string,
  ): Observable<RecordConcurrentModificationConfig> {
    return (this.dependencies.dispatch ?? this).get(brand, name, ['concurrentModification']).pipe(
      map((recordType) => {
        if (!recordType) {
          throw new Error(`Record type '${name}' could not be resolved for concurrency policy.`);
        }
        const policy = resolveRecordConcurrentModificationConfig(recordType.concurrentModification);
        (this.dependencies.dispatch ?? this).assertConcurrentModificationCapability(policy.mode);
        return policy;
      }),
    );
  }

  public resolveConcurrentModificationMode(
    brand: Pick<BrandingModel, 'id'>,
    name: string,
  ): Observable<RecordConcurrentModificationMode> {
    return (this.dependencies.dispatch ?? this).resolveConcurrentModificationPolicy(brand, name).pipe(
      map((policy) => policy.mode),
    );
  }
}
