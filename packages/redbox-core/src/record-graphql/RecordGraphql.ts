import { graphqlFailure, type RecordGraphqlResponse } from './response.js';
import { printSchema, type GraphQLSchema } from 'graphql';
import type { GridPorts } from './grid-types.js';
import { validateRecordGraphqlConfig, type RecordGraphqlConfig } from '../config/recordGraphql.config.js';
import { compileReadContracts, type ReusableDefinitions } from '../record-catalogue/compiler-cache.js';
import { formatRecordFormCatalogueFingerprint } from '../RecordFormFingerprint.js';
import {
  type ContractJsonObject,
  type RecordContractContributorRegistry,
  type RecordContractRegistrationIssue,
} from '../record-contract/index.js';
import { scopeReadCandidates, type ReadSchemaScope } from './schema-scope.js';
import type { ReadContractCandidate } from './read-contract.js';
import { createRecordYoga, QUERY_LIMITS } from './schema.js';
import { isObject } from './renderer.js';
import type { BrandingModel } from '../model/storage/BrandingModel.js';
import type { ReadCaller, ReadPorts } from './read-record.js';

export { graphqlFailure, type RecordGraphqlResponse } from './response.js';

export interface RecordGraphqlDependencies extends ReadPorts, GridPorts {
  readonly getConfig: () => RecordGraphqlConfig;
  readonly getCandidates: (caller: ReadCaller) => Promise<readonly ReadContractCandidate[]>;
  readonly getReusableDefinitions: () => ReusableDefinitions;
  readonly getContributorRegistry: () => RecordContractContributorRegistry | undefined;
  readonly getContributorRegistrationIssues: () => readonly RecordContractRegistrationIssue[];
}

type ReadSchema = ReturnType<typeof createRecordYoga>;
interface CacheEntry {
  readonly registry: RecordContractContributorRegistry;
  readonly schema: Promise<ReadSchema>;
  pending: boolean;
}

export class RecordGraphqlDisabledError extends Error {
  readonly code = 'GRAPHQL_DISABLED';
  constructor() {
    super('Record GraphQL is disabled.');
  }
}

export namespace Services {
  export class RecordGraphql {
    private readonly cache = new Map<string, CacheEntry>();

    constructor(private readonly dependencies: RecordGraphqlDependencies) {}

    /** SDL tooling for integration owners and the admin editor. */
    public async describeReadSchema(caller: ReadCaller, scope?: ReadSchemaScope): Promise<string> {
      return printSchema((await this.resolveReadSchema(caller, false, scope)).schema);
    }

    /** Static named-query validation uses the same global read schema as execution.
     * Scoped discovery only bounds editor SDL. Invalid forms anywhere in the
     * global catalogue fail validation closed, even if scoped discovery succeeds.
     * Validation never executes resolvers or reads records.
     */
    public async getReadSchema(caller: ReadCaller): Promise<GraphQLSchema> {
      if (
        !caller?.brand?.id ||
        !caller.brand.name ||
        !caller.portal ||
        !isObject(caller.user) ||
        typeof caller.user.username !== 'string' ||
        !caller.user.username ||
        !Array.isArray(caller.roles)
      )
        throw new Error('GraphQL validation requires authenticated context.');
      return (await this.resolveReadSchema(caller)).schema;
    }

    /** Trusted configuration import only: build schema without authenticating or
     * granting any execution permission. No record resolvers are invoked. Schema
     * validation is useful even while the public GraphQL feature is disabled.
     */
    public async getBootstrapReadSchema(brand: BrandingModel, portal: string): Promise<GraphQLSchema> {
      if (!brand?.id || !brand.name || !portal) throw new Error('Read schema scope is required.');
      return (await this.resolveReadSchema({ brand, portal, user: {}, roles: [] }, true)).schema;
    }

