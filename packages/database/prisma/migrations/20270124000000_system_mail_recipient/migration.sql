-- G2, before system mail can leave the host: a compromised API must not choose who is written to or what the link
-- says. The queue names an account and a token; the worker builds the link and the database gives the address.
DELETE FROM system_mail;
ALTER TABLE system_mail
  DROP COLUMN recipient,
  DROP COLUMN link,
  ADD COLUMN user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ADD COLUMN token text NOT NULL CHECK (token ~ '^[A-Za-z0-9_-]{20,200}$');

DROP FUNCTION system_mail_take(integer);
CREATE FUNCTION system_mail_take(p_batch integer)
RETURNS TABLE(id uuid, recipient text, kind text, token text) LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  DELETE FROM system_mail m WHERE m.expires_at <= clock_timestamp();
  RETURN QUERY WITH taken AS (
    DELETE FROM system_mail m WHERE m.id IN (
      SELECT q.id FROM system_mail q ORDER BY q.created_at LIMIT greatest(1, least(coalesce(p_batch, 10), 100)) FOR UPDATE SKIP LOCKED)
    RETURNING m.id, m.user_id, m.kind, m.token)
  SELECT t.id, u.email, t.kind, t.token FROM taken t JOIN users u ON u.id = t.user_id;
END $$;
REVOKE ALL ON FUNCTION system_mail_take(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION system_mail_take(integer) TO osp_worker;
