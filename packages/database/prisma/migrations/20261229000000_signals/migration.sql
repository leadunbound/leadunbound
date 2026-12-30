-- SF-06: business signals, their sources, and companies (CR-003 A, CR-002 N08 and N11).
CREATE TABLE "signal_sources" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "url" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "signal_sources_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "signal_sources_kind" CHECK ("kind" IN ('manual','website','rss','ted','webhook')),
    CONSTRAINT "signal_sources_name" CHECK (char_length("name") BETWEEN 1 AND 100),
    CONSTRAINT "signal_sources_url" CHECK ("url" ~ '^https?://' AND char_length("url") <= 2048)
);

-- A CHECK passes on NULL, so each pairing of a value with its source is stated on its own.
CREATE TABLE "signals" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "first_origin" TEXT NOT NULL,
    "type" TEXT,
    "title" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "event_at" TIMESTAMPTZ(3),
    "retrieved_at" TIMESTAMPTZ(3) NOT NULL,
    -- The event date, else retrieval; never later than retrieval, so a future date cannot extend retention.
    "dated_at" TIMESTAMPTZ(3) NOT NULL,
    "country" TEXT,
    "country_source" TEXT,
    "language" TEXT,
    "language_source" TEXT,
    "content_hash" TEXT NOT NULL,
    "excerpt" TEXT,
    "state" TEXT NOT NULL DEFAULT 'new',
    "dismiss_reason" TEXT,
    "state_by_id" TEXT,
    "state_at" TIMESTAMPTZ(3),
    -- Set while the signal is saved or converted: the last user action on it.
    "kept_at" TIMESTAMPTZ(3),
    CONSTRAINT "signals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "signals_origin" CHECK ("first_origin" IN ('discovered','imported','webhook','manual')),
    CONSTRAINT "signals_type" CHECK ("type" IN ('hiring','expansion','funding','new_company','product_announcement','public_tender','buying_intent','technology_adoption')),
    CONSTRAINT "signals_title" CHECK (char_length("title") BETWEEN 1 AND 300),
    CONSTRAINT "signals_url" CHECK ("url" ~ '^https?://' AND char_length("url") <= 2048),
    CONSTRAINT "signals_excerpt" CHECK (char_length("excerpt") <= 2000),
    CONSTRAINT "signals_country" CHECK ("country" ~ '^[A-Z]{2}$'),
    CONSTRAINT "signals_language" CHECK ("language" ~ '^[a-z]{2,3}$'),
    CONSTRAINT "signals_value_sources" CHECK ("country_source" IN ('stated','entered') AND "language_source" IN ('stated','entered')),
    CONSTRAINT "signals_country_pair" CHECK (("country" IS NULL) = ("country_source" IS NULL)),
    CONSTRAINT "signals_language_pair" CHECK (("language" IS NULL) = ("language_source" IS NULL)),
    CONSTRAINT "signals_state" CHECK ("state" IN ('new','saved','dismissed')),
    CONSTRAINT "signals_dismiss_reason" CHECK ("dismiss_reason" IN ('role','industry','location','company_size','other')),
    CONSTRAINT "signals_dismiss_pair" CHECK (("state" = 'dismissed') = ("dismiss_reason" IS NOT NULL))
);

-- Every report of a signal: all later sources are kept beside the first origin.
CREATE TABLE "signal_sightings" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "signal_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "origin" TEXT NOT NULL,
    "external_id" TEXT,
    "url" TEXT NOT NULL,
    "retrieved_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "signal_sightings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "signal_sightings_origin" CHECK ("origin" IN ('discovered','imported','webhook','manual')),
    CONSTRAINT "signal_sightings_external_id" CHECK (char_length("external_id") BETWEEN 1 AND 200),
    CONSTRAINT "signal_sightings_url" CHECK ("url" ~ '^https?://' AND char_length("url") <= 2048)
);

CREATE TABLE "companies" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "first_origin" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "domain" TEXT,
    "country" TEXT,
    "country_source" TEXT,
    "language" TEXT,
    "language_source" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_activity_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "companies_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "companies_origin" CHECK ("first_origin" IN ('discovered','imported','webhook','manual')),
    CONSTRAINT "companies_name" CHECK (char_length("name") BETWEEN 1 AND 200),
    CONSTRAINT "companies_domain" CHECK ("domain" ~ '^[a-z0-9.-]{1,253}$'),
    CONSTRAINT "companies_country" CHECK ("country" ~ '^[A-Z]{2}$'),
    CONSTRAINT "companies_language" CHECK ("language" ~ '^[a-z]{2,3}$'),
    CONSTRAINT "companies_value_sources" CHECK ("country_source" IN ('stated','entered') AND "language_source" IN ('stated','entered')),
    CONSTRAINT "companies_country_pair" CHECK (("country" IS NULL) = ("country_source" IS NULL)),
    CONSTRAINT "companies_language_pair" CHECK (("language" IS NULL) = ("language_source" IS NULL))
);

