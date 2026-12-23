-- One decision per booking. Never backfill from a phone number or a WhatsApp opt-in.
CREATE TABLE {{schema}}.appointment_channel_consents (
  location_id integer NOT NULL REFERENCES {{schema}}.locations(id),
  appointment_id integer UNIQUE REFERENCES {{schema}}.appointments(id) ON DELETE CASCADE,
  request_id integer UNIQUE REFERENCES {{schema}}.appointment_requests(id) ON DELETE CASCADE,
  CHECK (request_id IS NOT NULL OR appointment_id IS NOT NULL),
  source text NOT NULL CHECK (source IN ('public_booking', 'admin_manual', 'public_request')),
  notice_version text NOT NULL CHECK (notice_version IN ('whatsapp_v1','booking_v1','actions_v2')),
  whatsapp_opt_in boolean NOT NULL,
  sms_opt_in boolean NOT NULL,
  selected_action text GENERATED ALWAYS AS (
    CASE WHEN notice_version='actions_v2' THEN CASE WHEN whatsapp_opt_in THEN 'notify' ELSE 'silent' END END
  ) STORED,
  actor_type text,
  actor_id integer,
  CHECK (notice_version <> 'actions_v2' OR whatsapp_opt_in = sms_opt_in),
  CHECK (CASE WHEN source='admin_manual' THEN
      actor_type IS NOT NULL AND actor_type IN ('admin','barber','user') AND actor_id IS NOT NULL AND actor_id > 0
    ELSE actor_type IS NULL AND actor_id IS NULL END),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  contact_changed_at timestamptz,
  CHECK (notice_version <> 'whatsapp_v1' OR NOT sms_opt_in)
);

ALTER TABLE {{schema}}.appointment_channel_consents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON {{schema}}.appointment_channel_consents FROM PUBLIC;
DO $$
DECLARE target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname=target) THEN
      EXECUTE format('REVOKE ALL ON {{schema}}.appointment_channel_consents FROM %I', target);
      IF has_table_privilege(target, '{{schema}}.appointment_channel_consents', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(target, '{{schema}}.appointment_channel_consents', 'SELECT,INSERT,UPDATE,REFERENCES') THEN
        RAISE EXCEPTION 'Unexpected privileges on booking consent evidence';
      END IF;
    END IF;
  END LOOP;
END $$;
