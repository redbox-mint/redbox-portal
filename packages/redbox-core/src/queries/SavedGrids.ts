import { InvalidReadSchemaScopeError, type ReadSchemaScope } from '../record-graphql/schema-scope';
import type { ExplorerQueryAuthor } from '@researchdatabox/sails-ng-common';
import { firstValueFrom } from 'rxjs';
import { z } from 'zod';
import { Kind, parse, visit } from 'graphql';
import type { ReadCaller } from '../record-graphql/read-record';
import type { Services as Graphql } from '../record-graphql/RecordGraphql';
import type { Forms } from '../forms/Forms';
import type { RecordTypes } from '../recordTypes';
import type { Services as Workflows } from '../workflows/WorkflowSteps';
import type { SavedGridRepository } from '../persistence/saved-grid/SavedGridRepository';
import { recordGridFilter, recordGridSort } from '@researchdatabox/sails-ng-common';
import {
  savedGridDefinition,
  type SavedGridDefinition,
  listSavedGrids, readSavedGrid, presentSavedGrid,
  SavedGridError,
  type SavedGridScope,
  type SavedGridListOptions,
} from './savedGrid';

function author(caller: SavedGridCaller): ExplorerQueryAuthor | undefined {
  const user = caller?.user;
  return typeof user?.username === 'string'
    ? { username: user.username, displayName: String(user.displayName || user.name || user.username) }
    : undefined;
}
type SavedGridCaller = ReadCaller;
const discovery = z.object({
  data: z.object({
    recordFields: z.object({
      fields: z.array(
        z.object({
          id: z.string(),
          scalarType: z.string(),
          selectable: z.boolean(),
          repeating: z.boolean(),
          cardinality: z.enum(['SCALAR', 'LIST']),
          filterable: z.boolean(),
          availableInAllVariants: z.boolean(),
          operators: z.array(z.string()),
          sortable: z.boolean(),
        })
      ),
    }),
  }),
});
const discoveryQuery = `query SavedGridFields($type: String!, $stages: [String!]) {
  recordFields(recordType: $type, workflowStages: $stages) {
    fields { id scalarType selectable repeating cardinality filterable availableInAllVariants operators sortable }
  }
}`;


export interface SavedGridPorts {
  repository(): SavedGridRepository;
  graph(): Pick<Graphql.RecordGraphql, 'execute' | 'describeReadSchema'> | undefined;
  readonly types: Pick<RecordTypes, 'get'>;
  readonly workflows: Pick<Workflows.WorkflowSteps, 'getAllForRecordTypeIncludingHidden'>;
  readonly forms: Pick<Forms, 'listForms'>;
}

export class SavedGrids {
  constructor(private readonly ports: SavedGridPorts) {}

  // Only the comparison host records its legacy service chronicle.
  protected schemaFailure(_scope: ReadSchemaScope | undefined, _error: unknown): void {}

