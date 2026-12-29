BEGIN;

CREATE TABLE redbox.themeconfig (
  _id text PRIMARY KEY,
  name text COLLATE "C",
  css text,
  "createdAt" text,
  "updatedAt" text
);

CREATE TABLE redbox.form (
  _id text PRIMARY KEY,
  name text COLLATE "C",
  branding text,
  configuration jsonb,
  "attachmentFields" jsonb,
  "createdAt" text,
  "updatedAt" text
);
CREATE INDEX form_brand_name_idx ON redbox.form (branding, name);

CREATE TABLE redbox.recordtype (
  _id text PRIMARY KEY,
  key text COLLATE "C" UNIQUE NULLS NOT DISTINCT,
  name text COLLATE "C",
  branding text,
  "packageType" text,
  "searchCore" text,
  "searchFilters" jsonb,
  searchable boolean,
  "transferResponsibility" jsonb,
  "relatedTo" jsonb,
  hooks jsonb,
  dashboard jsonb,
  "recordValidation" jsonb,
  "concurrentModification" jsonb,
  "recordSchema" jsonb,
  "createdAt" text,
  "updatedAt" text
);
CREATE INDEX recordtype_brand_name_idx ON redbox.recordtype (branding, name);

CREATE TABLE redbox.workflowstep (
  _id text PRIMARY KEY,
  name text COLLATE "C",
  form text,
  config jsonb,
  starting boolean,
  "recordType" text,
  hidden boolean,
  "createdAt" text,
  "updatedAt" text
);
CREATE INDEX workflowstep_record_type_idx ON redbox.workflowstep ("recordType");

CREATE TABLE redbox.dashboardtype (
  _id text PRIMARY KEY,
  key text COLLATE "C" UNIQUE NULLS NOT DISTINCT,
  name text COLLATE "C",
  branding text,
  description text,
  "formatRules" jsonb,
  "tableConfig" jsonb,
  searchable boolean,
  system boolean,
  "createdAt" text,
  "updatedAt" text
);
CREATE INDEX dashboardtype_brand_name_idx ON redbox.dashboardtype (branding, name);

CREATE TABLE redbox.report (
  _id text PRIMARY KEY,
  key text COLLATE "C" UNIQUE NULLS NOT DISTINCT,
  name text COLLATE "C",
  title text,
  branding text,
  "reportSource" text,
  "solrQuery" jsonb,
  "databaseQuery" jsonb,
  filter jsonb,
  columns jsonb,
  "createdAt" text,
  "updatedAt" text
);
CREATE INDEX report_brand_idx ON redbox.report (branding);

CREATE TABLE redbox.namedquery (
  _id text PRIMARY KEY,
  key text COLLATE "C" UNIQUE NULLS NOT DISTINCT,
  name text COLLATE "C",
  branding text,
  "mongoQuery" text,
  "queryParams" text,
  "collectionName" text,
  "resultObjectMapping" text,
  "brandIdFieldPath" text,
  sort text,
  "expandRelations" boolean,
  "relatedRecordFilters" text,
  "createdAt" text,
  "updatedAt" text
);
CREATE INDEX namedquery_brand_idx ON redbox.namedquery (branding);

CREATE TABLE redbox.workspacetype (
  _id text PRIMARY KEY,
  name text COLLATE "C",
  branding text,
  label text,
  logo text,
  subtitle text,
  description text,
  "externallyProvisioned" boolean,
  "createdAt" text,
  "updatedAt" text
);
CREATE INDEX workspacetype_brand_name_idx ON redbox.workspacetype (branding, name);

COMMIT;
