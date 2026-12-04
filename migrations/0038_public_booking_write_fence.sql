CREATE TABLE {{schema}}.public_booking_rollout (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enforced_at timestamptz
);

INSERT INTO {{schema}}.public_booking_rollout (singleton) VALUES (true);
ALTER TABLE {{schema}}.public_booking_rollout ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON {{schema}}.public_booking_rollout FROM PUBLIC;

-- FOR SHARE serializes the cutover with old binaries too. A new public
-- reschedule also takes the same location lock used by maintenance changes.
CREATE FUNCTION {{schema}}.guard_public_booking_writes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  enforced timestamptz;
  route text := coalesce(current_setting('barberbookings.appointment_write', true), '');
  writer_role name := coalesce(nullif(current_setting('role', true), 'none'), session_user::text)::name;
  trusted_writer boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.start_time IS NOT DISTINCT FROM OLD.start_time
      AND NEW.barber_id IS NOT DISTINCT FROM OLD.barber_id
      AND NEW.location_id IS NOT DISTINCT FROM OLD.location_id
      AND NEW.duration_minutes IS NOT DISTINCT FROM OLD.duration_minutes
      AND (NEW.status <> 'booked' OR OLD.status = 'booked') THEN
      RETURN NEW;
    END IF;
  END IF;

  SELECT enforced_at INTO STRICT enforced
  FROM {{schema}}.public_booking_rollout WHERE singleton FOR SHARE;
  IF enforced IS NULL THEN RETURN NEW; END IF;

  -- Custom settings are writable by SQL callers. Check the original session
  -- role or its SET ROLE identity, since current_user here is the definer.
  SELECT EXISTS (
    SELECT 1 FROM pg_roles AS writer
    JOIN pg_class AS rollout ON rollout.oid = '{{schema}}.public_booking_rollout'::regclass
    WHERE writer.rolname = writer_role
      AND writer.rolname NOT IN ('anon', 'authenticated', 'service_role')
      AND has_table_privilege(writer.oid, rollout.oid, 'SELECT')
      AND (writer.rolsuper OR pg_has_role(writer.oid, rollout.relowner, 'USAGE'))
  ) INTO trusted_writer;
  IF trusted_writer AND route = 'admin' THEN RETURN NEW; END IF;
  IF trusted_writer AND TG_OP = 'INSERT' AND route = 'public-recovery' THEN RETURN NEW; END IF;

  IF trusted_writer AND TG_OP = 'UPDATE' AND route = 'public-reschedule' THEN
    PERFORM pg_advisory_xact_lock_shared(37701, NEW.location_id);
    IF NOT EXISTS (
      SELECT 1 FROM {{schema}}.public_booking_maintenance
      WHERE location_id = NEW.location_id AND stop_admission_at <= clock_timestamp()
    ) THEN RETURN NEW; END IF;
  END IF;

  -- The pre-recovery binary already handles this SQLSTATE and constraint as
  -- a safe HTTP conflict. It will not log SQL parameters with contact data.
  RAISE EXCEPTION 'Appointment write is fenced' USING
    ERRCODE = '23P01', CONSTRAINT = 'appointments_no_booked_overlap', HINT = 'PUBLIC_BOOKING_WRITE_FENCE';
END $$;

REVOKE ALL ON FUNCTION {{schema}}.guard_public_booking_writes() FROM PUBLIC;
DO $$
DECLARE role_name text;
BEGIN
  FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
    EXECUTE format('REVOKE ALL ON {{schema}}.public_booking_rollout FROM %I', role_name);
    EXECUTE format('REVOKE ALL ON FUNCTION {{schema}}.guard_public_booking_writes() FROM %I', role_name);
  END LOOP;
END $$;

CREATE TRIGGER public_booking_write_fence
BEFORE INSERT OR UPDATE OF start_time, barber_id, location_id, duration_minutes, status
ON {{schema}}.appointments
FOR EACH ROW EXECUTE FUNCTION {{schema}}.guard_public_booking_writes();
