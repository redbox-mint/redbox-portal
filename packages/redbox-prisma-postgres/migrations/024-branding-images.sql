BEGIN;

ALTER TABLE redbox.brandingconfig
  ADD COLUMN "draftImages" jsonb,
  ADD COLUMN "imageCleanup" jsonb;
ALTER TABLE redbox.brandingconfighistory ADD COLUMN images jsonb;

COMMIT;
