CREATE INDEX IF NOT EXISTS appointment_notification_events_email_sending_idx
  ON {{schema}}.appointment_notification_events (email_attempted_at, id)
  WHERE email_status = 'sending' AND email_provider_message_id IS NULL;
