import _ from 'lodash';
import Handlebars from 'handlebars';
import * as mime from 'mime-types';
import { posix as pathPosix } from 'node:path';
import type {
  AnyRecord,
  OniAttachment,
  OniCrateBuildInput,
  OniCrateBuildResult,
  OniRecordModel,
  OniUserModel,
} from './types.js';
import type { OniPublishingConfigData } from '../../configmodels/OniPublishing.js';
import { resolveBrandId } from '../../integrations/oni/config.js';
import { isHttpUrl } from './links.js';
import { planOniOutputs, validateOutputPath } from './outputPaths.js';
import { RBValidationError } from '../../model/RBValidationError.js';
import {
  applyDatasetLink,
  buildMappingContext,
  mapDatasetFields,
  mapGraphEntities,
  validateMappedDataset,
} from './mapping.js';

type WktParserHelperModule = {
  default?: WktParserHelperApi;
};

type WktParserHelperApi = {
  convertToWK?: (input: unknown) => string;
  geojsonToWkt?: (input: unknown) => string;
};

export const RO_CRATE_CONTEXT = 'https://w3id.org/ro/crate/1.1/context';
export const RO_CRATE_PROFILE = 'https://w3id.org/ro/crate/1.1';
let wktParserHelper: WktParserHelperApi | null = null;

export function generateArcpId(namespace: string, id: string): string {
  return `arcp://name,${namespace}/${id}`;
}

export function buildDatasetUrl(
  config: OniPublishingConfigData,
  siteUrl: string,
  useCleanUrl: boolean,
  oid: string,
  trailingSlash = false
): string {
  const baseUrl = siteUrl.replace(/\/+$/, '');
  if (useCleanUrl) {
    return `${baseUrl}/${encodeURIComponent(oid)}${trailingSlash ? '/' : ''}`;
  }
  const recUrlOid = encodeURIComponent(generateArcpId(config.rootCollection.targetRepoNamespace, oid));
  return `${baseUrl}/object?id=${recUrlOid}&_crateId=${recUrlOid}`;
}

export function applyCitationWriteBack(
  record: OniRecordModel,
  config: OniPublishingConfigData,
  datasetUrl: string
): void {
  _.set(record, config.writeBack.citationUrlPath, datasetUrl);
  _.unset(record, config.writeBack.publicationErrorPath);
  const existingDoi = String(_.get(record, config.writeBack.citationDoiPath) ?? '');
  if (existingDoi !== '') {
    _.set(
      record,
      config.writeBack.citationDoiPath,
      existingDoi.replace(config.writeBack.doiUrlPlaceholder, datasetUrl)
    );
  }
}

export function applyPublicationError(record: OniRecordModel, config: OniPublishingConfigData, error: Error): void {
  _.set(
    record,
    config.writeBack.publicationErrorPath,
    `Data publication failed with error: ${error.name} ${error.message}`
  );
}

export function getDataRecordOid(record: OniRecordModel, config: OniPublishingConfigData): string {
  return String(_.get(record, config.selection.dataRecordOidPath) ?? '').trim();
}

function normalizeBoolean(value: unknown): boolean {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return value !== 0;
  }
  const normalized = String(value ?? '')
    .trim()
    .toLowerCase();
  return ['true', '1', 'yes', 'y', 'on'].includes(normalized);
}

function sanitizePathSegment(value: string): string {
  // Keep FlyDrive KeyNormalizer-safe characters (ASCII alphanumerics, -_!., whitespace)
  // and match its whitespace/trailing-dot normalization so keys round-trip.
  return value
    .replace(/[^A-Za-z0-9_!.\s-]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/[.\s]+$/, '');
}

