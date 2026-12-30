ALTER TABLE "ai_providers" ADD COLUMN "retired_at" TIMESTAMPTZ(3);
ALTER TABLE "ai_providers" ADD COLUMN "destination_acknowledged" TEXT;
ALTER TABLE "ai_providers" ADD COLUMN "connection_changed_at" TIMESTAMPTZ(3);
ALTER TABLE "ai_providers" ADD CONSTRAINT "ai_providers_retired_disabled" CHECK (NOT ("enabled" AND "retired_at" IS NOT NULL));

-- SF-09: the API may now enable a provider. It still cannot mark one validated, or bring back a retired one.
CREATE OR REPLACE FUNCTION guard_ai_provider_state() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'osp_app' THEN
    IF OLD.retired_at IS NOT NULL AND NEW.retired_at IS DISTINCT FROM OLD.retired_at THEN
      RAISE EXCEPTION 'a retired provider stays retired' USING ERRCODE = 'insufficient_privilege';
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

-- A new key or endpoint makes earlier test results say nothing about the provider.
CREATE FUNCTION mark_ai_connection_change() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.credential_version <> OLD.credential_version OR NEW.endpoint_name IS DISTINCT FROM OLD.endpoint_name THEN
    NEW.connection_changed_at := clock_timestamp();
    NEW.validated_live_at := NULL;
  END IF;
  RETURN NEW;
END $$;

-- Runs inside ai_finish_task: a synthetic test that succeeded on the current connection validates it.
CREATE FUNCTION mark_ai_provider_validated() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.state = 'running' AND NEW.state = 'succeeded' AND NEW.task = 'syntheticTest' THEN
    UPDATE ai_providers SET validated_live_at = clock_timestamp()
    WHERE workspace_id = NEW.workspace_id AND id = NEW.provider_id AND enabled
      AND (connection_changed_at IS NULL OR connection_changed_at < NEW.started_at);
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION mark_ai_connection_change(), mark_ai_provider_validated() FROM PUBLIC;
CREATE TRIGGER ai_providers_connection BEFORE UPDATE ON ai_providers FOR EACH ROW EXECUTE FUNCTION mark_ai_connection_change();
CREATE TRIGGER ai_tasks_validation AFTER UPDATE OF state ON ai_tasks FOR EACH ROW EXECUTE FUNCTION mark_ai_provider_validated();

GRANT UPDATE (endpoint_name, retired_at, destination_acknowledged) ON ai_providers TO osp_app;
GRANT SELECT ON ai_usage_daily TO osp_app;
CREATE POLICY app_select ON ai_usage_daily FOR SELECT TO osp_app USING (workspace_id = app_workspace_id() AND app_ai_manager());
