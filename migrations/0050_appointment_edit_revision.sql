-- Version the editable booking independently from delivery and rescheduling.
ALTER TABLE {{schema}}.appointments
  ADD COLUMN IF NOT EXISTS edit_revision integer NOT NULL DEFAULT 0;

CREATE FUNCTION {{schema}}.advance_appointment_edit_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.edit_revision := OLD.edit_revision + 1;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION {{schema}}.advance_appointment_edit_revision() FROM PUBLIC;

CREATE TRIGGER appointment_edit_revision
BEFORE UPDATE ON {{schema}}.appointments
FOR EACH ROW EXECUTE FUNCTION {{schema}}.advance_appointment_edit_revision();