function validateAttachmentFileId(fileId: string): string {
  const trimmed = fileId.trim();
  if (trimmed === '' || trimmed === '.' || trimmed === '..' || /[/\\\p{Cc}]/u.test(fileId)) {
    const message = `Invalid Oni attachment file ID '${fileId}'`;
    throw new RBValidationError({
      message,
      displayErrors: [
        {
          code: 'oni-attachment-file-id-invalid',
          title: 'Invalid Oni attachment file ID',
          detail: message,
          meta: { fileId },
        },
      ],
    });
  }
  return trimmed;
}

function renderLogicalPath(template: string, entry: AnyRecord & { fileId: string; name: string }): string {
  const compiled = Handlebars.compile(template || 'files/{{fileId}}/{{name}}', { noEscape: true });
  const rawName = pathPosix.basename(entry.name);
  const sanitizedName = sanitizePathSegment(rawName) || sanitizePathSegment(entry.fileId) || 'attachment';
  const path = compiled({ ...entry, name: sanitizedName });
  validateOutputPath(path);
  return path;
}

function isPublicDataLocation(entry: AnyRecord, config: OniPublishingConfigData): boolean {
  if (entry.isc == null) return config.selection.allowUnclassified === true;
  return typeof entry.isc === 'string' && entry.isc.trim().toLowerCase() === 'public';
}

export function validateSourceAttachments(
  crate: OniCrateBuildResult,
  source: OniRecordModel | undefined,
  brandId: string,
  config: OniPublishingConfigData
): void {
  // A publication copies the selection. Only the current source can authorise reading its bytes.
  const eligible = new Map<string, boolean>();
  if (source?.redboxOid === crate.dataRecordOid && resolveBrandId(source) === brandId) {
    const locations = _.get(source, config.selection.dataLocationsPath);
    if (Array.isArray(locations)) {
      for (const entry of locations) {
        if (!isRecordValue(entry) || entry.type !== 'attachment' || typeof entry.fileId !== 'string') continue;
        // Multiple entries for the same storage key make its classification ambiguous.
        eligible.set(entry.fileId, !eligible.has(entry.fileId) && isPublicDataLocation(entry, config));
      }
    }
  }
  if (crate.attachments.some(({ fileId }) => !eligible.get(fileId))) {
    const message = 'A selected attachment is missing or ineligible for publication on the source data record.';
    throw new RBValidationError({
      message,
      displayErrors: [{ code: 'oni-source-attachment-unavailable', title: message, detail: message }],
    });
  }
}

function isSelectedDataLocation(entry: AnyRecord, config: OniPublishingConfigData): boolean {
  return config.selection.attachmentMode === 'all' || normalizeBoolean(_.get(entry, config.selection.selectedFlagPath));
}

function selectDataLocations(record: OniRecordModel, config: OniPublishingConfigData) {
  const selected = {
    attachments: [] as AnyRecord[],
    urls: new Set<string>(),
    excludedByClassification: 0,
    invalidUrlCount: 0,
  };
  if (normalizeBoolean(_.get(record, config.selection.metadataOnlyPath))) return selected;
  const locations = _.get(record, config.selection.dataLocationsPath);
  if (!Array.isArray(locations)) return selected;
  for (const entry of locations) {
    if (!isRecordValue(entry) || (entry.type !== 'attachment' && entry.type !== 'url')) continue;
    if (!isSelectedDataLocation(entry, config)) continue;
    if (!isPublicDataLocation(entry, config)) {
      selected.excludedByClassification++;
    } else if (entry.type === 'attachment') {
      selected.attachments.push(entry);
    } else {
      const location = typeof entry.location === 'string' ? entry.location.trim() : '';
      if (isHttpUrl(location)) selected.urls.add(location);
      else selected.invalidUrlCount++;
    }
  }
  return selected;
}

export function getSelectedAttachments(record: OniRecordModel, config: OniPublishingConfigData): OniAttachment[] {
  return buildAttachments(selectDataLocations(record, config).attachments, config);
}

