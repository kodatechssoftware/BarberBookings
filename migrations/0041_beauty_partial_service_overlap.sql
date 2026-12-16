-- Partial overlap is independently enabled per location and explicitly authorised per pair.
ALTER TABLE {{schema}}.locations
  ADD COLUMN partial_service_overlap_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE {{schema}}.parallel_service_compatibilities
  ADD COLUMN allow_same_start boolean NOT NULL DEFAULT true,
  ADD COLUMN allow_partial_overlap boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT parallel_service_compatibilities_allowed_mode_check CHECK (allow_same_start OR allow_partial_overlap);
ALTER TABLE {{schema}}.appointment_requests
  ADD COLUMN partial_overlap boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT appointment_requests_partial_mode_check CHECK (NOT (partial_overlap AND separated_schedule));
ALTER TABLE {{schema}}.appointment_service_sets
  ADD COLUMN partial_overlap boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT appointment_service_sets_partial_mode_check CHECK (NOT (partial_overlap AND separated_schedule)),
  DROP CONSTRAINT appointment_service_sets_manual_command_check,
  ADD CONSTRAINT appointment_service_sets_manual_command_check CHECK (
    (manual_command_key IS NULL AND manual_command_fingerprint IS NULL) OR
    ((separated_schedule OR partial_overlap) AND manual_command_key IS NOT NULL AND manual_command_fingerprint IS NOT NULL)
  );

DROP TRIGGER appointment_requests_validate_segments ON {{schema}}.appointment_requests;
CREATE CONSTRAINT TRIGGER appointment_requests_validate_segments
AFTER INSERT OR UPDATE OF requested_start_time, status, appointment_id, separated_schedule, partial_overlap
ON {{schema}}.appointment_requests DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION {{schema}}.validate_appointment_request_parent_trigger();

CREATE OR REPLACE FUNCTION {{schema}}.validate_separated_request_proposal_trigger()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM {{schema}}.appointment_request_proposals proposal
    JOIN {{schema}}.appointment_requests request ON request.id = proposal.request_id
    WHERE proposal.id = NEW.id AND proposal.status IN ('active', 'accepted') AND (
      ((request.separated_schedule OR request.partial_overlap) AND proposal.segment_start_offsets IS NULL)
      OR (request.partial_overlap AND (
        cardinality(proposal.segment_start_offsets) <> 2
        OR proposal.segment_start_offsets[1] IS DISTINCT FROM 0
        OR coalesce(proposal.segment_start_offsets[2], 0) <= 0
        OR proposal.segment_start_offsets[2] >= (
          SELECT duration_minutes FROM {{schema}}.appointment_request_segments
          WHERE request_id = request.id AND position = 0
        )
        OR proposal.segment_barber_ids[1] IS NULL OR proposal.segment_barber_ids[2] IS NULL
        OR proposal.segment_barber_ids[1] = proposal.segment_barber_ids[2]
      ))
    )
  ) THEN
    RAISE EXCEPTION 'A proposal must preserve its schedule' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION {{schema}}.validate_multi_service_appointment(target_appointment_id integer)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  appointment_row {{schema}}.appointments%ROWTYPE;
  has_service_set boolean;
  segment_count integer;
  first_segment {{schema}}.appointment_service_segments%ROWTYPE;
  ending_segment {{schema}}.appointment_service_segments%ROWTYPE;
  total_price bigint;
  real_duration integer;
  invalid_positions boolean;
  invalid_stages boolean;
  separated boolean;
  partial boolean;
  has_gap boolean;
  time_zone text;
