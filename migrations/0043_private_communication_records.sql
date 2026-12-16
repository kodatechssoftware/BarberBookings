-- Raw channel records and accounting are private to the application runtime
-- and database operators. Tenant APIs read them through operational projections.
DO $$
DECLARE
  table_name text;
  relation regclass;
  sequence_id regclass;
  role_name text;
  columns text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'appointment_notification_events', 'meta_webhook_receipts', 'whatsapp_messages',
    'appointment_sms_attempts', 'appointment_sms_receipts', 'appointment_sms_budget_alerts',
    'appointment_sms_submission_control', 'appointment_request_proposals',
    'appointment_request_client_communications', 'admin_notification_user_states'
  ]
  LOOP
    relation := to_regclass(format('%s.%I', '{{schema}}', table_name));
    IF relation IS NULL THEN
      -- Request and staff mail tables are Beauty-only.
      IF table_name IN ('appointment_request_proposals', 'appointment_request_client_communications', 'admin_notification_user_states') THEN
        CONTINUE;
      END IF;
      RAISE EXCEPTION 'Missing private communication relation %', table_name;
    END IF;

    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC', relation);
    SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO columns
    FROM pg_attribute WHERE attrelid = relation AND attnum > 0 AND NOT attisdropped;
    EXECUTE format('REVOKE ALL (%s) ON TABLE %s FROM PUBLIC', columns, relation);
    sequence_id := NULL;
    IF EXISTS (SELECT FROM pg_attribute WHERE attrelid = relation AND attname = 'id' AND NOT attisdropped) THEN
      sequence_id := pg_get_serial_sequence(relation::text, 'id')::regclass;
    END IF;
    IF sequence_id IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM PUBLIC', sequence_id);
    END IF;

    FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
    LOOP
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = role_name) THEN CONTINUE; END IF;
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I', relation, role_name);
      EXECUTE format('REVOKE ALL (%s) ON TABLE %s FROM %I', columns, relation, role_name);
      IF has_table_privilege(role_name, relation, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(role_name, relation, 'SELECT,INSERT,UPDATE,REFERENCES')
        OR (CASE WHEN current_setting('server_version_num')::integer >= 170000
            THEN has_table_privilege(role_name, relation, 'MAINTAIN') ELSE false END) THEN
        RAISE EXCEPTION 'Effective Data API privileges on % for %', table_name, role_name;
      END IF;
      IF sequence_id IS NOT NULL THEN
        EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM %I', sequence_id, role_name);
        IF has_sequence_privilege(role_name, sequence_id, 'USAGE,SELECT,UPDATE') THEN
          RAISE EXCEPTION 'Effective Data API sequence privileges on % for %', table_name, role_name;
        END IF;
      END IF;
    END LOOP;
  END LOOP;
END $$;
