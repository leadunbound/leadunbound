-- P04, ADR-030 and ADR-036: the local CLI runner's protocol. The API role manages runners under row-level security and
-- reaches tasks for a runner only through these functions. No column holds a CLI credential.
ALTER TABLE ai_providers DROP CONSTRAINT ai_providers_kind;
ALTER TABLE ai_providers ADD CONSTRAINT ai_providers_kind CHECK (kind IN ('openai','anthropic','openrouter','xai','ollama','openai_compatible','runner'));

CREATE TABLE runners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  protocol_version integer NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  previous_hash text UNIQUE,
  token_issued_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  rotated_at timestamptz(3),
  new_token_used boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz(3),
  revoked_at timestamptz(3),
  revoke_reason text CHECK (revoke_reason IN ('revoked_by_member', 'replaced_token_reused')),
  created_by_id text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (id, workspace_id)
);

CREATE TABLE runner_pairing_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  code_hash text NOT NULL UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz(3) NOT NULL,
  used_at timestamptz(3),
  created_by_id text NOT NULL
);

CREATE TABLE runner_adapters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  runner_id uuid NOT NULL,
  adapter_id text NOT NULL CHECK (adapter_id IN ('claude_code', 'codex', 'grok', 'custom')),
  capabilities jsonb NOT NULL CHECK (octet_length(capabilities::text) <= 2048),
  cli_version text NOT NULL CHECK (char_length(cli_version) BETWEEN 1 AND 100),
  image_digest text NOT NULL CHECK (image_digest ~ '^sha256:[0-9a-f]{64}$'),
  gate_evidence text CHECK (char_length(gate_evidence) <= 1000),
  enabled boolean NOT NULL DEFAULT false,
  provider_id uuid,
  UNIQUE (runner_id, adapter_id),
  FOREIGN KEY (runner_id, workspace_id) REFERENCES runners (id, workspace_id) ON DELETE CASCADE,
  -- No vendor adapter has met its gates (AI_PROVIDERS.md), so none can be enabled.
  CONSTRAINT runner_adapters_gates CHECK (NOT enabled OR (adapter_id = 'custom' AND gate_evidence IS NOT NULL))
);

ALTER TABLE ai_tasks ADD COLUMN runner_id uuid, ADD COLUMN runner_lease_id uuid, ADD COLUMN runner_heartbeat_at timestamptz(3),
  ADD COLUMN runner_deadline timestamptz(3), ADD COLUMN runner_result_hash text;

-- A task routed to a runner is never claimed by the worker.
CREATE FUNCTION guard_runner_task() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.provider_kind = 'runner' AND NEW.state = 'running' AND OLD.state = 'queued' AND NEW.runner_id IS NULL THEN
    RAISE EXCEPTION 'only a runner takes this task' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_tasks_runner BEFORE UPDATE OF state ON ai_tasks FOR EACH ROW EXECUTE FUNCTION guard_runner_task();

-- Revocation, by a member or by reuse of a replaced token, ends its leases and its providers at once.
CREATE FUNCTION end_runner() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM workspaces WHERE id = NEW.workspace_id FOR UPDATE;
  UPDATE ai_tasks SET state = 'failed', error_code = 'runner_revoked', completed_at = clock_timestamp(), lease_token = NULL, lease_until = NULL
  WHERE workspace_id = NEW.workspace_id AND state IN ('queued', 'running') AND (runner_id = NEW.id OR
    provider_id IN (SELECT provider_id FROM runner_adapters WHERE runner_id = NEW.id AND provider_id IS NOT NULL));
  UPDATE ai_providers SET enabled = false
  WHERE workspace_id = NEW.workspace_id AND id IN (SELECT provider_id FROM runner_adapters WHERE runner_id = NEW.id);
  UPDATE runner_adapters SET enabled = false WHERE runner_id = NEW.id;
  RETURN NEW;
END $$;
CREATE TRIGGER runners_end AFTER UPDATE OF revoked_at ON runners FOR EACH ROW
  WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL) EXECUTE FUNCTION end_runner();

