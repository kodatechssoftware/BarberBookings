CREATE TABLE {{schema}}.beauty_qa_campaigns (
  id uuid PRIMARY KEY,
  location_id integer NOT NULL REFERENCES {{schema}}.locations(id),
  reference text NOT NULL CHECK (reference ~ '^QA-[A-Z0-9-]{3,60}$'),
  created_by_user_id integer NOT NULL REFERENCES {{schema}}.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, location_id),
  UNIQUE (location_id, reference)
);

CREATE TABLE {{schema}}.beauty_qa_subjects (
  campaign_id uuid NOT NULL,
  location_id integer NOT NULL,
  actor_user_id integer NOT NULL REFERENCES {{schema}}.users(id),
  request_id integer UNIQUE REFERENCES {{schema}}.appointment_requests(id),
  appointment_id integer UNIQUE REFERENCES {{schema}}.appointments(id),
  legacy_event_id integer UNIQUE REFERENCES {{schema}}.appointment_notification_events(id),
  evidence_reference text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (campaign_id, location_id) REFERENCES {{schema}}.beauty_qa_campaigns(id, location_id),
  CHECK (num_nonnulls(request_id, appointment_id, legacy_event_id) = 1),
  CHECK ((legacy_event_id IS NULL AND evidence_reference IS NULL) OR
    (legacy_event_id IS NOT NULL AND evidence_reference IS NOT NULL
      AND evidence_reference ~ '^[A-Z0-9][A-Z0-9._/-]{2,79}$'))
);

CREATE INDEX beauty_qa_subjects_campaign_location_idx
  ON {{schema}}.beauty_qa_subjects (campaign_id, location_id);

ALTER TABLE {{schema}}.beauty_qa_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{schema}}.beauty_qa_subjects ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON {{schema}}.beauty_qa_campaigns, {{schema}}.beauty_qa_subjects FROM PUBLIC;

DO $security$
DECLARE
  role_name text;
  object_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      FOREACH object_name IN ARRAY ARRAY['beauty_qa_campaigns', 'beauty_qa_subjects'] LOOP
        EXECUTE format('REVOKE ALL ON %s FROM %I', format('%s.%I', '{{schema}}', object_name), role_name);
        IF EXISTS (
          SELECT 1 FROM unnest(
            ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']
            || CASE WHEN current_setting('server_version_num')::integer >= 170000
                THEN ARRAY['MAINTAIN'] ELSE ARRAY[]::text[] END
          ) AS privilege(name)
          WHERE has_table_privilege(role_name, format('%s.%I', '{{schema}}', object_name), privilege.name)
        ) THEN
          RAISE EXCEPTION 'Effective Data API privileges on QA records for %', role_name;
        END IF;
      END LOOP;
    END IF;
  END LOOP;
END
$security$;

CREATE FUNCTION {{schema}}.validate_beauty_qa_subject() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
DECLARE
  subject_location integer;
BEGIN
  IF NEW.request_id IS NOT NULL THEN
    SELECT location_id INTO subject_location FROM {{schema}}.appointment_requests WHERE id = NEW.request_id;
  ELSIF NEW.appointment_id IS NOT NULL THEN
    SELECT location_id INTO subject_location FROM {{schema}}.appointments WHERE id = NEW.appointment_id;
  ELSIF NEW.legacy_event_id IS NOT NULL THEN
    SELECT COALESCE(a.location_id, r.location_id, s.location_id) INTO subject_location
    FROM {{schema}}.appointment_notification_events e
    LEFT JOIN {{schema}}.appointments a ON a.id = e.appointment_id
    LEFT JOIN {{schema}}.appointment_requests r ON r.id = e.appointment_request_id
    LEFT JOIN {{schema}}.appointment_series s ON s.id = e.series_id
    WHERE e.id = NEW.legacy_event_id
      AND (a.location_id IS NULL OR a.location_id = NEW.location_id)
      AND (r.location_id IS NULL OR r.location_id = NEW.location_id)
      AND (s.location_id IS NULL OR s.location_id = NEW.location_id);
  END IF;
  IF subject_location IS DISTINCT FROM NEW.location_id THEN
    RAISE EXCEPTION 'QA subject belongs to a different location' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;

CREATE FUNCTION {{schema}}.preserve_beauty_qa_audit() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
BEGIN
  RAISE EXCEPTION 'QA campaign and suppression records are permanent' USING ERRCODE = '23514';
