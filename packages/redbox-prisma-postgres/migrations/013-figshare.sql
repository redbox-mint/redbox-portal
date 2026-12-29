BEGIN;

CREATE TABLE redbox."figsharesync" (
  _id text COLLATE "C" PRIMARY KEY,
  _present jsonb,
  "oid" text COLLATE "C",
  "brandId" text COLLATE "C",
  "revision" double precision NOT NULL,
  "importedGeneration" double precision,
  "work" jsonb,
  "nextActionAt" double precision,
  "dispatchUntil" double precision,
  "leaseOwner" text COLLATE "C",
  "leaseUntil" double precision,
  "binding" jsonb,
  "namespace" text COLLATE "C",
  "articleId" text COLLATE "C",
  "create" jsonb,
  "createGeneration" double precision,
  "createRequest" double precision,
  "publish" jsonb,
  "receipts" jsonb,
  "checkpoints" jsonb,
  "status" text COLLATE "C",
  "waitingReason" text COLLATE "C",
  "publication" text COLLATE "C",
  "embargoed" boolean,
  "accessible" boolean,
  "observedAt" text COLLATE "C",
  "publicationAuditKey" text COLLATE "C",
  "error" jsonb,
  "audit" jsonb,
  "auditClosed" boolean,
  "corrections" jsonb,
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE UNIQUE INDEX "figsharesync_oid_1" ON redbox."figsharesync" ("oid") NULLS NOT DISTINCT;
CREATE UNIQUE INDEX "figsharesync_namespace_1_articleId_1" ON redbox."figsharesync" ("namespace", "articleId") WHERE namespace IS NOT NULL AND "articleId" IS NOT NULL;
CREATE INDEX "figsharesync_nextActionAt_1_dispatchUntil_1" ON redbox."figsharesync" ("nextActionAt", "dispatchUntil");

COMMIT;