    public async execute(caller: ReadCaller, body: unknown, until?: number): Promise<RecordGraphqlResponse> {
      if (!isObject(caller?.user) || typeof caller.user.username !== 'string' || !caller.user.username) {
        return graphqlFailure(401, 'UNAUTHENTICATED', 'Authentication is required.');
      }
      if (!isObject(body) || typeof body.query !== 'string') {
        return graphqlFailure(400, 'INVALID_REQUEST', 'A JSON GraphQL query is required.');
      }
      let serialized: string;
      try {
        serialized = JSON.stringify(body);
      } catch {
        return graphqlFailure(400, 'INVALID_REQUEST', 'A JSON GraphQL query is required.');
      }
      if (Buffer.byteLength(serialized) > QUERY_LIMITS.bytes) {
        return graphqlFailure(413, 'QUERY_LIMIT', 'Request exceeds the byte bound.');
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = Math.min(Date.now() + QUERY_LIMITS.timeoutMs, until ?? Infinity);
      try {
        const work = async (): Promise<RecordGraphqlResponse> => {
          // Scoped discovery only bounds editor SDL. Execution compiles the global
          // schema and deliberately fails closed with 503 UNAVAILABLE if an
          // unrelated form is invalid, even when scoped discovery succeeds.
          const { yoga } = await this.resolveReadSchema(caller);
          if (Date.now() >= deadline) return graphqlFailure(503, 'QUERY_TIMEOUT', 'Read query timed out.');
          // The caller has already parsed the HTTP body. Rebuild a bounded fetch request for Yoga.
          const response = await yoga.fetch(
            'http://redbox.internal/graphql',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Accept: 'application/graphql-response+json' },
              body: serialized,
            },
            { caller, deadline }
          );
          const result = await response.text();
          if (Buffer.byteLength(result) > QUERY_LIMITS.responseBytes) {
            return graphqlFailure(413, 'QUERY_LIMIT', 'Response exceeds the byte bound.');
          }
          const data: ContractJsonObject = JSON.parse(result);
          return { status: response.status, data };
        };
        return await Promise.race([
          work(),
          new Promise<RecordGraphqlResponse>(resolve => {
            timer = setTimeout(
              () => resolve(graphqlFailure(503, 'QUERY_TIMEOUT', 'Read query timed out.')),
              Math.max(0, deadline - Date.now())
            );
          }),
        ]);
      } catch (error) {
        if (error instanceof RecordGraphqlDisabledError)
          return graphqlFailure(503, 'GRAPHQL_DISABLED', 'Record GraphQL is disabled.');
        return graphqlFailure(503, 'UNAVAILABLE', 'Record GraphQL is unavailable.');
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }

    private async resolveReadSchema(
      caller: ReadCaller,
      schemaOnly = false,
      scope?: ReadSchemaScope
    ): Promise<ReadSchema> {
      const config = this.dependencies.getConfig();
      validateRecordGraphqlConfig(config);
      if (!config.enabled && !schemaOnly) {
        this.cache.clear();
        throw new RecordGraphqlDisabledError();
      }
      while (this.cache.size > config.cacheEntries) {
        const evict = [...this.cache].find(([, entry]) => !entry.pending);
        if (!evict) throw new Error('Read schema compilation capacity exceeds configured capacity.');
        this.cache.delete(evict[0]);
      }
      const registry = this.dependencies.getContributorRegistry();
      if (!registry || this.dependencies.getContributorRegistrationIssues().length) {
        this.cache.clear();
        throw new Error('Record contributors are unavailable.');
      }
      // Reload configuration on every request so administrative and hook changes
      // invalidate cached schemas. Only editor SDL discovery supplies a scope.
      // An invalid form anywhere in the global catalogue makes execution fail
      // closed with 503 UNAVAILABLE.
      const allCandidates = await this.dependencies.getCandidates(caller);
      const candidates = scopeReadCandidates(allCandidates, scope);
      if (candidates.length > config.maxVariants) throw new Error('Read variants exceed their bound.');
      const reusableFormDefinitions = this.dependencies.getReusableDefinitions();
      const fingerprint = formatRecordFormCatalogueFingerprint(candidates, reusableFormDefinitions);
      if (!fingerprint) throw new Error('Read configuration exceeds its fingerprint bound.');
      const key = JSON.stringify([caller.brand.id, caller.brand.name, caller.portal, fingerprint]);
      const cached = this.cache.get(key);
      if (cached?.registry === registry) {
        this.cache.delete(key);
        this.cache.set(key, cached);
        return cached.schema;
      }
      if (cached?.pending) throw new Error('Read contributor configuration changed during compilation.');
      if (cached && !cached.pending) this.cache.delete(key);
      // Pending builds count towards the capacity and cannot be evicted to start
      // unbounded parallel compilations. Record values are never cached here.
      while (this.cache.size >= config.cacheEntries) {
        const evict = [...this.cache].find(([, entry]) => !entry.pending);
        if (!evict) throw new Error('Read schema compilation capacity is exhausted.');
        this.cache.delete(evict[0]);
      }
      const entry: CacheEntry = {
        registry,
        pending: true,
        schema: this.compileReadSchema(caller, candidates, reusableFormDefinitions, registry, fingerprint),
      };
      this.cache.set(key, entry);
      try {
        return await entry.schema;
      } catch (error) {
        if (this.cache.get(key) === entry) this.cache.delete(key);
        throw error;
      } finally {
        entry.pending = false;
      }
    }

    private async compileReadSchema(
      caller: ReadCaller,
      candidates: readonly ReadContractCandidate[],
      reusableFormDefinitions: ReusableDefinitions,
      registry: RecordContractContributorRegistry,
      fingerprint: string
    ): Promise<ReadSchema> {
      const contracts = await compileReadContracts(
        candidates,
        reusableFormDefinitions,
        registry,
        { brand: caller.brand.name, portal: caller.portal },
        fingerprint,
        Date.now() + QUERY_LIMITS.timeoutMs
      );
      return createRecordYoga(contracts, this.dependencies, this.dependencies);
    }
  }
}
