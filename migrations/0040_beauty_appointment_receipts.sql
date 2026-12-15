ALTER TABLE {{schema}}.locations
  ADD COLUMN appointment_receipts_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE {{schema}}.beauty_appointment_receipts (
  request_id integer UNIQUE REFERENCES {{schema}}.appointment_requests(id) ON DELETE CASCADE,
  appointment_id integer UNIQUE REFERENCES {{schema}}.appointments(id) ON DELETE CASCADE,
  location_id integer NOT NULL REFERENCES {{schema}}.locations(id),
  nonce text NOT NULL CHECK (nonce ~ '^[0-9a-f]{64}$'),
  token_digest text PRIMARY KEY CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  public_reference text NOT NULL UNIQUE CHECK (public_reference ~ '^[0-9A-F]{16}$'),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  public_replay boolean NOT NULL DEFAULT false,
  CHECK (num_nonnulls(request_id, appointment_id) = 1),
  CHECK (NOT public_replay OR request_id IS NOT NULL)
);

ALTER TABLE {{schema}}.beauty_appointment_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON {{schema}}.beauty_appointment_receipts FROM PUBLIC;

CREATE FUNCTION {{schema}}.revoke_beauty_appointment_receipt_on_contact_change()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_ARGV[0] = 'request' THEN
    UPDATE {{schema}}.beauty_appointment_receipts
    SET revoked_at = now()
    WHERE revoked_at IS NULL AND (request_id = NEW.id OR appointment_id = OLD.appointment_id);
  ELSE
    UPDATE {{schema}}.beauty_appointment_receipts
    SET revoked_at = now()
    WHERE revoked_at IS NULL AND (appointment_id = NEW.id OR request_id IN (
      SELECT id FROM {{schema}}.appointment_requests WHERE appointment_id = NEW.id
    ));
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION {{schema}}.revoke_beauty_appointment_receipt_on_contact_change() FROM PUBLIC;

DO $$
DECLARE external_role text;
BEGIN
  FOREACH external_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF to_regrole(external_role) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON {{schema}}.beauty_appointment_receipts FROM %I', external_role);
      EXECUTE format('REVOKE EXECUTE ON FUNCTION {{schema}}.revoke_beauty_appointment_receipt_on_contact_change() FROM %I', external_role);
      IF has_table_privilege(external_role, '{{schema}}.beauty_appointment_receipts',
          'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_function_privilege(external_role, '{{schema}}.revoke_beauty_appointment_receipt_on_contact_change()', 'EXECUTE') THEN
        RAISE EXCEPTION 'Effective Data API privileges on Beauty appointment receipts for %', external_role;
      END IF;
    END IF;
  END LOOP;
END;
$$;

CREATE TRIGGER appointment_request_receipt_contact_changed
AFTER UPDATE ON {{schema}}.appointment_requests
FOR EACH ROW WHEN (
  OLD.customer_name IS DISTINCT FROM NEW.customer_name OR
  OLD.customer_phone IS DISTINCT FROM NEW.customer_phone OR
  OLD.customer_email IS DISTINCT FROM NEW.customer_email OR
  OLD.location_id IS DISTINCT FROM NEW.location_id OR
  (OLD.appointment_id IS NOT NULL AND OLD.appointment_id IS DISTINCT FROM NEW.appointment_id)
) EXECUTE FUNCTION {{schema}}.revoke_beauty_appointment_receipt_on_contact_change('request');

CREATE TRIGGER appointment_receipt_contact_changed
AFTER UPDATE ON {{schema}}.appointments
FOR EACH ROW WHEN (
  OLD.customer_name IS DISTINCT FROM NEW.customer_name OR
  OLD.customer_phone IS DISTINCT FROM NEW.customer_phone OR
  OLD.customer_email IS DISTINCT FROM NEW.customer_email OR
  OLD.location_id IS DISTINCT FROM NEW.location_id
) EXECUTE FUNCTION {{schema}}.revoke_beauty_appointment_receipt_on_contact_change('appointment');
