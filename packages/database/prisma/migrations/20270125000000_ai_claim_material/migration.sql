-- R-19. A function's result can be read before its transaction commits, so a claim that returned the sealed key could
-- be read, rolled back and repeated, leaving no trace. The worker now gets the input and the key only for a claim that
-- an earlier transaction committed.
ALTER TABLE ai_tasks ADD COLUMN claim_xact xid8;

CREATE FUNCTION ai_worker_claim(p_task uuid, p_workspace uuid, p_lease_ms integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_claim jsonb;
BEGIN
  v_claim := ai_claim_task(p_task, p_workspace, p_lease_ms);
  IF v_claim IS NULL THEN RETURN NULL; END IF;
  UPDATE ai_tasks SET claim_xact = pg_current_xact_id() WHERE id = p_task;
  RETURN v_claim - 'input' - 'credential';
END $$;

-- Read under the workspace lock, with the authority checked again: it may have been withdrawn since the claim.
CREATE FUNCTION ai_task_material(p_task uuid, p_lease uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t ai_tasks%ROWTYPE;
  p ai_providers%ROWTYPE;
  c ai_credentials%ROWTYPE;
  v_workspace uuid;
  v_input jsonb;
BEGIN
  SELECT workspace_id INTO v_workspace FROM ai_tasks WHERE id = p_task AND lease_token = p_lease;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM workspaces WHERE id = v_workspace FOR UPDATE;
  SELECT * INTO t FROM ai_tasks WHERE id = p_task AND lease_token = p_lease AND state = 'running'
    AND lease_until > clock_timestamp() AND NOT cancel_requested AND claim_xact IS NOT NULL AND claim_xact <> pg_current_xact_id();
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = v_workspace AND user_id = t.created_by_id AND role IN ('owner','admin')) THEN RETURN NULL; END IF;
  SELECT * INTO p FROM ai_providers WHERE workspace_id = v_workspace AND id = t.provider_id;
  IF p.id IS NULL OR NOT p.enabled THEN RETURN NULL; END IF;
  SELECT * INTO c FROM ai_credentials WHERE workspace_id = v_workspace AND provider_id = t.provider_id;
  IF p.credential_version > 0 AND (c.id IS NULL OR c.version <> p.credential_version) THEN RETURN NULL; END IF;
  SELECT content INTO v_input FROM ai_task_payloads WHERE task_id = t.id AND kind = 'input';
  IF v_input IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('input', v_input,
    'credential', CASE WHEN c.id IS NULL OR p.credential_version = 0 THEN NULL ELSE jsonb_build_object(
      'providerId', p.id, 'credentialId', c.id, 'version', c.version, 'keyId', c.key_id, 'algorithm', c.algorithm,
      'ciphertext', encode(c.ciphertext, 'base64'), 'wrappedKey', encode(c.wrapped_key, 'base64')) END);
END $$;

REVOKE EXECUTE ON FUNCTION ai_claim_task(uuid, uuid, integer) FROM osp_worker;
REVOKE ALL ON FUNCTION ai_worker_claim(uuid, uuid, integer), ai_task_material(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai_worker_claim(uuid, uuid, integer), ai_task_material(uuid, uuid) TO osp_worker;
