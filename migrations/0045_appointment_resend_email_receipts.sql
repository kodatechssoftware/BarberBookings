-- Only appointment email submissions explicitly enrolled by the new runtime receive a token.
ALTER TABLE {{schema}}.appointment_notification_events ADD COLUMN resend_receipt_token uuid;
CREATE UNIQUE INDEX appointment_notification_resend_token_idx
  ON {{schema}}.appointment_notification_events (resend_receipt_token)
  WHERE resend_receipt_token IS NOT NULL;

CREATE TABLE {{schema}}.appointment_resend_email_receipts (
  receipt_key text PRIMARY KEY,
  event_id integer NOT NULL REFERENCES {{schema}}.appointment_notification_events(id) ON DELETE CASCADE,
  provider_message_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('accepted', 'delivered', 'delayed', 'bounced', 'failed', 'complained')),
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (event_id, provider_message_id, status, occurred_at)
);
ALTER TABLE {{schema}}.appointment_resend_email_receipts ENABLE ROW LEVEL SECURITY;

-- Acceptances remain on the outbox. This projection never changes the
-- submission state, and positive delivery proof outranks a conflicting failure.
CREATE VIEW {{schema}}.appointment_resend_email_outcomes WITH (security_invoker = true) AS
SELECT event.id AS event_id, facts.provider_message_id, facts.last_signal_at,
  CASE
    WHEN facts.message_count > 1 THEN 'unknown'
    WHEN facts.complained THEN 'complained'
    WHEN facts.delivered THEN 'delivered'
    WHEN facts.bounced THEN 'bounced'
    WHEN facts.failed THEN 'failed'
    WHEN facts.delayed THEN 'delayed'
    WHEN facts.accepted THEN 'accepted'
  END AS status
FROM {{schema}}.appointment_notification_events event
CROSS JOIN LATERAL (
  SELECT count(DISTINCT r.provider_message_id) AS message_count,
    CASE WHEN count(DISTINCT r.provider_message_id) = 1 THEN min(r.provider_message_id::text) END AS provider_message_id,
    max(r.occurred_at) FILTER (WHERE r.status IN ('accepted','delayed')) AS last_signal_at,
    bool_or(r.status = 'complained') AS complained, bool_or(r.status = 'delivered') AS delivered,
    bool_or(r.status = 'bounced') AS bounced, bool_or(r.status = 'failed') AS failed,
    bool_or(r.status = 'delayed') AS delayed, bool_or(r.status = 'accepted') AS accepted
  FROM {{schema}}.appointment_resend_email_receipts r
  WHERE r.event_id = event.id
    AND (event.email_provider_message_id IS NULL OR r.provider_message_id::text = lower(event.email_provider_message_id))
) facts
WHERE event.resend_receipt_token IS NOT NULL;

REVOKE ALL ON {{schema}}.appointment_resend_email_receipts, {{schema}}.appointment_resend_email_outcomes FROM PUBLIC;
DO $$
DECLARE
  target text;
  db_role text;
  permissions text;
BEGIN
  FOREACH target IN ARRAY ARRAY['appointment_resend_email_receipts','appointment_resend_email_outcomes'] LOOP
    FOREACH db_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=db_role) THEN CONTINUE; END IF;
      EXECUTE format('REVOKE ALL ON %s.%I FROM %I', '{{schema}}', target, db_role);
      permissions := 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER';
      IF current_setting('server_version_num')::integer >= 170000 THEN
        permissions := permissions || ',MAINTAIN';
      END IF;
      IF has_table_privilege(db_role, format('%s.%I', '{{schema}}', target), permissions)
        OR has_any_column_privilege(db_role, format('%s.%I', '{{schema}}', target), 'SELECT,INSERT,UPDATE,REFERENCES') THEN
        RAISE EXCEPTION 'Unexpected Data API permissions for email receipt storage';
      END IF;
    END LOOP;
  END LOOP;
END $$;
