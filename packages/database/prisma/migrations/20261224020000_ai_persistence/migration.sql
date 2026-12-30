CREATE TABLE "ai_providers" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "endpoint_name" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "validated_live_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ai_providers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_providers_kind" CHECK ("kind" IN ('openai','anthropic','openrouter','xai','ollama','openai_compatible')),
    CONSTRAINT "ai_providers_display_name" CHECK (char_length("display_name") BETWEEN 1 AND 100),
    CONSTRAINT "ai_providers_endpoint_name" CHECK ("endpoint_name" ~ '^[a-z0-9_-]{1,64}$')
);

CREATE TABLE "ai_credentials" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "ciphertext" BYTEA NOT NULL,
    "wrapped_key" BYTEA NOT NULL,
    "key_id" TEXT NOT NULL,
    "algorithm" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ai_credentials_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ai_credentials_synthetic_only" CHECK ("algorithm" = 'synthetic'),
    CONSTRAINT "ai_credentials_key_id" CHECK ("key_id" ~ '^[A-Za-z0-9_.-]{1,64}$'),
    CONSTRAINT "ai_credentials_size" CHECK (octet_length("ciphertext") BETWEEN 1 AND 8192 AND octet_length("wrapped_key") BETWEEN 1 AND 1024)
);

CREATE TABLE "ai_task_routes" (
    "workspace_id" UUID NOT NULL,
    "task" TEXT NOT NULL,
    "provider_id" UUID NOT NULL,
    "model" TEXT NOT NULL,
    CONSTRAINT "ai_task_routes_pkey" PRIMARY KEY ("workspace_id", "task"),
    CONSTRAINT "ai_task_routes_task" CHECK ("task" IN ('analyzeBusiness','suggestICP','classifySignal','qualifyLead','generateMessage','classifyReply','draftReply','syntheticTest')),
    CONSTRAINT "ai_task_routes_model" CHECK ("model" ~ '^[A-Za-z0-9_.:/@-]{1,200}$')
);

CREATE TABLE "ai_settings" (
    "workspace_id" UUID NOT NULL,
    "local_only" BOOLEAN NOT NULL DEFAULT true,
    "daily_requests" INTEGER NOT NULL DEFAULT 500,
    "daily_tokens" INTEGER NOT NULL DEFAULT 1000000,
    "concurrency" INTEGER NOT NULL DEFAULT 2,
    "input_retention_days" INTEGER NOT NULL DEFAULT 7,
    "output_retention_days" INTEGER NOT NULL DEFAULT 7,
    "metadata_retention_days" INTEGER NOT NULL DEFAULT 30,
    "usage_retention_days" INTEGER NOT NULL DEFAULT 90,
    CONSTRAINT "ai_settings_pkey" PRIMARY KEY ("workspace_id"),
    CONSTRAINT "ai_settings_limits" CHECK ("daily_requests" >= 0 AND "daily_tokens" >= 0 AND "concurrency" BETWEEN 1 AND 100),
    CONSTRAINT "ai_settings_input_retention" CHECK ("input_retention_days" BETWEEN 1 AND 30),
    CONSTRAINT "ai_settings_output_retention" CHECK ("output_retention_days" BETWEEN 1 AND 30),
    CONSTRAINT "ai_settings_metadata_retention" CHECK ("metadata_retention_days" BETWEEN 7 AND 90 AND "metadata_retention_days" >= "input_retention_days" AND "metadata_retention_days" >= "output_retention_days"),
    CONSTRAINT "ai_settings_usage_retention" CHECK ("usage_retention_days" BETWEEN 30 AND 365)
);

CREATE UNIQUE INDEX "ai_providers_workspace_id_id_key" ON "ai_providers"("workspace_id", "id");
CREATE UNIQUE INDEX "ai_credentials_workspace_id_provider_id_key" ON "ai_credentials"("workspace_id", "provider_id");
CREATE INDEX "ai_task_routes_workspace_id_provider_id_idx" ON "ai_task_routes"("workspace_id", "provider_id");

