-- PG-16: the worker reads RSS sources under the same rules as TED (PG-08, SF-17).
CREATE OR REPLACE FUNCTION app_ingest_running() RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS
  $$ SELECT EXISTS (SELECT 1 FROM jobs WHERE workspace_id = app_workspace_id() AND type IN ('ted.fetch', 'rss.fetch') AND status = 'running') $$;

CREATE OR REPLACE FUNCTION signal_ingest_lock()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM workspaces WHERE id = app_workspace_id() AND app_ingest_running() FOR UPDATE;
  RETURN FOUND;
END $$;

-- The feed's address is the source's own.
GRANT SELECT (url) ON signal_sources TO osp_worker;

-- What the worker adds is attributed to a source of the kind being fetched.
DROP POLICY worker_insert ON signal_sightings;
CREATE POLICY worker_insert ON signal_sightings FOR INSERT TO osp_worker
  WITH CHECK (workspace_id = app_workspace_id() AND app_ingest_running() AND origin = 'discovered'
    AND EXISTS (SELECT 1 FROM signal_sources s WHERE s.id = source_id AND s.workspace_id = signal_sightings.workspace_id AND s.kind IN ('ted', 'rss')
      AND EXISTS (SELECT 1 FROM jobs j WHERE j.workspace_id = s.workspace_id AND j.type = s.kind || '.fetch' AND j.status = 'running')));

-- The scheduler queues only the kinds the worker may fetch, so a kind whose live use is disabled is left out of a
-- due run, as it is from a run started by hand. It still takes no agent, source or query from the caller.
DROP FUNCTION agent_enqueue_due(integer);
CREATE FUNCTION agent_enqueue_due(p_batch integer, p_kinds text[])
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_workspace uuid;
  v_agent agents%ROWTYPE;
  v_source record;
  v_run uuid;
  v_job uuid;
  v_need integer;
  v_day timestamptz := date_trunc('day', clock_timestamp(), 'UTC');
  v_total integer := 0;
BEGIN
  FOR v_workspace IN
    SELECT DISTINCT workspace_id FROM agents WHERE status = 'running' AND next_run_at <= clock_timestamp()
    LIMIT greatest(1, least(coalesce(p_batch, 20), 100))
  LOOP
    PERFORM 1 FROM workspaces WHERE id = v_workspace FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    FOR v_agent IN
      SELECT * FROM agents a WHERE workspace_id = v_workspace AND status = 'running' AND next_run_at <= clock_timestamp()
        AND NOT EXISTS (SELECT 1 FROM agent_runs r WHERE r.agent_id = a.id AND r.status IN ('queued','running'))
    LOOP
      IF NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = v_workspace AND user_id = v_agent.activated_by_id AND role IN ('owner','admin')) THEN
        UPDATE agents SET status = 'failed', error = 'permission_lost', error_at = clock_timestamp(), next_run_at = NULL WHERE id = v_agent.id;
        CONTINUE;
      END IF;
      SELECT count(*) INTO v_need FROM agent_sources l JOIN signal_sources s ON s.id = l.source_id
        WHERE l.agent_id = v_agent.id AND s.enabled AND s.kind = ANY (p_kinds)
          AND ((s.kind = 'ted' AND l.query IS NOT NULL) OR (s.kind = 'rss' AND s.url IS NOT NULL));
      IF v_need = 0 OR v_agent.icp_id IS NULL THEN
        UPDATE agents SET status = 'failed', error = CASE WHEN v_need = 0 THEN 'no_fetchable_source' ELSE 'no_icp' END,
          error_at = clock_timestamp(), next_run_at = NULL WHERE id = v_agent.id;
        CONTINUE;
      END IF;
      -- Over the daily limit is not a failure: the run waits for the next day.
      IF (SELECT count(*) FROM jobs WHERE workspace_id = v_workspace AND type IN ('ted.fetch', 'rss.fetch') AND created_at >= v_day) + v_need > app_daily_fetch_limit() THEN
        UPDATE agents SET next_run_at = v_day + interval '1 day' WHERE id = v_agent.id;
        CONTINUE;
      END IF;
      v_run := gen_random_uuid();
      INSERT INTO agent_runs (id, workspace_id, agent_id, "trigger") VALUES (v_run, v_workspace, v_agent.id, 'schedule');
      FOR v_source IN
        SELECT l.source_id, l.query, s.kind FROM agent_sources l JOIN signal_sources s ON s.id = l.source_id
          WHERE l.agent_id = v_agent.id AND s.enabled AND s.kind = ANY (p_kinds)
            AND ((s.kind = 'ted' AND l.query IS NOT NULL) OR (s.kind = 'rss' AND s.url IS NOT NULL))
          ORDER BY l.source_id
      LOOP
        v_job := gen_random_uuid();
        INSERT INTO jobs (id, workspace_id, type, idempotency_key, created_by_id, input, agent_run_id, updated_at)
          VALUES (v_job, v_workspace, v_source.kind || '.fetch', v_job::text, v_agent.activated_by_id,
            CASE WHEN v_source.kind = 'ted' THEN jsonb_build_object('sourceId', v_source.source_id, 'query', v_source.query, 'page', 1)
              ELSE jsonb_build_object('sourceId', v_source.source_id) END,
            v_run, clock_timestamp());
        INSERT INTO job_outbox (job_id, workspace_id) VALUES (v_job, v_workspace);
      END LOOP;
      UPDATE agents SET next_run_at = clock_timestamp() + make_interval(hours => v_agent.interval_hours) WHERE id = v_agent.id;
      v_total := v_total + 1;
    END LOOP;
  END LOOP;
  RETURN v_total;
END $$;
REVOKE ALL ON FUNCTION agent_enqueue_due(integer, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION agent_enqueue_due(integer, text[]) TO osp_worker;
