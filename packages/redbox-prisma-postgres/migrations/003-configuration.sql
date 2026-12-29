BEGIN;

CREATE TABLE redbox.appconfig (
  _id text PRIMARY KEY,
  branding text,
  "configKey" text COLLATE "C",
  "configData" jsonb,
  "createdAt" text,
  "updatedAt" text
);
CREATE INDEX appconfig_brand_key_idx ON redbox.appconfig (branding, "configKey");

CREATE TABLE redbox.dashboardconfiguration (
  _id text PRIMARY KEY,
  branding text COLLATE "C" UNIQUE NULLS NOT DISTINCT,
  revision double precision,
  "configData" jsonb,
  provenance jsonb,
  "createdAt" text,
  "updatedAt" text
);

CREATE TABLE redbox.i18nbundle (
  _id text PRIMARY KEY,
  branding text,
  locale text COLLATE "C",
  "displayName" text,
  namespace text COLLATE "C",
  enabled boolean,
  data jsonb,
  uid text COLLATE "C" UNIQUE NULLS NOT DISTINCT,
  "createdAt" text,
  "updatedAt" text
);
CREATE INDEX i18nbundle_brand_locale_idx ON redbox.i18nbundle (branding, locale, namespace);

CREATE TABLE redbox.i18ntranslation (
  _id text PRIMARY KEY,
  branding text,
  bundle text,
  locale text COLLATE "C",
  key text COLLATE "C",
  namespace text COLLATE "C",
  value jsonb,
  category text,
  description text,
  "contentFormat" text,
  uid text COLLATE "C" UNIQUE NULLS NOT DISTINCT,
  "createdAt" text,
  "updatedAt" text
);
CREATE INDEX i18ntranslation_brand_locale_idx ON redbox.i18ntranslation (branding, locale, namespace, key);

CREATE TABLE redbox.appconfigsecretlocks (
  _id text PRIMARY KEY,
  owner text,
  "expiresAt" timestamptz NOT NULL,
  "cacheToken" text
);

COMMIT;
