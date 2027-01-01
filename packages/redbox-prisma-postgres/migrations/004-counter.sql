BEGIN;

CREATE TABLE redbox.counter (
  _id text PRIMARY KEY,
  name text COLLATE "C" UNIQUE NULLS NOT DISTINCT,
  branding text,
  value double precision,
  "createdAt" text,
  "updatedAt" text
);

COMMIT;
