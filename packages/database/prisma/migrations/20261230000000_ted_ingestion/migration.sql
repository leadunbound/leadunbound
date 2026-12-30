-- PG-08: TED ingestion by the worker, and deletion of everything from one source.
ALTER TABLE "jobs" ADD COLUMN "input" JSONB;

-- The worker reaches signal data only while a fetch is running in the workspace it has set, and only to match and add.
CREATE FUNCTION app_ingest_running() RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS
  $$ SELECT EXISTS (SELECT 1 FROM jobs WHERE workspace_id = app_workspace_id() AND type = 'ted.fetch' AND status = 'running') $$;

-- The worker cannot lock a workspace row itself. This takes the same lock as the API's writes, for the same workspace only.
CREATE FUNCTION signal_ingest_lock()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM workspaces WHERE id = app_workspace_id()
    AND EXISTS (SELECT 1 FROM jobs WHERE workspace_id = app_workspace_id() AND type = 'ted.fetch' AND status = 'running')
    FOR UPDATE;
  RETURN FOUND;
END $$;

REVOKE ALL ON FUNCTION app_ingest_running(), signal_ingest_lock() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_ingest_running(), signal_ingest_lock(), app_workspace_id() TO osp_worker;

GRANT SELECT (id, workspace_id, kind) ON signal_sources TO osp_worker;
GRANT SELECT (id, workspace_id, title, url, content_hash, country, event_at, retrieved_at) ON signals TO osp_worker;
GRANT SELECT (id, workspace_id, signal_id, source_id, external_id, url) ON signal_sightings TO osp_worker;
GRANT SELECT (workspace_id, signal_days) ON retention_settings TO osp_worker;
GRANT INSERT ON signals, signal_sightings TO osp_worker;

CREATE POLICY worker_select ON signal_sources FOR SELECT TO osp_worker USING (workspace_id = app_workspace_id() AND app_ingest_running());
CREATE POLICY worker_select ON signals FOR SELECT TO osp_worker USING (workspace_id = app_workspace_id() AND app_ingest_running());
CREATE POLICY worker_insert ON signals FOR INSERT TO osp_worker WITH CHECK (workspace_id = app_workspace_id() AND app_ingest_running());
CREATE POLICY worker_select ON signal_sightings FOR SELECT TO osp_worker USING (workspace_id = app_workspace_id() AND app_ingest_running());
CREATE POLICY worker_insert ON signal_sightings FOR INSERT TO osp_worker WITH CHECK (workspace_id = app_workspace_id() AND app_ingest_running());
CREATE POLICY worker_select ON retention_settings FOR SELECT TO osp_worker USING (workspace_id = app_workspace_id() AND app_ingest_running());

-- Deleting a source: managers only. A record that keeps another source loses the withdrawn one's address and text.
GRANT DELETE ON signal_sources TO osp_app;
CREATE POLICY app_delete ON signal_sources FOR DELETE TO osp_app USING (workspace_id = app_workspace_id() AND app_workspace_manager());
GRANT UPDATE (url, excerpt) ON signals TO osp_app;
