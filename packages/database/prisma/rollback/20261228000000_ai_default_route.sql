BEGIN;
-- Tasks without their own route have none again.
DELETE FROM ai_task_routes WHERE task = 'default';
ALTER TABLE "ai_task_routes" DROP CONSTRAINT "ai_task_routes_task";
ALTER TABLE "ai_task_routes" ADD CONSTRAINT "ai_task_routes_task" CHECK ("task" IN ('analyzeBusiness','suggestICP','classifySignal','qualifyLead','generateMessage','classifyReply','draftReply','syntheticTest'));
DO $$
BEGIN
  IF to_regclass('_prisma_migrations') IS NOT NULL THEN
    DELETE FROM _prisma_migrations WHERE migration_name = '20261228000000_ai_default_route';
  END IF;
END $$;
COMMIT;
