-- Generation configuration, encrypted artifacts, durable run receipts and knowledge.

CREATE TABLE redbox.generationbinding (
  _id text PRIMARY KEY,
  "createdAt" text,
  "updatedAt" text,
  "brandId" text NOT NULL,
  "key" text NOT NULL,
  "name" text NOT NULL,
  "nameLower" text NOT NULL,
  "description" text,
  "enabled" boolean NOT NULL,
  "profileId" text NOT NULL,
  "sourceRecordType" text,
  "sourceWorkflowStages" jsonb,
  "sourceModes" jsonb,
  "targetRecordType" text NOT NULL,
  "targetFormName" text,
  "targetStartingWorkflowStage" text NOT NULL,
  "targetMode" text NOT NULL,
  "allowedRoles" jsonb NOT NULL,
  "action" jsonb NOT NULL,
  "sourceRelationship" jsonb,
  "sourceValueMappings" jsonb,
  "allowMultipleTargetsPerSource" boolean NOT NULL,
  "maxSuccessfulRunsPerIntent" double precision NOT NULL,
  "createdBy" text NOT NULL,
  "updatedBy" text NOT NULL
);
CREATE UNIQUE INDEX "generationbinding_key" ON redbox.generationbinding ("brandId", "key") NULLS NOT DISTINCT;
CREATE INDEX "generationbinding_sourceRecordType_enabled" ON redbox.generationbinding ("brandId", "sourceRecordType", "enabled");
CREATE INDEX "generationbinding_targetRecordType_enabled" ON redbox.generationbinding ("brandId", "targetRecordType", "enabled");

CREATE TABLE redbox.generationfieldprovenance (
  _id text PRIMARY KEY,
  "createdAt" text,
  "updatedAt" text,
  "brandId" text NOT NULL,
  "runId" text NOT NULL,
  "targetRecordOid" text NOT NULL,
  "profileFieldId" text NOT NULL,
  "metadataPointer" text NOT NULL,
  "generatedValueHash" text NOT NULL,
  "candidateDigest" text NOT NULL,
  "evidenceRefs" jsonb NOT NULL,
  "rationale" text NOT NULL,
  "groundingState" text NOT NULL,
  "reviewRequired" boolean NOT NULL,
  "reviewReasonCode" text,
  "reviewedBy" text,
  "reviewedAt" text,
  "generatedAt" text NOT NULL,
  "committedAt" text NOT NULL
);
CREATE UNIQUE INDEX "generationfieldprovenance_generation_provenance_run_field" ON redbox.generationfieldprovenance ("brandId", "runId", "profileFieldId") NULLS NOT DISTINCT;
CREATE INDEX "generationfieldprovenance_targetRecordOid" ON redbox.generationfieldprovenance ("brandId", "targetRecordOid");
CREATE INDEX "generationfieldprovenance_targetRecordOid_metadataPointer" ON redbox.generationfieldprovenance ("brandId", "targetRecordOid", "metadataPointer");

CREATE TABLE redbox.generationmodelconnection (
  _id text PRIMARY KEY,
  "createdAt" text,
  "updatedAt" text,
  "brandId" text NOT NULL,
  "key" text NOT NULL,
  "name" text NOT NULL,
  "nameLower" text NOT NULL,
  "adapterId" text NOT NULL,
  "enabled" boolean NOT NULL,
  "endpoint" text NOT NULL,
  "authStrategy" text NOT NULL,
  "secretRef" text,
  "nonSecretHeaders" jsonb,
  "dataPolicy" jsonb,
  "timeoutMs" double precision NOT NULL,
  "createdBy" text NOT NULL,
  "updatedBy" text NOT NULL,
  "deletionClaim" text,
  "lastHealthStatus" text,
  "lastHealthCheckedAt" text
);
CREATE UNIQUE INDEX "generationmodelconnection_key" ON redbox.generationmodelconnection ("brandId", "key") NULLS NOT DISTINCT;
CREATE INDEX "generationmodelconnection_adapterId_enabled" ON redbox.generationmodelconnection ("brandId", "adapterId", "enabled");

CREATE TABLE redbox.generationmodeldeployment (
  _id text PRIMARY KEY,
  "createdAt" text,
  "updatedAt" text,
  "brandId" text NOT NULL,
  "key" text NOT NULL,
  "version" double precision NOT NULL,
  "name" text NOT NULL,
  "status" text NOT NULL,
  "connectionId" text NOT NULL,
  "modelId" text NOT NULL,
  "parameters" jsonb,
  "routingPolicy" jsonb,
  "requiredCapabilities" jsonb NOT NULL,
  "capabilitySnapshot" jsonb,
  "contentHash" text NOT NULL,
  "createdBy" text NOT NULL,
  "publishedBy" text,
  "publishedAt" text
);
CREATE UNIQUE INDEX "generationmodeldeployment_key_version" ON redbox.generationmodeldeployment ("brandId", "key", "version") NULLS NOT DISTINCT;
CREATE INDEX "generationmodeldeployment_key_status" ON redbox.generationmodeldeployment ("brandId", "key", "status");
CREATE INDEX "generationmodeldeployment_connectionId" ON redbox.generationmodeldeployment ("brandId", "connectionId");

