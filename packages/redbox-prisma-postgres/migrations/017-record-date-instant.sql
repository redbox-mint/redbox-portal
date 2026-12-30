BEGIN;

-- Compare legacy ISO date strings as instants without rewriting the record.
-- Missing, malformed and out-of-range values must not match even a <> filter.
CREATE FUNCTION redbox.record_date_instant(value text)
RETURNS timestamptz LANGUAGE plpgsql STABLE STRICT
SET timezone = 'UTC' AS $$
BEGIN
  IF value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}([Tt][0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]+)?)?([Zz]|[+-][0-9]{2}:?[0-9]{2})?)?$' THEN
    RETURN NULL;
  END IF;
  RETURN value::timestamptz;
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_time_zone_displacement_value THEN
  RETURN NULL;
END;
$$;

COMMIT;
