-- A fetch refused while its run was being ended for the time limit kept `run_cancelled`. The run already said
-- `time_limit`. Only that function body changes; its owner and grants stay.
CREATE OR REPLACE FUNCTION agent_settle_runs()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_run record;
  v_jobs record;
  v_status text;
  v_error text;
  v_total integer := 0;
BEGIN
  FOR v_run IN SELECT id, workspace_id, agent_id, created_at FROM agent_runs WHERE status IN ('queued','running') ORDER BY created_at LIMIT 100 LOOP
    PERFORM 1 FROM workspaces WHERE id = v_run.workspace_id FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    -- A person may have paused it meanwhile.
    SELECT status INTO v_status FROM agent_runs WHERE id = v_run.id AND status IN ('queued','running') FOR UPDATE;
    CONTINUE WHEN NOT FOUND;
    SELECT count(*) FILTER (WHERE status IN ('queued','running')) AS pending,
        count(*) FILTER (WHERE status <> 'queued') AS begun,
        count(*) FILTER (WHERE status = 'failed') AS failed,
        (array_agg(error ORDER BY created_at, id) FILTER (WHERE status = 'failed'))[1] AS error
      INTO v_jobs FROM jobs WHERE workspace_id = v_run.workspace_id AND agent_run_id = v_run.id;
    v_error := NULL;
    IF v_jobs.pending > 0 AND v_run.created_at + interval '10 minutes' <= clock_timestamp() THEN
      UPDATE jobs SET status = 'failed', error = 'time_limit', updated_at = clock_timestamp()
        WHERE agent_run_id = v_run.id AND status IN ('queued','running');
      v_error := 'time_limit';
      -- A fetch refused while the update above waited for it was not in its set.
      UPDATE jobs SET error = 'time_limit' WHERE agent_run_id = v_run.id AND error = 'run_cancelled';
    ELSIF v_jobs.pending = 0 AND v_jobs.failed > 0 THEN
      v_error := coalesce(v_jobs.error, 'fetch_failed');
      -- A paused run is not active here, so a fetch of an active run is only turned away by the time limit.
      IF v_error = 'run_cancelled' THEN
        UPDATE jobs SET error = 'time_limit' WHERE agent_run_id = v_run.id AND error = 'run_cancelled';
        v_error := 'time_limit';
      END IF;
    ELSIF v_jobs.pending = 0 THEN
      UPDATE agent_runs SET status = 'succeeded', started_at = coalesce(started_at, clock_timestamp()), finished_at = clock_timestamp() WHERE id = v_run.id;
      UPDATE agents SET last_success_at = clock_timestamp(), error = NULL, error_at = NULL WHERE id = v_run.agent_id;
      v_total := v_total + 1;
    ELSIF v_status = 'queued' AND v_jobs.begun > 0 THEN
      UPDATE agent_runs SET status = 'running', started_at = clock_timestamp() WHERE id = v_run.id;
    END IF;
    IF v_error IS NOT NULL THEN
      UPDATE agent_runs SET status = 'failed', error = v_error, finished_at = clock_timestamp() WHERE id = v_run.id;
      UPDATE agents SET status = 'failed', error = v_error, error_at = clock_timestamp(), next_run_at = NULL WHERE id = v_run.agent_id AND status = 'running';
      v_total := v_total + 1;
    END IF;
  END LOOP;
  RETURN v_total;
END $$;
