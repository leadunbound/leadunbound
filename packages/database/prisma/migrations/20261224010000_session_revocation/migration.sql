ALTER TABLE "users" ADD COLUMN "sessions_epoch" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "sessions" ADD COLUMN "auth_epoch" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "security_state" (
    "id" INTEGER NOT NULL,
    "epoch" INTEGER NOT NULL,

    CONSTRAINT "security_state_pkey" PRIMARY KEY ("id")
);

GRANT SELECT ON security_state TO osp_app;

CREATE FUNCTION guard_session_epoch() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  required integer;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(NEW.user_id, 1));
  SELECT sessions_epoch INTO required FROM public.users WHERE id = NEW.user_id FOR SHARE;
  IF NEW.auth_epoch < required THEN
    RAISE EXCEPTION 'authentication started before the account was recovered' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION guard_session_epoch() FROM PUBLIC;

CREATE TRIGGER sessions_guard_epoch BEFORE INSERT OR UPDATE OF user_id, auth_epoch ON sessions
  FOR EACH ROW EXECUTE FUNCTION guard_session_epoch();

CREATE FUNCTION order_session_revocation() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(OLD.user_id, 1));
  RETURN OLD;
END $$;

REVOKE ALL ON FUNCTION order_session_revocation() FROM PUBLIC;

CREATE TRIGGER sessions_order_revocation BEFORE DELETE ON sessions
  FOR EACH ROW EXECUTE FUNCTION order_session_revocation();

ALTER FUNCTION guard_owner_membership() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION guard_shared_workspace_delete() SET search_path = pg_catalog, public, pg_temp;
