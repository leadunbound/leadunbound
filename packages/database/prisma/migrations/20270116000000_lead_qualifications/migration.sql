-- P04: one record for each AI qualification of a lead. The claims are those the worker validated against the evidence
-- that was sent; they outlive the task's content and go with the contact.
CREATE TABLE lead_qualifications (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL,
  icp_id uuid NOT NULL,
  icp_version integer NOT NULL,
  -- No foreign key: the task expires first.
  task_id uuid NOT NULL,
  claims jsonb CHECK (octet_length(claims::text) <= 262144),
  created_by_id text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (task_id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (icp_id, workspace_id) REFERENCES icp_profiles (id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX lead_qualifications_workspace_id_contact_id_idx ON lead_qualifications (workspace_id, contact_id);

-- Only an accepted result of the task reaches the record: the application cannot write claims.
CREATE FUNCTION keep_lead_claims() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE lead_qualifications SET claims = NEW.content WHERE task_id = NEW.task_id AND workspace_id = NEW.workspace_id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION keep_lead_claims() FROM PUBLIC;
CREATE TRIGGER ai_task_payloads_keep_claims AFTER INSERT ON ai_task_payloads FOR EACH ROW WHEN (NEW.kind = 'output') EXECUTE FUNCTION keep_lead_claims();

GRANT SELECT ON lead_qualifications TO osp_app;
GRANT INSERT (id, workspace_id, contact_id, icp_id, icp_version, task_id, created_by_id, created_at) ON lead_qualifications TO osp_app;

ALTER TABLE lead_qualifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY app_all ON lead_qualifications TO osp_app
  USING (workspace_id = app_workspace_id() AND app_ai_manager()) WITH CHECK (workspace_id = app_workspace_id() AND app_ai_manager());
