ALTER TABLE "ai_settings" ADD COLUMN "no_history" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "ai_tasks" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "task" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'queued',
    "idempotency_key" UUID NOT NULL,
    "request_hash" TEXT NOT NULL,
    "provider_id" UUID NOT NULL,
    "provider_kind" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "no_history" BOOLEAN NOT NULL,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "lease_token" UUID,
    "lease_until" TIMESTAMPTZ(3),
    "cancel_requested" BOOLEAN NOT NULL DEFAULT false,
    "content_deleted" BOOLEAN NOT NULL DEFAULT false,
    "error_code" TEXT,
    "request_id" TEXT,
    "usage_label" TEXT,
    "input_tokens" INTEGER,
    "output_tokens" INTEGER,
    "duration_ms" INTEGER,
    CONSTRAINT "ai_tasks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_tasks_state" CHECK ("state" IN ('queued','running','succeeded','failed','cancelled')),
    CONSTRAINT "ai_tasks_task" CHECK ("task" IN ('analyzeBusiness','suggestICP','classifySignal','qualifyLead','generateMessage','classifyReply','draftReply','syntheticTest')),
    CONSTRAINT "ai_tasks_usage_label" CHECK ("usage_label" IN ('reported','estimated')),
    CONSTRAINT "ai_tasks_tokens" CHECK ("input_tokens" >= 0 AND "output_tokens" >= 0 AND "duration_ms" >= 0),
    CONSTRAINT "ai_tasks_error_code" CHECK ("error_code" ~ '^[a-z_]{1,64}$'),
    CONSTRAINT "ai_tasks_request_id" CHECK ("request_id" ~ '^[A-Za-z0-9_-]{1,128}$')
);

CREATE TABLE "ai_task_payloads" (
    "task_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    CONSTRAINT "ai_task_payloads_pkey" PRIMARY KEY ("task_id", "kind"),
    CONSTRAINT "ai_task_payloads_kind" CHECK ("kind" IN ('input','output')),
    CONSTRAINT "ai_task_payloads_size" CHECK (octet_length("content"::text) <= 1048576)
);

CREATE TABLE "ai_task_outbox" (
    "task_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "next_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ai_task_outbox_pkey" PRIMARY KEY ("task_id")
);

CREATE TABLE "ai_usage_daily" (
    "workspace_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "provider_kind" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "tasks" INTEGER NOT NULL,
    "input_tokens" BIGINT NOT NULL,
    "output_tokens" BIGINT NOT NULL,
    "estimated_tokens" BIGINT NOT NULL,
    "duration_ms" BIGINT NOT NULL,
    CONSTRAINT "ai_usage_daily_pkey" PRIMARY KEY ("workspace_id", "day", "provider_kind", "model")
);

CREATE UNIQUE INDEX "ai_tasks_workspace_id_idempotency_key_key" ON "ai_tasks"("workspace_id", "idempotency_key");
CREATE UNIQUE INDEX "ai_tasks_id_workspace_id_key" ON "ai_tasks"("id", "workspace_id");
CREATE INDEX "ai_tasks_workspace_id_created_at_idx" ON "ai_tasks"("workspace_id", "created_at");
CREATE INDEX "ai_task_outbox_next_at_idx" ON "ai_task_outbox"("next_at");

