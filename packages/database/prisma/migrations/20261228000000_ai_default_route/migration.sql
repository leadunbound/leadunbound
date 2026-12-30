-- The workspace default provider and model (P02A plan, routing) is the route named 'default'.
-- It shares the access rules, audit and provider cascade of the per-task overrides, which are unchanged.
ALTER TABLE "ai_task_routes" DROP CONSTRAINT "ai_task_routes_task";
ALTER TABLE "ai_task_routes" ADD CONSTRAINT "ai_task_routes_task" CHECK ("task" IN ('analyzeBusiness','suggestICP','classifySignal','qualifyLead','generateMessage','classifyReply','draftReply','syntheticTest','default'));
