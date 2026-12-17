-- Leave earlier acceptances unconfirmed. Only verified delivery evidence
-- correlated to the stored provider message may populate this field.
ALTER TABLE {{schema}}.appointment_notification_events
  ADD COLUMN IF NOT EXISTS email_delivered_at timestamp,
  ADD CONSTRAINT appointment_email_delivery_has_submission CHECK (
    email_delivered_at IS NULL OR (
      email_status = 'sent' AND email_provider_message_id IS NOT NULL AND email_sent_at IS NOT NULL
    )
  );