function buildAttachments(entries: AnyRecord[], config: OniPublishingConfigData): OniAttachment[] {
  const attachments: OniAttachment[] = [];
  const byLogicalPath = new Map<string, OniAttachment>();

  for (const entry of entries) {
    const fileId = validateAttachmentFileId(String(entry.fileId ?? ''));
    const name = String(entry.name ?? entry.originalFileName ?? '').trim();
    if (!name) {
      const message = 'Selected Oni attachment is missing a filename';
      throw new RBValidationError({
        message,
        displayErrors: [{ code: 'oni-attachment-name-invalid', title: message, detail: message, meta: { fileId } }],
      });
    }
    const logicalPath = renderLogicalPath(config.selection.logicalPathTemplate, { ...entry, fileId, name });

    const existing = byLogicalPath.get(logicalPath);
    if (existing) {
      if (existing.fileId === fileId && existing.name === name) {
        continue;
      }
      const message = `Selected Oni attachments "${existing.name}" and "${name}" resolve to the same path '${logicalPath}'`;
      throw new RBValidationError({
        message,
        displayErrors: [
          {
            code: 'oni-attachment-path-collision',
            title: 'Duplicate Oni attachment path',
            detail: message,
            meta: {
              logicalPath,
              firstFileId: existing.fileId,
              firstName: existing.name,
              secondFileId: fileId,
              secondName: name,
            },
          },
        ],
      });
    }

    const attachment: OniAttachment = {
      fileId,
      name,
      logicalPath,
      source: entry,
      encodingFormat: mime.lookup(name),
    };
    byLogicalPath.set(logicalPath, attachment);
    attachments.push(attachment);
  }

  return attachments;
}

export function getSelectedUrls(record: OniRecordModel, config: OniPublishingConfigData): string[] {
  return [...selectDataLocations(record, config).urls];
}

export function getPerson(rbPerson: AnyRecord, type: string): AnyRecord | undefined {
  const id = [rbPerson.orcid, rbPerson.email, rbPerson.text_full_name, rbPerson.name].find(
    value => String(value ?? '').trim() !== ''
  );
  if (!id) {
    return undefined;
  }
  return {
    '@id': String(id),
    '@type': type,
    name: rbPerson.text_full_name ?? rbPerson.name,
    givenName: rbPerson.givenName ?? rbPerson.given_name,
    familyName: rbPerson.familyName ?? rbPerson.family_name,
    email: rbPerson.email,
  };
}

export function getLicense(metadata: AnyRecord, config: OniPublishingConfigData): AnyRecord[] {
  const licenses: AnyRecord[] = [];
  if (!_.isEmpty(metadata.license_other_url) || !_.isEmpty(metadata.license_notes)) {
    if (metadata.license_other_url) {
      licenses.push({
        '@id': metadata.license_other_url,
        '@type': 'CreativeWork',
        url: metadata.license_other_url,
        name: metadata.license_notes || metadata.license_other_url,
      });
    } else {
      licenses.push({
        '@id': `${config.metadata.defaultIriPrefs.license}other`,
        '@type': 'CreativeWork',
        name: metadata.license_notes,
      });
    }
  }
  if (metadata.license_identifier && metadata.license_identifier !== 'undefined') {
    licenses.push({
      '@id': metadata.license_identifier,
      '@type': 'CreativeWork',
      name: metadata.license_identifier,
      url: metadata.license_identifier,
    });
  }
  if (metadata.accessRights_url) {
    licenses.push({
      '@id': metadata.accessRights_url,
      '@type': 'WebSite',
      name: 'Conditions of Access',
      url: metadata.accessRights_url,
    });
  }
  if (_.isEmpty(licenses) && config.rootCollection.enableDatasetToUseDefaultLicense) {
    licenses.push(config.rootCollection.defaultLicense as unknown as AnyRecord);
  }
  return licenses;
}

function getYearFromDate(value: unknown): string | undefined {
  const date = new Date(String(value ?? ''));
  if (Number.isNaN(date.getTime())) {
    return undefined;
  }
  return String(date.getFullYear());
}