ALTER TABLE "ai_tasks" ADD CONSTRAINT "ai_tasks_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_task_payloads" ADD CONSTRAINT "ai_task_payloads_task_id_workspace_id_fkey" FOREIGN KEY ("task_id", "workspace_id") REFERENCES "ai_tasks"("id", "workspace_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_task_outbox" ADD CONSTRAINT "ai_task_outbox_task_id_workspace_id_fkey" FOREIGN KEY ("task_id", "workspace_id") REFERENCES "ai_tasks"("id", "workspace_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_usage_daily" ADD CONSTRAINT "ai_usage_daily_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The API may only request: cancel a queued task, or flag a task. It never records a result.
CREATE FUNCTION guard_ai_task_update() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'osp_app' THEN
    IF NEW.state IS DISTINCT FROM OLD.state AND NOT (OLD.state = 'queued' AND NEW.state = 'cancelled') THEN
      RAISE EXCEPTION 'the API cannot set this task state' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (OLD.cancel_requested AND NOT NEW.cancel_requested) OR (OLD.content_deleted AND NOT NEW.content_deleted) THEN
      RAISE EXCEPTION 'a task request cannot be withdrawn' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION drop_ai_history() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.no_history AND NEW.state IN ('succeeded','failed','cancelled') THEN
    DELETE FROM ai_task_payloads WHERE task_id = NEW.id AND kind = 'input';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION ai_record_usage(p_workspace uuid, p_kind text, p_model text, p_label text, p_input integer, p_output integer, p_duration integer)
RETURNS void LANGUAGE sql SET search_path = pg_catalog, public, pg_temp AS $$
  INSERT INTO ai_usage_daily AS u (workspace_id, day, provider_kind, model, tasks, input_tokens, output_tokens, estimated_tokens, duration_ms)
  VALUES (p_workspace, (clock_timestamp() AT TIME ZONE 'UTC')::date, p_kind, p_model, 1, coalesce(p_input, 0), coalesce(p_output, 0),
    CASE WHEN p_label = 'estimated' THEN coalesce(p_input, 0) + coalesce(p_output, 0) ELSE 0 END, coalesce(p_duration, 0))
  ON CONFLICT (workspace_id, day, provider_kind, model) DO UPDATE SET
    tasks = u.tasks + 1, input_tokens = u.input_tokens + excluded.input_tokens, output_tokens = u.output_tokens + excluded.output_tokens,
    estimated_tokens = u.estimated_tokens + excluded.estimated_tokens, duration_ms = u.duration_ms + excluded.duration_ms
$$;

-- The worker's only way to a task, its input and its key (R-19, H2). The workspace lock is the one
-- every role, provider and key change takes, and each later statement reads what was committed before it.
CREATE FUNCTION ai_claim_task(p_task uuid, p_workspace uuid, p_lease_ms integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t ai_tasks%ROWTYPE;
  p ai_providers%ROWTYPE;
  c ai_credentials%ROWTYPE;
  s ai_settings%ROWTYPE;
  v_input jsonb;
  v_failure text;
  v_token uuid := gen_random_uuid();
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'a claim needs read committed' USING ERRCODE = 'active_sql_transaction';
  END IF;
  PERFORM 1 FROM workspaces WHERE id = p_workspace FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO t FROM ai_tasks WHERE id = p_task AND workspace_id = p_workspace FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF t.state <> 'queued' THEN
    DELETE FROM ai_task_outbox WHERE task_id = t.id;
    RETURN NULL;
  END IF;
  SELECT * INTO s FROM ai_settings WHERE workspace_id = p_workspace;
  SELECT * INTO p FROM ai_providers WHERE workspace_id = p_workspace AND id = t.provider_id;
  SELECT * INTO c FROM ai_credentials WHERE workspace_id = p_workspace AND provider_id = t.provider_id;
  SELECT content INTO v_input FROM ai_task_payloads WHERE task_id = t.id AND kind = 'input';

  IF NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = p_workspace AND user_id = t.created_by_id AND role IN ('owner','admin')) THEN
    v_failure := 'not_authorized';
  ELSIF v_input IS NULL OR t.created_at + make_interval(days => coalesce(s.input_retention_days, 7)) <= clock_timestamp() THEN
    v_failure := 'content_unavailable';
  ELSIF p.id IS NULL OR p.kind <> t.provider_kind THEN
    v_failure := 'provider_unavailable';
  ELSIF p.credential_version > 0 AND (c.id IS NULL OR c.version <> p.credential_version) THEN
    v_failure := 'credential_revoked';
  ELSIF NOT p.enabled THEN
    v_failure := 'provider_unavailable';
  ELSIF (SELECT coalesce(sum(input_tokens + output_tokens), 0) FROM ai_usage_daily
         WHERE workspace_id = p_workspace AND day = (clock_timestamp() AT TIME ZONE 'UTC')::date) >= coalesce(s.daily_tokens, 1000000) THEN
    v_failure := 'limit_reached';
  END IF;

  IF v_failure IS NOT NULL THEN
    UPDATE ai_tasks SET state = 'failed', error_code = v_failure, completed_at = clock_timestamp() WHERE id = t.id;
    DELETE FROM ai_task_outbox WHERE task_id = t.id;
    IF v_failure = 'content_unavailable' THEN
      DELETE FROM ai_task_payloads WHERE task_id = t.id;
    END IF;
    RETURN NULL;
  END IF;

  IF (SELECT count(*) FROM ai_tasks WHERE workspace_id = p_workspace AND state = 'running' AND lease_until > clock_timestamp())
     >= coalesce(s.concurrency, 2) THEN
    UPDATE ai_task_outbox SET next_at = clock_timestamp() + interval '1 second' WHERE task_id = t.id;
    RETURN NULL;
  END IF;

  UPDATE ai_tasks SET state = 'running', started_at = clock_timestamp(), lease_token = v_token,
    lease_until = clock_timestamp() + make_interval(secs => p_lease_ms / 1000.0) WHERE id = t.id;
  DELETE FROM ai_task_outbox WHERE task_id = t.id;
  RETURN jsonb_build_object(
    'leaseToken', v_token, 'task', t.task, 'kind', p.kind, 'endpointName', p.endpoint_name, 'model', t.model,
    'localOnly', coalesce(s.local_only, true), 'input', v_input,
    'credential', CASE WHEN c.id IS NULL OR p.credential_version = 0 THEN NULL ELSE jsonb_build_object(
      'providerId', p.id, 'credentialId', c.id, 'version', c.version, 'keyId', c.key_id, 'algorithm', c.algorithm,
      'ciphertext', encode(c.ciphertext, 'base64'), 'wrappedKey', encode(c.wrapped_key, 'base64')) END);
END $$;

CREATE FUNCTION ai_heartbeat(p_task uuid, p_lease uuid, p_lease_ms integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE ai_tasks SET lease_until = clock_timestamp() + make_interval(secs => p_lease_ms / 1000.0)
  WHERE id = p_task AND lease_token = p_lease AND state = 'running' AND lease_until > clock_timestamp() AND NOT cancel_requested;
  RETURN FOUND;
END $$;

CREATE FUNCTION ai_finish_task(p_task uuid, p_lease uuid, p_error text, p_output jsonb, p_request_id text,
  p_label text, p_input integer, p_output_tokens integer, p_duration integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t ai_tasks%ROWTYPE;
  v_workspace uuid;
  v_state text;
BEGIN
  SELECT workspace_id INTO v_workspace FROM ai_tasks WHERE id = p_task AND lease_token = p_lease;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM workspaces WHERE id = v_workspace FOR UPDATE;
  SELECT * INTO t FROM ai_tasks WHERE id = p_task AND lease_token = p_lease AND state = 'running' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  v_state := CASE WHEN t.cancel_requested OR t.content_deleted THEN 'cancelled'
                  WHEN p_error IS NULL AND p_output IS NOT NULL THEN 'succeeded' ELSE 'failed' END;
  IF v_state = 'succeeded' THEN
    INSERT INTO ai_task_payloads (task_id, workspace_id, kind, content) VALUES (t.id, t.workspace_id, 'output', p_output);
  END IF;
  UPDATE ai_tasks SET state = v_state, error_code = CASE v_state WHEN 'failed' THEN coalesce(p_error, 'internal') END,
    completed_at = clock_timestamp(), lease_token = NULL, lease_until = NULL, request_id = p_request_id,
    usage_label = p_label, input_tokens = p_input, output_tokens = p_output_tokens, duration_ms = p_duration
  WHERE id = t.id;
  PERFORM ai_record_usage(t.workspace_id, t.provider_kind, t.model, p_label, p_input, p_output_tokens, p_duration);
  RETURN true;
END $$;

-- Expiry only: it takes no row selection from its caller, and applies each workspace's current periods.
CREATE FUNCTION ai_purge_expired(p_batch integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_batch integer := greatest(1, least(coalesce(p_batch, 100), 1000));
  t ai_tasks%ROWTYPE;
  v_total integer := 0;
  v_count integer;
  v_estimate integer;
BEGIN
  FOR t IN SELECT * FROM ai_tasks WHERE state = 'running' AND lease_until <= clock_timestamp() LIMIT v_batch LOOP
    PERFORM 1 FROM workspaces WHERE id = t.workspace_id FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    PERFORM 1 FROM ai_tasks WHERE id = t.id AND state = 'running' AND lease_until <= clock_timestamp() FOR UPDATE;
    CONTINUE WHEN NOT FOUND;
    SELECT octet_length(content::text) INTO v_estimate FROM ai_task_payloads WHERE task_id = t.id AND kind = 'input';
    UPDATE ai_tasks SET state = 'failed', error_code = 'lease_expired', completed_at = clock_timestamp(), lease_token = NULL,
      lease_until = NULL, usage_label = 'estimated', input_tokens = coalesce(v_estimate, 0), output_tokens = 0 WHERE id = t.id;
    PERFORM ai_record_usage(t.workspace_id, t.provider_kind, t.model, 'estimated', coalesce(v_estimate, 0), 0, 0);
    v_total := v_total + 1;
  END LOOP;

  -- A task that waited past the input period never runs, and its input goes now.
  FOR t IN
    SELECT q.* FROM ai_tasks q LEFT JOIN ai_settings s ON s.workspace_id = q.workspace_id
    WHERE q.state = 'queued' AND q.created_at + make_interval(days => coalesce(s.input_retention_days, 7)) <= clock_timestamp()
    LIMIT v_batch FOR UPDATE OF q SKIP LOCKED
  LOOP
    UPDATE ai_tasks SET state = 'failed', error_code = 'content_unavailable', completed_at = clock_timestamp() WHERE id = t.id;
    DELETE FROM ai_task_payloads WHERE task_id = t.id;
    v_total := v_total + 1;
  END LOOP;
  DELETE FROM ai_task_outbox WHERE task_id IN (
    SELECT o.task_id FROM ai_task_outbox o JOIN ai_tasks q ON q.id = o.task_id WHERE q.state <> 'queued' LIMIT v_batch);

  DELETE FROM ai_task_payloads WHERE (task_id, kind) IN (
    SELECT y.task_id, y.kind FROM ai_task_payloads y
    JOIN ai_tasks q ON q.id = y.task_id LEFT JOIN ai_settings s ON s.workspace_id = q.workspace_id
    WHERE q.state IN ('succeeded','failed','cancelled') AND q.completed_at + make_interval(days =>
      CASE y.kind WHEN 'input' THEN coalesce(s.input_retention_days, 7) ELSE coalesce(s.output_retention_days, 7) END) <= clock_timestamp()
    LIMIT v_batch);
  GET DIAGNOSTICS v_count = ROW_COUNT; v_total := v_total + v_count;

  DELETE FROM ai_tasks WHERE id IN (
    SELECT q.id FROM ai_tasks q LEFT JOIN ai_settings s ON s.workspace_id = q.workspace_id
    WHERE q.state IN ('succeeded','failed','cancelled')
      AND q.completed_at + make_interval(days => coalesce(s.metadata_retention_days, 30)) <= clock_timestamp()
    LIMIT v_batch);
  GET DIAGNOSTICS v_count = ROW_COUNT; v_total := v_total + v_count;

  DELETE FROM ai_usage_daily WHERE (workspace_id, day, provider_kind, model) IN (
    SELECT u.workspace_id, u.day, u.provider_kind, u.model FROM ai_usage_daily u
    LEFT JOIN ai_settings s ON s.workspace_id = u.workspace_id
    WHERE u.day < (clock_timestamp() AT TIME ZONE 'UTC')::date - coalesce(s.usage_retention_days, 90)
    LIMIT v_batch);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_total + v_count;
END $$;

REVOKE ALL ON FUNCTION guard_ai_task_update(), drop_ai_history(), ai_record_usage(uuid, text, text, text, integer, integer, integer),
  ai_claim_task(uuid, uuid, integer), ai_heartbeat(uuid, uuid, integer),
  ai_finish_task(uuid, uuid, text, jsonb, text, text, integer, integer, integer), ai_purge_expired(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai_claim_task(uuid, uuid, integer), ai_heartbeat(uuid, uuid, integer),
  ai_finish_task(uuid, uuid, text, jsonb, text, text, integer, integer, integer), ai_purge_expired(integer) TO osp_worker;

CREATE TRIGGER ai_tasks_authorize BEFORE INSERT OR UPDATE OR DELETE ON ai_tasks FOR EACH ROW EXECUTE FUNCTION guard_ai_write();
CREATE TRIGGER ai_task_payloads_authorize BEFORE INSERT OR UPDATE OR DELETE ON ai_task_payloads FOR EACH ROW EXECUTE FUNCTION guard_ai_write();
CREATE TRIGGER ai_tasks_state BEFORE UPDATE ON ai_tasks FOR EACH ROW EXECUTE FUNCTION guard_ai_task_update();
CREATE TRIGGER ai_tasks_history AFTER UPDATE OF state ON ai_tasks FOR EACH ROW EXECUTE FUNCTION drop_ai_history();

GRANT UPDATE (no_history) ON ai_settings TO osp_app;
GRANT SELECT ON ai_tasks, ai_task_payloads TO osp_app;
GRANT INSERT (id, workspace_id, task, idempotency_key, request_hash, provider_id, provider_kind, model, no_history, created_by_id) ON ai_tasks TO osp_app;
GRANT UPDATE (state, cancel_requested, content_deleted, completed_at) ON ai_tasks TO osp_app;
GRANT INSERT, DELETE ON ai_task_payloads TO osp_app;
GRANT INSERT (task_id, workspace_id) ON ai_task_outbox TO osp_app;
GRANT SELECT ON ai_task_outbox TO osp_worker;

ALTER TABLE ai_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_task_payloads ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_task_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_usage_daily ENABLE ROW LEVEL SECURITY;

CREATE POLICY app_select ON ai_tasks FOR SELECT TO osp_app USING (workspace_id = app_workspace_id() AND app_ai_manager());
CREATE POLICY app_insert ON ai_tasks FOR INSERT TO osp_app
  WITH CHECK (workspace_id = app_workspace_id() AND app_ai_manager() AND created_by_id = app_user_id());
CREATE POLICY app_update ON ai_tasks FOR UPDATE TO osp_app
  USING (workspace_id = app_workspace_id() AND app_ai_manager()) WITH CHECK (workspace_id = app_workspace_id() AND app_ai_manager());
CREATE POLICY app_select ON ai_task_payloads FOR SELECT TO osp_app USING (workspace_id = app_workspace_id() AND app_ai_manager());
CREATE POLICY app_insert ON ai_task_payloads FOR INSERT TO osp_app
  WITH CHECK (workspace_id = app_workspace_id() AND app_ai_manager() AND kind = 'input');
CREATE POLICY app_delete ON ai_task_payloads FOR DELETE TO osp_app USING (workspace_id = app_workspace_id() AND app_ai_manager());
CREATE POLICY app_insert ON ai_task_outbox FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id() AND app_ai_manager());
-- Identifiers only, as for job_outbox: the worker learns which tasks wait, nothing else.
CREATE POLICY worker_select ON ai_task_outbox FOR SELECT TO osp_worker USING (true);
