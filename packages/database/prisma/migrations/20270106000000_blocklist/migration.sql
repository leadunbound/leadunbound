-- SF-12: the workspace blocklist. An entry is matched by a keyed hash; the key is not in the database.
CREATE TABLE suppression_entries (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('email', 'domain')),
  -- Null once the person behind an address has been erased: only the hash remains.
  value text CHECK (char_length(value) <= 320),
  hash text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  -- Which key made the hash, so that a changed key is noticed instead of matching nothing.
  key_id text NOT NULL CHECK (key_id ~ '^[0-9a-f]{32}$'),
  created_by_id text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (kind = 'email' OR value IS NOT NULL),
  UNIQUE (workspace_id, kind, hash)
);
CREATE INDEX suppression_entries_workspace_id_created_at_idx ON suppression_entries (workspace_id, created_at, id);

-- The worker has no access: nothing it does takes in addresses.
GRANT SELECT, INSERT, DELETE ON suppression_entries TO osp_app;
GRANT UPDATE (value) ON suppression_entries TO osp_app;
ALTER TABLE suppression_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_select ON suppression_entries FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON suppression_entries FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id());
-- Removing an entry, or the address on it, is for Owners and Admins. The address can only be taken off, and an
-- entry without one is what erasure left: it goes only with its workspace.
CREATE POLICY app_update ON suppression_entries FOR UPDATE TO osp_app
  USING (workspace_id = app_workspace_id() AND app_workspace_manager())
  WITH CHECK (workspace_id = app_workspace_id() AND value IS NULL);
CREATE POLICY app_delete ON suppression_entries FOR DELETE TO osp_app
  USING (workspace_id = app_workspace_id() AND app_workspace_manager() AND value IS NOT NULL);
