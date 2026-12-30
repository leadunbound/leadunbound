BEGIN;
DELETE FROM ai_credentials;
DROP TRIGGER ai_providers_state ON ai_providers;
DROP TRIGGER ai_credentials_guard ON ai_credentials;
DROP FUNCTION guard_ai_provider_state();
DROP FUNCTION guard_ai_credential();
REVOKE UPDATE (enabled, validated_live_at, credential_version) ON ai_providers FROM osp_app;
ALTER TABLE ai_credentials DROP CONSTRAINT ai_credentials_algorithm;
ALTER TABLE ai_credentials DROP COLUMN version;
ALTER TABLE ai_credentials DROP COLUMN hint;
ALTER TABLE ai_credentials ADD CONSTRAINT ai_credentials_synthetic_only CHECK (algorithm = 'synthetic');
DO $$
BEGIN
  IF to_regclass('_prisma_migrations') IS NOT NULL THEN
    DELETE FROM _prisma_migrations WHERE migration_name = '20261225000000_ai_credential_storage';
  END IF;
END $$;
COMMIT;
