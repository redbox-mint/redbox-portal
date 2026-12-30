BEGIN;

CREATE TABLE redbox.emailtemplate (
  _id text COLLATE "C" PRIMARY KEY,
  "brandId" text COLLATE "C" NOT NULL,
  "templateId" text COLLATE "C" NOT NULL,
  "uid" text COLLATE "C",
  "subject" text COLLATE "C",
  "body" text COLLATE "C",
  "format" text COLLATE "C",
  "updatedBy" text COLLATE "C",
  "updatedByName" text COLLATE "C",
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C",
  "revision" double precision NOT NULL,
  "defaultHash" text COLLATE "C"
);
CREATE UNIQUE INDEX "emailtemplate_brandId_1_templateId_1" ON redbox.emailtemplate ("brandId", "templateId") NULLS NOT DISTINCT;

CREATE TABLE redbox.emailtemplatedraft (
  _id text COLLATE "C" PRIMARY KEY,
  "brandId" text COLLATE "C" NOT NULL,
  "templateId" text COLLATE "C" NOT NULL,
  "uid" text COLLATE "C",
  "subject" text COLLATE "C",
  "body" text COLLATE "C",
  "format" text COLLATE "C",
  "updatedBy" text COLLATE "C",
  "updatedByName" text COLLATE "C",
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C",
  "draftRevision" double precision,
  "baseVersion" jsonb,
  "restoredFromVersion" double precision
);
CREATE UNIQUE INDEX "emailtemplatedraft_brandId_1_templateId_1" ON redbox.emailtemplatedraft ("brandId", "templateId") NULLS NOT DISTINCT;

CREATE TABLE redbox.emailtemplatedraftrevision (
  _id text COLLATE "C" PRIMARY KEY,
  "revision" double precision NOT NULL
);

CREATE TABLE redbox.emailtemplatehistory (
  _id text COLLATE "C" PRIMARY KEY,
  "brandId" text COLLATE "C" NOT NULL,
  "templateId" text COLLATE "C" NOT NULL,
  "version" double precision NOT NULL,
  "actorId" text COLLATE "C",
  "actorDisplayName" text COLLATE "C",
  "createdAt" text COLLATE "C",
  "event" text COLLATE "C",
  "subject" text COLLATE "C",
  "body" text COLLATE "C",
  "format" text COLLATE "C",
  "restoredFromVersion" double precision,
  "defaultHash" text COLLATE "C",
  "liveId" text COLLATE "C",
  "previousLiveToken" jsonb,
  "draftRevision" double precision
);
CREATE UNIQUE INDEX "emailtemplatehistory_brandId_1_templateId_1_version_1" ON redbox.emailtemplatehistory ("brandId", "templateId", "version") NULLS NOT DISTINCT;

CREATE TABLE redbox.emailtemplatelifecyclehead (
  _id text COLLATE "C" PRIMARY KEY,
  "brandId" text COLLATE "C" NOT NULL,
  "templateId" text COLLATE "C" NOT NULL,
  "version" double precision NOT NULL,
  "committedVersion" double precision,
  "liveToken" jsonb,
  "reservation" double precision
);
CREATE UNIQUE INDEX "emailtemplatelifecyclehead_brandId_1_templateId_1" ON redbox.emailtemplatelifecyclehead ("brandId", "templateId") NULLS NOT DISTINCT;

CREATE TABLE redbox.emailtemplatereconciliation (
  _id text COLLATE "C" PRIMARY KEY,
  "brandId" text COLLATE "C" NOT NULL,
  "templateId" text COLLATE "C" NOT NULL,
  "version" double precision NOT NULL,
  "actorId" text COLLATE "C",
  "actorDisplayName" text COLLATE "C",
  "createdAt" text COLLATE "C",
  "outcome" text COLLATE "C"
);
CREATE UNIQUE INDEX "emailtemplatereconciliation_brandId_1_templateId_1_version_1" ON redbox.emailtemplatereconciliation ("brandId", "templateId", "version") NULLS NOT DISTINCT;

COMMIT;
