BEGIN;

CREATE TABLE redbox.brandingconfig (
  _id text PRIMARY KEY,
  name text COLLATE "C",
  css text,
  variables jsonb,
  version double precision,
  hash text,
  logo jsonb,
  favicon jsonb,
  typeface jsonb,
  "draftTypeface" jsonb,
  "draftRevision" double precision,
  "createdAt" text,
  "updatedAt" text
);
CREATE INDEX brandingconfig_name_idx ON redbox.brandingconfig (name);

CREATE TABLE redbox.brandingconfighistory (
  _id text PRIMARY KEY,
  branding text,
  version double precision,
  hash text,
  css text,
  variables jsonb,
  typeface jsonb,
  "actorId" text,
  "actorDisplayName" text,
  "restoredFromVersion" double precision,
  "dateCreated" text,
  "createdAt" text,
  "updatedAt" text
);
CREATE INDEX brandingconfighistory_version_idx ON redbox.brandingconfighistory (branding, version);

COMMIT;
