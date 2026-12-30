BEGIN;
-- Nothing enabled here may stay enabled once the API can no longer manage it.
UPDATE ai_providers SET enabled = false;
DROP TRIGGER ai_providers_connection ON ai_providers;
DROP TRIGGER ai_tasks_validation ON ai_tasks;
DROP FUNCTION mark_ai_connection_change();
DROP FUNCTION mark_ai_provider_validated();
DROP POLICY app_select ON ai_usage_daily;
REVOKE SELECT ON ai_usage_daily FROM osp_app;
REVOKE UPDATE (endpoint_name) ON ai_providers FROM osp_app;
-- Retired providers lose their marker and stay disabled, without key or route.
ALTER TABLE ai_providers DROP CONSTRAINT ai_providers_retired_disabled;
ALTER TABLE ai_providers DROP COLUMN retired_at;
ALTER TABLE ai_providers DROP COLUMN destination_acknowledged;
ALTER TABLE ai_providers DROP COLUMN connection_changed_at;
CREATE OR REPLACE FUNCTION guard_ai_provider_state() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'osp_app' THEN
    IF NEW.enabled AND NOT OLD.enabled THEN
      RAISE EXCEPTION 'a provider cannot be enabled here' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.validated_live_at IS NOT NULL AND NEW.validated_live_at IS DISTINCT FROM OLD.validated_live_at THEN
      RAISE EXCEPTION 'a provider cannot be marked validated here' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.credential_version NOT IN (OLD.credential_version, OLD.credential_version + 1) THEN
      RAISE EXCEPTION 'a credential version only advances by one' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DO $$
BEGIN
  IF to_regclass('_prisma_migrations') IS NOT NULL THEN
    DELETE FROM _prisma_migrations WHERE migration_name = '20261227000000_ai_provider_settings';
  END IF;
END $$;
COMMIT;
