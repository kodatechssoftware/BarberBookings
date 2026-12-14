\set ON_ERROR_STOP on
-- Run with an authorised KodaTechs PostgreSQL read role, never as an app account.
-- Supply psql variables schema, business_key and budget_month (first day, YYYY-MM-DD).
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

SELECT business_key, location_id, budget_month,
       count(*) FILTER (WHERE started_at IS NOT NULL) AS submissions_started,
       count(*) FILTER (WHERE status = 'delivered') AS delivered,
       count(*) FILTER (WHERE status = 'unknown') AS unknown_outcomes,
       coalesce(sum(segments) FILTER (WHERE status NOT IN ('skipped', 'suppressed')), 0) AS reserved_segments,
       coalesce(sum(estimated_cost_cents) FILTER (WHERE status NOT IN ('skipped', 'suppressed')), 0) AS reserved_estimated_cents
FROM :"schema".appointment_sms_attempts
WHERE business_key = :'business_key' AND budget_month = :'budget_month'::date
GROUP BY business_key, location_id, budget_month
ORDER BY location_id;

SELECT business_key, budget_month, threshold_pct, created_at
FROM :"schema".appointment_sms_budget_alerts
WHERE business_key = :'business_key' AND budget_month = :'budget_month'::date
ORDER BY threshold_pct;

SELECT location_id, reason, count(*) AS blocked_events
FROM :"schema".appointment_sms_attempts
WHERE business_key = :'business_key' AND budget_month = :'budget_month'::date AND status = 'skipped'
GROUP BY location_id, reason
ORDER BY location_id, reason;

ROLLBACK;
