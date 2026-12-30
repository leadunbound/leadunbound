-- PG-09: Owners and Admins correct a signal's type, country and language, and a company's name, domain, country and language.

-- What the record held before its first correction. A later report of the same event is compared with it too.
ALTER TABLE "signals" ADD COLUMN "reported" JSONB;
GRANT UPDATE (reported) ON signals TO osp_app;
GRANT SELECT (reported) ON signals TO osp_worker;

CREATE OR REPLACE FUNCTION guard_signal_content() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'osp_app'
    AND ROW(NEW.url, NEW.excerpt, NEW.type, NEW.event_at, NEW.country, NEW.country_source, NEW.language, NEW.language_source, NEW.content_hash, NEW.reported)
      IS DISTINCT FROM ROW(OLD.url, OLD.excerpt, OLD.type, OLD.event_at, OLD.country, OLD.country_source, OLD.language, OLD.language_source, OLD.content_hash, OLD.reported)
    AND NOT app_workspace_manager() THEN
    RAISE EXCEPTION 'only Owners and Admins change the content of a signal';
  END IF;
  RETURN NEW;
END $$;

GRANT UPDATE (name, name_key, domain, country, country_source, language, language_source) ON companies TO osp_app;

-- Members keep a company active by working on its signals; only Owners and Admins change what it says.
CREATE FUNCTION guard_company_content() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'osp_app'
    AND ROW(NEW.name, NEW.name_key, NEW.domain, NEW.country, NEW.country_source, NEW.language, NEW.language_source)
      IS DISTINCT FROM ROW(OLD.name, OLD.name_key, OLD.domain, OLD.country, OLD.country_source, OLD.language, OLD.language_source)
    AND NOT app_workspace_manager() THEN
    RAISE EXCEPTION 'only Owners and Admins change a company';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION guard_company_content() FROM PUBLIC;
CREATE TRIGGER companies_content BEFORE UPDATE ON companies FOR EACH ROW EXECUTE FUNCTION guard_company_content();
