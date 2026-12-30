-- SF-17: agents and their runs. Sourcing only: nothing here sends anything.
CREATE TABLE "agents" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "objective" TEXT,
    "icp_id" UUID,
    -- NULL: runs only when a person starts one.
    "interval_hours" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "error" TEXT,
    "error_at" TIMESTAMPTZ(3),
    -- The person whose run or resume the schedule acts for; their role is rechecked each time.
    "activated_by_id" TEXT,
    "next_run_at" TIMESTAMPTZ(3),
    "last_success_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "agents_name" CHECK (char_length("name") BETWEEN 1 AND 100),
    CONSTRAINT "agents_objective" CHECK (char_length("objective") BETWEEN 1 AND 1000),
    CONSTRAINT "agents_interval" CHECK ("interval_hours" BETWEEN 1 AND 168),
    CONSTRAINT "agents_status" CHECK ("status" IN ('draft','running','paused','failed'))
);
CREATE TABLE "agent_sources" (
    "workspace_id" UUID NOT NULL,
    "agent_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "query" TEXT,
    CONSTRAINT "agent_sources_pkey" PRIMARY KEY ("agent_id", "source_id"),
    CONSTRAINT "agent_sources_query" CHECK (char_length("query") BETWEEN 1 AND 1000)
);
CREATE TABLE "agent_runs" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "agent_id" UUID NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    CONSTRAINT "agent_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "agent_runs_trigger" CHECK ("trigger" IN ('manual','schedule','resume')),
    CONSTRAINT "agent_runs_status" CHECK ("status" IN ('queued','running','succeeded','failed','cancelled'))
);
ALTER TABLE "jobs" ADD COLUMN "agent_run_id" UUID;

CREATE UNIQUE INDEX "agents_workspace_id_id_key" ON "agents"("workspace_id", "id");
CREATE INDEX "agents_status_next_run_at_idx" ON "agents"("status", "next_run_at");
CREATE INDEX "agent_sources_workspace_id_agent_id_idx" ON "agent_sources"("workspace_id", "agent_id");
CREATE UNIQUE INDEX "agent_runs_workspace_id_id_key" ON "agent_runs"("workspace_id", "id");
CREATE INDEX "agent_runs_workspace_id_agent_id_created_at_idx" ON "agent_runs"("workspace_id", "agent_id", "created_at");
-- One run of an agent at a time.
CREATE UNIQUE INDEX "agent_runs_active_key" ON "agent_runs"("agent_id") WHERE "status" IN ('queued','running');
CREATE INDEX "agent_runs_active_idx" ON "agent_runs"("created_at") WHERE "status" IN ('queued','running');
CREATE INDEX "jobs_agent_run_id_idx" ON "jobs"("agent_run_id");

