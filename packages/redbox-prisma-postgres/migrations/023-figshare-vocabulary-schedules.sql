-- Existing mirrors remain manual until an administrator enables automatic sync.
ALTER TABLE redbox."figsharevocabularysource"
  ADD COLUMN "syncSchedule" text COLLATE "C",
  ADD COLUMN "nextSyncAt" text COLLATE "C",
  ADD COLUMN "settingsRevision" double precision,
  ADD COLUMN "lastScheduleStatus" text COLLATE "C",
  ADD COLUMN "lastScheduleAttemptAt" text COLLATE "C";
