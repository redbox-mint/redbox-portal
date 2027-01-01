BEGIN;

CREATE TABLE redbox."vocabulary" (
  _id text COLLATE "C" PRIMARY KEY,
  _extensions jsonb,
  "name" text COLLATE "C",
  "description" text COLLATE "C",
  "type" text COLLATE "C",
  "source" text COLLATE "C",
  "sourceId" text COLLATE "C",
  "sourceVersionId" text COLLATE "C",
  "lastSyncedAt" text COLLATE "C",
  "slug" text COLLATE "C",
  "owner" text COLLATE "C",
  "branding" text COLLATE "C",
  "rvaSourceKey" text COLLATE "C",
  "figshareSourceKey" text COLLATE "C",
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE TABLE redbox."vocabularyentry" (
  _id text COLLATE "C" PRIMARY KEY,
  _extensions jsonb,
  "vocabulary" text COLLATE "C",
  "label" text COLLATE "C",
  "labelLower" text COLLATE "C",
  "value" text COLLATE "C",
  "valueLower" text COLLATE "C",
  "parent" text COLLATE "C",
  "identifier" text COLLATE "C",
  "order" double precision,
  "historical" boolean,
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE TABLE redbox."figsharevocabularysource" (
  _id text COLLATE "C" PRIMARY KEY,
  _extensions jsonb,
  "branding" text COLLATE "C",
  "vocabulary" text COLLATE "C",
  "scope" text COLLATE "C",
  "taxonomyId" text COLLATE "C",
  "connectionKey" text COLLATE "C",
  "displayName" text COLLATE "C",
  "remoteHash" text COLLATE "C",
  "lastSyncedAt" text COLLATE "C",
  "lastSyncRun" text COLLATE "C",
  "archived" boolean,
  "createdBy" text COLLATE "C",
  "updatedBy" text COLLATE "C",
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE TABLE redbox."figsharevocabularycategory" (
  _id text COLLATE "C" PRIMARY KEY,
  _extensions jsonb,
  "source" text COLLATE "C",
  "entry" text COLLATE "C",
  "sourceId" text COLLATE "C",
  "categoryId" double precision,
  "taxonomyId" text COLLATE "C",
  "parentSourceId" text COLLATE "C",
  "path" jsonb,
  "selectable" boolean,
  "historical" boolean,
  "firstSeenAt" text COLLATE "C",
  "lastSeenAt" text COLLATE "C",
  "contentHash" text COLLATE "C",
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE TABLE redbox."figsharevocabularycrosswalk" (
  _id text COLLATE "C" PRIMARY KEY,
  _extensions jsonb,
  "branding" text COLLATE "C",
  "name" text COLLATE "C",
  "localVocabulary" text COLLATE "C",
  "figshareSource" text COLLATE "C",
  "status" text COLLATE "C",
  "workingRevision" double precision,
  "approvedRevision" double precision,
  "approvedAt" text COLLATE "C",
  "approvedBy" text COLLATE "C",
  "updatedBy" text COLLATE "C",
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE TABLE redbox."figsharevocabularycrosswalkmapping" (
  _id text COLLATE "C" PRIMARY KEY,
  _extensions jsonb,
  "crosswalk" text COLLATE "C",
  "revision" double precision,
  "localEntry" text COLLATE "C",
  "figshareCategory" text COLLATE "C",
  "status" text COLLATE "C",
  "matchType" text COLLATE "C",
  "evidence" jsonb,
  "approvedAt" text COLLATE "C",
  "approvedBy" text COLLATE "C",
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE TABLE redbox."figsharevocabularysyncrun" (
  _id text COLLATE "C" PRIMARY KEY,
  _extensions jsonb,
  "branding" text COLLATE "C",
  "source" text COLLATE "C",
  "scope" text COLLATE "C",
  "taxonomyId" text COLLATE "C",
  "localVocabulary" text COLLATE "C",
  "crosswalk" text COLLATE "C",
  "createLocalClone" boolean,
  "localCloneName" text COLLATE "C",
  "localCloneSlug" text COLLATE "C",
  "normalizerVersion" text COLLATE "C",
  "state" text COLLATE "C",
  "baseHash" text COLLATE "C",
  "remoteHash" text COLLATE "C",
  "normalizedSnapshot" jsonb,
  "diff" jsonb,
  "proposals" jsonb,
  "summary" jsonb,
  "warnings" jsonb,
  "result" jsonb,
  "expiresAt" text COLLATE "C",
  "requestedBy" text COLLATE "C",
  "appliedBy" text COLLATE "C",
  "appliedAt" text COLLATE "C",
  "errorCode" text COLLATE "C",
  "errorDetail" text COLLATE "C",
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE INDEX "vocabulary_branding_1_slug_1" ON redbox."vocabulary" ("branding", "slug");
CREATE INDEX "vocabulary_rvaSourceKey_1" ON redbox."vocabulary" ("rvaSourceKey");
CREATE INDEX "vocabulary_figshareSourceKey_1" ON redbox."vocabulary" ("figshareSourceKey");
CREATE INDEX "vocabularyentry_vocabulary_1_labelLower_1" ON redbox."vocabularyentry" ("vocabulary", "labelLower");
CREATE INDEX "vocabularyentry_vocabulary_1_valueLower_1" ON redbox."vocabularyentry" ("vocabulary", "valueLower");
CREATE INDEX "vocabularyentry_vocabulary_1_identifier_1" ON redbox."vocabularyentry" ("vocabulary", "identifier");
CREATE INDEX "figsharevocabularysource_branding_1_scope_1_taxonomyId_1" ON redbox."figsharevocabularysource" ("branding", "scope", "taxonomyId");
CREATE INDEX "figsharevocabularysource_vocabulary_1" ON redbox."figsharevocabularysource" ("vocabulary");
CREATE INDEX "figsharevocabularysource_branding_1_lastSyncedAt_1" ON redbox."figsharevocabularysource" ("branding", "lastSyncedAt");
CREATE INDEX "figsharevocabularycategory_source_1_sourceId_1" ON redbox."figsharevocabularycategory" ("source", "sourceId");
CREATE INDEX "figsharevocabularycategory_source_1_categoryId_1" ON redbox."figsharevocabularycategory" ("source", "categoryId");
CREATE INDEX "figsharevocabularycategory_entry_1" ON redbox."figsharevocabularycategory" ("entry");
CREATE INDEX "figsharevocabularycategory_source_1_historical_1_selectable_1" ON redbox."figsharevocabularycategory" ("source", "historical", "selectable");
CREATE INDEX "figsharevocabularycrosswalk_branding_1_name_1" ON redbox."figsharevocabularycrosswalk" ("branding", "name");
CREATE INDEX "figsharevocabularycrosswalk_localVocabulary_1_figsh_033cf3dfb9" ON redbox."figsharevocabularycrosswalk" ("localVocabulary", "figshareSource", "status");
CREATE INDEX "figsharevocabularycrosswalkmapping_crosswalk_1_revi_4f1801d311" ON redbox."figsharevocabularycrosswalkmapping" ("crosswalk", "revision", "localEntry", "figshareCategory");
CREATE INDEX "figsharevocabularycrosswalkmapping_crosswalk_1_revi_a5f8feb74b" ON redbox."figsharevocabularycrosswalkmapping" ("crosswalk", "revision", "status", "localEntry");
CREATE INDEX "figsharevocabularycrosswalkmapping_figshareCategory_1" ON redbox."figsharevocabularycrosswalkmapping" ("figshareCategory");
CREATE INDEX "figsharevocabularysyncrun_source_1_createdAt_-1" ON redbox."figsharevocabularysyncrun" ("source", "createdAt" DESC);
CREATE INDEX "figsharevocabularysyncrun_state_1_expiresAt_1" ON redbox."figsharevocabularysyncrun" ("state", "expiresAt");
CREATE INDEX "figsharevocabularysyncrun_branding_1_createdAt_-1" ON redbox."figsharevocabularysyncrun" ("branding", "createdAt" DESC);

COMMIT;
