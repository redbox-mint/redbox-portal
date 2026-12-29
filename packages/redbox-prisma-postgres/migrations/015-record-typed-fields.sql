BEGIN;

-- Preserve nulls, empty objects and legacy extension data while moving standard
-- record properties out of the three JSONB document columns.
CREATE FUNCTION redbox.record_json_text(value jsonb) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN CASE WHEN jsonb_typeof(value) = 'string' THEN value #>> '{}' END;

CREATE FUNCTION redbox.record_json_text_array(value jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN CASE WHEN jsonb_typeof(value) = 'array'
  AND NOT jsonb_path_exists(value, '$[*] ? (@.type() != "string")')
  THEN ARRAY(SELECT jsonb_array_elements_text(value)) END;

ALTER TABLE redbox.record
  ADD COLUMN auth_edit text[],
  ADD COLUMN auth_view text[],
  ADD COLUMN auth_edit_roles text[],
  ADD COLUMN auth_view_roles text[],
  ADD COLUMN auth_edit_pending text[],
  ADD COLUMN auth_view_pending text[],
  ADD COLUMN auth_extra jsonb,
  ADD COLUMN workflow_stage text COLLATE "C",
  ADD COLUMN workflow_stage_label text COLLATE "C",
  ADD COLUMN workflow_extra jsonb,
  ADD COLUMN meta_package_type text COLLATE "C",
  ADD COLUMN meta_package_name text COLLATE "C",
  ADD COLUMN meta_brand_id text COLLATE "C",
  ADD COLUMN meta_created_by text COLLATE "C",
  ADD COLUMN meta_type text COLLATE "C",
  ADD COLUMN meta_search_core text COLLATE "C",
  ADD COLUMN meta_created_on text COLLATE "C",
  ADD COLUMN meta_last_save_date text COLLATE "C",
  ADD COLUMN meta_last_saved_by text COLLATE "C",
  ADD COLUMN meta_form text COLLATE "C",
  ADD COLUMN meta_attachment_fields text[],
  ADD COLUMN meta_extra jsonb;

UPDATE redbox.record SET
  auth_edit = redbox.record_json_text_array("authorization" -> 'edit'),
  auth_view = redbox.record_json_text_array("authorization" -> 'view'),
  auth_edit_roles = redbox.record_json_text_array("authorization" -> 'editRoles'),
  auth_view_roles = redbox.record_json_text_array("authorization" -> 'viewRoles'),
  auth_edit_pending = redbox.record_json_text_array("authorization" -> 'editPending'),
  auth_view_pending = redbox.record_json_text_array("authorization" -> 'viewPending'),
  auth_extra = CASE WHEN jsonb_typeof("authorization") = 'object' THEN "authorization" - array_remove(ARRAY[
    CASE WHEN redbox.record_json_text_array("authorization" -> 'edit') IS NOT NULL THEN 'edit' END,
    CASE WHEN redbox.record_json_text_array("authorization" -> 'view') IS NOT NULL THEN 'view' END,
    CASE WHEN redbox.record_json_text_array("authorization" -> 'editRoles') IS NOT NULL THEN 'editRoles' END,
    CASE WHEN redbox.record_json_text_array("authorization" -> 'viewRoles') IS NOT NULL THEN 'viewRoles' END,
    CASE WHEN redbox.record_json_text_array("authorization" -> 'editPending') IS NOT NULL THEN 'editPending' END,
    CASE WHEN redbox.record_json_text_array("authorization" -> 'viewPending') IS NOT NULL THEN 'viewPending' END
  ], NULL::text) ELSE "authorization" END,
  workflow_stage = redbox.record_json_text("workflow" -> 'stage'),
  workflow_stage_label = redbox.record_json_text("workflow" -> 'stageLabel'),
  workflow_extra = CASE WHEN jsonb_typeof("workflow") = 'object' THEN "workflow" - array_remove(ARRAY[
    CASE WHEN redbox.record_json_text("workflow" -> 'stage') IS NOT NULL THEN 'stage' END,
    CASE WHEN redbox.record_json_text("workflow" -> 'stageLabel') IS NOT NULL THEN 'stageLabel' END
  ], NULL::text) ELSE "workflow" END,
  meta_package_type = redbox.record_json_text("metaMetadata" -> 'packageType'),
  meta_package_name = redbox.record_json_text("metaMetadata" -> 'packageName'),
  meta_brand_id = redbox.record_json_text("metaMetadata" -> 'brandId'),
  meta_created_by = redbox.record_json_text("metaMetadata" -> 'createdBy'),
  meta_type = redbox.record_json_text("metaMetadata" -> 'type'),
  meta_search_core = redbox.record_json_text("metaMetadata" -> 'searchCore'),
  meta_created_on = redbox.record_json_text("metaMetadata" -> 'createdOn'),
  meta_last_save_date = redbox.record_json_text("metaMetadata" -> 'lastSaveDate'),
  meta_last_saved_by = redbox.record_json_text("metaMetadata" -> 'lastSavedBy'),
  meta_form = redbox.record_json_text("metaMetadata" -> 'form'),
  meta_attachment_fields = redbox.record_json_text_array("metaMetadata" -> 'attachmentFields'),
  meta_extra = CASE WHEN jsonb_typeof("metaMetadata") = 'object' THEN "metaMetadata" - array_remove(ARRAY[
    CASE WHEN redbox.record_json_text("metaMetadata" -> 'packageType') IS NOT NULL THEN 'packageType' END,
    CASE WHEN redbox.record_json_text("metaMetadata" -> 'packageName') IS NOT NULL THEN 'packageName' END,
    CASE WHEN redbox.record_json_text("metaMetadata" -> 'brandId') IS NOT NULL THEN 'brandId' END,
    CASE WHEN redbox.record_json_text("metaMetadata" -> 'createdBy') IS NOT NULL THEN 'createdBy' END,
    CASE WHEN redbox.record_json_text("metaMetadata" -> 'type') IS NOT NULL THEN 'type' END,
    CASE WHEN redbox.record_json_text("metaMetadata" -> 'searchCore') IS NOT NULL THEN 'searchCore' END,
    CASE WHEN redbox.record_json_text("metaMetadata" -> 'createdOn') IS NOT NULL THEN 'createdOn' END,
    CASE WHEN redbox.record_json_text("metaMetadata" -> 'lastSaveDate') IS NOT NULL THEN 'lastSaveDate' END,
    CASE WHEN redbox.record_json_text("metaMetadata" -> 'lastSavedBy') IS NOT NULL THEN 'lastSavedBy' END,
    CASE WHEN redbox.record_json_text("metaMetadata" -> 'form') IS NOT NULL THEN 'form' END,
    CASE WHEN redbox.record_json_text_array("metaMetadata" -> 'attachmentFields') IS NOT NULL THEN 'attachmentFields' END
  ], NULL::text) ELSE "metaMetadata" END;

DROP INDEX IF EXISTS redbox.record_harvest_scope_idx;
DROP INDEX IF EXISTS redbox.record_scope_idx;

ALTER TABLE redbox.record
  DROP COLUMN "authorization",
  DROP COLUMN workflow,
  DROP COLUMN "metaMetadata",
  ADD CONSTRAINT record_auth_edit_elem_not_null_434ff613 CHECK (array_position("auth_edit", NULL) IS NULL),
  ADD CONSTRAINT record_auth_edit_pending_elem_not_null_742bdd99 CHECK (array_position("auth_edit_pending", NULL) IS NULL),
  ADD CONSTRAINT record_auth_edit_roles_elem_not_null_fd3f42d1 CHECK (array_position("auth_edit_roles", NULL) IS NULL),
  ADD CONSTRAINT record_auth_view_elem_not_null_665439d7 CHECK (array_position("auth_view", NULL) IS NULL),
  ADD CONSTRAINT record_auth_view_pending_elem_not_null_e8bc2f8c CHECK (array_position("auth_view_pending", NULL) IS NULL),
  ADD CONSTRAINT record_auth_view_roles_elem_not_null_e8056223 CHECK (array_position("auth_view_roles", NULL) IS NULL),
  ADD CONSTRAINT record_meta_attachment_fields_elem_not_null_f52b7ed8 CHECK (array_position("meta_attachment_fields", NULL) IS NULL);

CREATE INDEX record_harvest_scope_idx ON redbox.record ("harvestId", meta_brand_id, meta_type);
CREATE INDEX record_scope_idx ON redbox.record (meta_brand_id, meta_type);

COMMIT;
