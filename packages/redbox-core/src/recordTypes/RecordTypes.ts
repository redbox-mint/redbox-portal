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

import {
  collapseDuplicateDefinitions,
  createRefreshManagedDefinition,
  reviseIfChanged,
} from '../persistence/reference/DefinitionRefresh.js';
import type { BrandedDefinition, DefinitionValues } from '../persistence/reference/ReferenceRepositories.js';
import { type Observable, defer, map } from 'rxjs';
import {
  resolveRecordConcurrentModificationConfig,
  type RecordConcurrentModificationConfig,
  type RecordConcurrentModificationMode,
} from '@researchdatabox/sails-ng-common';
import type { RecordTypeDefinition } from '../config/recordtype.config.js';
import type { RecordTypeRepository } from '../persistence/reference/ReferenceRepositories.js';
import type { BrandingModel } from '../model/storage/BrandingModel.js';
import type { RecordTypeModel } from '../model/storage/RecordTypeModel.js';
import {
  assertStorageConcurrencyCapabilityForMode,
  type StorageCapabilityProvider,
} from '../RecordStorageConcurrency.js';
import {
  isRecordSchemaEnabled,
  validateRecordTypeRecordSchemaConfig,
  type RecordSchemaConfigurationProblem,
} from '../config/recordSchema.config.js';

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

export type RecordTypeConfiguration =
  (RecordTypeDefinition & { searchCore?: string }) | (RecordTypeModel & { dashboard?: unknown });

export interface RecordTypesConfiguration {
  readonly appmode: { readonly bootstrapAlways?: boolean; readonly refreshConfiguredDefinitions?: boolean };
  readonly recordtype: Readonly<Record<string, RecordTypeConfiguration>>;
  readonly recordSchema?: unknown;
}

export interface RecordTypesDependencies {
  readonly repository: Pick<
    RecordTypeRepository,
    'listForBrand' | 'findByName' | 'createDefinition' | 'removeForBrand'
  > &
    Partial<Pick<RecordTypeRepository, 'consolidate' | 'reviseDefinition'>>;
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
    const { repository, config } = this.dependencies;
    const { bootstrapAlways, refreshConfiguredDefinitions: refresh } = config.appmode;
    const branding = defBrand.id;
    let rows = (await repository.listForBrand(branding)) ?? [];
    if (refresh || bootstrapAlways || !rows.length) {
      const definitions = Object.entries(config.recordtype).map(
        ([name, settings]) => [name, this.configuredValues(name, settings)] as const
      );
      for (const [, values] of definitions)
        this.assertConcurrentModificationCapability(values.concurrentModification.mode);
      if (refresh) {
        if (!repository.consolidate || !repository.reviseDefinition)
          throw new Error('Definition refresh is unavailable.');
        rows = await collapseDuplicateDefinitions(rows, row => row.name, repository.consolidate);
        for (const row of rows) {
          const key = branding + '_' + row.name;
          if (row.key !== key) Object.assign(row, await reviseIfChanged(row, { key }, repository.reviseDefinition));
        }
      } else if (bootstrapAlways) {
        await repository.removeForBrand(branding);
        rows = [];
      }
      const remaining = new Map(rows.map(row => [row.name, row]));
      const configured: BrandedDefinition[] = [];
      for (const [name, values] of definitions) {
        const row = remaining.get(name);
        if (row) {
          configured.push(await reviseIfChanged(row, values, repository.reviseDefinition!));
          remaining.delete(name);
        } else {
          const input = { ...values, name, branding };
          configured.push(
            refresh
              ? await createRefreshManagedDefinition(
                  'recordtype',
                  branding,
                  name,
                  input,
                  repository.createDefinition,
                  () => repository.findByName(branding, name)
                )
              : await repository.createDefinition(input)
          );
        }
      }
      rows = [...configured, ...remaining.values()];
    }
    const types = rows as unknown as RecordTypeModel[];
    this.assertRecordSchemaConfigs(types);
    this.assertStrictStorageCapabilities(types);
    this.recordTypes = types;
    return types;
  }

  private configuredValues(name: string, config: RecordTypeConfiguration) {
    this.assertRecordSchemaConfig(name, config.recordSchema);
    // Explicit defaults clear settings removed from configuration on an in-place refresh.
    const values: DefinitionValues = {
      packageType: '',
      packageName: '',
      searchCore: 'default',
      searchable: true,
      searchFilters: null,
      hooks: null,
      transferResponsibility: null,
      relatedTo: null,
      dashboard: null,
      recordValidation: null,
      deleteRoles: null,
      workflowGuards: null,
      integrationStatus: null,
    };
    const definitionSettings: DefinitionValues = 'definitionSettings' in config ? { ...config.definitionSettings } : {};
    const reserved = new Set([
      'name',
      'branding',
      'id',
      '_id',
      'createdAt',
      'updatedAt',
      'key',
      'refreshManaged',
      'workflowSteps',
      'definitionSettings',
      'concurrentModification',
      'recordSchema',
    ]);
    for (const [key, value] of Object.entries(config)) {
      if (reserved.has(key) || value === undefined) continue;
      if (Object.hasOwn(values, key)) values[key] = value;
      else Object.defineProperty(definitionSettings, key, { value, enumerable: true, configurable: true });
    }
    return {
      ...values,
      definitionSettings,
      recordSchema: config.recordSchema ?? {},
      concurrentModification: resolveRecordConcurrentModificationConfig(config.concurrentModification),
    };
  }

  public create(
    brand: Pick<BrandingModel, 'id'>,
    name: string,
    config: RecordTypeConfiguration
  ): Observable<RecordTypeModel> {
    const values = this.configuredValues(name, config);
    return this.observe(() => this.dependencies.repository.createDefinition({ ...values, name, branding: brand.id }));
  }

  public get(
    brand: Pick<BrandingModel, 'id'>,
    name: string,
    fields: string[] | null = null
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

  private assertStrictStorageCapabilities(recordTypes: RecordTypeModel[]): void {
    for (const recordType of recordTypes) {
      const policy = resolveRecordConcurrentModificationConfig(recordType.concurrentModification);
      this.assertConcurrentModificationCapability(policy.mode);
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
    brand: Pick<BrandingModel, 'id'>,
    name: string
  ): Observable<RecordConcurrentModificationMode> {
    return this.resolveConcurrentModificationPolicy(brand, name).pipe(map(policy => policy.mode));
  }
}
