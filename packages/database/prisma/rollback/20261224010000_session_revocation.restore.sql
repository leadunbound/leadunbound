-- Restoring after the rollback, with api and worker stopped. Every session ends: none made meanwhile is trusted.
BEGIN;
DELETE FROM sessions;
CREATE TRIGGER sessions_guard_epoch BEFORE INSERT OR UPDATE OF user_id, auth_epoch ON sessions
  FOR EACH ROW EXECUTE FUNCTION guard_session_epoch();
CREATE TRIGGER sessions_order_revocation BEFORE DELETE ON sessions
  FOR EACH ROW EXECUTE FUNCTION order_session_revocation();
COMMIT;
