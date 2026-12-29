BEGIN;

CREATE TABLE redbox."securityevent" (
  _id text COLLATE "C" PRIMARY KEY,
  "eventId" text COLLATE "C",
  "brandId" text COLLATE "C",
  "portalId" text COLLATE "C",
  "eventType" text COLLATE "C",
  "category" text COLLATE "C",
  "severity" text COLLATE "C",
  "occurredAt" text COLLATE "C",
  "source" text COLLATE "C",
  "actor" jsonb,
  "subject" jsonb,
  "resource" jsonb,
  "requestContext" jsonb,
  "payload" jsonb,
  "correlationId" text COLLATE "C",
  "traceId" text COLLATE "C",
  "deliveryState" text COLLATE "C",
  "leaseToken" text COLLATE "C",
  "leaseExpiresAt" text COLLATE "C",
  "nextEligibleAt" text COLLATE "C",
  "terminalAt" text COLLATE "C",
  "destinationStates" jsonb,
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE TABLE redbox."siemdeliveryattempt" (
  _id text COLLATE "C" PRIMARY KEY,
  "eventId" text COLLATE "C",
  "brandId" text COLLATE "C",
  "destinationId" text COLLATE "C",
  "adapterType" text COLLATE "C",
  "attemptNumber" double precision,
  "leaseToken" text COLLATE "C",
  "status" text COLLATE "C",
  "startedAt" text COLLATE "C",
  "completedAt" text COLLATE "C",
  "durationMs" double precision,
  "httpStatusCode" double precision,
  "responseSummary" jsonb,
  "errorSummary" jsonb,
  "createdAt" text COLLATE "C",
  "updatedAt" text COLLATE "C"
);

CREATE UNIQUE INDEX "securityevent_eventId_1" ON redbox."securityevent" ("eventId") NULLS NOT DISTINCT;
CREATE INDEX "securityevent_brandId_1_deliveryState_1_nextEligibl_82cc3a5b11" ON redbox."securityevent" ("brandId", "deliveryState", "nextEligibleAt", "occurredAt");
CREATE INDEX "securityevent_brandId_1_occurredAt_-1" ON redbox."securityevent" ("brandId", "occurredAt" DESC);
CREATE INDEX "securityevent_brandId_1_deliveryState_1_leaseExpiresAt_1" ON redbox."securityevent" ("brandId", "deliveryState", "leaseExpiresAt");
CREATE INDEX "securityevent_brandId_1_deliveryState_1_terminalAt_1" ON redbox."securityevent" ("brandId", "deliveryState", "terminalAt");
CREATE INDEX "securityevent_brandId_1_deliveryState_1_updatedAt_1" ON redbox."securityevent" ("brandId", "deliveryState", "updatedAt");
CREATE INDEX "siemdeliveryattempt_eventId_1_destinationId_1" ON redbox."siemdeliveryattempt" ("eventId", "destinationId");
CREATE INDEX "siemdeliveryattempt_brandId_1_startedAt_-1" ON redbox."siemdeliveryattempt" ("brandId", "startedAt" DESC);

COMMIT;
