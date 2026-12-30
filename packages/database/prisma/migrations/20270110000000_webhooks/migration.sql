-- SF-16 (ADR-035): the signed webhook. No secret is stored: each is derived from a key held only by the API, the
-- workspace, the source and this version.
ALTER TABLE signal_sources
  ADD COLUMN webhook_version integer NOT NULL DEFAULT 0 CHECK (webhook_version >= 0),
  -- Who issued the current secret; NULL when none is in force.
  ADD COLUMN webhook_issued_by_id text,
  ADD CONSTRAINT signal_sources_webhook CHECK (webhook_issued_by_id IS NULL OR (kind = 'webhook' AND webhook_version > 0));
-- The update policy of SF-15 limits this to Owners and Admins.
GRANT UPDATE (webhook_version, webhook_issued_by_id) ON signal_sources TO osp_app;

-- A lower version would bring a replaced or revoked secret back.
CREATE FUNCTION guard_webhook_version() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'osp_app' AND NEW.webhook_version < OLD.webhook_version THEN
    RAISE EXCEPTION 'the webhook version of a source only rises';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION guard_webhook_version() FROM PUBLIC;
CREATE TRIGGER signal_sources_webhook_version BEFORE UPDATE ON signal_sources FOR EACH ROW EXECUTE FUNCTION guard_webhook_version();

-- Accepted events, against replay. A hash, so nothing a sender puts in an id is kept.
CREATE TABLE webhook_events (
  source_id uuid NOT NULL,
  event_hash text NOT NULL CHECK (event_hash ~ '^[0-9a-f]{64}$'),
  workspace_id uuid NOT NULL,
  received_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (source_id, event_hash),
  FOREIGN KEY (workspace_id, source_id) REFERENCES signal_sources (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX webhook_events_received_at_idx ON webhook_events (received_at);
GRANT SELECT, INSERT ON webhook_events TO osp_app;
ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_select ON webhook_events FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON webhook_events FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id());

-- A day is far past the time a signed request can be replayed.
CREATE FUNCTION webhook_purge_expired(p_batch integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_count integer;
BEGIN
  DELETE FROM webhook_events WHERE (source_id, event_hash) IN (
    SELECT source_id, event_hash FROM webhook_events WHERE received_at <= clock_timestamp() - interval '1 day'
    LIMIT greatest(1, least(coalesce(p_batch, 100), 1000)) FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;
REVOKE ALL ON FUNCTION webhook_purge_expired(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION webhook_purge_expired(integer) TO osp_worker;
