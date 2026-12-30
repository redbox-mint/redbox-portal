BEGIN;
ALTER TABLE redbox.figsharesync ADD COLUMN "namespaceKey" text COLLATE "C",
  ADD COLUMN "pendingMetadata" jsonb,
  ADD COLUMN "articleKey" text COLLATE "C", ADD COLUMN "bindingConflict" boolean;
CREATE UNIQUE INDEX "figsharesync_namespaceKey_1_articleKey_1"
  ON redbox.figsharesync ("namespaceKey", "articleKey")
  WHERE "namespaceKey" IS NOT NULL AND "articleKey" IS NOT NULL;
CREATE INDEX "figsharesync_brandId_1_oid_1" ON redbox.figsharesync ("brandId", oid);

-- Keep the exact ordering of the reviewed command for comparison with its opaque ID.
CREATE TABLE redbox.figshareadminpreview (
  _id text COLLATE "C" PRIMARY KEY,
  "userId" text COLLATE "C" NOT NULL,
  "brandId" text COLLATE "C" NOT NULL,
  oid text COLLATE "C" NOT NULL,
  state text COLLATE "C" NOT NULL,
  nonce text COLLATE "C",
  action text COLLATE "C",
  review text COLLATE "C",
  outcome jsonb,
  "expiresAt" timestamptz NOT NULL,
  "claimedAt" timestamptz,
  "retainUntil" timestamptz
);
CREATE INDEX "figshareadminpreview_expiry" ON redbox.figshareadminpreview ("expiresAt");
COMMIT;
