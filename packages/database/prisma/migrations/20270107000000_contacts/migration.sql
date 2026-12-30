-- SF-13: contacts, the processing record of each intake, and lists (ELIGIBILITY.md, CR-004 3).
CREATE TABLE contacts (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  first_origin text NOT NULL CHECK (first_origin IN ('discovered','imported','webhook','manual')),
  email text CHECK (char_length(email) BETWEEN 3 AND 254),
  -- The spelling duplicates are found by.
  email_key text CHECK (char_length(email_key) <= 320),
  first_name text CHECK (char_length(first_name) BETWEEN 1 AND 100),
  last_name text CHECK (char_length(last_name) BETWEEN 1 AND 100),
  job_title text CHECK (char_length(job_title) BETWEEN 1 AND 200),
  company_id uuid,
  country text CHECK (country ~ '^[A-Z]{2}$'),
  language text CHECK (language ~ '^[a-z]{2,3}$'),
  verification text NOT NULL DEFAULT 'unverified' CHECK (verification IN ('unverified','format_valid','provider_verified','bounced')),
  -- The first collection: retention runs from it, and a later source does not restart it.
  collected_at timestamptz(3) NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((email IS NULL) = (email_key IS NULL)),
  CHECK (coalesce(email, first_name, last_name) IS NOT NULL),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, email_key),
  FOREIGN KEY (workspace_id, company_id) REFERENCES companies (workspace_id, id) ON DELETE SET NULL (company_id)
);
CREATE INDEX contacts_workspace_id_created_at_idx ON contacts (workspace_id, created_at, id);
CREATE TRIGGER contacts_first_origin BEFORE UPDATE ON contacts FOR EACH ROW EXECUTE FUNCTION keep_first_origin();

-- One row for each intake of a contact. It names no one, and outlives a deleted or expired contact to show on what
-- basis the data was held. Erasure removes it: its times could be matched to the suppression entry.
CREATE TABLE processing_records (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  contact_id uuid,
  basis text NOT NULL CHECK (basis IN ('consent','contract','legal_obligation','vital_interests','public_task','legitimate_interests')),
  origin text NOT NULL CHECK (origin IN ('discovered','imported','webhook','manual')),
  source_id uuid,
  collected_at timestamptz(3) NOT NULL,
  recorded_by_id text NOT NULL,
  recorded_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  contact_deleted_at timestamptz(3),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id) ON DELETE SET NULL (contact_id),
  FOREIGN KEY (workspace_id, source_id) REFERENCES signal_sources (workspace_id, id) ON DELETE SET NULL (source_id)
);
CREATE INDEX processing_records_workspace_id_contact_id_idx ON processing_records (workspace_id, contact_id);

-- Every way a contact goes (expiry, deletion, erasure) starts the clock of its records.
CREATE FUNCTION contact_close_records() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE processing_records SET contact_deleted_at = clock_timestamp() WHERE workspace_id = OLD.workspace_id AND contact_id = OLD.id;
  RETURN OLD;
END $$;
CREATE TRIGGER contacts_close_records BEFORE DELETE ON contacts FOR EACH ROW EXECUTE FUNCTION contact_close_records();

CREATE TABLE contact_lists (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (workspace_id, id)
);

CREATE TABLE list_members (
  list_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  PRIMARY KEY (list_id, contact_id),
  FOREIGN KEY (workspace_id, list_id) REFERENCES contact_lists (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX list_members_workspace_id_contact_id_idx ON list_members (workspace_id, contact_id);

-- The approved periods are the defaults and the maximums. Contact history does not exist before sending does,
-- so only the period for contacts without it applies yet.
ALTER TABLE retention_settings
  ADD COLUMN contact_months integer NOT NULL DEFAULT 12 CHECK (contact_months BETWEEN 1 AND 12),
  ADD COLUMN processing_record_months integer NOT NULL DEFAULT 36 CHECK (processing_record_months BETWEEN 1 AND 36);
GRANT UPDATE (contact_months, processing_record_months) ON retention_settings TO osp_app;

CREATE FUNCTION contact_purge_expired(p_batch integer)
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
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_total + v_count;
END $$;

REVOKE ALL ON FUNCTION contact_close_records(), contact_purge_expired(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION contact_purge_expired(integer) TO osp_worker;

GRANT SELECT, INSERT, DELETE ON contacts TO osp_app;
GRANT UPDATE (email, email_key, first_name, last_name, job_title, company_id, country, language) ON contacts TO osp_app;
-- A processing record is history: the application adds and reads, and removes it only when the person is erased.
GRANT SELECT, INSERT, DELETE ON processing_records TO osp_app;
GRANT SELECT, INSERT ON contact_lists TO osp_app;
GRANT SELECT, INSERT, DELETE ON list_members TO osp_app;

ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE processing_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE list_members ENABLE ROW LEVEL SECURITY;

-- Members record and read contacts; correcting and removing them answers a privacy request, for Owners and Admins.
CREATE POLICY app_select ON contacts FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON contacts FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id());
CREATE POLICY app_update ON contacts FOR UPDATE TO osp_app
  USING (workspace_id = app_workspace_id() AND app_workspace_manager()) WITH CHECK (workspace_id = app_workspace_id() AND app_workspace_manager());
CREATE POLICY app_delete ON contacts FOR DELETE TO osp_app USING (workspace_id = app_workspace_id() AND app_workspace_manager());
CREATE POLICY app_select ON processing_records FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON processing_records FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id());
CREATE POLICY app_delete ON processing_records FOR DELETE TO osp_app USING (workspace_id = app_workspace_id() AND app_workspace_manager());
CREATE POLICY app_all ON contact_lists TO osp_app USING (workspace_id = app_workspace_id()) WITH CHECK (workspace_id = app_workspace_id());
CREATE POLICY app_all ON list_members TO osp_app USING (workspace_id = app_workspace_id()) WITH CHECK (workspace_id = app_workspace_id());
