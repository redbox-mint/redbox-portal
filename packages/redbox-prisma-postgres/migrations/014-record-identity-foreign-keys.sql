BEGIN;

-- Backfill claims for records written before the foreign keys were introduced.
-- Reserve the identity first, using the active incarnation when both states exist.
LOCK TABLE redbox.record, redbox.deletedrecord, redbox.recordidentity IN SHARE ROW EXCLUSIVE MODE;

WITH candidates AS (
  SELECT "redboxOid", btrim("incarnationId") AS incarnation, "createdAt", 1 AS priority
  FROM redbox.record
  UNION ALL
  SELECT "redboxOid", btrim("incarnationId"), "createdAt", 2
  FROM redbox.deletedrecord
  UNION ALL
  SELECT "redboxOid", btrim("deletedRecordMetadata" ->> 'incarnationId'), "createdAt", 3
  FROM redbox.deletedrecord
),
missing_claims AS (
  SELECT DISTINCT ON (candidate."redboxOid")
    candidate."redboxOid", candidate.incarnation, candidate."createdAt"
  FROM candidates candidate
  WHERE NOT EXISTS (
    SELECT FROM redbox.recordidentity identity WHERE identity."redboxOid" = candidate."redboxOid"
  )
  ORDER BY candidate."redboxOid",
    (candidate.incarnation ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') DESC NULLS LAST,
    candidate.priority
)
INSERT INTO redbox.recordidentity (_id, "redboxOid", "incarnationId", "createdAt")
SELECT left(replace(gen_random_uuid()::text, '-', ''), 24), "redboxOid",
  CASE WHEN incarnation ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    THEN incarnation ELSE gen_random_uuid()::text END,
  COALESCE("createdAt", to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
FROM missing_claims;

ALTER TABLE redbox.record
  ADD CONSTRAINT "record_redboxOid_fkey"
  FOREIGN KEY ("redboxOid") REFERENCES redbox.recordidentity ("redboxOid")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE redbox.deletedrecord
  ADD CONSTRAINT "deletedrecord_redboxOid_fkey"
  FOREIGN KEY ("redboxOid") REFERENCES redbox.recordidentity ("redboxOid")
  ON DELETE RESTRICT ON UPDATE RESTRICT;

COMMIT;
