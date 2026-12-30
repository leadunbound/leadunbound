-- ADR-033 rollback, only with owner approval and with api and worker stopped. The columns and table may stay.
-- The earlier version has no protection against a sign-in that overlaps a recovery.
DROP TRIGGER sessions_guard_epoch ON sessions;
DROP TRIGGER sessions_order_revocation ON sessions;
