BEGIN;

CREATE TABLE redbox.exportjob (
  _id text COLLATE "C" PRIMARY KEY,
  "jobId" text COLLATE "C" NOT NULL,
  "brandId" text COLLATE "C" NOT NULL,
  "portal" text COLLATE "C" NOT NULL,
  "requestedByUserId" text COLLATE "C" NOT NULL,
  "recordType" text COLLATE "C" NOT NULL,
  "format" text COLLATE "C" NOT NULL,
  "modifiedBefore" text COLLATE "C",
  "modifiedAfter" text COLLATE "C",
  "status" text COLLATE "C" NOT NULL,
  "createdAt" double precision NOT NULL,
  "enqueuedAt" double precision,
  "startedAt" double precision,
  "completedAt" double precision,
  "expiresAt" double precision,
  "attemptId" text COLLATE "C",
  "heartbeatAt" double precision,
  "deadlineAt" double precision,
  "cleanupAfter" double precision,
  "diskName" text COLLATE "C" NOT NULL,
  "objectKey" text COLLATE "C",
  "byteLength" double precision,
  "filename" text COLLATE "C" NOT NULL,
  "authorizationContext" text COLLATE "C",
  "errorCode" text COLLATE "C",
  "errorMessage" text COLLATE "C",
  "cleanedAt" double precision
);

CREATE UNIQUE INDEX "exportjob_jobId_1" ON redbox.exportjob ("jobId") NULLS NOT DISTINCT;
CREATE INDEX "exportjob_owner_recent" ON redbox.exportjob ("brandId", "portal", "requestedByUserId", "createdAt" DESC, "jobId" DESC);
CREATE INDEX "exportjob_status_1_heartbeatAt_1" ON redbox.exportjob ("status", "heartbeatAt");
CREATE INDEX "exportjob_status_1_expiresAt_1" ON redbox.exportjob ("status", "expiresAt");
CREATE INDEX "exportjob_status_1_createdAt_1_enqueuedAt_1" ON redbox.exportjob ("status", "createdAt", "enqueuedAt");
CREATE INDEX "exportjob_status_1_enqueuedAt_1" ON redbox.exportjob ("status", "enqueuedAt");
CREATE INDEX "exportjob_diskName_1_objectKey_1" ON redbox.exportjob ("diskName", "objectKey");
CREATE INDEX "exportjob_status_1_cleanedAt_1_cleanupAfter_1" ON redbox.exportjob ("status", "cleanedAt", "cleanupAfter");

COMMIT;
