-- SF-02C (ADR-032 D2). A workspace is deleted seven days after an Owner asks, once a second Owner has approved if there
-- is one. Until then it is read only. The API can no longer delete a workspace: the worker purges what is due.
CREATE TABLE workspace_deletions (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  requested_by text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  approved_by text,
  approved_at timestamptz,
  purge_after timestamptz NOT NULL
);

-- Instance level: no reference to the workspace, so it outlives it. Identifiers only.
CREATE TABLE deletion_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  workspace_id uuid NOT NULL,
  action text NOT NULL,
  actor_user_id text,
  operator text,
  reason text
);

ALTER TABLE workspace_deletions ENABLE ROW LEVEL SECURITY;
ALTER TABLE deletion_audit ENABLE ROW LEVEL SECURITY;
-- A member sees it in the list of their workspaces too, so that every member is warned.
CREATE POLICY app_select ON workspace_deletions FOR SELECT TO osp_app USING (workspace_id = app_workspace_id()
  OR EXISTS (SELECT 1 FROM memberships m WHERE m.workspace_id = workspace_deletions.workspace_id AND m.user_id = app_user_id()));
CREATE POLICY app_insert ON workspace_deletions FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id());
CREATE POLICY app_update ON workspace_deletions FOR UPDATE TO osp_app
  USING (workspace_id = app_workspace_id()) WITH CHECK (workspace_id = app_workspace_id());
CREATE POLICY app_delete ON workspace_deletions FOR DELETE TO osp_app USING (workspace_id = app_workspace_id());
GRANT SELECT, INSERT, DELETE, UPDATE (approved_by) ON workspace_deletions TO osp_app;

REVOKE DELETE ON workspaces FROM osp_app;
DROP POLICY app_delete ON workspaces;
DROP TRIGGER workspaces_guard_shared_delete ON workspaces;
DROP FUNCTION guard_shared_workspace_delete();

CREATE FUNCTION workspace_deletion_pending(p_workspace uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM workspace_deletions WHERE workspace_id = p_workspace)
$$;

-- The database, not the request, decides who asked, when it is due and who may approve.
CREATE FUNCTION guard_workspace_deletion() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_workspace uuid;
BEGIN
  IF current_user = 'osp_app' THEN
    IF TG_OP = 'DELETE' THEN v_workspace := OLD.workspace_id; ELSE v_workspace := NEW.workspace_id; END IF;
    IF NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = v_workspace AND user_id = app_user_id() AND role = 'owner') THEN
      RAISE EXCEPTION 'only an owner decides about deletion' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
      NEW.requested_by := app_user_id();
      NEW.requested_at := now();
      NEW.approved_by := NULL;
      NEW.approved_at := NULL;
      NEW.purge_after := now() + interval '7 days';
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.approved_by IS DISTINCT FROM app_user_id() OR NEW.approved_by = OLD.requested_by THEN
        RAISE EXCEPTION 'approval needs another owner, in their own name' USING ERRCODE = 'insufficient_privilege';
      END IF;
      NEW.approved_at := now();
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER workspace_deletions_guard BEFORE INSERT OR UPDATE OR DELETE ON workspace_deletions
  FOR EACH ROW EXECUTE FUNCTION guard_workspace_deletion();

-- Written here so that it cannot be left out. A request also stops whatever would act by itself.
CREATE FUNCTION record_workspace_deletion() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO deletion_audit (workspace_id, action, actor_user_id) VALUES (NEW.workspace_id, 'requested', NEW.requested_by);
    UPDATE campaigns SET state = 'paused' WHERE workspace_id = NEW.workspace_id AND state = 'active';
    UPDATE agents SET status = 'paused' WHERE workspace_id = NEW.workspace_id AND status = 'running';
    UPDATE agent_runs SET status = 'cancelled', finished_at = now() WHERE workspace_id = NEW.workspace_id AND status IN ('queued', 'running');
    UPDATE ai_tasks SET cancel_requested = true, state = CASE WHEN state = 'queued' THEN 'cancelled' ELSE state END,
      completed_at = CASE WHEN state = 'queued' THEN now() ELSE completed_at END
      WHERE workspace_id = NEW.workspace_id AND state IN ('queued', 'running');
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.approved_by IS DISTINCT FROM OLD.approved_by THEN
      INSERT INTO deletion_audit (workspace_id, action, actor_user_id) VALUES (NEW.workspace_id, 'approved', NEW.approved_by);
    END IF;
  ELSIF session_user = 'osp_app' THEN
    INSERT INTO deletion_audit (workspace_id, action, actor_user_id) VALUES (OLD.workspace_id, 'cancelled', app_user_id());
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER workspace_deletions_record AFTER INSERT OR UPDATE OR DELETE ON workspace_deletions
  FOR EACH ROW EXECUTE FUNCTION record_workspace_deletion();

