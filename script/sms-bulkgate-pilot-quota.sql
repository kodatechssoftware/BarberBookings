BEGIN;

DO $$
BEGIN
  IF host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1'
    OR current_database() !~ '^sms_bulkgate_pilot_[a-f0-9]{16}$'
    OR shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()), 'pg_database')
      IS DISTINCT FROM 'barberbookings:isolated-bulkgate-sms-pilot:v1'
  THEN
    RAISE EXCEPTION 'This script is only for the marked local BulkGate pilot database';
  END IF;
END $$;

CREATE TABLE public.sms_bulkgate_pilot_slots (
  profile text PRIMARY KEY,
  attempt_id uuid NOT NULL UNIQUE,
  segments integer NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((profile = 'baptista' AND segments = 1) OR (profile = 'beauty' AND segments = 2))
);

REVOKE ALL ON TABLE public.sms_bulkgate_pilot_slots FROM PUBLIC;

COMMIT;
