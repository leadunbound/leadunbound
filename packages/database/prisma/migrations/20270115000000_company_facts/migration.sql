-- P04: a company's industry, type and size, each as a person recorded it, with the page it came from and when.
CREATE TABLE company_facts (
  company_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  field text NOT NULL CHECK (field IN ('industry','company_type','company_size')),
  value text NOT NULL CHECK (char_length(value) BETWEEN 1 AND 100),
  source_url text NOT NULL CHECK (source_url ~ '^https?://' AND char_length(source_url) <= 2000),
  recorded_by_id text NOT NULL,
  recorded_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, field),
  FOREIGN KEY (workspace_id, company_id) REFERENCES companies (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX company_facts_workspace_id_idx ON company_facts (workspace_id);

-- Fetched page text is kept a week, as the workspace's own website is.
CREATE OR REPLACE FUNCTION knowledge_purge_expired(p_batch integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE jobs SET result = result - 'pages' WHERE id IN (
    SELECT q.id FROM jobs q
    WHERE q.type IN ('knowledge.fetch', 'company.fetch') AND q.result ? 'pages' AND q.updated_at <= clock_timestamp() - interval '7 days'
    LIMIT greatest(1, least(coalesce(p_batch, 100), 1000)) FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;

GRANT SELECT, INSERT, DELETE ON company_facts TO osp_app;
GRANT UPDATE (value, source_url, recorded_by_id, recorded_at) ON company_facts TO osp_app;

ALTER TABLE company_facts ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_select ON company_facts FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON company_facts FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id() AND app_workspace_manager());
CREATE POLICY app_update ON company_facts FOR UPDATE TO osp_app
  USING (workspace_id = app_workspace_id() AND app_workspace_manager()) WITH CHECK (workspace_id = app_workspace_id() AND app_workspace_manager());
CREATE POLICY app_delete ON company_facts FOR DELETE TO osp_app USING (workspace_id = app_workspace_id() AND app_workspace_manager());
