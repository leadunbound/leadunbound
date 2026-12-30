-- PG-08 integration check: the runtime roles get no more than ingestion and source deletion need.

-- The worker records what happened to a job. It could rewrite any column, and so turn any job into a TED fetch.
REVOKE UPDATE ON jobs FROM osp_worker;
GRANT UPDATE (status, attempts, result, error, updated_at) ON jobs TO osp_worker;

-- What the worker adds is discovered, and attributed to a TED source.
DROP POLICY worker_insert ON signals;
CREATE POLICY worker_insert ON signals FOR INSERT TO osp_worker
  WITH CHECK (workspace_id = app_workspace_id() AND app_ingest_running() AND first_origin = 'discovered'
    -- New and untriaged: the worker cannot keep a record past the retention of new signals.
    AND state = 'new' AND kept_at IS NULL AND state_by_id IS NULL AND state_at IS NULL AND dated_at <= retrieved_at
    AND retrieved_at <= clock_timestamp() + interval '1 minute');
DROP POLICY worker_insert ON signal_sightings;
CREATE POLICY worker_insert ON signal_sightings FOR INSERT TO osp_worker
  WITH CHECK (workspace_id = app_workspace_id() AND app_ingest_running() AND origin = 'discovered'
    AND EXISTS (SELECT 1 FROM signal_sources s WHERE s.id = source_id AND s.workspace_id = signal_sightings.workspace_id AND s.kind = 'ted'));

-- A withdrawn source's values are removed from records that stay.
GRANT UPDATE (type, event_at, country, country_source, language, language_source, content_hash) ON signals TO osp_app;

-- Members triage; only Owners and Admins change what a signal says. Retention runs as the owner and is not affected.
CREATE FUNCTION guard_signal_content() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'osp_app'
    AND ROW(NEW.url, NEW.excerpt, NEW.type, NEW.event_at, NEW.country, NEW.country_source, NEW.language, NEW.language_source, NEW.content_hash)
      IS DISTINCT FROM ROW(OLD.url, OLD.excerpt, OLD.type, OLD.event_at, OLD.country, OLD.country_source, OLD.language, OLD.language_source, OLD.content_hash)
    AND NOT app_workspace_manager() THEN
    RAISE EXCEPTION 'only Owners and Admins change the content of a signal';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION guard_signal_content() FROM PUBLIC;
CREATE TRIGGER signals_content BEFORE UPDATE ON signals FOR EACH ROW EXECUTE FUNCTION guard_signal_content();
