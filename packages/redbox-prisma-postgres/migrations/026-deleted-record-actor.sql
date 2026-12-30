-- Historical tombstones have no reliable original deletion actor.
ALTER TABLE redbox.deletedrecord ADD COLUMN "deletedBy" jsonb;
CREATE INDEX deletedrecord_date_idx ON redbox.deletedrecord ("dateDeleted" COLLATE "C" DESC);
