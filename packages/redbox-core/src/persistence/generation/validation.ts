import {
  GENERATION_GROUNDING_STATES,
  GENERATION_RUN_PHASES,
  GENERATION_RUN_STATUSES,
} from '@researchdatabox/sails-ng-common';
import { canonicalHash } from '../../model/generation/index.js';
import {
  containsEmbeddedSecret,
  generationDeploymentContent,
  normalizedSlug,
} from '../../model/storage/generation-model-helpers.js';
import { PersistenceError } from '../errors.js';
import { suppliedDataProperties } from '../suppliedDataProperties.js';
import { persistenceStringTimestamps } from '../timestamps.js';
import { generationFields, type GenerationField, type GenerationCollection } from './fields.js';
import type { GenerationValues as Values } from './GenerationRepository.js';

function invalid(message: string): never {
  throw new PersistenceError('invalid-generation', message);
}

function checkEnum(value: unknown, allowed: readonly string[], field: string) {
  if (value !== undefined && (typeof value !== 'string' || !allowed.includes(value)))
    invalid('Invalid generation ' + field);
}

function validateBinding(values: Values) {
  const {
    sourceModes,
    targetMode,
    maxSuccessfulRunsPerIntent,
    allowMultipleTargetsPerSource,
    sourceRelationship,
    sourceValueMappings,
  } = values;
  if (
    sourceModes != null &&
    (!Array.isArray(sourceModes) || sourceModes.some(mode => !['view', 'edit'].includes(mode)))
  )
    invalid('Invalid generation source modes.');
  if (
    (targetMode !== undefined && targetMode !== 'create') ||
    (maxSuccessfulRunsPerIntent !== undefined && maxSuccessfulRunsPerIntent !== 1) ||
    (allowMultipleTargetsPerSource !== undefined && allowMultipleTargetsPerSource !== true)
  )
    invalid('Invalid generation binding target policy.');
  if (
    sourceRelationship != null &&
    (typeof sourceRelationship !== 'object' ||
      !String(Reflect.get(sourceRelationship, 'sourceSlotId') ?? '').trim() ||
      !String(Reflect.get(sourceRelationship, 'metadataPointer') ?? '').startsWith('/'))
  )
    invalid('Invalid generation source relationship.');
  if (
    sourceValueMappings != null &&
    (!Array.isArray(sourceValueMappings) ||
      sourceValueMappings.length > 50 ||
      sourceValueMappings.some(
        mapping =>
          !mapping ||
          typeof mapping !== 'object' ||
          !String(mapping.sourceMetadataPointer ?? '').startsWith('/') ||
          !String(mapping.targetMetadataPointer ?? '').startsWith('/')
      ) ||
      new Set(sourceValueMappings.map(mapping => mapping.targetMetadataPointer)).size !== sourceValueMappings.length)
  )
    invalid('Invalid generation source mappings.');
}

function validateConnection(values: Values) {
  const { timeoutMs, endpoint } = values;
  if (
    timeoutMs !== undefined &&
    (!Number.isInteger(timeoutMs) || Number(timeoutMs) < 1 || Number(timeoutMs) > 2147483647)
  )
    invalid('Generation connection timeoutMs must be an integer between 1 and 2147483647');
  if (containsEmbeddedSecret(values.nonSecretHeaders) || containsEmbeddedSecret(values.dataPolicy))
    invalid('Embedded secret values are prohibited. Use secretRef.');
  if (endpoint) {
    const url = typeof endpoint === 'string' ? URL.parse(endpoint) : null;
    if (!url || url.protocol !== 'https:' || !url.hostname || url.username || url.password)
      invalid('Generation connection endpoint must be a credential-free HTTPS URL');
    values.endpoint = url.toString().replace(/\/$/, '');
  }
}

const publicationFields = new Set(['status', 'publishedBy', 'publishedAt', 'capabilitySnapshot', 'contentHash']);

function validateVersion(collection: GenerationCollection, values: Values, patch: boolean) {
  if (patch) {
    if (values.status === 'published' && Object.keys(values).some(key => !publicationFields.has(key)))
      invalid('Published generation configuration is immutable');
    return;
  }
  if (!Number.isInteger(values.version) || Number(values.version) < 1)
    invalid('A positive integer version is required.');
  checkEnum(values.status, ['draft', 'published', 'retired'], 'version status');
  const content =
    collection === 'generationmodeldeployment'
      ? generationDeploymentContent(values)
      : collection === 'knowledgecollectionversion'
        ? { manifest: values.manifest, version: values.version }
        : values.definition;
  if (content !== undefined) values.contentHash = canonicalHash(content);
}

