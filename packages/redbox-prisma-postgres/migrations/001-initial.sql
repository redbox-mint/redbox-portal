BEGIN;

CREATE SCHEMA IF NOT EXISTS redbox;

CREATE TABLE redbox.cacheentry (
  _id text PRIMARY KEY,
  name text COLLATE "C" NOT NULL UNIQUE,
  data jsonb,
  ts_added double precision NOT NULL,
  "createdAt" text,
  "updatedAt" text
);

CREATE TABLE redbox.migration (
  _id text PRIMARY KEY,
  name text COLLATE "C" NOT NULL UNIQUE,
  source text,
  "appVersion" text,
  "ranAt" double precision NOT NULL,
  "durationMs" double precision,
  "executedBy" text,
  "createdAt" text,
  "updatedAt" text
);

CREATE TABLE redbox.record (
  _id text PRIMARY KEY,
  _present jsonb,
  "redboxOid" text COLLATE "C" NOT NULL UNIQUE,
  "harvestId" text,
  revision double precision,
  "incarnationId" text,
  "lifecycleOperationId" text,
  "metaMetadata" jsonb,
  metadata jsonb,
  workflow jsonb,
  "authorization" jsonb,
  "previousWorkflow" jsonb,
  notification jsonb,
  authorization_edit jsonb,
  authorization_view jsonb,
  "authorization_editRoles" jsonb,
  "authorization_viewRoles" jsonb,
  "authorization_editPending" jsonb,
  "authorization_viewPending" jsonb,
  "figshareSyncIntent" jsonb,
  "recordVersion" double precision,
  "dateCreated" text,
  "lastSaveDate" text,
  "createdAt" text,
  "updatedAt" text
);

CREATE TABLE redbox.deletedrecord (
  _id text PRIMARY KEY,
  _present jsonb,
  "redboxOid" text COLLATE "C" NOT NULL UNIQUE,
  revision double precision,
  "incarnationId" text,
  "brandId" text,
  "lifecycleState" text,
  "lifecycleOperation" jsonb,
  "deletedRecordMetadata" jsonb,
  "dateDeleted" text,
  "createdAt" text,
  "updatedAt" text
);

CREATE TABLE redbox.recordidentity (
  _id text PRIMARY KEY,
  _present jsonb,
  "redboxOid" text COLLATE "C" NOT NULL UNIQUE,
  "incarnationId" text,
  "createdAt" text
);

CREATE INDEX record_harvest_scope_idx
  ON redbox.record ("harvestId", ("metaMetadata" ->> 'brandId'), ("metaMetadata" ->> 'type'));
CREATE INDEX record_date_created_idx ON redbox.record ("dateCreated");
CREATE INDEX record_last_save_date_idx ON redbox.record ("lastSaveDate");
CREATE INDEX record_scope_idx ON redbox.record (("metaMetadata" ->> 'brandId'), ("metaMetadata" ->> 'type'));
CREATE INDEX deletedrecord_lifecycle_idx
  ON redbox.deletedrecord ("lifecycleState", ("lifecycleOperation" ->> 'requestId'));
CREATE INDEX deletedrecord_brand_idx ON redbox.deletedrecord ("brandId", "redboxOid");

COMMIT;