CREATE FUNCTION runner_pair(p_code_hash text, p_name text, p_protocol integer, p_token_hash text, p_adapters jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  c runner_pairing_codes%ROWTYPE;
  v_runner uuid := gen_random_uuid();
BEGIN
  SELECT * INTO c FROM runner_pairing_codes WHERE code_hash = p_code_hash FOR UPDATE;
  IF NOT FOUND OR c.used_at IS NOT NULL OR c.expires_at <= clock_timestamp() THEN RETURN NULL; END IF;
  -- A code is only as good as the role of who made it.
  IF NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = c.workspace_id AND user_id = c.created_by_id AND role IN ('owner','admin')) THEN
    RETURN NULL;
  END IF;
  UPDATE runner_pairing_codes SET used_at = clock_timestamp() WHERE id = c.id;
  INSERT INTO runners (id, workspace_id, name, protocol_version, token_hash, created_by_id)
  VALUES (v_runner, c.workspace_id, p_name, p_protocol, p_token_hash, c.created_by_id);
  INSERT INTO runner_adapters (workspace_id, runner_id, adapter_id, capabilities, cli_version, image_digest)
  SELECT c.workspace_id, v_runner, a->>'adapterId', a->'capabilities', a->>'cliVersion', a->>'imageDigest' FROM jsonb_array_elements(p_adapters) a;
  INSERT INTO audit_logs (id, workspace_id, actor_user_id, action, target_type, target_id)
  VALUES (gen_random_uuid(), c.workspace_id, c.created_by_id, 'runner.paired', 'runner', v_runner::text);
  RETURN jsonb_build_object('runnerId', v_runner, 'workspaceId', c.workspace_id);
END $$;