function normalize(collection: GenerationCollection, values: Values, patch: boolean) {
  if (values.key !== undefined) {
    values.key = normalizedSlug(values.key);
    if (!values.key) invalid('Generation key must not be empty.');
  }
  if (typeof values.name === 'string' && collection !== 'generationmodeldeployment') {
    const name = values.name.trim();
    if (!name) invalid('Generation name must not be empty.');
    values.name = name;
    values.nameLower = name.toLowerCase();
  }
  switch (collection) {
    case 'generationbinding':
      return validateBinding(values);
    case 'generationmodelconnection':
      return validateConnection(values);
    case 'generationmodeldeployment':
    case 'generationprofileversion':
    case 'knowledgecollectionversion':
      return validateVersion(collection, values, patch);
    case 'generationrun':
      checkEnum(values.status, GENERATION_RUN_STATUSES, 'run status');
      checkEnum(values.phase, GENERATION_RUN_PHASES, 'run phase');
      if (
        values.attemptCount !== undefined &&
        (!Number.isInteger(values.attemptCount) || Number(values.attemptCount) < 0)
      )
        invalid('Generation run attemptCount must be a non-negative integer');
      if (
        values.diagnosticRetentionDays !== undefined &&
        (!Number.isInteger(values.diagnosticRetentionDays) ||
          Number(values.diagnosticRetentionDays) < 0 ||
          Number(values.diagnosticRetentionDays) > 30)
      )
        invalid('Generation run diagnostic retention must be between zero and thirty days');
      if (typeof values.errorSummary === 'string' && values.errorSummary.length > 300)
        invalid('Generation run errorSummary exceeds 300 characters');
      break;
    case 'generationrunartifact':
      if (!patch || values.expiresAt !== undefined) {
        const expiresAt = Date.parse(typeof values.expiresAt === 'string' ? values.expiresAt : '');
        if (!Number.isFinite(expiresAt) || (!patch && expiresAt <= Date.now()))
          invalid('A valid future artifact expiry timestamp is required.');
        values.expiresAtDate = new Date(expiresAt);
      }
      break;
    case 'generationfieldprovenance':
      if (
        values.metadataPointer !== undefined &&
        (typeof values.metadataPointer !== 'string' || !values.metadataPointer.startsWith('/'))
      )
        invalid('Invalid generation provenance metadata pointer.');
      if (typeof values.rationale === 'string' && values.rationale.length > 500)
        invalid('Generation provenance rationale exceeds 500 characters');
      if (values.evidenceRefs !== undefined && (!Array.isArray(values.evidenceRefs) || values.evidenceRefs.length > 50))
        invalid('Invalid generation evidence references.');
      checkEnum(values.groundingState, GENERATION_GROUNDING_STATES, 'grounding state');
      break;
  }
}

/** A closed field list keeps plaintext out of artifacts and diagnostic payloads out of the durable audit. */
export function generationValues(collection: GenerationCollection, input: object, patch: boolean): Values {
  const fields: Record<string, GenerationField> = generationFields[collection];
  const values = { ...suppliedDataProperties(input, 'invalid-generation') };
  for (const key of Object.keys(values)) {
    if (!Object.hasOwn(fields, key) || key === 'expiresAtDate' || (patch && key === 'brandId'))
      invalid('Unsupported generation write field.');
    const { type, required, default: fallback } = fields[key];
    const value = values[key];
    if (value === null && !required && fallback === undefined) continue;
    if (type === 'json') {
      if (value === null || typeof value !== 'object') invalid('Invalid generation JSON field.');
      // Omit optional undefined properties consistently on both providers.
      values[key] = JSON.parse(JSON.stringify(value));
    } else if (typeof value !== type || (type === 'number' && !Number.isFinite(value)))
      invalid('Invalid generation field type.');
  }
  if (!patch) {
    for (const [name, field] of Object.entries(fields)) {
      if (values[name] === undefined && field.default !== undefined) values[name] = field.default;
    }
  }
  normalize(collection, values, patch);
  for (const [key, field] of Object.entries(fields)) {
    if (field.required && (!patch || Object.hasOwn(values, key)) && (values[key] == null || values[key] === ''))
      invalid('Missing generation ' + key + '.');
  }
  if (!patch && !String(values.brandId).trim()) invalid('A generation brand scope is required.');
  return { ...values, ...persistenceStringTimestamps({}, patch) };
}
