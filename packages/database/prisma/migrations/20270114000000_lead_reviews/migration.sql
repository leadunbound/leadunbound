-- P04: a person's decision on a lead. One per contact; the audit log keeps who changed it and when. Approval is not
-- permission to contact: eligibility is separate (ELIGIBILITY.md).
CREATE TABLE lead_reviews (
  contact_id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('approved','rejected')),
  reason text CHECK (reason IN ('role','industry','location','company_size','other')),
  decided_by_id text NOT NULL,
  decided_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((state = 'rejected') = (reason IS NOT NULL)),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX lead_reviews_workspace_id_idx ON lead_reviews (workspace_id);

GRANT SELECT, INSERT ON lead_reviews TO osp_app;
GRANT UPDATE (state, reason, decided_by_id, decided_at) ON lead_reviews TO osp_app;

ALTER TABLE lead_reviews ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_all ON lead_reviews TO osp_app USING (workspace_id = app_workspace_id()) WITH CHECK (workspace_id = app_workspace_id());
