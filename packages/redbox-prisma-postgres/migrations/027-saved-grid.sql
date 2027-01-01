CREATE TABLE redbox.savedgrid (
  _id text COLLATE "C" PRIMARY KEY,
  "brandId" text NOT NULL,
  portal text NOT NULL,
  definition jsonb NOT NULL,
  revision double precision NOT NULL CHECK (revision >= 1 AND revision = trunc(revision)),
  "createdAt" text,
  "updatedAt" text,
  "updatedBy" jsonb
);
CREATE INDEX savedgrid_scope_idx ON redbox.savedgrid ("brandId", portal, _id);
