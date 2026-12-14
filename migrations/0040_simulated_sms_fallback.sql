CREATE TABLE {{schema}}.appointment_sms_preferences (
  location_id integer NOT NULL REFERENCES {{schema}}.locations(id),
  contact_key text NOT NULL CHECK (contact_key ~ '^[0-9a-f]{64}$'),
  opted_in boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (location_id, contact_key)
);

CREATE TABLE {{schema}}.appointment_sms_attempts (
  id uuid PRIMARY KEY,
  event_id integer NOT NULL UNIQUE REFERENCES {{schema}}.appointment_notification_events(id),
  event_revision integer NOT NULL CHECK (event_revision > 0),
  appointment_id integer NOT NULL REFERENCES {{schema}}.appointments(id),
  location_id integer NOT NULL REFERENCES {{schema}}.locations(id),
  business_key text NOT NULL,
  contact_key text CHECK (contact_key ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK (status IN ('pending', 'accepted', 'sent', 'delivered', 'failed', 'unknown', 'skipped', 'suppressed')),
  reason text,
  provider text NOT NULL DEFAULT 'simulated' CHECK (provider = 'simulated'),
  provider_message_id text,
  segments integer NOT NULL CHECK (segments >= 0),
  estimated_cost_cents integer NOT NULL CHECK (estimated_cost_cents >= 0),
  budget_month date NOT NULL,
  reserved_at timestamptz NOT NULL,
  started_at timestamptz,
  updated_at timestamptz NOT NULL,
  UNIQUE (provider, provider_message_id),
  CHECK (status NOT IN ('skipped', 'suppressed') OR started_at IS NULL)
);

CREATE INDEX appointment_sms_attempts_business_usage_idx
  ON {{schema}}.appointment_sms_attempts (business_key, budget_month, reserved_at);
CREATE INDEX appointment_sms_attempts_contact_idx
  ON {{schema}}.appointment_sms_attempts (business_key, contact_key, reserved_at);
CREATE INDEX appointment_sms_attempts_appointment_idx
  ON {{schema}}.appointment_sms_attempts (business_key, appointment_id);

CREATE TABLE {{schema}}.appointment_sms_receipts (
  attempt_id uuid NOT NULL REFERENCES {{schema}}.appointment_sms_attempts(id),
  receipt_key text NOT NULL,
  provider_message_id text,
  status text NOT NULL CHECK (status IN ('accepted', 'sent', 'delivered', 'failed', 'temporary', 'unknown')),
  reason text,
  received_at timestamptz NOT NULL,
  PRIMARY KEY (attempt_id, receipt_key)
);

CREATE TABLE {{schema}}.appointment_sms_budget_alerts (
  business_key text NOT NULL,
  budget_month date NOT NULL,
  threshold_pct integer NOT NULL CHECK (threshold_pct IN (70, 90, 100)),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (business_key, budget_month, threshold_pct)
);

ALTER TABLE {{schema}}.appointment_sms_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{schema}}.appointment_sms_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{schema}}.appointment_sms_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{schema}}.appointment_sms_budget_alerts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON {{schema}}.appointment_sms_preferences, {{schema}}.appointment_sms_attempts,
  {{schema}}.appointment_sms_receipts, {{schema}}.appointment_sms_budget_alerts FROM PUBLIC;

DO $$
DECLARE
  role_name text;
  object_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
  LOOP
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = role_name) THEN
      FOREACH object_name IN ARRAY ARRAY[
        'appointment_sms_preferences', 'appointment_sms_attempts', 'appointment_sms_receipts', 'appointment_sms_budget_alerts'
      ] LOOP
        EXECUTE format('REVOKE ALL ON %s FROM %I', format('%s.%I', '{{schema}}', object_name), role_name);
        IF EXISTS (
          SELECT FROM unnest(
            ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']
            || CASE WHEN current_setting('server_version_num')::integer >= 170000
                 THEN ARRAY['MAINTAIN'] ELSE ARRAY[]::text[] END
          ) AS privilege(name)
          WHERE has_table_privilege(role_name, format('%s.%I', '{{schema}}', object_name), privilege.name)
        ) THEN
          RAISE EXCEPTION 'Effective Data API privileges on simulated SMS records for %', role_name;
        END IF;
      END LOOP;
    END IF;
  END LOOP;
END $$;
