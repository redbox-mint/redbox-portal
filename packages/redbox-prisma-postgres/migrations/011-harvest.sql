BEGIN;

CREATE TABLE redbox."harvestrun" (
  _id text COLLATE "C" PRIMARY KEY,
  "sourceRunId" text COLLATE "C",
  "brandId" text COLLATE "C",
  "recordType" text COLLATE "C",
  "sourceName" text COLLATE "C",
  "sourceUri" text COLLATE "C",
  "status" text COLLATE "C",
  "startedAt" text COLLATE "C",
  "completedAt" text COLLATE "C",
  "startedBy" text COLLATE "C",
  "lastChunkAt" text COLLATE "C",
  "totalProcessed" double precision,
  "created" double precision,
  "updated" double precision,
  "deleted" double precision,
  "unchanged" double precision,
  "failed" double precision,
  "chunksProcessed" double precision,
  "duplicateChunks" double precision,
  "metadata" jsonb,
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE TABLE redbox."harvestrunchunk" (
  _id text COLLATE "C" PRIMARY KEY,
  "runId" text COLLATE "C",
  "brandId" text COLLATE "C",
  "recordType" text COLLATE "C",
  "sourceRunId" text COLLATE "C",
  "contentHash" text COLLATE "C",
  "attempt" double precision,
  "chunkIndex" double precision,
  "chunkLabel" text COLLATE "C",
  "totalExpected" double precision,
  "status" text COLLATE "C",
  "recordCount" double precision,
  "totalProcessed" double precision,
  "created" double precision,
  "updated" double precision,
  "deleted" double precision,
  "unchanged" double precision,
  "failed" double precision,
  "duplicate" boolean,
  "submittedAt" text COLLATE "C",
  "completedAt" text COLLATE "C",
  "errorMessage" text COLLATE "C",
  "responseSummary" jsonb,
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE TABLE redbox."harvestrecordevent" (
  _id text COLLATE "C" PRIMARY KEY,
  "runId" text COLLATE "C",
  "chunkId" text COLLATE "C",
  "brandId" text COLLATE "C",
  "recordType" text COLLATE "C",
  "sourceRunId" text COLLATE "C",
  "harvestId" text COLLATE "C",
  "oid" text COLLATE "C",
  "operation" text COLLATE "C",
  "outcome" text COLLATE "C",
  "status" boolean,
  "message" text COLLATE "C",
  "details" text COLLATE "C",
  "errorCode" text COLLATE "C",
  "recordSnapshot" jsonb,
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE UNIQUE INDEX "harvestrun_brandId_1_recordType_1_sourceName_1_sourceRunId_1" ON redbox."harvestrun" ("brandId", "recordType", "sourceName", "sourceRunId") NULLS NOT DISTINCT;
CREATE INDEX "harvestrun_brandId_1_startedAt_1" ON redbox."harvestrun" ("brandId", "startedAt");
CREATE INDEX "harvestrun_status_1" ON redbox."harvestrun" ("status");
CREATE INDEX "harvestrun_recordType_1" ON redbox."harvestrun" ("recordType");
CREATE UNIQUE INDEX "harvestrunchunk_runId_1_contentHash_1_attempt_1" ON redbox."harvestrunchunk" ("runId", "contentHash", "attempt") NULLS NOT DISTINCT;
CREATE INDEX "harvestrunchunk_runId_1_contentHash_1_status_1" ON redbox."harvestrunchunk" ("runId", "contentHash", "status");
CREATE INDEX "harvestrunchunk_runId_1_chunkIndex_1" ON redbox."harvestrunchunk" ("runId", "chunkIndex");
CREATE INDEX "harvestrunchunk_runId_1_submittedAt_1" ON redbox."harvestrunchunk" ("runId", "submittedAt");
CREATE INDEX "harvestrecordevent_runId_1_brandId_1_createdAt_-1" ON redbox."harvestrecordevent" ("runId", "brandId", "createdAt" DESC);
CREATE INDEX "harvestrecordevent_runId_1_brandId_1_outcome_1_createdAt_-1" ON redbox."harvestrecordevent" ("runId", "brandId", "outcome", "createdAt" DESC);
CREATE INDEX "harvestrecordevent_runId_1_brandId_1_operation_1_createdAt_-1" ON redbox."harvestrecordevent" ("runId", "brandId", "operation", "createdAt" DESC);
CREATE INDEX "harvestrecordevent_runId_1_brandId_1_chunkId_1_createdAt_1" ON redbox."harvestrecordevent" ("runId", "brandId", "chunkId", "createdAt");
CREATE INDEX "harvestrecordevent_harvestId_1_recordType_1_brandId_1" ON redbox."harvestrecordevent" ("harvestId", "recordType", "brandId");
CREATE INDEX "harvestrecordevent_oid_1" ON redbox."harvestrecordevent" ("oid");

COMMIT;
