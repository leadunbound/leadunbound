BEGIN;
DROP TABLE ai_task_outbox;
DROP TABLE ai_task_payloads;
DROP TABLE ai_tasks;
DROP TABLE ai_usage_daily;
DROP FUNCTION ai_claim_task(uuid, uuid, integer);
DROP FUNCTION ai_heartbeat(uuid, uuid, integer);
DROP FUNCTION ai_finish_task(uuid, uuid, text, jsonb, text, text, integer, integer, integer);
DROP FUNCTION ai_purge_expired(integer);
DROP FUNCTION ai_record_usage(uuid, text, text, text, integer, integer, integer);
DROP FUNCTION guard_ai_task_update();
DROP FUNCTION drop_ai_history();
ALTER TABLE ai_settings DROP COLUMN no_history;
DO $$
BEGIN
  IF to_regclass('_prisma_migrations') IS NOT NULL THEN
    DELETE FROM _prisma_migrations WHERE migration_name = '20261226000000_ai_execution';
  END IF;
END $$;
COMMIT;