-- Nobody joins a workspace that is going away.
CREATE FUNCTION refuse_join_while_deleting() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'osp_app' AND workspace_deletion_pending(NEW.workspace_id) THEN
    RAISE EXCEPTION 'the workspace is being deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER memberships_not_while_deleting BEFORE INSERT ON memberships
  FOR EACH ROW EXECUTE FUNCTION refuse_join_while_deleting();

-- Everything is checked again when the day comes: authority may have changed in seven days.
CREATE FUNCTION workspace_purge_due(p_batch integer) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE due record; d workspace_deletions; purged integer := 0; allowed boolean;
BEGIN
  FOR due IN SELECT workspace_id FROM workspace_deletions WHERE purge_after <= now() ORDER BY purge_after LIMIT p_batch LOOP
    -- The same order of locks as the API: the workspace, then the requester.
    PERFORM 1 FROM workspaces WHERE id = due.workspace_id FOR UPDATE;
    SELECT * INTO d FROM workspace_deletions WHERE workspace_id = due.workspace_id AND purge_after <= now() FOR UPDATE;
    CONTINUE WHEN NOT FOUND;
    PERFORM pg_advisory_xact_lock(hashtextextended(d.requested_by, 0));
    allowed := EXISTS (SELECT 1 FROM memberships WHERE workspace_id = d.workspace_id AND user_id = d.requested_by AND role = 'owner')
      -- Without an owned workspace a person could never create another one.
      AND EXISTS (SELECT 1 FROM memberships WHERE workspace_id <> d.workspace_id AND user_id = d.requested_by AND role = 'owner')
      AND (NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = d.workspace_id AND user_id <> d.requested_by AND role = 'owner')
        OR EXISTS (SELECT 1 FROM memberships WHERE workspace_id = d.workspace_id AND user_id = d.approved_by AND user_id <> d.requested_by AND role = 'owner'));
    INSERT INTO deletion_audit (workspace_id, action, actor_user_id)
      VALUES (d.workspace_id, CASE WHEN allowed THEN 'purged' ELSE 'lapsed' END, d.requested_by);
    IF allowed THEN
      DELETE FROM workspaces WHERE id = d.workspace_id;
      purged := purged + 1;
    ELSE
      DELETE FROM workspace_deletions WHERE workspace_id = d.workspace_id;
    END IF;
  END LOOP;
  RETURN purged;
END $$;

REVOKE ALL ON FUNCTION workspace_deletion_pending(uuid), guard_workspace_deletion(), record_workspace_deletion(),
  refuse_join_while_deleting(), workspace_purge_due(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION workspace_deletion_pending(uuid) TO osp_app, osp_worker;
GRANT EXECUTE ON FUNCTION workspace_purge_due(integer) TO osp_worker;

-- Outbound webhooks wait while a deletion is pending.
CREATE OR REPLACE FUNCTION webhook_claim(n int) RETURNS TABLE(id uuid, workspace_id uuid, endpoint_id uuid, event_id uuid, body text, url text,
 ciphertext bytea, wrapped_key bytea, key_id text, algorithm text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
#variable_conflict use_column
BEGIN
 DELETE FROM webhook_deliveries d WHERE d.state<>'queued' AND d.created_at<now()-interval '30 days';
 RETURN QUERY WITH due AS (
  SELECT d.id FROM webhook_deliveries d WHERE d.state='queued' AND d.next_at<=now()
   AND NOT EXISTS (SELECT 1 FROM workspace_deletions x WHERE x.workspace_id=d.workspace_id) ORDER BY d.next_at LIMIT n FOR UPDATE SKIP LOCKED),
 taken AS (
  UPDATE webhook_deliveries d SET attempts=d.attempts+1,
   next_at=now()+(ARRAY['1 minute','5 minutes','30 minutes','2 hours','12 hours','12 hours'])[d.attempts+1]::interval
  FROM due WHERE d.id=due.id RETURNING d.*)
 SELECT t.id,t.workspace_id,t.endpoint_id,t.event_id,t.body,p.url,p.ciphertext,p.wrapped_key,p.key_id,p.algorithm
 FROM taken t JOIN webhook_endpoints p ON p.id=t.endpoint_id;
END $$;
