\set ON_ERROR_STOP on
-- Run with an authorised KodaTechs PostgreSQL read role, never as an app account.
-- Supply psql variables schema, business_key and budget_month (first day, YYYY-MM-DD).
-- Optional limits come from the current policy of that business.
\if :{?monthly_segments_limit}
\else
  \set monthly_segments_limit ''
\endif
\if :{?monthly_eur_micros_limit}
\else
  \set monthly_eur_micros_limit ''
\endif
\if :{?business_time_zone}
\else
\set business_time_zone Europe/Lisbon
\endif
\if :{?daily_limit}
\else
\set daily_limit ''
\endif
\if :{?hourly_limit}
\else
  \set hourly_limit ''
\endif
\if :{?contact_24h_limit}
\else
  \set contact_24h_limit ''
\endif
\if :{?appointment_limit}
\else
  \set appointment_limit ''
\endif
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

SELECT business_key, provider, paused, updated_at
FROM :"schema".appointment_sms_submission_control
WHERE business_key = :'business_key';

WITH monthly AS (
  SELECT location_id, started_at, status, reason, segments, charged_cost_eur_micros AS charge,
         coalesce(estimated_cost_eur_micros, estimated_cost_cents::bigint * 10000) AS estimate,
         status NOT IN ('skipped', 'suppressed') AS reserved
  FROM :"schema".appointment_sms_attempts
  WHERE business_key = :'business_key' AND budget_month = :'budget_month'::date
), usage AS (
  SELECT location_id,
         count(*) AS decisions, count(*) FILTER (WHERE started_at IS NOT NULL) AS submissions_started,
         count(*) FILTER (WHERE status = 'delivered') AS delivered,
         count(*) FILTER (WHERE status = 'unknown' AND coalesce(reason, '') NOT IN ('SMS_PROVIDER_HELD','SMS_PROVIDER_DEFERRED')) AS unknown_outcomes,
         count(*) FILTER (WHERE status = 'unknown' AND reason IN ('SMS_PROVIDER_HELD','SMS_PROVIDER_DEFERRED')) AS held_by_provider,
         count(*) FILTER (WHERE status = 'accepted') AS accepted_by_provider,
         count(*) FILTER (WHERE status = 'failed' AND reason IN ('SMS_PROVIDER_QUOTA_REACHED','SMS_PROVIDER_REJECTED')) AS rejected_by_provider,
         coalesce(sum(segments) FILTER (WHERE reserved), 0) AS budget_segments,
         coalesce(sum(segments) FILTER (WHERE started_at IS NOT NULL), 0) AS submitted_segments,
         coalesce(sum(estimate) FILTER (WHERE reserved), 0) AS estimated_eur_micros,
         count(charge) AS charges_reconciled,
         coalesce(sum(charge), 0) AS charged_eur_micros,
         coalesce(sum(estimate) FILTER (WHERE reserved AND charge IS NULL), 0) AS outstanding_eur_micros,
         coalesce(sum(coalesce(charge, estimate)) FILTER (WHERE reserved), 0) AS budget_used_eur_micros
  FROM monthly
  GROUP BY GROUPING SETS ((), (location_id))
)
SELECT *, CASE WHEN location_id IS NULL THEN round(100.0 * budget_segments /
            nullif(nullif(:'monthly_segments_limit', '')::bigint, 0), 2) END AS monthly_segments_pct,
          CASE WHEN location_id IS NULL THEN round(100.0 * budget_used_eur_micros /
            nullif(nullif(:'monthly_eur_micros_limit', '')::bigint, 0), 2) END AS monthly_budget_pct
FROM usage ORDER BY location_id NULLS FIRST;

WITH reserved AS (
  SELECT reserved_at, contact_key, appointment_id
  FROM :"schema".appointment_sms_attempts
  WHERE business_key = :'business_key' AND status NOT IN ('skipped', 'suppressed')
)
SELECT (SELECT count(*) FROM reserved WHERE timezone(:'business_time_zone', reserved_at)::date =
          timezone(:'business_time_zone', now())::date) AS reservations_today,
       nullif(:'daily_limit', '')::bigint AS daily_limit,
       (SELECT count(*) FROM reserved WHERE reserved_at > now() - interval '1 hour') AS reservations_last_hour,
       nullif(:'hourly_limit', '')::bigint AS hourly_limit,
       (SELECT coalesce(max(used), 0) FROM (
          SELECT count(*) AS used FROM reserved WHERE reserved_at > now() - interval '1 day' AND contact_key IS NOT NULL
          GROUP BY contact_key
        ) contacts) AS peak_reservations_per_contact_last_24h,
       nullif(:'contact_24h_limit', '')::bigint AS contact_24h_limit,
       (SELECT coalesce(max(used), 0) FROM (
          SELECT count(*) AS used FROM reserved GROUP BY appointment_id
        ) appointments) AS peak_reservations_per_appointment,
       nullif(:'appointment_limit', '')::bigint AS appointment_limit;

SELECT business_key, budget_month, threshold_pct, created_at
FROM :"schema".appointment_sms_budget_alerts
WHERE business_key = :'business_key' AND budget_month = :'budget_month'::date
ORDER BY threshold_pct;

SELECT location_id, reason, count(*) AS blocked_events
FROM :"schema".appointment_sms_attempts
WHERE business_key = :'business_key' AND budget_month = :'budget_month'::date AND status = 'skipped'
GROUP BY location_id, reason
ORDER BY location_id, reason;

-- KodaTechs internal alert source, grouped by business, provider and issue.
-- Open holds span months. Other conditions represent observations in the last hour.
SELECT business_key, provider, reason AS condition, count(*) AS occurrences,
       min(updated_at) AS first_observed_at, max(updated_at) AS last_observed_at
FROM :"schema".appointment_sms_attempts
WHERE business_key = :'business_key'
  AND (
    (status = 'unknown' AND reason IN ('SMS_PROVIDER_HELD', 'SMS_PROVIDER_DEFERRED'))
    OR (updated_at >= now() - interval '1 hour' AND status = 'skipped'
        AND reason IN ('SMS_PROVIDER_LOW_CREDIT', 'SMS_PROVIDER_BALANCE_UNVERIFIED', 'DAILY_LIMIT', 'HOURLY_LIMIT', 'MONTHLY_BUDGET_LIMIT', 'CONTACT_LIMIT', 'APPOINTMENT_LIMIT'))
    OR (updated_at >= now() - interval '1 hour' AND status = 'failed' AND reason = 'SMS_PROVIDER_QUOTA_REACHED')
  )
GROUP BY business_key, provider, reason
ORDER BY provider, reason;

ROLLBACK;
