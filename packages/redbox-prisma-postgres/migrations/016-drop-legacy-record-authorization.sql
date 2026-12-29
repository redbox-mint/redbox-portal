BEGIN;

LOCK TABLE redbox.record IN SHARE ROW EXCLUSIVE MODE;

-- A populated nested value, including an empty array, takes precedence.
-- A legacy string is one principal. Never stringify malformed grants.
CREATE FUNCTION pg_temp.record_legacy_grants(
  legacy jsonb, present text[], extra jsonb, field_name text
) RETURNS text[] LANGUAGE plpgsql AS $$
DECLARE
  converted text[];
BEGIN
  IF present IS NOT NULL OR NULLIF(extra -> field_name, 'null'::jsonb) IS NOT NULL
    OR legacy IS NULL OR legacy = 'null'::jsonb THEN
    RETURN present;
  END IF;

  IF extra IS NOT NULL AND jsonb_typeof(extra) NOT IN ('object', 'null') THEN
    RAISE EXCEPTION 'Cannot migrate legacy authorization % for a non-object authorization value', field_name;
  END IF;

  IF jsonb_typeof(legacy) = 'string' THEN
    RETURN ARRAY[legacy #>> '{}'];
  END IF;

  converted := redbox.record_json_text_array(legacy);
  IF converted IS NULL THEN
    RAISE EXCEPTION 'Cannot migrate non-string legacy authorization %', field_name;
  END IF;
  RETURN converted;
END;
$$;

UPDATE redbox.record SET
  auth_edit = pg_temp.record_legacy_grants(authorization_edit, auth_edit, auth_extra, 'edit'),
  auth_view = pg_temp.record_legacy_grants(authorization_view, auth_view, auth_extra, 'view'),
  auth_edit_roles = pg_temp.record_legacy_grants("authorization_editRoles", auth_edit_roles, auth_extra, 'editRoles'),
  auth_view_roles = pg_temp.record_legacy_grants("authorization_viewRoles", auth_view_roles, auth_extra, 'viewRoles'),
  auth_edit_pending = pg_temp.record_legacy_grants("authorization_editPending", auth_edit_pending, auth_extra, 'editPending'),
  auth_view_pending = pg_temp.record_legacy_grants("authorization_viewPending", auth_view_pending, auth_extra, 'viewPending')
WHERE COALESCE(authorization_edit, authorization_view, "authorization_editRoles",
  "authorization_viewRoles", "authorization_editPending", "authorization_viewPending") IS NOT NULL;

-- Explicit nested nulls remain unless a legacy grant filled that slot.
UPDATE redbox.record SET
  auth_extra = CASE
    WHEN auth_extra = 'null'::jsonb THEN NULL
    ELSE auth_extra - array_remove(ARRAY[
      CASE WHEN auth_edit IS NOT NULL AND auth_extra -> 'edit' = 'null'::jsonb THEN 'edit' END,
      CASE WHEN auth_view IS NOT NULL AND auth_extra -> 'view' = 'null'::jsonb THEN 'view' END,
      CASE WHEN auth_edit_roles IS NOT NULL AND auth_extra -> 'editRoles' = 'null'::jsonb THEN 'editRoles' END,
      CASE WHEN auth_view_roles IS NOT NULL AND auth_extra -> 'viewRoles' = 'null'::jsonb THEN 'viewRoles' END,
      CASE WHEN auth_edit_pending IS NOT NULL AND auth_extra -> 'editPending' = 'null'::jsonb THEN 'editPending' END,
      CASE WHEN auth_view_pending IS NOT NULL AND auth_extra -> 'viewPending' = 'null'::jsonb THEN 'viewPending' END
    ], NULL::text)
  END
WHERE COALESCE(auth_edit, auth_view, auth_edit_roles, auth_view_roles, auth_edit_pending, auth_view_pending) IS NOT NULL
  AND jsonb_typeof(auth_extra) IN ('object', 'null');

UPDATE redbox.record SET _present = _present - ARRAY[
  'authorization_edit', 'authorization_view', 'authorization_editRoles',
  'authorization_viewRoles', 'authorization_editPending', 'authorization_viewPending'
]
WHERE _present ?| ARRAY[
  'authorization_edit', 'authorization_view', 'authorization_editRoles',
  'authorization_viewRoles', 'authorization_editPending', 'authorization_viewPending'
];

ALTER TABLE redbox.record
  DROP COLUMN authorization_edit,
  DROP COLUMN authorization_view,
  DROP COLUMN "authorization_editRoles",
  DROP COLUMN "authorization_viewRoles",
  DROP COLUMN "authorization_editPending",
  DROP COLUMN "authorization_viewPending";

COMMIT;