function getTemporalCoverage(metadata: AnyRecord): string | undefined {
  let temporalCoverage = '';
  if (metadata.startDate) {
    temporalCoverage = String(metadata.startDate);
    if (metadata.endDate) {
      temporalCoverage += `/${String(metadata.endDate)}`;
    }
  } else if (metadata.endDate) {
    temporalCoverage = String(metadata.endDate);
  }
  if (metadata.timePeriod) {
    temporalCoverage = temporalCoverage
      ? `${temporalCoverage}; ${String(metadata.timePeriod)}`
      : String(metadata.timePeriod);
  }
  return temporalCoverage || undefined;
}

async function getWktParserHelper(): Promise<WktParserHelperApi> {
  if (wktParserHelper != null) {
    return wktParserHelper;
  }
  const importedHelper = (await import('wkt-parser-helper')) as WktParserHelperApi & WktParserHelperModule;
  wktParserHelper = importedHelper.default ?? importedHelper;
  return wktParserHelper;
}

export async function convertToWkt(id: string, geoJsonSrc: unknown): Promise<AnyRecord> {
  const geoJson = _.cloneDeep(geoJsonSrc);
  _.unset(geoJson, '@type');
  const helper = await getWktParserHelper();
  const converter = helper.geojsonToWkt ?? helper.convertToWK;
  if (!converter) {
    throw new Error('wkt-parser-helper does not expose a GeoJSON to WKT converter');
  }
  return {
    '@id': id,
    '@type': 'Geometry',
    asWKT: converter(geoJson),
  };
}

async function getSpatialCoverage(metadata: AnyRecord, extraContext: AnyRecord): Promise<AnyRecord[] | undefined> {
  if (_.isEmpty(metadata.geospatial)) {
    return undefined;
  }
  const geospatial = (Array.isArray(metadata.geospatial) ? metadata.geospatial : [metadata.geospatial]).filter(
    geoJson => {
      if (!isRecordValue(geoJson)) {
        return false;
      }
      if (geoJson.type === 'FeatureCollection') {
        return Array.isArray(geoJson.features) && geoJson.features.length > 0;
      }
      if (geoJson.type === 'GeometryCollection') {
        return Array.isArray(geoJson.geometries) && geoJson.geometries.length > 0;
      }
      return true;
    }
  );
  if (geospatial.length === 0) {
    return undefined;
  }
  extraContext.Geometry = 'http://www.opengis.net/ont/geosparql#Geometry';
  extraContext.asWKT = 'http://www.opengis.net/ont/geosparql#asWKT';
  return Promise.all(
    geospatial.map(async (geoJson: unknown, idx: number) => ({
      '@id': `_:place-${idx}`,
      '@type': 'Place',
      geo: await convertToWkt(`_:geo-${idx}`, geoJson),
    }))
  );
}

function normalizeEmail(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase();
}

function findPersonForUser(graph: AnyRecord[], rootDataset: AnyRecord, user: OniUserModel): AnyRecord | undefined {
  const people = _.concat((rootDataset.author as AnyRecord[]) ?? [], (rootDataset.contributor as AnyRecord[]) ?? []);
  const userEmail = normalizeEmail(user.email);
  const candidateRefs = _.compact(
    people.map((entry: AnyRecord) => {
      if (userEmail !== '' && normalizeEmail(entry?.email) === userEmail) {
        return entry;
      }
      const refId = String(entry?.['@id'] ?? '').trim();
      return refId === '' ? undefined : graph.find(graphEntry => graphEntry?.['@id'] === refId);
    })
  ) as AnyRecord[];
  const byEmail = candidateRefs.find(entry => normalizeEmail(entry?.email) === userEmail);
  if (byEmail) {
    return byEmail;
  }
  return candidateRefs.find(entry => String(entry?.['@type'] ?? '') === 'Person');
}