CREATE TABLE redbox.generationprofile (
  _id text PRIMARY KEY,
  "createdAt" text,
  "updatedAt" text,
  "brandId" text NOT NULL,
  "key" text NOT NULL,
  "name" text NOT NULL,
  "nameLower" text NOT NULL,
  "description" text,
  "latestVersionId" text,
  "publishedVersionId" text,
  "enabled" boolean NOT NULL,
  "createdBy" text NOT NULL,
  "updatedBy" text NOT NULL
);
CREATE UNIQUE INDEX "generationprofile_key" ON redbox.generationprofile ("brandId", "key") NULLS NOT DISTINCT;
CREATE UNIQUE INDEX "generationprofile_nameLower" ON redbox.generationprofile ("brandId", "nameLower") NULLS NOT DISTINCT;
CREATE INDEX "generationprofile_enabled" ON redbox.generationprofile ("brandId", "enabled");

CREATE TABLE redbox.generationprofileversion (
  _id text PRIMARY KEY,
  "createdAt" text,
  "updatedAt" text,
  "brandId" text NOT NULL,
  "profileId" text NOT NULL,
  "version" double precision NOT NULL,
  "status" text NOT NULL,
  "schemaVersion" double precision NOT NULL,
  "definition" jsonb NOT NULL,
  "contentHash" text NOT NULL,
  "createdBy" text NOT NULL,
  "publishedBy" text,
  "publishedAt" text,
  "retiredBy" text,
  "retiredAt" text
);
CREATE UNIQUE INDEX "generationprofileversion_profile_version" ON redbox.generationprofileversion ("brandId", "profileId", "version") NULLS NOT DISTINCT;
CREATE INDEX "generationprofileversion_profileId_status" ON redbox.generationprofileversion ("brandId", "profileId", "status");
CREATE INDEX "generationprofileversion_contentHash" ON redbox.generationprofileversion ("brandId", "contentHash");

CREATE TABLE redbox.generationrun (
  _id text PRIMARY KEY,
  "createdAt" text,
  "updatedAt" text,
  "brandId" text NOT NULL,
  "bindingId" text NOT NULL,
  "profileVersionId" text NOT NULL,
  "modelDeploymentId" text NOT NULL,
  "knowledgeCollectionVersionIds" jsonb NOT NULL,
  "initiatedByUserId" text NOT NULL,
  "initiatedByUsername" text NOT NULL,
  "sourceRefs" jsonb NOT NULL,
  "targetDescriptor" jsonb NOT NULL,
  "status" text NOT NULL,
  "phase" text NOT NULL,
  "attemptCount" double precision NOT NULL,
  "queueJobId" text,
  "cancelRequestedAt" text,
  "inputDigest" text,
  "candidateDigest" text,
  "candidateSummary" jsonb,
  "requestedProvider" text,
  "requestedModel" text,
  "actualProvider" text,
  "actualModel" text,
  "routerMetadata" jsonb,
  "usage" jsonb,
  "errorCode" text,
  "errorSummary" text,
  "retryable" boolean NOT NULL,
  "admissionPending" boolean NOT NULL,
  "queuedAt" text,
  "startedAt" text,
  "completedAt" text,
  "committedAt" text,
  "commitToken" text,
  "commitLeaseExpiresAt" text,
  "commitStartedAt" text,
  "commitReviewedFieldIds" jsonb,
  "commitAppliedFieldIds" jsonb,
  "lastHeartbeatAt" text,
  "artifactExpiresAt" text NOT NULL,
  "diagnosticRetentionDays" double precision NOT NULL
);
CREATE INDEX "generationrun_initiatedByUserId_createdAt" ON redbox.generationrun ("brandId", "initiatedByUserId", "createdAt" DESC);
CREATE INDEX "generationrun_generation_run_status_created" ON redbox.generationrun ("brandId", "status", "createdAt");
CREATE INDEX "generationrun_targetOid" ON redbox.generationrun ("brandId", ("targetDescriptor" ->> 'targetOid'));
CREATE INDEX "generationrun_bindingId_createdAt" ON redbox.generationrun ("brandId", "bindingId", "createdAt" DESC);

