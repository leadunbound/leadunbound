-- SF-18: lead previews and reason-coded feedback. A preview keeps only which contacts it showed: what is shown is read
-- again each time, so a correction, erasure or blocklist entry applies to it.
CREATE TABLE preview_runs (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL,
  icp_id uuid NOT NULL,
  icp_version integer NOT NULL,
  contact_ids uuid[] NOT NULL CHECK (cardinality(contact_ids) <= 5),
  created_by_id text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, agent_id) REFERENCES agents (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (icp_id, workspace_id) REFERENCES icp_profiles (id, workspace_id) ON DELETE CASCADE
);

CREATE TABLE lead_feedback (
  preview_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  verdict text NOT NULL CHECK (verdict IN ('accept','reject')),
  reason text CHECK (reason IN ('role','industry','location','company_size','other')),
  -- Whether the person judged this to be who and where the record says. Separate from the verdict and its reason.
  identity_confidence text CHECK (identity_confidence IN ('confirmed','unconfirmed')),
  created_by_id text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (preview_id, contact_id),
  CHECK ((verdict = 'reject') = (reason IS NOT NULL)),
  FOREIGN KEY (workspace_id, preview_id) REFERENCES preview_runs (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX lead_feedback_workspace_id_contact_id_idx ON lead_feedback (workspace_id, contact_id);

GRANT SELECT, INSERT ON preview_runs TO osp_app;
GRANT SELECT, INSERT ON lead_feedback TO osp_app;
GRANT UPDATE (verdict, reason, identity_confidence, created_by_id, created_at) ON lead_feedback TO osp_app;

ALTER TABLE preview_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_feedback ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_all ON preview_runs TO osp_app USING (workspace_id = app_workspace_id()) WITH CHECK (workspace_id = app_workspace_id());
CREATE POLICY app_all ON lead_feedback TO osp_app USING (workspace_id = app_workspace_id()) WITH CHECK (workspace_id = app_workspace_id());