  public async list(scope: SavedGridScope, after?: string, options: SavedGridListOptions = {}) {
    return listSavedGrids(this.ports.repository, scope, after, options);
  }
  /** Discover variants without compiling/enumerating their fields. The parent's recordFields
   * resolver builds the entire field catalogue even for a variants-only selection. */
  public async stages(caller: SavedGridCaller, recordType: string): Promise<{ stages: string[] }> {
    const type = await firstValueFrom(this.ports.types.get(caller.brand, recordType));
    if (!type) throw new SavedGridError(404, 'schema-changed');
    const [steps, forms] = await Promise.all([
      firstValueFrom(this.ports.workflows.getAllForRecordTypeIncludingHidden(type)),
      firstValueFrom(this.ports.forms.listForms(caller.brand.id)),
    ]);
    if (steps.length > 100 || forms.length > 1000) throw new SavedGridError(413, 'catalogue-limit');
    const formNames = new Set(
      forms
        .filter(form => {
          const brand =
            typeof form.branding === 'object' && form.branding !== null ? form.branding.id : form.branding;
          return String(brand) === String(caller.brand.id) && !!form.configuration;
        })
        .map(form => form.name)
    );
    const stages = new Set<string>();
    for (const step of steps) {
      const config: unknown = step.config;
      if (!config || typeof config !== 'object' || !formNames.has(Reflect.get(config, 'form'))) continue;
      const workflow: unknown = Reflect.get(config, 'workflow');
      const stage: unknown = workflow && typeof workflow === 'object' ? Reflect.get(workflow, 'stage') : undefined;
      stages.add(typeof stage === 'string' && stage ? stage : step.name);
    }
    return { stages: [...stages] };
  }
  /** Admin-only bridge to the parent's real public SDL tooling; introspection stays forbidden. */
  public async schema(caller: SavedGridCaller, scope?: ReadSchemaScope) {
    const graph = this.ports.graph();
    if (!graph) throw new SavedGridError(503, 'query-unavailable');
    try {
      const sdl = await graph.describeReadSchema(caller, scope);
      if (Buffer.byteLength(sdl) > 262144)
        throw new Error(`Editor schema exceeds 262144-byte bound (${Buffer.byteLength(sdl)} bytes).`);
      return { sdl };
    } catch (error) {
      if (error instanceof InvalidReadSchemaScopeError) throw new SavedGridError(400, 'invalid-definition');
      this.schemaFailure(scope, error);
      throw new SavedGridError(503, 'schema-unavailable');
    }
  }
  public async read(scope: SavedGridScope, id: string) {
    return readSavedGrid(this.ports.repository, scope, id);
  }
  private async validate(input: unknown, caller: SavedGridCaller): Promise<SavedGridDefinition> {
    if (Buffer.byteLength(JSON.stringify(input) ?? '', 'utf8') > 65536)
      throw new SavedGridError(413, 'invalid-definition');
    const parsed = savedGridDefinition.safeParse(input);
    if (!parsed.success) throw new SavedGridError(400, 'invalid-definition');
    const grid = parsed.data;
    const graph = this.ports.graph();
    if (!graph) throw new SavedGridError(503, 'query-unavailable');
    if (grid.mode === 'graphql') {
      // The parent is the authority for read-only operations, validation, permissions,
      // work/selection budgets and response bounds. A save validates by executing a read.
      try {
        const ast = parse(grid.document, { maxTokens: 2000 });
        const cursorVariables = new Set<string>();
        visit(ast, {
          Argument(node) {
            if (node.name.value !== 'after') return;
            if (node.value.kind === Kind.NULL) return;
            if (node.value.kind === Kind.VARIABLE && grid.variables[node.value.name.value] == null) {
              cursorVariables.add(node.value.name.value);
              return;
            }
            throw new Error('Do not persist result cursors');
          },
        });
        visit(ast, {
          VariableDefinition(node) {
            if (
              cursorVariables.has(node.variable.name.value) &&
              node.defaultValue &&
              node.defaultValue.kind !== Kind.NULL
            )
              throw new Error('Do not persist cursor defaults');
          },
        });
      } catch {
        throw new SavedGridError(400, 'invalid-document');
      }
      const response = await graph.execute(caller, {
        query: grid.document,
        variables: grid.variables,
      });
      if ([401, 403].includes(response.status)) throw new SavedGridError(403, 'auth-required');
      if (response.status >= 500) throw new SavedGridError(503, 'query-unavailable');
      if (response.status !== 200 || response.data.errors) throw new SavedGridError(400, 'invalid-document');
      if (Buffer.byteLength(JSON.stringify(response.data)) > 262144) throw new SavedGridError(413, 'query-limit');
      return grid;
    }
    const response = await graph.execute(caller, {
      query: discoveryQuery,
      variables: { type: grid.recordType, stages: grid.workflowStage ? [grid.workflowStage] : undefined },
    });
    if ([401, 403].includes(response.status)) throw new SavedGridError(403, 'auth-required');
    if (response.status >= 500) throw new SavedGridError(503, 'query-unavailable');
    const found = discovery.safeParse(response.data);
    if (
      response.status !== 200 ||
      !found.success ||
      (typeof response.data === 'object' && response.data !== null && Reflect.get(response.data, 'errors'))
    )
      throw new SavedGridError(400, 'schema-changed');
    const fields = found.data.data.recordFields.fields;
    const selectable = (id: string) =>
      fields.find(
        field =>
          field.id === id &&
          field.selectable &&
          (field.repeating ||
            ['STRING', 'NUMBER', 'INTEGER', 'BOOLEAN', 'DATETIME', 'OBJECT'].includes(field.scalarType))
      );
    if (grid.columns.some(id => !selectable(id))) throw new SavedGridError(400, 'schema-changed');
    // Shared checks reject capability, type and cardinality drift. A legacy
    // definition (no expected cardinality) is SCALAR and must be repaired explicitly.
    const shared = <T>(check: () => T): T => {
      try {
        return check();
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        if (
          [
            'schema-changed',
            'filter-type-changed',
            'filter-cardinality-changed',
            'sort-type-changed',
            'sort-cardinality-changed',
          ].includes(code)
        )
          throw new SavedGridError(400, code);
        throw new SavedGridError(400, 'invalid-definition');
      }
    };
    const sort = grid.sort;
    if (sort) {
      const field = fields.find(field => field.id === sort.fieldId);
      if (!field) throw new SavedGridError(400, 'schema-changed');
      shared(() => recordGridSort(sort, field));
    }
    for (const filter of grid.filters) {
      const field = fields.find(field => field.id === filter.fieldId);
      if (!field || !field.operators.includes(filter.operator.toUpperCase()))
        throw new SavedGridError(400, 'schema-changed');
      shared(() => recordGridFilter(filter, field));
    }
    return grid;
  }
  public async create(scope: SavedGridScope, input: unknown, caller: SavedGridCaller) {
    const definition = await this.validate(input, caller);
    const row = await this.ports.repository().create({
      ...scope,
      definition,
      revision: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...(author(caller) ? { updatedBy: author(caller) } : {}),
    });
    return presentSavedGrid(row);
  }
  public async update(scope: SavedGridScope, id: string, revision: number, input: unknown, caller: SavedGridCaller) {
    const definition = await this.validate(input, caller);
    const row = await this.ports.repository().update(scope, id, revision, {
      definition,
      updatedAt: new Date().toISOString(),
      ...(author(caller) ? { updatedBy: author(caller) } : {}),
    });
    if (!row) {
      await this.read(scope, id);
      throw new SavedGridError(409, 'revision-conflict');
    }
    return presentSavedGrid(row);
  }
  public async remove(scope: SavedGridScope, id: string, revision: number) {
    if (!(await this.ports.repository().remove(scope, id, revision))) {
      await this.read(scope, id);
      throw new SavedGridError(409, 'revision-conflict');
    }
    return { deleted: true };
  }
}
