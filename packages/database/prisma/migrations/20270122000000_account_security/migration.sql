-- G2. System mail waiting to be sent: the API can add to it and cannot read it back, the worker takes it once.
CREATE TABLE system_mail (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient text NOT NULL CHECK (char_length(recipient) <= 320),
  kind text NOT NULL CHECK (kind IN ('password_reset', 'email_verification')),
  -- Holds a one-time token until sent; the database keeps only its hash afterwards (verifications).
  link text NOT NULL CHECK (char_length(link) <= 2048),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
ALTER TABLE system_mail ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_insert ON system_mail FOR INSERT TO osp_app WITH CHECK (true);
GRANT INSERT ON system_mail TO osp_app;

-- Taken and removed in one step, so a message is never sent twice. One that fails is asked for again.
CREATE FUNCTION system_mail_take(p_batch integer)
RETURNS TABLE(id uuid, recipient text, kind text, link text) LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  DELETE FROM system_mail m WHERE m.expires_at <= clock_timestamp();
  RETURN QUERY DELETE FROM system_mail m WHERE m.id IN (
    SELECT q.id FROM system_mail q ORDER BY q.created_at LIMIT greatest(1, least(coalesce(p_batch, 10), 100)) FOR UPDATE SKIP LOCKED)
    RETURNING m.id, m.recipient, m.kind, m.link;
END $$;
REVOKE ALL ON FUNCTION system_mail_take(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION system_mail_take(integer) TO osp_worker;

-- ADR-033, as operator recovery does it: the account's sessions end, and an attempt that began before this creates
-- none. The API role cannot write the epoch itself.
CREATE FUNCTION end_account_sessions(p_user text, p_keep text, p_action text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_epoch integer;
BEGIN
  IF p_action NOT IN ('account.password_changed', 'account.password_reset') THEN
    RAISE EXCEPTION 'unknown account action';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user, 1));
  INSERT INTO security_state (id, epoch) VALUES (1, 1) ON CONFLICT (id) DO UPDATE SET epoch = security_state.epoch + 1 RETURNING epoch INTO v_epoch;
  UPDATE users SET sessions_epoch = v_epoch WHERE id = p_user;
  DELETE FROM sessions WHERE user_id = p_user AND id IS DISTINCT FROM p_keep;
  INSERT INTO audit_logs (id, workspace_id, actor_user_id, action, target_type, target_id)
    SELECT gen_random_uuid(), m.workspace_id, p_user, p_action, 'user', p_user FROM memberships m WHERE m.user_id = p_user;
END $$;
REVOKE ALL ON FUNCTION end_account_sessions(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION end_account_sessions(text, text, text) TO osp_app;
