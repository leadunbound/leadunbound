-- R-40: the approved periods (CR-004 3.1, O9). Audit records of decisions by people: 24 months. Job and run records:
-- 90 days after completion. Only finished ones: unfinished work is ended by its own rules first.
CREATE FUNCTION records_purge_expired(p_batch integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_batch integer := greatest(1, least(coalesce(p_batch, 100), 1000));
  v_total integer := 0;
  v_count integer;
BEGIN
  DELETE FROM audit_logs WHERE id IN (
    SELECT id FROM audit_logs WHERE created_at <= clock_timestamp() - interval '24 months' LIMIT v_batch FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_count = ROW_COUNT; v_total := v_total + v_count;

  DELETE FROM operator_audit WHERE id IN (
    SELECT id FROM operator_audit WHERE created_at <= clock_timestamp() - interval '24 months' LIMIT v_batch FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_count = ROW_COUNT; v_total := v_total + v_count;

  -- A run takes its jobs with it.
  DELETE FROM agent_runs WHERE id IN (
    SELECT id FROM agent_runs WHERE status IN ('succeeded', 'failed', 'cancelled') AND coalesce(finished_at, created_at) <= clock_timestamp() - interval '90 days'
    LIMIT v_batch FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_count = ROW_COUNT; v_total := v_total + v_count;

  DELETE FROM jobs WHERE id IN (
    SELECT id FROM jobs WHERE status IN ('succeeded', 'failed') AND updated_at <= clock_timestamp() - interval '90 days'
    LIMIT v_batch FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_total + v_count;
END $$;

REVOKE ALL ON FUNCTION records_purge_expired(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION records_purge_expired(integer) TO osp_worker;