function addHistory(graph: AnyRecord[], rootDataset: AnyRecord, creator: OniUserModel, approver: OniUserModel): void {
  let creatorPerson = findPersonForUser(graph, rootDataset, creator);
  const sameUserByEmail =
    normalizeEmail(creator.email) !== '' && normalizeEmail(creator.email) === normalizeEmail(approver.email);
  let approverPerson = sameUserByEmail ? creatorPerson : findPersonForUser(graph, rootDataset, approver);
  if (!creatorPerson) {
    creatorPerson = getPerson(creator, 'Person');
    if (creatorPerson) {
      graph.push(creatorPerson);
    }
  }
  if (sameUserByEmail) {
    approverPerson = creatorPerson;
  }
  if (!approverPerson) {
    approverPerson = getPerson(approver, 'Person');
    if (approverPerson) {
      graph.push(approverPerson);
    }
  }
  if (!creatorPerson || !approverPerson) {
    return;
  }
  graph.push({
    '@id': 'history1',
    '@type': 'CreateAction',
    name: 'Create',
    description: 'Data record created',
    endTime: rootDataset.dateCreated,
    object: { '@id': rootDataset['@id'] },
    agent: { '@id': creatorPerson['@id'] },
  });
  graph.push({
    '@id': 'history2',
    '@type': 'UpdateAction',
    name: 'Publish',
    endTime: rootDataset.datePublished,
    object: { '@id': rootDataset['@id'] },
    agent: { '@id': approverPerson['@id'] },
  });
}

export function createRootCollectionEntity(config: OniPublishingConfigData): AnyRecord {
  return {
    '@id': config.rootCollection.rootCollectionId,
    '@type': config.rootCollection.dsType,
    identifier: config.rootCollection.targetRepoColId,
    name: config.rootCollection.targetRepoColName,
    description: config.rootCollection.targetRepoColDescription,
    license: config.rootCollection.defaultLicense,
  };
}

export function createRootCollectionCrate(config: OniPublishingConfigData): AnyRecord {
  return {
    '@context': RO_CRATE_CONTEXT,
    '@graph': [
      {
        '@id': config.metadata.jsonldFilename,
        '@type': 'CreativeWork',
        about: { '@id': config.rootCollection.rootCollectionId },
        conformsTo: { '@id': RO_CRATE_PROFILE },
      },
      createRootCollectionEntity(config),
    ],
  };
}

function createFileEntities(attachments: OniAttachment[]): AnyRecord[] {
  return attachments.map(attachment => ({
    '@id': attachment.logicalPath,
    '@type': ['File'],
    name: attachment.name,
    encodingFormat: attachment.encodingFormat || undefined,
  }));
}

