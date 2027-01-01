BEGIN;

CREATE TABLE redbox.recordschemaartifact (
  _id text PRIMARY KEY,
  digest text COLLATE "C" UNIQUE NULLS NOT DISTINCT,
  document jsonb,
  "contractFormat" text,
  completeness text,
  "byteLength" double precision,
  "createdAt" timestamptz,
  "updatedAt" timestamptz,
  "lastAccessedAt" timestamptz
);

CREATE TABLE redbox.recordschemareference (
  _id text PRIMARY KEY,
  "referenceKey" text COLLATE "C" UNIQUE NULLS NOT DISTINCT,
  digest text COLLATE "C",
  kind text,
  brand text,
  portal text,
  "schemaKind" text,
  "recordType" text,
  oid text,
  operation text,
  owner text,
  purpose text,
  "expiresAt" timestamptz,
  "createdAt" timestamptz,
  "updatedAt" timestamptz
);
CREATE INDEX recordschemareference_grant_idx
  ON redbox.recordschemareference (digest, kind, brand, portal, "referenceKey");
CREATE INDEX recordschemareference_auth_oid_idx
  ON redbox.recordschemareference (digest, kind, brand, portal, "schemaKind", "recordType", operation, oid);
CREATE INDEX recordschemareference_auth_cursor_idx
  ON redbox.recordschemareference (digest, kind, brand, portal, "schemaKind", "recordType", operation, "referenceKey");
CREATE INDEX recordschemareference_oid_idx ON redbox.recordschemareference (oid, kind) WHERE oid IS NOT NULL;
CREATE INDEX recordschemareference_pin_idx ON redbox.recordschemareference ("expiresAt") WHERE kind = 'pin';

CREATE TABLE redbox.recordaudit (
  _id text PRIMARY KEY,
  "redboxOid" text,
  "occurredAt" text,
  "user" jsonb,
  record jsonb,
  "dateCreated" text,
  action text,
  "executionSummary" jsonb,
  concurrency jsonb,
  "createdAt" text,
  "updatedAt" text
);
CREATE INDEX recordaudit_oid_created_idx ON redbox.recordaudit ("redboxOid", "createdAt");

CREATE TABLE redbox.integrationaudit (
  _id text PRIMARY KEY,
  "redboxOid" text,
  "brandId" text,
  "integrationName" text,
  "integrationAction" text,
  "triggeredBy" text,
  status text,
  message text,
  "errorDetail" text,
  "httpStatusCode" double precision,
  "traceId" text,
  "spanId" text,
  "parentSpanId" text,
  "startedAt" text,
  "completedAt" text,
  "durationMs" double precision,
  "requestSummary" jsonb,
  "responseSummary" jsonb,
  "dateCreated" text,
  "createdAt" text,
  "updatedAt" text
);
CREATE INDEX integrationaudit_oid_started_idx ON redbox.integrationaudit ("redboxOid", "startedAt", "dateCreated");

COMMIT;
