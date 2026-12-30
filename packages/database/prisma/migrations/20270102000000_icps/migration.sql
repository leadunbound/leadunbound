-- SF-11: ICP profiles and their versions. A version is never changed or removed by the application.
CREATE TABLE icp_profiles (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  current_version integer NOT NULL CHECK (current_version > 0),
  -- The AI task whose output is the pending proposal. The content stays with the task, under its retention.
  proposal_task_id uuid,
  created_by_id text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (id, workspace_id)
);
CREATE INDEX icp_profiles_workspace_id_created_at_idx ON icp_profiles (workspace_id, created_at);

CREATE TABLE icp_versions (
  icp_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  criteria jsonb NOT NULL,
  source text NOT NULL CHECK (source IN ('entered', 'proposal')),
  created_by_id text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (icp_id, version),
  FOREIGN KEY (icp_id, workspace_id) REFERENCES icp_profiles (id, workspace_id) ON DELETE CASCADE
);

GRANT SELECT, INSERT ON icp_profiles, icp_versions TO osp_app;
GRANT UPDATE (name, current_version, proposal_task_id, updated_at) ON icp_profiles TO osp_app;

ALTER TABLE icp_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE icp_versions ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_all ON icp_profiles TO osp_app USING (workspace_id = app_workspace_id()) WITH CHECK (workspace_id = app_workspace_id());
CREATE POLICY app_all ON icp_versions TO osp_app USING (workspace_id = app_workspace_id()) WITH CHECK (workspace_id = app_workspace_id());