function isRecordValue(value: unknown): value is AnyRecord {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function getDatasetReferences(rootDataset: AnyRecord, property: string): AnyRecord[] {
  const value = rootDataset[property];
  if (Array.isArray(value)) {
    return value.filter(isRecordValue);
  }
  return isRecordValue(value) ? [value] : [];
}

function findGraphEntity(graph: AnyRecord[], id: string): AnyRecord | undefined {
  return graph.find(entry => String(entry['@id'] ?? '') === id);
}

function upsertGraphEntity(graph: AnyRecord[], entity: AnyRecord): AnyRecord {
  const id = String(entity['@id'] ?? '').trim();
  if (id !== '') {
    const existing = findGraphEntity(graph, id);
    if (existing) {
      Object.assign(existing, entity);
      return existing;
    }
  }
  graph.push(entity);
  return entity;
}

function toReference(entity: AnyRecord): AnyRecord {
  return { '@id': entity['@id'] };
}

function addContributorContactPoint(graph: AnyRecord[], rootDataset: AnyRecord, contributor: AnyRecord): void {
  const contactPoint = getPerson(contributor, 'ContactPoint');
  if (!contactPoint) {
    return;
  }

  contactPoint.contactType = 'Data Manager';
  contactPoint.identifier = contactPoint['@id'];
  const contactEmail = String(contactPoint.email ?? '').trim();
  if (contactEmail !== '') {
    contactPoint['@id'] = `mailto:${contactEmail}`;
  }

  const contactPointEntity = upsertGraphEntity(graph, contactPoint);
  const contactPointReference = toReference(contactPointEntity);
  const contactIdentifier = String(contactPoint.identifier ?? '').trim();
  const authorReference = getDatasetReferences(rootDataset, 'author').find(
    entry => String(entry['@id'] ?? '') === contactIdentifier
  );
  const authorEntity = authorReference ? findGraphEntity(graph, String(authorReference['@id'] ?? '')) : undefined;
  if (authorEntity) {
    authorEntity.contactPoint = contactPointReference;
    return;
  }

  const contactPerson = getPerson(contributor, 'Person');
  if (contactPerson) {
    const contactPersonEntity = upsertGraphEntity(graph, {
      ...contactPerson,
      contactPoint: contactPointReference,
    });
    applyDatasetLink(rootDataset, contactPersonEntity, { property: 'contributor' });
  }
}

export async function buildOniRoCrate(input: OniCrateBuildInput): Promise<OniCrateBuildResult> {
  const metadata = input.record.metadata ?? {};
  const metaMetadata = input.record.metaMetadata ?? {};
  const dataRecordOid = getDataRecordOid(input.record, input.config);
  if (dataRecordOid === '') {
    const message = `Could not find data record oid at '${input.config.selection.dataRecordOidPath}' for publication '${input.oid}'`;
    throw new RBValidationError({
      message,
      displayErrors: [
        {
          code: 'oni-data-record-oid-missing',
          title: 'Oni data record OID is missing',
          detail: message,
          meta: { oid: input.oid, path: input.config.selection.dataRecordOidPath },
        },
      ],
    });
  }

  const datasetUrl = buildDatasetUrl(
    input.config,
    input.site.publicUrl,
    input.site.useCleanUrl,
    input.oid,
    input.site.trailingSlash === true
  );

  const now = new Date().toISOString();
  const rootId = generateArcpId(input.config.rootCollection.targetRepoNamespace, input.oid);
  const extraContext: AnyRecord = {};
  const locations = selectDataLocations(input.record, input.config);
  const attachments = buildAttachments(locations.attachments, input.config);
  // Check the complete dataset before even the root collection can be changed.
  planOniOutputs(input.config.metadata, attachments);
  const selectedUrls = [...locations.urls];
  const fileEntities = createFileEntities(attachments);
  const graph: AnyRecord[] = [
    {
      '@id': input.config.metadata.jsonldFilename,
      '@type': 'CreativeWork',
      about: { '@id': rootId },
      conformsTo: { '@id': RO_CRATE_PROFILE },
    },
  ];

  const rootCollection = createRootCollectionEntity(input.config);
  graph.push(rootCollection);

  const licenses = getLicense(metadata, input.config);
  const spatialCoverage = await getSpatialCoverage(metadata, extraContext);
  const spatialEntities = (spatialCoverage ?? []).flatMap(place => {
    const geometry = isRecordValue(place.geo) ? place.geo : undefined;
    return geometry ? [{ ...place, geo: toReference(geometry) }, geometry] : [place];
  });
  const spatialCoverageReferences = spatialCoverage?.map(toReference);
  for (const supportingEntity of [input.config.metadata.organization, ...licenses, ...spatialEntities]) {
    upsertGraphEntity(graph, supportingEntity as unknown as AnyRecord);
  }

  const hasPart: AnyRecord[] = [
    ...fileEntities.map(entry => ({ '@id': entry['@id'] })),
    ...selectedUrls.map(url => ({ '@id': url })),
  ];
  const systemRootDatasetFields: AnyRecord = {
    '@id': rootId,
    '@type': ['Dataset', 'RepositoryObject'],
    identifier: input.oid,
    yearCreated: getYearFromDate(metaMetadata.createdOn),
    datePublished: now,
    yearPublished: getYearFromDate(now),
    memberOf: { '@id': input.config.rootCollection.rootCollectionId },
    hasPart,
  };
  const mappingContext = buildMappingContext(input, {
    datasetUrl,
    rootId,
    now,
    organization: input.config.metadata.organization,
    license: licenses,
    spatialCoverage: spatialCoverageReferences,
    temporalCoverage: getTemporalCoverage(metadata),
  });
  const mappedRootDataset = await mapDatasetFields(input.config.mapping?.rootDataset ?? [], mappingContext);
  const rootDataset: AnyRecord = {
    ...mappedRootDataset,
    ...systemRootDatasetFields,
  };

  const accessRightsText = typeof metadata.accessRights_text === 'string' ? metadata.accessRights_text.trim() : '';
  if (accessRightsText !== '' && rootDataset.conditionsOfAccess === undefined) {
    rootDataset.conditionsOfAccess = accessRightsText;
  }

  const rightsText = typeof metadata.license_statement === 'string' ? metadata.license_statement.trim() : '';
  const rightsUrl = typeof metadata.license_statement_url === 'string' ? metadata.license_statement_url.trim() : '';
  if ((rightsText !== '' || rightsUrl !== '') && rootDataset.usageInfo === undefined) {
    const rightsId = '#rights-statement';
    rootDataset.usageInfo = { '@id': rightsId };
    upsertGraphEntity(graph, {
      '@id': rightsId,
      '@type': 'CreativeWork',
      name: 'Rights statement',
      ...(rightsText !== '' ? { description: rightsText } : {}),
      ...(rightsUrl !== '' ? { url: rightsUrl } : {}),
    });
  }

  if (hasPart.length === 0) {
    const metadataOnlyId = '#publication-contents';
    const existingProps = Array.isArray(rootDataset.additionalProperty)
      ? rootDataset.additionalProperty
      : rootDataset.additionalProperty != null
        ? [rootDataset.additionalProperty]
        : [];
    rootDataset.additionalProperty = [...existingProps, { '@id': metadataOnlyId }];
    upsertGraphEntity(graph, {
      '@id': metadataOnlyId,
      '@type': 'PropertyValue',
      name: 'Publication contents',
      value: 'Metadata only',
    });
  }

  const mappedGraphEntities = await mapGraphEntities(
    input.config.mapping?.graphEntities ?? [],
    mappingContext,
    rootDataset
  );

  const contributor = metadata.contributor_data_manager;
  if (isRecordValue(contributor)) {
    addContributorContactPoint(mappedGraphEntities, rootDataset, contributor);
  }

  graph.push(...mappedGraphEntities, rootDataset, ...fileEntities);
  for (const url of selectedUrls) {
    const existing = findGraphEntity(graph, url);
    if (existing) {
      const existingTypes = Array.isArray(existing['@type'])
        ? existing['@type']
        : existing['@type'] != null
          ? [existing['@type']]
          : [];
      existing['@type'] = [...new Set([...existingTypes, 'File'])];
    } else {
      graph.push({ '@id': url, '@type': ['File'], name: url });
    }
  }
  validateMappedDataset(rootDataset, input.config.mapping?.validation);
  addHistory(graph, rootDataset, input.creator, input.approver);

  return {
    datasetUrl,
    rootId,
    rootCollectionId: input.config.rootCollection.rootCollectionId,
    dataRecordOid,
    attachments,
    excludedByClassification: locations.excludedByClassification,
    invalidUrlCount: locations.invalidUrlCount,
    crateJson: {
      '@context': _.isEmpty(extraContext) ? RO_CRATE_CONTEXT : [RO_CRATE_CONTEXT, extraContext],
      '@graph': graph,
    },
  };
}
