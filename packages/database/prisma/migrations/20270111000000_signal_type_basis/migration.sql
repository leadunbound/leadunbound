-- Where a signal's type came from (PG-11): stated by a source or a person, or found by the wording rules.
ALTER TABLE signals ADD COLUMN type_basis text;
UPDATE signals SET type_basis = 'stated' WHERE type IS NOT NULL;
ALTER TABLE signals ADD CONSTRAINT signals_type_basis CHECK (type_basis IS NULL OR (type_basis IN ('stated', 'rule') AND type IS NOT NULL));

GRANT UPDATE (type_basis) ON signals TO osp_app;

CREATE OR REPLACE FUNCTION guard_signal_content() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'osp_app'
    AND ROW(NEW.url, NEW.excerpt, NEW.type, NEW.type_basis, NEW.event_at, NEW.country, NEW.country_source, NEW.language, NEW.language_source, NEW.content_hash, NEW.reported)
      IS DISTINCT FROM ROW(OLD.url, OLD.excerpt, OLD.type, OLD.type_basis, OLD.event_at, OLD.country, OLD.country_source, OLD.language, OLD.language_source, OLD.content_hash, OLD.reported)
    AND NOT app_workspace_manager() THEN
    RAISE EXCEPTION 'only Owners and Admins change the content of a signal';
  END IF;
  RETURN NEW;
END $$;