CREATE TABLE "company_sources" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "origin" TEXT NOT NULL,
    "signal_id" UUID,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "company_sources_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "company_sources_origin" CHECK ("origin" IN ('discovered','imported','webhook','manual'))
);

CREATE TABLE "signal_companies" (
    "workspace_id" UUID NOT NULL,
    "signal_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "match_method" TEXT NOT NULL,
    "identity" TEXT NOT NULL,
    CONSTRAINT "signal_companies_pkey" PRIMARY KEY ("signal_id", "company_id"),
    CONSTRAINT "signal_companies_match" CHECK ("match_method" IN ('new','chosen','domain')),
    CONSTRAINT "signal_companies_identity" CHECK ("identity" IN ('confirmed','unconfirmed'))
);

-- The approved periods are the defaults and the maximums (owner, 2026-12-26).
CREATE TABLE "retention_settings" (
    "workspace_id" UUID NOT NULL,
    "excerpt_days" INTEGER NOT NULL DEFAULT 90,
    "signal_days" INTEGER NOT NULL DEFAULT 180,
    "kept_signal_months" INTEGER NOT NULL DEFAULT 24,
    "company_months" INTEGER NOT NULL DEFAULT 24,
    CONSTRAINT "retention_settings_pkey" PRIMARY KEY ("workspace_id"),
    CONSTRAINT "retention_settings_ranges" CHECK ("excerpt_days" BETWEEN 1 AND 90 AND "signal_days" BETWEEN 1 AND 180
      AND "kept_signal_months" BETWEEN 1 AND 24 AND "company_months" BETWEEN 1 AND 24)
);

CREATE UNIQUE INDEX "signal_sources_workspace_id_id_key" ON "signal_sources"("workspace_id", "id");
CREATE UNIQUE INDEX "signals_workspace_id_id_key" ON "signals"("workspace_id", "id");
CREATE INDEX "signals_workspace_id_dated_at_id_idx" ON "signals"("workspace_id", "dated_at", "id");
CREATE INDEX "signals_workspace_id_url_idx" ON "signals"("workspace_id", "url");
CREATE INDEX "signals_workspace_id_content_hash_idx" ON "signals"("workspace_id", "content_hash");
CREATE INDEX "signal_sightings_workspace_id_signal_id_idx" ON "signal_sightings"("workspace_id", "signal_id");
CREATE INDEX "signal_sightings_workspace_id_url_idx" ON "signal_sightings"("workspace_id", "url");
CREATE INDEX "signal_sightings_source_id_external_id_idx" ON "signal_sightings"("source_id", "external_id");
CREATE UNIQUE INDEX "companies_workspace_id_id_key" ON "companies"("workspace_id", "id");
CREATE UNIQUE INDEX "companies_workspace_id_domain_key" ON "companies"("workspace_id", "domain");
CREATE INDEX "companies_workspace_id_name_key_idx" ON "companies"("workspace_id", "name_key");
CREATE INDEX "company_sources_workspace_id_company_id_idx" ON "company_sources"("workspace_id", "company_id");
CREATE INDEX "signal_companies_workspace_id_company_id_idx" ON "signal_companies"("workspace_id", "company_id");

