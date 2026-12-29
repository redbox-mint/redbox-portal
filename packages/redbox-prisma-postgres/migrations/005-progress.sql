BEGIN;

CREATE TABLE redbox.asynchprogress (
  _id text PRIMARY KEY,
  name text,
  branding text,
  date_started text,
  date_completed text,
  started_by text,
  "currentIdx" double precision,
  "targetIdx" double precision,
  status text,
  message text,
  metadata jsonb,
  "relatedRecordId" text,
  "taskType" text,
  "createdAt" text,
  "updatedAt" text
);
CREATE INDEX asynchprogress_brand_idx ON redbox.asynchprogress (branding);

CREATE TABLE redbox.workspaceasync (
  _id text PRIMARY KEY,
  name text,
  "recordType" text,
  date_started text,
  date_completed text,
  started_by text,
  service text,
  method text,
  args jsonb,
  status text,
  message jsonb,
  "createdAt" text,
  "updatedAt" text
);
CREATE INDEX workspaceasync_status_type_idx ON redbox.workspaceasync (status, "recordType");

COMMIT;
