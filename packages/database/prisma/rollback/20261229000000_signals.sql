BEGIN;
DROP FUNCTION signal_purge_expired(integer);
DROP TABLE signal_companies, company_sources, signal_sightings, signals, signal_sources, companies, retention_settings;
DROP FUNCTION keep_first_origin(), app_workspace_manager();
DO $$
BEGIN
  IF to_regclass('_prisma_migrations') IS NOT NULL THEN
    DELETE FROM _prisma_migrations WHERE migration_name = '20261229000000_signals';
  END IF;
END $$;
COMMIT;
