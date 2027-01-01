BEGIN;

ALTER TABLE redbox.harvestrun
  ADD COLUMN "activeSubmissions" double precision DEFAULT 0,
  ADD COLUMN "historyRetention" jsonb;

CREATE INDEX "harvestrun_status_1_completedAt_1__id_1" ON redbox.harvestrun ("status", "completedAt", "_id");
CREATE INDEX "harvestrun_brandId_1_startedAt_-1__id_-1" ON redbox.harvestrun ("brandId", "startedAt" DESC, "_id" DESC);
CREATE INDEX "harvestrunchunk_runId_1_brandId_1_submittedAt_1__id_1" ON redbox.harvestrunchunk ("runId", "brandId", "submittedAt", "_id");
CREATE INDEX "harvest_event_run_brand_createdAt_-1__id_-1" ON redbox.harvestrecordevent ("runId", "brandId", "createdAt" DESC, "_id" DESC);
CREATE INDEX "harvest_event_run_brand_outcome_1_createdAt_-1__id_-1" ON redbox.harvestrecordevent ("runId", "brandId", "outcome", "createdAt" DESC, "_id" DESC);
CREATE INDEX "harvest_event_run_brand_operation_1_createdAt_-1__id_-1" ON redbox.harvestrecordevent ("runId", "brandId", "operation", "createdAt" DESC, "_id" DESC);
CREATE INDEX "harvest_event_run_brand_chunkId_1_createdAt_1__id_1" ON redbox.harvestrecordevent ("runId", "brandId", "chunkId", "createdAt", "_id");
CREATE INDEX "harvest_event_run_brand_harvestId_1_createdAt_-1__id_-1" ON redbox.harvestrecordevent ("runId", "brandId", "harvestId", "createdAt" DESC, "_id" DESC);

COMMIT;
