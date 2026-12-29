BEGIN;

CREATE TABLE redbox."attachmentmetadata" (
  _id text COLLATE "C" PRIMARY KEY,
  "oid" text COLLATE "C",
  "fileId" text COLLATE "C",
  "storageKey" text COLLATE "C",
  "isJournal" boolean,
  "attachmentId" text COLLATE "C",
  "operation" text COLLATE "C",
  "mutationState" text COLLATE "C",
  "generation" text COLLATE "C",
  "mutationFileId" text COLLATE "C",
  "stagingActorId" text COLLATE "C",
  "stagingBrandId" text COLLATE "C",
  "coordinationToken" text COLLATE "C",
  "attemptCount" double precision,
  "lastAttemptAt" text COLLATE "C",
  "coordinationLeaseExpiresAt" text COLLATE "C",
  "lastSafeErrorCode" text COLLATE "C",
  "contentType" text COLLATE "C",
  "contentLength" double precision,
  "etag" text COLLATE "C",
  "lastModified" text COLLATE "C",
  "filename" text COLLATE "C",
  "mimeType" text COLLATE "C",
  "uploadedBy" text COLLATE "C",
  "attachmentField" text COLLATE "C",
  "lastAccessedAt" text COLLATE "C",
  "lastAccessedBy" text COLLATE "C",
  "accessCount" double precision,
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE TABLE redbox."attachmentaccessaudit" (
  _id text COLLATE "C" PRIMARY KEY,
  "oid" text COLLATE "C",
  "fileId" text COLLATE "C",
  "storageKey" text COLLATE "C",
  "action" text COLLATE "C",
  "accessedBy" text COLLATE "C",
  "accessedAt" text COLLATE "C",
  "itemCount" double precision,
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE UNIQUE INDEX "attachmentmetadata_storageKey_1" ON redbox."attachmentmetadata" ("storageKey") NULLS NOT DISTINCT;
CREATE UNIQUE INDEX "attachmentmetadata_oid_1_fileId_1" ON redbox."attachmentmetadata" ("oid", "fileId") NULLS NOT DISTINCT;
CREATE INDEX "attachmentmetadata_oid_1" ON redbox."attachmentmetadata" ("oid");
CREATE INDEX "attachmentaccessaudit_oid_1_accessedAt_-1" ON redbox."attachmentaccessaudit" ("oid", "accessedAt" DESC);
CREATE INDEX "attachmentaccessaudit_storageKey_1_accessedAt_-1" ON redbox."attachmentaccessaudit" ("storageKey", "accessedAt" DESC);
CREATE INDEX "attachmentaccessaudit_action_1_accessedAt_-1" ON redbox."attachmentaccessaudit" ("action", "accessedAt" DESC);

COMMIT;