BEGIN
  SELECT * INTO appointment_row FROM {{schema}}.appointments WHERE id = target_appointment_id;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT EXISTS (
    SELECT 1 FROM {{schema}}.appointment_service_sets WHERE appointment_id = target_appointment_id
  ) INTO has_service_set;
  SELECT separated_schedule, partial_overlap INTO separated, partial
  FROM {{schema}}.appointment_service_sets WHERE appointment_id = target_appointment_id;
  SELECT timezone INTO time_zone FROM {{schema}}.locations WHERE id = appointment_row.location_id;
  SELECT count(*) INTO segment_count
  FROM {{schema}}.appointment_service_segments WHERE appointment_id = target_appointment_id;

  IF NOT has_service_set THEN
    IF segment_count <> 0 THEN
      RAISE EXCEPTION 'Legacy appointment % cannot contain service segments', target_appointment_id
        USING ERRCODE = '23514';
    END IF;
    RETURN;
  END IF;

  IF segment_count < 2 OR segment_count > 12 THEN
    RAISE EXCEPTION 'Multi-service appointment % must contain between 2 and 12 segments', target_appointment_id
      USING ERRCODE = '23514';
  END IF;
  IF appointment_row.series_id IS NOT NULL THEN
    RAISE EXCEPTION 'Multi-service appointment % cannot belong to a recurring series', target_appointment_id
      USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM {{schema}}.appointment_availability_windows WHERE appointment_id = target_appointment_id
  ) THEN
    RAISE EXCEPTION 'Multi-service appointment % cannot contain availability windows', target_appointment_id
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO first_segment
  FROM {{schema}}.appointment_service_segments
  WHERE appointment_id = target_appointment_id ORDER BY position LIMIT 1;
  SELECT * INTO ending_segment
  FROM {{schema}}.appointment_service_segments
  WHERE appointment_id = target_appointment_id
  ORDER BY start_time + make_interval(mins => duration_minutes) DESC, position DESC LIMIT 1;

  WITH normalized AS (
    SELECT *, coalesce(execution_stage, position) AS stage,
      row_number() OVER (ORDER BY position) - 1 AS expected_position
    FROM {{schema}}.appointment_service_segments
    WHERE appointment_id = target_appointment_id
  ), stage_summary AS (
    SELECT stage, min(start_time) AS stage_start,
      max(start_time + make_interval(mins => duration_minutes)) AS stage_end,
      count(DISTINCT start_time) AS start_count,
      max(start_time) AS latest_start,
      min(start_time + make_interval(mins => duration_minutes)) AS earliest_end,
      count(*) AS segment_count,
      count(DISTINCT barber_id) AS professional_count
    FROM normalized GROUP BY stage
  ), ordered_stages AS (
    SELECT *, row_number() OVER (ORDER BY stage) - 1 AS expected_stage,
      lag(stage_end) OVER (ORDER BY stage) AS previous_end
    FROM stage_summary
  )
  SELECT
    (SELECT sum(service_price_cents_snapshot) FROM normalized),
    (SELECT sum(extract(epoch FROM stage_end - stage_start))::integer / 60 FROM stage_summary),
    (SELECT bool_or(position <> expected_position OR (separated AND stage <> position)) FROM normalized),
    (SELECT bool_or(
      ordered_stages.stage <> ordered_stages.expected_stage
      OR ordered_stages.start_count <> CASE WHEN partial THEN 2 ELSE 1 END
      OR ordered_stages.professional_count <> ordered_stages.segment_count
      OR CASE WHEN partial THEN
        ordered_stages.stage <> 0 OR ordered_stages.segment_count <> 2
        OR ordered_stages.latest_start >= ordered_stages.earliest_end
        OR mod(extract(epoch FROM ordered_stages.latest_start - ordered_stages.stage_start), 60) <> 0
        OR ((ordered_stages.stage_start AT TIME ZONE 'UTC') AT TIME ZONE time_zone)::date
          <> ((ordered_stages.stage_end AT TIME ZONE 'UTC') AT TIME ZONE time_zone)::date
        OR ordered_stages.stage_start <> appointment_row.start_time
      WHEN separated
        THEN ordered_stages.segment_count <> 1
          OR ordered_stages.stage_start < ordered_stages.previous_end
          OR ((ordered_stages.stage_start AT TIME ZONE 'UTC') AT TIME ZONE time_zone)::date
            <> ((first_segment.start_time AT TIME ZONE 'UTC') AT TIME ZONE time_zone)::date
          OR ((ordered_stages.stage_end AT TIME ZONE 'UTC') AT TIME ZONE time_zone)::date
            <> ((first_segment.start_time AT TIME ZONE 'UTC') AT TIME ZONE time_zone)::date
        ELSE ordered_stages.stage > 0 AND ordered_stages.stage_start <> ordered_stages.previous_end
        END
    ) FROM ordered_stages),
    (SELECT bool_or(stage_start > previous_end) FROM ordered_stages)
  INTO total_price, real_duration, invalid_positions, invalid_stages, has_gap;

  IF (partial AND segment_count <> 2)
    OR (separated AND NOT coalesce(has_gap, false))
    OR coalesce(invalid_positions, true)
    OR coalesce(invalid_stages, true)
    OR first_segment.position <> 0
    OR coalesce(first_segment.execution_stage, first_segment.position) <> 0
    OR first_segment.start_time <> appointment_row.start_time
    OR first_segment.service_id <> appointment_row.service_id
    OR first_segment.barber_id <> appointment_row.barber_id
    OR real_duration <> appointment_row.duration_minutes
    OR total_price <> appointment_row.service_price_cents_snapshot
    OR first_segment.buffer_before_minutes_snapshot <> appointment_row.buffer_before_minutes_snapshot
    OR ending_segment.buffer_after_minutes_snapshot <> appointment_row.buffer_after_minutes_snapshot THEN
    RAISE EXCEPTION 'Multi-service appointment % summary or execution stages are inconsistent', target_appointment_id
      USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION {{schema}}.validate_appointment_request_segments(target_request_id integer)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  request_row {{schema}}.appointment_requests%ROWTYPE;
  segment_count integer;
  invalid_positions boolean;
  invalid_stages boolean;
  has_gap boolean;
  time_zone text;
