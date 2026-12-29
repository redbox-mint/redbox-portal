import type { ReusableFormDefinitions } from '@researchdatabox/sails-ng-common';
import { recordSchema } from '../config/recordSchema.config';
import { formatRecordFormCatalogueFingerprint, formatRecordFormFingerprint } from '../RecordFormFingerprint';
import {
  RecordContractCompiler,
  type RecordContract,
  type RecordContractContributorRegistry,
} from '../record-contract';
import { buildSharedCatalogue } from './catalogue';
import type { ReadContractCandidate, SharedFieldCatalogue } from './types';

export async function compileReadContracts(
  candidates: readonly ReadContractCandidate[],
  reusableFormDefinitions: ReusableFormDefinitions,
  registry: RecordContractContributorRegistry,
  context: { brand: string; portal: string },
  fingerprint: string,
  deadline: number,
  limits = recordSchema.limits
): Promise<RecordContract[]> {
  const compiler = new RecordContractCompiler(registry, limits);
  const contracts: RecordContract[] = [];
  for (const candidate of candidates) {
    if (Date.now() > deadline) throw new Error('Read compilation timed out.');
    const result = await compiler.compile({
      form: candidate.configuration,
      reusableFormDefinitions,
      fieldMode: 'read',
      context: {
        ...context,
        recordType: candidate.recordType,
        workflowStep: candidate.workflowStep,
        form: candidate.form,
        kind: 'update',
        operation: 'strict-all',
        unknownProperties: 'allow',
        enforcement: 'shadow',
      },
    });
    if (result.kind !== 'compiled') throw new Error('Read contract compilation failed.');
    contracts.push(result.contract);
  }
  if (formatRecordFormCatalogueFingerprint(candidates, reusableFormDefinitions) !== fingerprint)
    throw new Error('Read configuration changed during compilation.');
  return contracts;
}

interface CatalogueRequest {
  brand: { id: string; name: string };
  portal: string;
  recordType: string;
  candidates: readonly ReadContractCandidate[];
  reusableFormDefinitions: ReusableFormDefinitions;
  registry: RecordContractContributorRegistry;
  recordTypeLabel?: string;
}

interface CacheEntry {
  registry: RecordContractContributorRegistry;
  pending: boolean;
  promise: Promise<SharedFieldCatalogue>;
}

export class SharedReadCatalogueCache {
  constructor(private readonly limits = recordSchema.limits) {}
  private readonly entries = new Map<string, CacheEntry>();

  get(request: CatalogueRequest): { fingerprint: string; catalogue: Promise<SharedFieldCatalogue> } {
    const { brand, portal, recordType, candidates, reusableFormDefinitions, registry, recordTypeLabel } = request;
    const inputFingerprint = formatRecordFormCatalogueFingerprint(candidates, reusableFormDefinitions);
    const fingerprint =
      inputFingerprint && formatRecordFormFingerprint([inputFingerprint, brand.name, portal, recordTypeLabel]);
    if (!inputFingerprint || !fingerprint) throw new Error('Read configuration exceeds its fingerprint bound.');
    const key = JSON.stringify([brand.id, recordType, fingerprint]);
    const cached = this.entries.get(key);
    if (cached?.registry === registry) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return { fingerprint, catalogue: cached.promise };
    }
    if (cached?.pending) throw new Error('Read contributors changed during compilation.');
    this.entries.delete(key);
    if (this.entries.size >= 32) {
      const evict = [...this.entries].find(([, entry]) => !entry.pending);
      if (!evict) throw new Error('Read catalogue compilation capacity is exhausted.');
      this.entries.delete(evict[0]);
    }
    const entry: CacheEntry = {
      registry,
      pending: true,
      promise: compileReadContracts(
        candidates,
        reusableFormDefinitions,
        registry,
        { brand: brand.name, portal },
        inputFingerprint,
        Date.now() + 5_000,
        this.limits
      )
        .then(contracts => buildSharedCatalogue(contracts, recordType, [], { recordTypeLabel }))
        .catch((error: unknown) => {
          if (this.entries.get(key) === entry) this.entries.delete(key);
          throw error;
        })
        .finally(() => {
          entry.pending = false;
        }),
    };
    this.entries.set(key, entry);
    return { fingerprint, catalogue: entry.promise };
  }
}
