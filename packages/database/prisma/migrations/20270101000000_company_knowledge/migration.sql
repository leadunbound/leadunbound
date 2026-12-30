-- SF-10: company knowledge. Workspace members read and edit it; the worker has no access.
CREATE TABLE business_profiles (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  website text CHECK (char_length(website) <= 2048),
  updated_by_id text NOT NULL,
  updated_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE knowledge_documents (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('summary', 'offering', 'target_market', 'value_proposition', 'context')),
  content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 2000),
  source text NOT NULL CHECK (source IN ('entered', 'website')),
  -- What the accepted analysis said about its own statement.
  basis text CHECK (basis IN ('supported', 'inferred')),
  source_url text CHECK (char_length(source_url) <= 2048),
  source_date timestamptz(3) NOT NULL,
  created_by_id text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((source = 'website') = (basis IS NOT NULL AND source_url IS NOT NULL))
);
CREATE INDEX knowledge_documents_workspace_id_created_at_idx ON knowledge_documents (workspace_id, created_at);

-- Fetched page text is kept for analysis and no longer than seven days; the address and date stay.
CREATE FUNCTION knowledge_purge_expired(p_batch integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE jobs SET result = result - 'pages' WHERE id IN (
    SELECT q.id FROM jobs q
    WHERE q.type = 'knowledge.fetch' AND q.result ? 'pages' AND q.updated_at <= clock_timestamp() - interval '7 days'
    LIMIT greatest(1, least(coalesce(p_batch, 100), 1000)) FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;
REVOKE ALL ON FUNCTION knowledge_purge_expired(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION knowledge_purge_expired(integer) TO osp_worker;

GRANT SELECT, INSERT, UPDATE ON business_profiles TO osp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON knowledge_documents TO osp_app;

ALTER TABLE business_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_all ON business_profiles TO osp_app USING (workspace_id = app_workspace_id()) WITH CHECK (workspace_id = app_workspace_id());
CREATE POLICY app_all ON knowledge_documents TO osp_app USING (workspace_id = app_workspace_id()) WITH CHECK (workspace_id = app_workspace_id());
