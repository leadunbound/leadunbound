BEGIN;
DROP TABLE ai_task_routes, ai_credentials, ai_settings, ai_providers;
DROP FUNCTION guard_ai_write(), app_ai_manager();
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    DELETE FROM _prisma_migrations WHERE migration_name = '20261224020000_ai_persistence';
  END IF;
END $$;
COMMIT;
