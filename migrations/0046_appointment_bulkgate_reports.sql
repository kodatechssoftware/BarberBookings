ALTER TABLE {{schema}}.appointment_sms_attempts ADD COLUMN provider_part_id text;
ALTER TABLE {{schema}}.appointment_sms_attempts ADD CONSTRAINT appointment_sms_provider_part_requires_message
  CHECK (provider_part_id IS NULL OR (provider_message_id IS NOT NULL AND segments = 1));
CREATE UNIQUE INDEX appointment_sms_attempts_provider_part_idx
  ON {{schema}}.appointment_sms_attempts (business_key, provider, provider_part_id) WHERE provider_part_id IS NOT NULL;

CREATE TABLE {{schema}}.appointment_bulkgate_reports (
  business_key text NOT NULL,
  provider text NOT NULL,
  report_key text NOT NULL,
  provider_part_id text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('sent','delivered','failed')),
  credits numeric(20,8) CHECK (credits >= 0),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reconciled_at timestamptz,
  PRIMARY KEY (business_key, provider, report_key)
);
CREATE INDEX appointment_bulkgate_reports_pending_idx ON {{schema}}.appointment_bulkgate_reports
  (business_key, provider, provider_part_id, received_at) WHERE reconciled_at IS NULL;
ALTER TABLE {{schema}}.appointment_bulkgate_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON {{schema}}.appointment_bulkgate_reports FROM PUBLIC;
DO $$
DECLARE
  db_role text;
  privileges text := 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER';
BEGIN
  IF current_setting('server_version_num')::integer >= 170000 THEN privileges := privileges || ',MAINTAIN'; END IF;
  FOREACH db_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=db_role) THEN CONTINUE; END IF;
    EXECUTE format('REVOKE ALL ON {{schema}}.appointment_bulkgate_reports FROM %I', db_role);
    IF has_table_privilege(db_role, '{{schema}}.appointment_bulkgate_reports', privileges)
      OR has_any_column_privilege(db_role, '{{schema}}.appointment_bulkgate_reports', 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_column_privilege(db_role, '{{schema}}.appointment_sms_attempts', 'provider_part_id', 'SELECT,INSERT,UPDATE,REFERENCES') THEN
      RAISE EXCEPTION 'Unexpected Data API permissions for BulkGate receipt storage';
    END IF;
  END LOOP;
END $$;
