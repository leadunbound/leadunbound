-- P04 (ELIGIBILITY.md): policies per jurisdiction and channel, the permission to contact one person under one of them,
-- and the evidence of consent. The decision is computed when read and stored with a message from P05.

-- A version is never changed: a new one replaces it, and permissions under the old one stop counting.
CREATE TABLE eligibility_policies (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  jurisdiction text NOT NULL CHECK (jurisdiction ~ '^[A-Z]{2}$'),
  channel text NOT NULL CHECK (channel IN ('email')),
  version integer NOT NULL CHECK (version >= 1),
  permitted_bases text[] NOT NULL CHECK (permitted_bases <@ ARRAY['consent','contract','legal_obligation','vital_interests','public_task','legitimate_interests']),
  consent_evidence_required boolean NOT NULL,
  legal_reviewer text CHECK (char_length(legal_reviewer) BETWEEN 1 AND 100),
  reviewed_on date,
  created_by_id text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((legal_reviewer IS NULL) = (reviewed_on IS NULL)),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, jurisdiction, channel, version)
);

-- As processing records: they outlive a deleted or expired contact without naming them, and erasure removes them.
CREATE TABLE consent_evidence (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  contact_id uuid,
  agreed text NOT NULL CHECK (char_length(agreed) BETWEEN 1 AND 500),
  text_version text NOT NULL CHECK (char_length(text_version) BETWEEN 1 AND 100),
  agreed_at timestamptz(3) NOT NULL,
  method text NOT NULL CHECK (char_length(method) BETWEEN 1 AND 200),
  proof_reference text NOT NULL CHECK (char_length(proof_reference) BETWEEN 1 AND 200),
  recorded_by_id text NOT NULL,
  recorded_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  contact_deleted_at timestamptz(3),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id) ON DELETE SET NULL (contact_id)
);
CREATE INDEX consent_evidence_workspace_id_contact_id_idx ON consent_evidence (workspace_id, contact_id);

CREATE TABLE contact_permissions (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  contact_id uuid,
  channel text NOT NULL CHECK (channel IN ('email')),
  policy_id uuid NOT NULL,
  basis text NOT NULL CHECK (basis IN ('consent','contract','legal_obligation','vital_interests','public_task','legitimate_interests')),
  consent_evidence_id uuid,
  evidence_refs text[] NOT NULL DEFAULT '{}' CHECK (cardinality(evidence_refs) <= 10),
  decided_by_id text NOT NULL,
  decided_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at timestamptz(3),
  withdrawn_at timestamptz(3),
  withdrawn_by_id text,
  -- Set when the contact's address changes: the permission was for the earlier one.
  voided_at timestamptz(3),
  contact_deleted_at timestamptz(3),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id) ON DELETE SET NULL (contact_id),
  FOREIGN KEY (workspace_id, policy_id) REFERENCES eligibility_policies (workspace_id, id),
  FOREIGN KEY (workspace_id, consent_evidence_id) REFERENCES consent_evidence (workspace_id, id) ON DELETE SET NULL (consent_evidence_id)
);
CREATE INDEX contact_permissions_workspace_id_contact_id_idx ON contact_permissions (workspace_id, contact_id);

CREATE OR REPLACE FUNCTION contact_close_records() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE processing_records SET contact_deleted_at = clock_timestamp() WHERE workspace_id = OLD.workspace_id AND contact_id = OLD.id;
  UPDATE contact_permissions SET contact_deleted_at = clock_timestamp() WHERE workspace_id = OLD.workspace_id AND contact_id = OLD.id;
  UPDATE consent_evidence SET contact_deleted_at = clock_timestamp() WHERE workspace_id = OLD.workspace_id AND contact_id = OLD.id;
  RETURN OLD;
END $$;

CREATE FUNCTION contact_void_permissions() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE contact_permissions SET voided_at = clock_timestamp() WHERE workspace_id = OLD.workspace_id AND contact_id = OLD.id AND voided_at IS NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER contacts_void_permissions AFTER UPDATE OF email_key ON contacts FOR EACH ROW
  WHEN (OLD.email_key IS DISTINCT FROM NEW.email_key) EXECUTE FUNCTION contact_void_permissions();

-- Expiry of these records goes with the processing records' period.
CREATE OR REPLACE FUNCTION contact_purge_expired(p_batch integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_batch integer := greatest(1, least(coalesce(p_batch, 100), 1000));
  v_total integer := 0;
  v_count integer;
BEGIN
  DELETE FROM contacts WHERE id IN (
    SELECT q.id FROM contacts q LEFT JOIN retention_settings s ON s.workspace_id = q.workspace_id
    WHERE q.collected_at + make_interval(months => coalesce(s.contact_months, 12)) <= clock_timestamp()
    LIMIT v_batch FOR UPDATE OF q SKIP LOCKED);
  GET DIAGNOSTICS v_count = ROW_COUNT; v_total := v_total + v_count;

  DELETE FROM processing_records WHERE id IN (
    SELECT q.id FROM processing_records q LEFT JOIN retention_settings s ON s.workspace_id = q.workspace_id
    WHERE q.contact_deleted_at + make_interval(months => coalesce(s.processing_record_months, 36)) <= clock_timestamp()
    LIMIT v_batch FOR UPDATE OF q SKIP LOCKED);
  GET DIAGNOSTICS v_count = ROW_COUNT; v_total := v_total + v_count;

  DELETE FROM contact_permissions WHERE id IN (
    SELECT q.id FROM contact_permissions q LEFT JOIN retention_settings s ON s.workspace_id = q.workspace_id
    WHERE q.contact_deleted_at + make_interval(months => coalesce(s.processing_record_months, 36)) <= clock_timestamp()
    LIMIT v_batch FOR UPDATE OF q SKIP LOCKED);
  GET DIAGNOSTICS v_count = ROW_COUNT; v_total := v_total + v_count;

  DELETE FROM consent_evidence WHERE id IN (
    SELECT q.id FROM consent_evidence q LEFT JOIN retention_settings s ON s.workspace_id = q.workspace_id
    WHERE q.contact_deleted_at + make_interval(months => coalesce(s.processing_record_months, 36)) <= clock_timestamp()
    LIMIT v_batch FOR UPDATE OF q SKIP LOCKED);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_total + v_count;
END $$;

REVOKE ALL ON FUNCTION contact_void_permissions() FROM PUBLIC;

GRANT SELECT, INSERT ON eligibility_policies TO osp_app;
GRANT SELECT, INSERT, DELETE ON consent_evidence TO osp_app;
GRANT SELECT, INSERT, DELETE ON contact_permissions TO osp_app;
GRANT UPDATE (withdrawn_at, withdrawn_by_id) ON contact_permissions TO osp_app;

ALTER TABLE eligibility_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE consent_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_permissions ENABLE ROW LEVEL SECURITY;

-- Contact permission is recorded and read by Owners and Admins only (ELIGIBILITY.md), at the database too.
CREATE POLICY app_all ON eligibility_policies TO osp_app
  USING (workspace_id = app_workspace_id() AND app_workspace_manager()) WITH CHECK (workspace_id = app_workspace_id() AND app_workspace_manager());
CREATE POLICY app_all ON consent_evidence TO osp_app
  USING (workspace_id = app_workspace_id() AND app_workspace_manager()) WITH CHECK (workspace_id = app_workspace_id() AND app_workspace_manager());
CREATE POLICY app_all ON contact_permissions TO osp_app
  USING (workspace_id = app_workspace_id() AND app_workspace_manager()) WITH CHECK (workspace_id = app_workspace_id() AND app_workspace_manager());
