-- SF-15: each source records its dated terms review and its exclusion rules.
ALTER TABLE "signal_sources"
  ADD COLUMN "enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "terms_reviewed_on" DATE,
  ADD COLUMN "terms_reviewed_by_id" TEXT,
  ADD COLUMN "terms_url" TEXT,
  ADD COLUMN "terms_notes" TEXT,
  -- A review is a date, the person and what they read, or nothing.
  ADD CONSTRAINT "signal_sources_review" CHECK (
    ("terms_reviewed_on" IS NULL) = ("terms_reviewed_by_id" IS NULL) AND ("terms_reviewed_on" IS NULL) = ("terms_url" IS NULL)
    AND ("terms_notes" IS NULL OR "terms_reviewed_on" IS NOT NULL)),
  ADD CONSTRAINT "signal_sources_terms_url" CHECK ("terms_url" ~ '^https?://' AND char_length("terms_url") <= 2048),
  ADD CONSTRAINT "signal_sources_terms_notes" CHECK (char_length("terms_notes") <= 2000),
  -- A source of a third party is not enabled without that review.
  ADD CONSTRAINT "signal_sources_enabled" CHECK (NOT "enabled" OR "kind" IN ('manual','webhook') OR "terms_reviewed_on" IS NOT NULL);

CREATE TABLE "source_exclusions" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "field" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "excluded_count" INTEGER NOT NULL DEFAULT 0,
    "last_excluded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "source_exclusions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "source_exclusions_field" CHECK ("field" IN ('keyword','country','language','type','domain')),
    CONSTRAINT "source_exclusions_value" CHECK (char_length("value") BETWEEN 1 AND 253)
);
CREATE UNIQUE INDEX "source_exclusions_source_id_field_value_key" ON "source_exclusions"("source_id", "field", "value");
CREATE INDEX "source_exclusions_workspace_id_source_id_idx" ON "source_exclusions"("workspace_id", "source_id");
ALTER TABLE "source_exclusions" ADD CONSTRAINT "source_exclusions_source_fkey" FOREIGN KEY ("workspace_id", "source_id") REFERENCES "signal_sources"("workspace_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Only Owners and Admins record a review, enable a source or change its rules.
GRANT UPDATE (enabled, terms_reviewed_on, terms_reviewed_by_id, terms_url, terms_notes) ON signal_sources TO osp_app;
CREATE POLICY app_update ON signal_sources FOR UPDATE TO osp_app
  USING (workspace_id = app_workspace_id() AND app_workspace_manager()) WITH CHECK (workspace_id = app_workspace_id() AND app_workspace_manager());

ALTER TABLE source_exclusions ENABLE ROW LEVEL SECURITY;
-- Any member's report can be kept out, so any member's write counts it; the counters are all a member can change.
GRANT SELECT, INSERT, DELETE ON source_exclusions TO osp_app;
GRANT UPDATE (excluded_count, last_excluded_at) ON source_exclusions TO osp_app;
CREATE POLICY app_select ON source_exclusions FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON source_exclusions FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id() AND app_workspace_manager());
CREATE POLICY app_update ON source_exclusions FOR UPDATE TO osp_app USING (workspace_id = app_workspace_id()) WITH CHECK (workspace_id = app_workspace_id());
CREATE POLICY app_delete ON source_exclusions FOR DELETE TO osp_app USING (workspace_id = app_workspace_id() AND app_workspace_manager());

-- The worker sees whether a source is enabled and its rules, and counts, only while a fetch is running.
GRANT SELECT (enabled) ON signal_sources TO osp_worker;
GRANT SELECT ON source_exclusions TO osp_worker;
GRANT UPDATE (excluded_count, last_excluded_at) ON source_exclusions TO osp_worker;
CREATE POLICY worker_select ON source_exclusions FOR SELECT TO osp_worker USING (workspace_id = app_workspace_id() AND app_ingest_running());
CREATE POLICY worker_update ON source_exclusions FOR UPDATE TO osp_worker
  USING (workspace_id = app_workspace_id() AND app_ingest_running()) WITH CHECK (workspace_id = app_workspace_id() AND app_ingest_running());