ALTER TABLE "ai_providers" ADD CONSTRAINT "ai_providers_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_credentials" ADD CONSTRAINT "ai_credentials_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_credentials" ADD CONSTRAINT "ai_credentials_workspace_id_provider_id_fkey" FOREIGN KEY ("workspace_id", "provider_id") REFERENCES "ai_providers"("workspace_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_task_routes" ADD CONSTRAINT "ai_task_routes_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_task_routes" ADD CONSTRAINT "ai_task_routes_workspace_id_provider_id_fkey" FOREIGN KEY ("workspace_id", "provider_id") REFERENCES "ai_providers"("workspace_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE FUNCTION app_ai_manager() RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS
  $$ SELECT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = app_workspace_id() AND user_id = app_user_id() AND role IN ('owner','admin')) $$;

CREATE FUNCTION guard_ai_write() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  changed record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    changed := OLD;
  ELSE
    changed := NEW;
  END IF;
  IF current_user = 'osp_app' THEN
    PERFORM 1 FROM memberships WHERE workspace_id = changed.workspace_id AND user_id = app_user_id() AND role IN ('owner','admin') FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not authorized for AI data' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN changed;
END $$;

REVOKE ALL ON FUNCTION app_ai_manager(), guard_ai_write() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_ai_manager() TO osp_app;

CREATE TRIGGER ai_providers_authorize BEFORE INSERT OR UPDATE OR DELETE ON ai_providers FOR EACH ROW EXECUTE FUNCTION guard_ai_write();
CREATE TRIGGER ai_credentials_authorize BEFORE INSERT OR UPDATE OR DELETE ON ai_credentials FOR EACH ROW EXECUTE FUNCTION guard_ai_write();
CREATE TRIGGER ai_task_routes_authorize BEFORE INSERT OR UPDATE OR DELETE ON ai_task_routes FOR EACH ROW EXECUTE FUNCTION guard_ai_write();
CREATE TRIGGER ai_settings_authorize BEFORE INSERT OR UPDATE OR DELETE ON ai_settings FOR EACH ROW EXECUTE FUNCTION guard_ai_write();

GRANT SELECT ON ai_providers TO osp_app;
GRANT INSERT (id, workspace_id, kind, display_name, endpoint_name) ON ai_providers TO osp_app;
GRANT UPDATE (display_name) ON ai_providers TO osp_app;
GRANT SELECT (id, workspace_id, provider_id, key_id, algorithm, created_at) ON ai_credentials TO osp_app;
GRANT INSERT (id, workspace_id, provider_id, ciphertext, wrapped_key, key_id, algorithm) ON ai_credentials TO osp_app;
GRANT DELETE ON ai_credentials TO osp_app;
GRANT SELECT, INSERT, DELETE ON ai_task_routes TO osp_app;
GRANT UPDATE (provider_id, model) ON ai_task_routes TO osp_app;
GRANT SELECT, INSERT ON ai_settings TO osp_app;
GRANT UPDATE (local_only, daily_requests, daily_tokens, concurrency, input_retention_days, output_retention_days, metadata_retention_days, usage_retention_days) ON ai_settings TO osp_app;

ALTER TABLE ai_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_task_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY app_all ON ai_providers TO osp_app
  USING (workspace_id = app_workspace_id() AND app_ai_manager()) WITH CHECK (workspace_id = app_workspace_id() AND app_ai_manager());
CREATE POLICY app_all ON ai_credentials TO osp_app
  USING (workspace_id = app_workspace_id() AND app_ai_manager()) WITH CHECK (workspace_id = app_workspace_id() AND app_ai_manager());
CREATE POLICY app_all ON ai_task_routes TO osp_app
  USING (workspace_id = app_workspace_id() AND app_ai_manager()) WITH CHECK (workspace_id = app_workspace_id() AND app_ai_manager());
CREATE POLICY app_all ON ai_settings TO osp_app
  USING (workspace_id = app_workspace_id() AND app_ai_manager()) WITH CHECK (workspace_id = app_workspace_id() AND app_ai_manager());