BEGIN
  SELECT * INTO request_row FROM {{schema}}.appointment_requests WHERE id = target_request_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT timezone INTO time_zone FROM {{schema}}.locations WHERE id = request_row.location_id;

  WITH normalized AS (
    SELECT *, coalesce(execution_stage, position) AS stage,
      row_number() OVER (ORDER BY position) - 1 AS expected_position
    FROM {{schema}}.appointment_request_segments WHERE request_id = target_request_id
  ), stage_summary AS (
    SELECT stage, min(start_time) AS stage_start,
      max(start_time + make_interval(mins => duration_minutes)) AS stage_end,
      count(DISTINCT start_time) AS start_count,
      max(start_time) AS latest_start,
      min(start_time + make_interval(mins => duration_minutes)) AS earliest_end,
      count(*) AS segment_count,
      count(DISTINCT barber_id) AS professional_count
    FROM normalized GROUP BY stage
  ), ordered_stages AS (
    SELECT *, row_number() OVER (ORDER BY stage) - 1 AS expected_stage,
      lag(stage_end) OVER (ORDER BY stage) AS previous_end
    FROM stage_summary
  )
  SELECT
    (SELECT count(*) FROM normalized),
    (SELECT bool_or(position <> expected_position OR (request_row.separated_schedule AND stage <> position)) FROM normalized),
    (SELECT bool_or(
      ordered_stages.stage <> ordered_stages.expected_stage
      OR ordered_stages.start_count <> CASE WHEN request_row.partial_overlap THEN 2 ELSE 1 END
      OR ordered_stages.professional_count <> ordered_stages.segment_count
      OR CASE WHEN request_row.partial_overlap THEN
        ordered_stages.stage <> 0 OR ordered_stages.segment_count <> 2
        OR ordered_stages.latest_start >= ordered_stages.earliest_end
        OR mod(extract(epoch FROM ordered_stages.latest_start - ordered_stages.stage_start), 60) <> 0
        OR ((ordered_stages.stage_start AT TIME ZONE 'UTC') AT TIME ZONE time_zone)::date
          <> ((ordered_stages.stage_end AT TIME ZONE 'UTC') AT TIME ZONE time_zone)::date
        OR ordered_stages.stage_start <> request_row.requested_start_time
      WHEN request_row.separated_schedule
        THEN ordered_stages.segment_count <> 1
          OR ordered_stages.stage_start < ordered_stages.previous_end
          OR ((ordered_stages.stage_start AT TIME ZONE 'UTC') AT TIME ZONE time_zone)::date
            <> ((request_row.requested_start_time AT TIME ZONE 'UTC') AT TIME ZONE time_zone)::date
          OR ((ordered_stages.stage_end AT TIME ZONE 'UTC') AT TIME ZONE time_zone)::date
            <> ((request_row.requested_start_time AT TIME ZONE 'UTC') AT TIME ZONE time_zone)::date
        ELSE ordered_stages.stage > 0 AND ordered_stages.stage_start <> ordered_stages.previous_end
        END
    ) FROM ordered_stages),
    (SELECT bool_or(stage_start > previous_end) FROM ordered_stages)
  INTO segment_count, invalid_positions, invalid_stages, has_gap;

  IF segment_count < 1 OR segment_count > 12
    OR (request_row.partial_overlap AND segment_count <> 2)
    OR (request_row.separated_schedule AND NOT coalesce(has_gap, false))
    OR coalesce(invalid_positions, true)
    OR coalesce(invalid_stages, true) THEN
    RAISE EXCEPTION 'Appointment request % must contain valid execution stages', target_request_id
      USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM {{schema}}.appointment_request_segments
    WHERE request_id = target_request_id
      AND position = 0
      AND coalesce(execution_stage, position) = 0
      AND start_time = request_row.requested_start_time
  ) THEN
    RAISE EXCEPTION 'Appointment request % start time does not match its first execution stage', target_request_id
      USING ERRCODE = '23514';
  END IF;
  IF request_row.status = 'approved' AND request_row.partial_overlap AND NOT EXISTS (
    SELECT 1 FROM {{schema}}.appointment_service_sets
    WHERE appointment_id = request_row.appointment_id AND partial_overlap
  ) THEN
    RAISE EXCEPTION 'A partial overlap plan must be preserved at approval' USING ERRCODE = '23514';
  END IF;
  IF request_row.status = 'approved' AND NOT request_row.partial_overlap AND (
    request_row.separated_schedule OR EXISTS (
      SELECT 1 FROM {{schema}}.appointment_request_proposals
      WHERE request_id = target_request_id AND status = 'accepted' AND segment_start_offsets IS NOT NULL
    )
  ) AND NOT EXISTS (
    SELECT 1 FROM {{schema}}.appointment_service_sets
    WHERE appointment_id = request_row.appointment_id AND separated_schedule
  ) THEN
    RAISE EXCEPTION 'A separated plan must be preserved at approval' USING ERRCODE = '23514';
  END IF;
END;
$$;