ALTER TABLE "signal_sources" ADD CONSTRAINT "signal_sources_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "signals" ADD CONSTRAINT "signals_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "companies" ADD CONSTRAINT "companies_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "retention_settings" ADD CONSTRAINT "retention_settings_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Composite keys: no row can point into another workspace.
ALTER TABLE "signal_sightings" ADD CONSTRAINT "signal_sightings_signal_fkey" FOREIGN KEY ("workspace_id", "signal_id") REFERENCES "signals"("workspace_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "signal_sightings" ADD CONSTRAINT "signal_sightings_source_fkey" FOREIGN KEY ("workspace_id", "source_id") REFERENCES "signal_sources"("workspace_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "company_sources" ADD CONSTRAINT "company_sources_company_fkey" FOREIGN KEY ("workspace_id", "company_id") REFERENCES "companies"("workspace_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "company_sources" ADD CONSTRAINT "company_sources_signal_fkey" FOREIGN KEY ("workspace_id", "signal_id") REFERENCES "signals"("workspace_id", "id") ON DELETE SET NULL ("signal_id") ON UPDATE CASCADE;
ALTER TABLE "signal_companies" ADD CONSTRAINT "signal_companies_signal_fkey" FOREIGN KEY ("workspace_id", "signal_id") REFERENCES "signals"("workspace_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "signal_companies" ADD CONSTRAINT "signal_companies_company_fkey" FOREIGN KEY ("workspace_id", "company_id") REFERENCES "companies"("workspace_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE FUNCTION keep_first_origin() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.first_origin IS DISTINCT FROM OLD.first_origin THEN
    RAISE EXCEPTION 'the first origin of a record cannot change';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER signals_first_origin BEFORE UPDATE ON signals FOR EACH ROW EXECUTE FUNCTION keep_first_origin();
CREATE TRIGGER companies_first_origin BEFORE UPDATE ON companies FOR EACH ROW EXECUTE FUNCTION keep_first_origin();

CREATE FUNCTION app_workspace_manager() RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS
  $$ SELECT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = app_workspace_id() AND user_id = app_user_id() AND role IN ('owner','admin')) $$;

-- Retention is the worker's only access to this data: it takes no row selection. Locked rows wait for the next run.
CREATE FUNCTION signal_purge_expired(p_batch integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_batch integer := greatest(1, least(coalesce(p_batch, 100), 1000));
  v_total integer := 0;
  v_count integer;
BEGIN
  UPDATE signals SET excerpt = NULL WHERE id IN (
    SELECT q.id FROM signals q LEFT JOIN retention_settings s ON s.workspace_id = q.workspace_id
    WHERE q.excerpt IS NOT NULL AND q.retrieved_at + make_interval(days => coalesce(s.excerpt_days, 90)) <= clock_timestamp()
    LIMIT v_batch FOR UPDATE OF q SKIP LOCKED);
  GET DIAGNOSTICS v_count = ROW_COUNT; v_total := v_total + v_count;

  DELETE FROM signals WHERE id IN (
    SELECT q.id FROM signals q LEFT JOIN retention_settings s ON s.workspace_id = q.workspace_id
    WHERE CASE WHEN q.kept_at IS NULL
      THEN q.dated_at + make_interval(days => coalesce(s.signal_days, 180))
      ELSE q.kept_at + make_interval(months => coalesce(s.kept_signal_months, 24)) END <= clock_timestamp()
    LIMIT v_batch FOR UPDATE OF q SKIP LOCKED);
  GET DIAGNOSTICS v_count = ROW_COUNT; v_total := v_total + v_count;

  DELETE FROM companies WHERE id IN (
    SELECT q.id FROM companies q LEFT JOIN retention_settings s ON s.workspace_id = q.workspace_id
    WHERE q.last_activity_at + make_interval(months => coalesce(s.company_months, 24)) <= clock_timestamp()
    LIMIT v_batch FOR UPDATE OF q SKIP LOCKED);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_total + v_count;
END $$;

REVOKE ALL ON FUNCTION keep_first_origin(), app_workspace_manager(), signal_purge_expired(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_workspace_manager() TO osp_app;
GRANT EXECUTE ON FUNCTION signal_purge_expired(integer) TO osp_worker;

GRANT SELECT, INSERT ON signal_sources, signal_sightings, company_sources, signal_companies TO osp_app;
GRANT SELECT, INSERT, DELETE ON signals, companies TO osp_app;
GRANT UPDATE (state, dismiss_reason, state_by_id, state_at, kept_at) ON signals TO osp_app;
GRANT UPDATE (last_activity_at) ON companies TO osp_app;
GRANT SELECT, INSERT ON retention_settings TO osp_app;
GRANT UPDATE (excerpt_days, signal_days, kept_signal_months, company_months) ON retention_settings TO osp_app;

ALTER TABLE signal_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE signal_sightings ENABLE ROW LEVEL SECURITY;
ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE signal_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE retention_settings ENABLE ROW LEVEL SECURITY;

-- Members read and triage; sources, retention settings and deletion are for Owners and Admins.
CREATE POLICY app_select ON signal_sources FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON signal_sources FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id() AND app_workspace_manager());
CREATE POLICY app_select ON signals FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON signals FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id());
CREATE POLICY app_update ON signals FOR UPDATE TO osp_app USING (workspace_id = app_workspace_id()) WITH CHECK (workspace_id = app_workspace_id());
CREATE POLICY app_delete ON signals FOR DELETE TO osp_app USING (workspace_id = app_workspace_id() AND app_workspace_manager());
CREATE POLICY app_select ON signal_sightings FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON signal_sightings FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id());
CREATE POLICY app_select ON companies FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON companies FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id());
CREATE POLICY app_update ON companies FOR UPDATE TO osp_app USING (workspace_id = app_workspace_id()) WITH CHECK (workspace_id = app_workspace_id());
CREATE POLICY app_delete ON companies FOR DELETE TO osp_app USING (workspace_id = app_workspace_id() AND app_workspace_manager());
CREATE POLICY app_select ON company_sources FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON company_sources FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id());
CREATE POLICY app_select ON signal_companies FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON signal_companies FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id());
-- Members need the periods to see when a signal expires; only Owners and Admins change them.
CREATE POLICY app_select ON retention_settings FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON retention_settings FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id() AND app_workspace_manager());
CREATE POLICY app_update ON retention_settings FOR UPDATE TO osp_app
  USING (workspace_id = app_workspace_id() AND app_workspace_manager()) WITH CHECK (workspace_id = app_workspace_id() AND app_workspace_manager());
