BEGIN;
ALTER TABLE redbox.record ADD COLUMN "savedRevisionHookIntent" jsonb;
CREATE INDEX record_saved_revision_dispatch ON redbox.record ("redboxOid" COLLATE "C")
  WHERE "savedRevisionHookIntent" IS NOT NULL;

CREATE TABLE redbox.recordrenditionjob (
  _id text PRIMARY KEY,
  "brandId" text NOT NULL,
  oid text NOT NULL,
  revision double precision NOT NULL,
  rendition text NOT NULL,
  status text NOT NULL,
  "fileId" text,
  "artifactId" text,
  "retiredArtifactIds" jsonb,
  attempts double precision,
  "renderOptions" jsonb,
  "leaseId" text,
  "leaseUntil" double precision,
  CONSTRAINT recordrenditionjob_scope_key UNIQUE NULLS NOT DISTINCT ("brandId", oid, rendition, revision)
);
CREATE INDEX recordrenditionjob_due ON redbox.recordrenditionjob ("leaseUntil", rendition)
  WHERE "leaseUntil" IS NOT NULL;
COMMIT;
