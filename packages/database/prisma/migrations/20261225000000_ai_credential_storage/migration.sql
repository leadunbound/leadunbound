DELETE FROM "ai_credentials";

ALTER TABLE "ai_providers" ADD COLUMN IF NOT EXISTS "credential_version" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "ai_credentials" DROP CONSTRAINT "ai_credentials_synthetic_only";
ALTER TABLE "ai_credentials" ADD COLUMN "version" INTEGER NOT NULL;
ALTER TABLE "ai_credentials" ADD COLUMN "hint" TEXT;
ALTER TABLE "ai_credentials" ADD CONSTRAINT "ai_credentials_algorithm" CHECK ("algorithm" = 'rsa-oaep-256+aes-256-gcm');
ALTER TABLE "ai_credentials" ADD CONSTRAINT "ai_credentials_version" CHECK ("version" > 0);
ALTER TABLE "ai_credentials" ADD CONSTRAINT "ai_credentials_hint" CHECK (char_length("hint") = 4);

CREATE FUNCTION guard_ai_provider_state() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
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

CREATE FUNCTION guard_ai_credential() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  parent record;
BEGIN
  SELECT kind, credential_version INTO parent FROM ai_providers WHERE workspace_id = NEW.workspace_id AND id = NEW.provider_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a key needs a provider that can be checked' USING ERRCODE = 'check_violation';
  END IF;
  IF parent.kind = 'ollama' THEN
    RAISE EXCEPTION 'this provider stores no key' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.version <> parent.credential_version THEN
    RAISE EXCEPTION 'a key carries its provider''s current version' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION guard_ai_provider_state(), guard_ai_credential() FROM PUBLIC;

CREATE TRIGGER ai_providers_state BEFORE UPDATE ON ai_providers FOR EACH ROW EXECUTE FUNCTION guard_ai_provider_state();
CREATE TRIGGER ai_credentials_guard AFTER INSERT ON ai_credentials FOR EACH ROW EXECUTE FUNCTION guard_ai_credential();

GRANT UPDATE (enabled, validated_live_at, credential_version) ON ai_providers TO osp_app;
GRANT SELECT (version, hint) ON ai_credentials TO osp_app;
GRANT INSERT (version, hint) ON ai_credentials TO osp_app;
