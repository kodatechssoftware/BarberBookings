ALTER TABLE {{schema}}.appointment_sms_attempts
  ADD COLUMN estimated_cost_eur_micros bigint CHECK (estimated_cost_eur_micros >= 0),
  ADD COLUMN charged_cost_eur_micros bigint CHECK (charged_cost_eur_micros >= 0),
  ADD COLUMN charge_reconciled_at timestamptz,
  ADD CONSTRAINT appointment_sms_attempts_charge_consistency CHECK (
    (charged_cost_eur_micros IS NULL AND charge_reconciled_at IS NULL)
    OR (charged_cost_eur_micros IS NOT NULL AND charge_reconciled_at IS NOT NULL
      AND started_at IS NOT NULL AND provider_message_id IS NOT NULL)
  ),
  DROP CONSTRAINT appointment_sms_attempts_provider_check,
  ADD CONSTRAINT appointment_sms_attempts_provider_check CHECK (provider ~ '^[a-z0-9._-]{1,80}$'),
  ADD UNIQUE (business_key, provider, provider_message_id),
  DROP CONSTRAINT appointment_sms_attempts_provider_provider_message_id_key;

CREATE TABLE {{schema}}.appointment_sms_submission_control (
  business_key text PRIMARY KEY CHECK (business_key ~ '^[A-Za-z0-9._-]{1,80}$'),
  provider text NOT NULL CHECK (provider ~ '^[a-z0-9._-]{1,80}$'),
  paused boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE {{schema}}.appointment_sms_submission_control ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON {{schema}}.appointment_sms_submission_control FROM PUBLIC;

DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
  LOOP
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON %s FROM %I', '{{schema}}.appointment_sms_submission_control', role_name);
      IF EXISTS (
        SELECT FROM unnest(
          ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']
          || CASE WHEN current_setting('server_version_num')::integer >= 170000
               THEN ARRAY['MAINTAIN'] ELSE ARRAY[]::text[] END
        ) AS privilege(name)
        WHERE has_table_privilege(role_name, '{{schema}}.appointment_sms_submission_control', privilege.name)
      ) THEN
        RAISE EXCEPTION 'Effective Data API privileges on SMS submission controls for %', role_name;
      END IF;
    END IF;
  END LOOP;
END $$;
