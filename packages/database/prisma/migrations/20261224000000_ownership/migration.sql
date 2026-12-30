CREATE TABLE "ownership_offers" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "user_id" TEXT NOT NULL,
    "created_by_id" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "accepted_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ownership_offers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "operator_audit" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "operator" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "workspace_id" UUID NOT NULL,
    "user_id" TEXT NOT NULL,
    "reason" TEXT NOT NULL,

    CONSTRAINT "operator_audit_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ownership_offers_workspace_id_user_id_idx" ON "ownership_offers"("workspace_id", "user_id");

CREATE INDEX "ownership_offers_workspace_id_created_by_id_idx" ON "ownership_offers"("workspace_id", "created_by_id");

ALTER TABLE "ownership_offers" ADD CONSTRAINT "ownership_offers_workspace_id_user_id_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "memberships"("workspace_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ownership_offers" ADD CONSTRAINT "ownership_offers_workspace_id_created_by_id_fkey" FOREIGN KEY ("workspace_id", "created_by_id") REFERENCES "memberships"("workspace_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

GRANT SELECT, INSERT, UPDATE ON ownership_offers TO osp_app;

REVOKE UPDATE, DELETE ON users FROM osp_app;
GRANT UPDATE (name, email, email_verified, image, created_at, updated_at) ON users TO osp_app;

UPDATE invitations i SET revoked_at = CURRENT_TIMESTAMP
WHERE i.accepted_at IS NULL AND i.revoked_at IS NULL AND (
  i.role = 'owner' OR NOT EXISTS (
    SELECT 1 FROM memberships m
    WHERE m.workspace_id = i.workspace_id AND m.user_id = i.created_by_id
      AND (m.role = 'owner' OR (m.role = 'admin' AND i.role = 'member'))));

ALTER TABLE ownership_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE operator_audit ENABLE ROW LEVEL SECURITY;

CREATE POLICY app_select ON ownership_offers FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY app_insert ON ownership_offers FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id());
CREATE POLICY app_update ON ownership_offers FOR UPDATE TO osp_app
  USING (workspace_id = app_workspace_id()) WITH CHECK (workspace_id = app_workspace_id());

CREATE FUNCTION guard_owner_membership() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF current_user = 'osp_app' THEN
    IF TG_OP = 'UPDATE' AND (NEW.user_id <> OLD.user_id OR NEW.workspace_id <> OLD.workspace_id) THEN
      RAISE EXCEPTION 'a membership cannot be moved' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP <> 'INSERT' AND OLD.role = 'owner' AND OLD.user_id IS DISTINCT FROM app_user_id() THEN
      RAISE EXCEPTION 'another owner cannot be changed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP <> 'DELETE' AND NEW.role = 'owner' AND NEW.user_id IS DISTINCT FROM app_user_id() THEN
      RAISE EXCEPTION 'ownership is taken only by its recipient' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP <> 'DELETE' AND NEW.role = 'owner' THEN
      UPDATE workspaces SET id = id WHERE id = NEW.workspace_id;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER memberships_guard_owner BEFORE INSERT OR UPDATE OR DELETE ON memberships
  FOR EACH ROW EXECUTE FUNCTION guard_owner_membership();

CREATE FUNCTION guard_shared_workspace_delete() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF current_user = 'osp_app' AND EXISTS (
    SELECT 1 FROM memberships m WHERE m.workspace_id = OLD.id AND m.role = 'owner' AND m.user_id IS DISTINCT FROM app_user_id()
  ) THEN
    RAISE EXCEPTION 'a workspace with other owners cannot be deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END $$;

CREATE TRIGGER workspaces_guard_shared_delete BEFORE DELETE ON workspaces
  FOR EACH ROW EXECUTE FUNCTION guard_shared_workspace_delete();

CREATE FUNCTION require_workspace_owner() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE workspaces SET id = id WHERE id = OLD.workspace_id;
  IF FOUND AND NOT EXISTS (SELECT 1 FROM memberships WHERE workspace_id = OLD.workspace_id AND role = 'owner') THEN
    RAISE EXCEPTION 'a workspace must keep at least one owner' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION require_workspace_owner() FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_owner_membership() FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_shared_workspace_delete() FROM PUBLIC;

CREATE CONSTRAINT TRIGGER memberships_keep_owner AFTER UPDATE OR DELETE ON memberships
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.role = 'owner') EXECUTE FUNCTION require_workspace_owner();