ALTER TABLE "agents" ADD CONSTRAINT "agents_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agents" ADD CONSTRAINT "agents_icp_fkey" FOREIGN KEY ("icp_id", "workspace_id") REFERENCES "icp_profiles"("id", "workspace_id") ON DELETE SET NULL ("icp_id") ON UPDATE CASCADE;
ALTER TABLE "agent_sources" ADD CONSTRAINT "agent_sources_agent_fkey" FOREIGN KEY ("workspace_id", "agent_id") REFERENCES "agents"("workspace_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_sources" ADD CONSTRAINT "agent_sources_source_fkey" FOREIGN KEY ("workspace_id", "source_id") REFERENCES "signal_sources"("workspace_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_agent_fkey" FOREIGN KEY ("workspace_id", "agent_id") REFERENCES "agents"("workspace_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_agent_run_fkey" FOREIGN KEY ("workspace_id", "agent_run_id") REFERENCES "agent_runs"("workspace_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Fetches a workspace may start in a UTC day, by hand and by agents together (CR-003 A).
CREATE FUNCTION app_daily_fetch_limit() RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 100 $$;

-- The worker cannot create a job (PG-08). This creates only what a running agent, activated by someone still
-- entitled to, has stored: it takes no agent, source or query from the caller.
CREATE FUNCTION agent_enqueue_due(p_batch integer)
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
        WHERE l.agent_id = v_agent.id AND s.kind = 'ted' AND s.enabled AND l.query IS NOT NULL;
      IF v_need = 0 OR v_agent.icp_id IS NULL THEN
        UPDATE agents SET status = 'failed', error = CASE WHEN v_need = 0 THEN 'no_fetchable_source' ELSE 'no_icp' END,
          error_at = clock_timestamp(), next_run_at = NULL WHERE id = v_agent.id;
        CONTINUE;
      END IF;
      -- Over the daily limit is not a failure: the run waits for the next day.
      IF (SELECT count(*) FROM jobs WHERE workspace_id = v_workspace AND type = 'ted.fetch' AND created_at >= v_day) + v_need > app_daily_fetch_limit() THEN
        UPDATE agents SET next_run_at = v_day + interval '1 day' WHERE id = v_agent.id;
        CONTINUE;
      END IF;
      v_run := gen_random_uuid();
      INSERT INTO agent_runs (id, workspace_id, agent_id, "trigger") VALUES (v_run, v_workspace, v_agent.id, 'schedule');
      FOR v_source IN
        SELECT l.source_id, l.query FROM agent_sources l JOIN signal_sources s ON s.id = l.source_id
          WHERE l.agent_id = v_agent.id AND s.kind = 'ted' AND s.enabled AND l.query IS NOT NULL ORDER BY l.source_id
      LOOP
        v_job := gen_random_uuid();
        INSERT INTO jobs (id, workspace_id, type, idempotency_key, created_by_id, input, agent_run_id, updated_at)
          VALUES (v_job, v_workspace, 'ted.fetch', v_job::text, v_agent.activated_by_id,
            jsonb_build_object('sourceId', v_source.source_id, 'query', v_source.query, 'page', 1), v_run, clock_timestamp());
        INSERT INTO job_outbox (job_id, workspace_id) VALUES (v_job, v_workspace);
      END LOOP;
      UPDATE agents SET next_run_at = clock_timestamp() + make_interval(hours => v_agent.interval_hours) WHERE id = v_agent.id;
      v_total := v_total + 1;
    END LOOP;
  END LOOP;
  RETURN v_total;
END $$;

-- A run's state follows its fetches. One past its time limit fails, so a stopped worker cannot leave it running.
CREATE FUNCTION agent_settle_runs()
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

REVOKE ALL ON FUNCTION app_daily_fetch_limit(), agent_enqueue_due(integer), agent_settle_runs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_daily_fetch_limit() TO osp_app;
GRANT EXECUTE ON FUNCTION agent_enqueue_due(integer), agent_settle_runs() TO osp_worker;

GRANT SELECT, INSERT ON agents, agent_runs TO osp_app;
GRANT UPDATE (name, objective, icp_id, interval_hours, status, error, error_at, activated_by_id, next_run_at) ON agents TO osp_app;
GRANT SELECT, INSERT, DELETE ON agent_sources TO osp_app;
GRANT UPDATE (status, finished_at) ON agent_runs TO osp_app;
ALTER TABLE agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_runs ENABLE ROW LEVEL SECURITY;

-- Members configure drafts and may pause. Setting an agent running, which makes requests, is for Owners and Admins.
CREATE POLICY app_select ON agents FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON agents FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id() AND (status = 'draft' OR app_workspace_manager()));
CREATE POLICY app_update ON agents FOR UPDATE TO osp_app
  USING (workspace_id = app_workspace_id() AND (status IN ('draft','running') OR app_workspace_manager()))
  WITH CHECK (workspace_id = app_workspace_id() AND (status IN ('draft','paused') OR app_workspace_manager()));
CREATE POLICY app_select ON agent_sources FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON agent_sources FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id()
  AND (app_workspace_manager() OR EXISTS (SELECT 1 FROM agents a WHERE a.id = agent_id AND a.status = 'draft')));
CREATE POLICY app_delete ON agent_sources FOR DELETE TO osp_app USING (workspace_id = app_workspace_id()
  AND (app_workspace_manager() OR EXISTS (SELECT 1 FROM agents a WHERE a.id = agent_id AND a.status = 'draft')));
CREATE POLICY app_select ON agent_runs FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON agent_runs FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id() AND app_workspace_manager());
CREATE POLICY app_update ON agent_runs FOR UPDATE TO osp_app USING (workspace_id = app_workspace_id())
  WITH CHECK (workspace_id = app_workspace_id() AND (status = 'cancelled' OR app_workspace_manager()));

-- The worker sees only whether a fetch's run is still wanted, and only during a fetch. A run past its time limit is
-- not, from that moment: a fetch redelivered before the run is ended sends no request.
GRANT SELECT (id, workspace_id, status) ON agent_runs TO osp_worker;
CREATE POLICY worker_select ON agent_runs FOR SELECT TO osp_worker
  USING (workspace_id = app_workspace_id() AND app_ingest_running() AND created_at + interval '10 minutes' > clock_timestamp());
