BEGIN;
ALTER TABLE redbox.recordtype
  ADD COLUMN "packageName" text,
  ADD COLUMN "definitionSettings" jsonb,
  ADD COLUMN "refreshManaged" boolean,
  ADD COLUMN "deleteRoles" jsonb,
  ADD COLUMN "workflowGuards" jsonb,
  ADD COLUMN "integrationStatus" jsonb;
ALTER TABLE redbox.workflowstep ADD COLUMN "refreshManaged" boolean;
ALTER TABLE redbox.form ADD COLUMN "refreshManaged" boolean;
COMMIT;