END
$function$;

CREATE TRIGGER beauty_qa_subject_location
  BEFORE INSERT ON {{schema}}.beauty_qa_subjects
  FOR EACH ROW EXECUTE FUNCTION {{schema}}.validate_beauty_qa_subject();
CREATE TRIGGER beauty_qa_subject_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON {{schema}}.beauty_qa_subjects
  FOR EACH STATEMENT EXECUTE FUNCTION {{schema}}.preserve_beauty_qa_audit();
CREATE TRIGGER beauty_qa_campaign_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON {{schema}}.beauty_qa_campaigns
  FOR EACH STATEMENT EXECUTE FUNCTION {{schema}}.preserve_beauty_qa_audit();

CREATE FUNCTION {{schema}}.suppress_new_beauty_qa_notification() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
DECLARE
  qa_request_id integer;
BEGIN
  IF TG_TABLE_NAME = 'appointment_notification_events' THEN
    IF EXISTS (SELECT 1 FROM {{schema}}.beauty_qa_subjects q
      WHERE q.request_id = NEW.appointment_request_id OR q.appointment_id = NEW.appointment_id
        OR q.request_id IN (SELECT r.id FROM {{schema}}.appointment_requests r WHERE r.appointment_id = NEW.appointment_id)
        OR q.appointment_id IN (SELECT a.id FROM {{schema}}.appointments a WHERE a.series_id = NEW.series_id))
    THEN
      NEW.whatsapp_status := 'skipped';
      NEW.email_status := 'skipped';
      NEW.error_code := 'QA_SUPPRESSED';
      NEW.email_error_code := 'QA_SUPPRESSED';
      NEW.processing_completed_at := now() AT TIME ZONE 'UTC';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'admin_notifications' THEN
    qa_request_id := NEW.appointment_request_id;
  ELSE
    qa_request_id := NEW.request_id;
  END IF;
  IF EXISTS (SELECT 1 FROM {{schema}}.beauty_qa_subjects WHERE request_id = qa_request_id) THEN
    IF TG_TABLE_NAME = 'admin_notifications' THEN
      NEW.email_delivery_enabled := false;
    ELSE
      NEW.email_status := 'disabled';
      NEW.next_email_attempt_at := NULL;
      NEW.email_error_code := 'QA_SUPPRESSED';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

CREATE TRIGGER beauty_qa_suppress_legacy_notification
  BEFORE INSERT ON {{schema}}.appointment_notification_events
  FOR EACH ROW EXECUTE FUNCTION {{schema}}.suppress_new_beauty_qa_notification();
CREATE TRIGGER beauty_qa_suppress_client_email
  BEFORE INSERT ON {{schema}}.appointment_request_client_communications
  FOR EACH ROW EXECUTE FUNCTION {{schema}}.suppress_new_beauty_qa_notification();
CREATE TRIGGER beauty_qa_suppress_proposal_email
  BEFORE INSERT ON {{schema}}.appointment_request_proposals
  FOR EACH ROW EXECUTE FUNCTION {{schema}}.suppress_new_beauty_qa_notification();
CREATE TRIGGER beauty_qa_suppress_staff_email
  BEFORE INSERT ON {{schema}}.admin_notifications
  FOR EACH ROW EXECUTE FUNCTION {{schema}}.suppress_new_beauty_qa_notification();

REVOKE ALL ON FUNCTION {{schema}}.validate_beauty_qa_subject(),
  {{schema}}.preserve_beauty_qa_audit(), {{schema}}.suppress_new_beauty_qa_notification() FROM PUBLIC;

DO $function_security$
DECLARE
  role_name text;
  function_name text;
  qualified_function text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      FOREACH function_name IN ARRAY ARRAY['validate_beauty_qa_subject',
        'preserve_beauty_qa_audit', 'suppress_new_beauty_qa_notification'] LOOP
        qualified_function := format('%s.%I()', '{{schema}}', function_name);
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', qualified_function, role_name);
        IF has_function_privilege(role_name, qualified_function, 'EXECUTE') THEN
          RAISE EXCEPTION 'Effective Data API privileges on QA functions for %', role_name;
        END IF;
      END LOOP;
    END IF;
  END LOOP;
END
$function_security$;
