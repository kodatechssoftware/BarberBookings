-- Beauty v2 appointment-request lifecycle consistency and client email outbox.
-- The external worker remains fail-closed; this migration queues no historical email.

ALTER TABLE {{schema}}.appointment_requests
  ADD COLUMN whatsapp_opt_in_at timestamp;

ALTER TABLE {{schema}}.appointment_requests
  ADD CONSTRAINT appointment_requests_whatsapp_opt_in_timestamp_check
  CHECK (whatsapp_opt_in_at IS NULL OR whatsapp_opt_in = true);

ALTER TABLE {{schema}}.admin_notifications
  DROP CONSTRAINT admin_notifications_type_check;

ALTER TABLE {{schema}}.admin_notifications
  ADD CONSTRAINT admin_notifications_type_check
  CHECK (notification_type IN (
    'new_request', 'pending_reminder',
    'proposal_accepted', 'proposal_rejected', 'proposal_unavailable', 'proposal_expired'
  ));

CREATE TABLE {{schema}}.appointment_request_client_communications (
  id serial PRIMARY KEY,
  request_id integer NOT NULL
    REFERENCES {{schema}}.appointment_requests(id) ON DELETE CASCADE,
  proposal_id integer
    REFERENCES {{schema}}.appointment_request_proposals(id) ON DELETE SET NULL,
  request_revision integer NOT NULL,
  communication_type text NOT NULL,
  event_key text NOT NULL,
  email_status text NOT NULL DEFAULT 'disabled',
  email_attempts integer NOT NULL DEFAULT 0,
  available_at timestamp NOT NULL DEFAULT now(),
  next_email_attempt_at timestamp,
  email_lease_started_at timestamp,
  email_provider_message_id text,
  email_error_code text,
  email_last_attempt_at timestamp,
  email_sent_at timestamp,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT appointment_request_client_communications_revision_check
    CHECK (request_revision > 0),
  CONSTRAINT appointment_request_client_communications_type_check
    CHECK (communication_type IN ('request_received', 'request_refused', 'proposal_expired')),
  CONSTRAINT appointment_request_client_communications_proposal_check
    CHECK (
      (communication_type = 'proposal_expired' AND proposal_id IS NOT NULL)
      OR (communication_type IN ('request_received', 'request_refused') AND proposal_id IS NULL)
    ),
  CONSTRAINT appointment_request_client_communications_email_status_check
    CHECK (email_status IN ('disabled', 'missing', 'pending', 'sending', 'retry', 'sent', 'failed', 'skipped')),
  CONSTRAINT appointment_request_client_communications_attempts_check
    CHECK (email_attempts BETWEEN 0 AND 20),
  CONSTRAINT appointment_request_client_communications_timestamps_check
    CHECK (
      updated_at >= created_at
      AND (email_last_attempt_at IS NULL OR email_last_attempt_at >= created_at)
      AND (email_sent_at IS NULL OR email_sent_at >= created_at)
    ),
  CONSTRAINT appointment_request_client_communications_event_key_unique
    UNIQUE (event_key)
);

CREATE INDEX appointment_request_client_communications_request_idx
  ON {{schema}}.appointment_request_client_communications
    (request_id, request_revision, id);

CREATE INDEX appointment_request_client_communications_due_idx
  ON {{schema}}.appointment_request_client_communications
    (next_email_attempt_at, available_at, id)
  WHERE email_status IN ('pending', 'retry', 'sending');

REVOKE ALL PRIVILEGES ON TABLE {{schema}}.appointment_request_client_communications FROM PUBLIC;
REVOKE ALL PRIVILEGES ON SEQUENCE {{schema}}.appointment_request_client_communications_id_seq FROM PUBLIC;

DO $revoke_data_api_roles$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE {{schema}}.appointment_request_client_communications FROM anon';
    EXECUTE 'REVOKE ALL PRIVILEGES ON SEQUENCE {{schema}}.appointment_request_client_communications_id_seq FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL PRIVILEGES ON TABLE {{schema}}.appointment_request_client_communications FROM authenticated';
    EXECUTE 'REVOKE ALL PRIVILEGES ON SEQUENCE {{schema}}.appointment_request_client_communications_id_seq FROM authenticated';
  END IF;
END
$revoke_data_api_roles$;

ALTER TABLE {{schema}}.appointment_request_client_communications ENABLE ROW LEVEL SECURITY;

DO $validate_request_communication_security$
DECLARE
  checked_role text;
  checked_privilege text;
BEGIN
  IF NOT (
    SELECT class_record.relrowsecurity
    FROM pg_class class_record
    WHERE class_record.oid = '{{schema}}.appointment_request_client_communications'::regclass
  ) THEN
    RAISE EXCEPTION 'Appointment request communication outbox must have row level security enabled.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policy policy_record
    WHERE policy_record.polrelid = '{{schema}}.appointment_request_client_communications'::regclass
  ) THEN
    RAISE EXCEPTION 'Appointment request communication outbox must not define Data API policies.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_class class_record
    CROSS JOIN LATERAL aclexplode(
      coalesce(class_record.relacl, acldefault('r', class_record.relowner))
    ) acl
    WHERE class_record.oid = '{{schema}}.appointment_request_client_communications'::regclass
      AND acl.grantee = 0
      AND acl.privilege_type IN (
        'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
        'REFERENCES', 'TRIGGER', 'MAINTAIN'
      )
  ) THEN
    RAISE EXCEPTION 'PUBLIC retains privileges on appointment request communication outbox.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_class class_record
    CROSS JOIN LATERAL aclexplode(
      coalesce(class_record.relacl, acldefault('S', class_record.relowner))
    ) acl
    WHERE class_record.oid = '{{schema}}.appointment_request_client_communications_id_seq'::regclass
      AND acl.grantee = 0
      AND acl.privilege_type IN ('USAGE', 'SELECT', 'UPDATE')
  ) THEN
    RAISE EXCEPTION 'PUBLIC retains privileges on appointment request communication sequence.';
  END IF;

  FOREACH checked_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = checked_role) THEN
      FOREACH checked_privilege IN ARRAY (
        CASE
          WHEN current_setting('server_version_num')::integer >= 170000 THEN ARRAY[
            'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
            'REFERENCES', 'TRIGGER', 'MAINTAIN'
          ]
          ELSE ARRAY[
            'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE',
            'REFERENCES', 'TRIGGER'
          ]
        END
      ) LOOP
        IF has_table_privilege(
          checked_role,
          '{{schema}}.appointment_request_client_communications',
          checked_privilege
        ) THEN
          RAISE EXCEPTION '% retains effective % on appointment request communication outbox.',
            checked_role, checked_privilege;
        END IF;
      END LOOP;

      FOREACH checked_privilege IN ARRAY ARRAY['USAGE', 'SELECT', 'UPDATE'] LOOP
        IF has_sequence_privilege(
          checked_role,
          '{{schema}}.appointment_request_client_communications_id_seq',
          checked_privilege
        ) THEN
          RAISE EXCEPTION '% retains effective % on appointment request communication sequence.',
            checked_role, checked_privilege;
        END IF;
      END LOOP;
    END IF;
  END LOOP;
END
$validate_request_communication_security$;
