CREATE TABLE {{schema}}.appointment_sms_preference_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id integer NOT NULL REFERENCES {{schema}}.locations(id),
  contact_key text NOT NULL CHECK (contact_key ~ '^[0-9a-f]{64}$'),
  appointment_id integer REFERENCES {{schema}}.appointments(id) ON DELETE SET NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('admin', 'barber')),
  actor_id integer NOT NULL,
  previous_opt_in boolean,
  opted_in boolean NOT NULL,
  source text NOT NULL CHECK (source IN ('customer_in_person', 'customer_phone', 'customer_written')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE {{schema}}.appointment_sms_preference_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON {{schema}}.appointment_sms_preference_audit FROM PUBLIC;

DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
  LOOP
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON {{schema}}.appointment_sms_preference_audit FROM %I', role_name);
      IF EXISTS (
        SELECT FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']
          || CASE WHEN current_setting('server_version_num')::integer >= 170000 THEN ARRAY['MAINTAIN'] ELSE ARRAY[]::text[] END
        ) AS privilege(name)
        WHERE has_table_privilege(role_name, '{{schema}}.appointment_sms_preference_audit', privilege.name)
      ) THEN
        RAISE EXCEPTION 'Unexpected Data API privileges on notification preference audit';
      END IF;
    END IF;
  END LOOP;
END $$;
