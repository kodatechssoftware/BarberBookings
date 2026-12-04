CREATE TABLE {{schema}}.public_booking_maintenance (
  location_id integer PRIMARY KEY REFERENCES {{schema}}.locations(id),
  revision integer NOT NULL DEFAULT 0,
  warn_at timestamptz,
  stop_admission_at timestamptz,
  close_at timestamptz,
  message text CHECK (char_length(btrim(message)) BETWEEN 1 AND 300),
  CHECK (
    num_nonnulls(warn_at, stop_admission_at, close_at, message) IN (0, 4)
    AND (warn_at IS NULL OR (warn_at < stop_admission_at AND stop_admission_at < close_at))
  )
);

CREATE TABLE {{schema}}.public_booking_attempts (
  token_hash text PRIMARY KEY CHECK (length(token_hash) = 64),
  location_id integer NOT NULL REFERENCES {{schema}}.locations(id),
  request_hash text CHECK (length(request_hash) = 64),
  service_id integer NOT NULL,
  barber_preference integer NOT NULL CHECK (barber_preference >= 0),
  starts_at timestamptz NOT NULL,
  issuer_hash text NOT NULL CHECK (length(issuer_hash) = 64),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  admit_until timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '30 minutes'),
  recover_until timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '48 hours 30 minutes'),
  outcome jsonb,
  CHECK (outcome IS NULL OR request_hash IS NOT NULL),
  CHECK (admit_until < recover_until)
);

CREATE INDEX public_booking_attempts_cleanup_idx ON {{schema}}.public_booking_attempts (recover_until);
CREATE INDEX public_booking_attempts_issuer_idx ON {{schema}}.public_booking_attempts (location_id, issuer_hash, created_at);

ALTER TABLE {{schema}}.public_booking_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{schema}}.public_booking_maintenance ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON {{schema}}.public_booking_attempts, {{schema}}.public_booking_maintenance FROM PUBLIC;
DO $$
DECLARE role_name text;
BEGIN
  FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
    EXECUTE format('REVOKE ALL ON {{schema}}.public_booking_attempts, {{schema}}.public_booking_maintenance FROM %I', role_name);
  END LOOP;
END $$;