CREATE TABLE redbox.generationrunartifact (
  _id text PRIMARY KEY,
  "createdAt" text,
  "updatedAt" text,
  "brandId" text NOT NULL,
  "runId" text NOT NULL,
  "expiresAt" text NOT NULL,
  "expiresAtDate" timestamptz NOT NULL,
  "encryptionKeyId" text NOT NULL,
  "iv" text NOT NULL,
  "authTag" text NOT NULL,
  "ciphertext" text NOT NULL,
  "payloadVersion" double precision NOT NULL,
  "contentKinds" jsonb NOT NULL
);
CREATE UNIQUE INDEX "generationrunartifact_generation_artifact_brand_run" ON redbox.generationrunartifact ("brandId", "runId") NULLS NOT DISTINCT;
CREATE INDEX "generationrunartifact_generation_artifact_expiry_date_ttl" ON redbox.generationrunartifact ("expiresAtDate");

CREATE TABLE redbox.knowledgechunk (
  _id text PRIMARY KEY,
  "createdAt" text,
  "updatedAt" text,
  "brandId" text NOT NULL,
  "collectionVersionId" text NOT NULL,
  "documentId" text NOT NULL,
  "chunkKey" text NOT NULL,
  "ordinal" double precision NOT NULL,
  "heading" text,
  "content" text NOT NULL,
  "contentHash" text NOT NULL,
  "tags" jsonb,
  "retrievalMetadata" jsonb
);
CREATE UNIQUE INDEX "knowledgechunk_version_chunk" ON redbox.knowledgechunk ("brandId", "collectionVersionId", "chunkKey") NULLS NOT DISTINCT;
CREATE INDEX "knowledgechunk_version_tags" ON redbox.knowledgechunk ("brandId", "collectionVersionId", "tags");
CREATE INDEX "knowledgechunk_version_document_ordinal" ON redbox.knowledgechunk ("brandId", "collectionVersionId", "documentId", "ordinal");

CREATE TABLE redbox.knowledgecollection (
  _id text PRIMARY KEY,
  "createdAt" text,
  "updatedAt" text,
  "brandId" text NOT NULL,
  "key" text NOT NULL,
  "name" text NOT NULL,
  "nameLower" text NOT NULL,
  "description" text,
  "enabled" boolean NOT NULL,
  "latestVersionId" text,
  "publishedVersionId" text,
  "createdBy" text NOT NULL,
  "updatedBy" text NOT NULL
);
CREATE UNIQUE INDEX "knowledgecollection_key" ON redbox.knowledgecollection ("brandId", "key") NULLS NOT DISTINCT;

CREATE TABLE redbox.knowledgecollectionversion (
  _id text PRIMARY KEY,
  "createdAt" text,
  "updatedAt" text,
  "brandId" text NOT NULL,
  "collectionId" text NOT NULL,
  "version" double precision NOT NULL,
  "status" text NOT NULL,
  "manifest" jsonb NOT NULL,
  "retrievalStrategy" text NOT NULL,
  "contentHash" text NOT NULL,
  "createdBy" text NOT NULL,
  "publishedBy" text,
  "publishedAt" text,
  "retiredBy" text,
  "retiredAt" text
);
CREATE UNIQUE INDEX "knowledgecollectionversion_collectionId_version" ON redbox.knowledgecollectionversion ("brandId", "collectionId", "version") NULLS NOT DISTINCT;
CREATE UNIQUE INDEX "knowledgecollectionversion_collectionId_contentHash" ON redbox.knowledgecollectionversion ("brandId", "collectionId", "contentHash") NULLS NOT DISTINCT;

CREATE TABLE redbox.knowledgedocument (
  _id text PRIMARY KEY,
  "createdAt" text,
  "updatedAt" text,
  "brandId" text NOT NULL,
  "collectionVersionId" text NOT NULL,
  "documentKey" text NOT NULL,
  "title" text NOT NULL,
  "authority" text NOT NULL,
  "effectiveFrom" text,
  "effectiveTo" text,
  "owner" text,
  "classification" text NOT NULL,
  "sourceUri" text,
  "mediaType" text NOT NULL,
  "content" text NOT NULL,
  "contentHash" text NOT NULL,
  "tags" jsonb,
  "ordinal" double precision NOT NULL
);
CREATE UNIQUE INDEX "knowledgedocument_version_document" ON redbox.knowledgedocument ("brandId", "collectionVersionId", "documentKey") NULLS NOT DISTINCT;
CREATE INDEX "knowledgedocument_version_ordinal" ON redbox.knowledgedocument ("brandId", "collectionVersionId", "ordinal");