-- Returns nothing for an unknown, expired or revoked token. A replaced token used too late revokes the runner.
CREATE FUNCTION runner_authenticate(p_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r runners%ROWTYPE;
BEGIN
  SELECT * INTO r FROM runners WHERE token_hash = p_hash AND revoked_at IS NULL;
  IF FOUND THEN
    IF r.token_issued_at <= clock_timestamp() - interval '7 days' THEN RETURN NULL; END IF;
    IF r.previous_hash IS NOT NULL AND NOT r.new_token_used THEN
      UPDATE runners SET new_token_used = true WHERE id = r.id;
    END IF;
    RETURN r.id;
  END IF;
  SELECT * INTO r FROM runners WHERE previous_hash = p_hash AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT r.new_token_used AND r.rotated_at > clock_timestamp() - interval '10 minutes' THEN RETURN r.id; END IF;
  UPDATE runners SET revoked_at = clock_timestamp(), revoke_reason = 'replaced_token_reused' WHERE id = r.id;
  INSERT INTO audit_logs (id, workspace_id, action, target_type, target_id)
  VALUES (gen_random_uuid(), r.workspace_id, 'runner.revoked_token_reuse', 'runner', r.id::text);
  RETURN NULL;
END $$;

CREATE FUNCTION runner_rotate(p_runner uuid, p_presented text, p_new text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r runners%ROWTYPE;
BEGIN
  SELECT * INTO r FROM runners WHERE id = p_runner AND revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF r.token_hash = p_presented THEN
    IF r.token_issued_at > clock_timestamp() - interval '24 hours' THEN RETURN false; END IF;
    UPDATE runners SET previous_hash = r.token_hash, token_hash = p_new, token_issued_at = clock_timestamp(),
      rotated_at = clock_timestamp(), new_token_used = false WHERE id = r.id;
  ELSIF r.previous_hash = p_presented AND NOT r.new_token_used THEN
    -- The answer to the last rotation was lost: issue another within the same window.
    UPDATE runners SET token_hash = p_new, token_issued_at = clock_timestamp() WHERE id = r.id;
  ELSE
    RETURN false;
  END IF;
  INSERT INTO audit_logs (id, workspace_id, action, target_type, target_id)
  VALUES (gen_random_uuid(), r.workspace_id, 'runner.token_rotated', 'runner', r.id::text);
  RETURN true;
END $$;

-- Lapsed leases and tasks no runner took. Before the first heartbeat a job goes back to the queue; after it, the CLI may
-- have used the operator's quota, so nothing is repeated without a person asking.
CREATE FUNCTION runner_sweep(p_batch integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t ai_tasks%ROWTYPE;
  v_estimate integer;
  v_total integer := 0;
BEGIN
  FOR t IN SELECT * FROM ai_tasks WHERE provider_kind = 'runner' AND state = 'running' AND lease_until <= clock_timestamp()
    LIMIT greatest(1, least(p_batch, 1000)) LOOP
    PERFORM 1 FROM workspaces WHERE id = t.workspace_id FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    SELECT * INTO t FROM ai_tasks WHERE id = t.id AND state = 'running' AND lease_until <= clock_timestamp() FOR UPDATE;
    CONTINUE WHEN NOT FOUND;
    IF t.runner_heartbeat_at IS NULL AND NOT t.cancel_requested THEN
      UPDATE ai_tasks SET state = 'queued', started_at = NULL, lease_token = NULL, lease_until = NULL, runner_id = NULL,
        runner_lease_id = NULL, runner_deadline = NULL WHERE id = t.id;
    ELSE
      SELECT octet_length(content::text) INTO v_estimate FROM ai_task_payloads WHERE task_id = t.id AND kind = 'input';
      UPDATE ai_tasks SET state = 'failed', error_code = 'runner_lost', completed_at = clock_timestamp(), lease_token = NULL,
        lease_until = NULL, usage_label = 'estimated', input_tokens = coalesce(v_estimate, 0), output_tokens = 0 WHERE id = t.id;
      PERFORM ai_record_usage(t.workspace_id, t.provider_kind, t.model, 'estimated', coalesce(v_estimate, 0), 0, 0);
    END IF;
    v_total := v_total + 1;
  END LOOP;
  FOR t IN SELECT * FROM ai_tasks WHERE provider_kind = 'runner' AND state = 'queued' AND created_at <= clock_timestamp() - interval '24 hours'
    LIMIT greatest(1, least(p_batch, 1000)) FOR UPDATE SKIP LOCKED LOOP
    UPDATE ai_tasks SET state = 'failed', error_code = 'runner_unavailable', completed_at = clock_timestamp() WHERE id = t.id;
    v_total := v_total + 1;
  END LOOP;
  RETURN v_total;
END $$;

-- One job at a time, through the same claim as the worker: the same role, input, provider and limit checks.
CREATE FUNCTION runner_lease(p_runner uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r runners%ROWTYPE;
  t ai_tasks%ROWTYPE;
  v_claim jsonb;
  v_lease uuid;
  v_local boolean;
BEGIN
  SELECT * INTO r FROM runners WHERE id = p_runner AND revoked_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM workspaces WHERE id = r.workspace_id FOR UPDATE;
  UPDATE runners SET last_seen_at = clock_timestamp() WHERE id = r.id;
  PERFORM runner_sweep(100);
  IF EXISTS (SELECT 1 FROM ai_tasks WHERE runner_id = r.id AND state = 'running') THEN RETURN NULL; END IF;
  SELECT coalesce((SELECT local_only FROM ai_settings WHERE workspace_id = r.workspace_id), true) INTO v_local;
  FOR t IN SELECT q.* FROM ai_tasks q WHERE q.workspace_id = r.workspace_id AND q.state = 'queued' AND q.provider_id IN
    (SELECT provider_id FROM runner_adapters WHERE runner_id = r.id AND enabled) ORDER BY q.created_at, q.id LIMIT 10 FOR UPDATE LOOP
    -- A runner's CLI sends the prompt to its vendor, so it is never used where local only is required.
    IF v_local THEN
      UPDATE ai_tasks SET state = 'failed', error_code = 'blocked_destination', completed_at = clock_timestamp() WHERE id = t.id;
      CONTINUE;
    END IF;
    UPDATE ai_tasks SET runner_id = r.id WHERE id = t.id;
    v_claim := ai_claim_task(t.id, r.workspace_id, 60000);
    IF v_claim IS NULL THEN
      UPDATE ai_tasks SET runner_id = NULL WHERE id = t.id AND state = 'queued';
      CONTINUE;
    END IF;
    v_lease := (v_claim->>'leaseToken')::uuid;
    UPDATE ai_tasks SET runner_lease_id = v_lease, runner_heartbeat_at = NULL,
      runner_deadline = clock_timestamp() + interval '10 minutes' WHERE id = t.id;
    RETURN jsonb_build_object('jobId', t.id, 'leaseId', v_lease, 'task', v_claim->>'task', 'model', v_claim->>'model',
      'input', v_claim->'input', 'adapterId', (SELECT adapter_id FROM runner_adapters WHERE runner_id = r.id AND provider_id = t.provider_id));
  END LOOP;
  RETURN NULL;
END $$;

-- The job this runner holds now, or nothing.
CREATE FUNCTION runner_job(p_runner uuid, p_task uuid, p_lease uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object('task', t.task, 'input', p.content) FROM ai_tasks t
  JOIN ai_task_payloads p ON p.task_id = t.id AND p.kind = 'input'
  JOIN runners r ON r.id = t.runner_id AND r.revoked_at IS NULL
  WHERE t.id = p_task AND t.runner_id = p_runner AND t.runner_lease_id = p_lease AND t.lease_token = p_lease
    AND t.state = 'running' AND t.lease_until > clock_timestamp()
$$;

CREATE FUNCTION runner_heartbeat(p_runner uuid, p_task uuid, p_lease uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t ai_tasks%ROWTYPE;
BEGIN
  PERFORM 1 FROM workspaces w JOIN runners r ON r.workspace_id = w.id WHERE r.id = p_runner AND r.revoked_at IS NULL FOR UPDATE OF w;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE ai_tasks SET runner_heartbeat_at = clock_timestamp(),
    lease_until = least(clock_timestamp() + interval '60 seconds', runner_deadline)
  WHERE id = p_task AND runner_id = p_runner AND runner_lease_id = p_lease AND lease_token = p_lease AND state = 'running'
    AND lease_until > clock_timestamp()
  RETURNING * INTO t;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE runners SET last_seen_at = clock_timestamp() WHERE id = p_runner;
  IF t.cancel_requested OR t.content_deleted
    OR NOT EXISTS (SELECT 1 FROM runner_adapters a WHERE a.runner_id = p_runner AND a.provider_id = t.provider_id AND a.enabled)
    OR NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = t.workspace_id AND user_id = t.created_by_id AND role IN ('owner','admin'))
  THEN RETURN 'cancel'; END IF;
  RETURN 'ok';
END $$;

-- The first accepted result wins. 'same' repeats it, 'conflict' differs from it, nothing means no such lease.
CREATE FUNCTION runner_finish(p_runner uuid, p_task uuid, p_lease uuid, p_hash text, p_error text, p_output jsonb,
  p_label text, p_input integer, p_output_tokens integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t ai_tasks%ROWTYPE;
BEGIN
  PERFORM 1 FROM workspaces w JOIN runners r ON r.workspace_id = w.id WHERE r.id = p_runner AND r.revoked_at IS NULL FOR UPDATE OF w;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO t FROM ai_tasks WHERE id = p_task AND runner_id = p_runner AND runner_lease_id = p_lease FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF t.runner_result_hash IS NOT NULL THEN
    RETURN CASE WHEN t.runner_result_hash = p_hash THEN 'same' ELSE 'conflict' END;
  END IF;
  IF t.state <> 'running' OR t.lease_token IS DISTINCT FROM p_lease OR t.lease_until <= clock_timestamp() THEN RETURN NULL; END IF;
  -- Who queued it must still be allowed to, and the adapter must still be on.
  IF NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = t.workspace_id AND user_id = t.created_by_id AND role IN ('owner','admin')) THEN
    p_error := 'not_authorized'; p_output := NULL;
  ELSIF NOT EXISTS (SELECT 1 FROM runner_adapters a WHERE a.runner_id = p_runner AND a.provider_id = t.provider_id AND a.enabled) THEN
    p_error := 'provider_unavailable'; p_output := NULL;
  END IF;
  UPDATE ai_tasks SET runner_result_hash = p_hash WHERE id = t.id;
  PERFORM ai_finish_task(t.id, p_lease, p_error, p_output, NULL, p_label, p_input, p_output_tokens,
    (extract(epoch FROM clock_timestamp() - t.started_at) * 1000)::integer);
  RETURN 'stored';
END $$;

-- As before, except that runner_sweep judges a runner's lapsed lease.
CREATE OR REPLACE FUNCTION ai_purge_expired(p_batch integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_batch integer := greatest(1, least(coalesce(p_batch, 100), 1000));
  t ai_tasks%ROWTYPE;
  v_total integer := 0;
  v_count integer;
  v_estimate integer;
BEGIN
  FOR t IN SELECT * FROM ai_tasks WHERE state = 'running' AND provider_kind <> 'runner' AND lease_until <= clock_timestamp() LIMIT v_batch LOOP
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

REVOKE ALL ON FUNCTION guard_runner_task(), end_runner(), runner_pair(text, text, integer, text, jsonb), runner_authenticate(text),
  runner_rotate(uuid, text, text), runner_sweep(integer), runner_lease(uuid), runner_job(uuid, uuid, uuid),
  runner_heartbeat(uuid, uuid, uuid), runner_finish(uuid, uuid, uuid, text, text, jsonb, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION runner_pair(text, text, integer, text, jsonb), runner_authenticate(text), runner_rotate(uuid, text, text),
  runner_lease(uuid), runner_job(uuid, uuid, uuid), runner_heartbeat(uuid, uuid, uuid),
  runner_finish(uuid, uuid, uuid, text, text, jsonb, text, integer, integer) TO osp_app;
GRANT EXECUTE ON FUNCTION runner_sweep(integer) TO osp_worker;

GRANT SELECT ON runners, runner_adapters TO osp_app;
GRANT UPDATE (revoked_at, revoke_reason) ON runners TO osp_app;
GRANT UPDATE (enabled, gate_evidence, provider_id) ON runner_adapters TO osp_app;
GRANT INSERT (id, workspace_id, code_hash, expires_at, created_by_id) ON runner_pairing_codes TO osp_app;
ALTER TABLE runners ENABLE ROW LEVEL SECURITY;
ALTER TABLE runner_adapters ENABLE ROW LEVEL SECURITY;
ALTER TABLE runner_pairing_codes ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_all ON runners TO osp_app
  USING (workspace_id = app_workspace_id() AND app_ai_manager()) WITH CHECK (workspace_id = app_workspace_id() AND app_ai_manager());
CREATE POLICY app_all ON runner_adapters TO osp_app
  USING (workspace_id = app_workspace_id() AND app_ai_manager()) WITH CHECK (workspace_id = app_workspace_id() AND app_ai_manager());
CREATE POLICY app_insert ON runner_pairing_codes FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id() AND app_ai_manager());
