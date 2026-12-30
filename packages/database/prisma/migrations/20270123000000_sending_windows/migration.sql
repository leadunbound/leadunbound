-- G15: when a workspace may send. Monday to Friday, 09:00 to 17:00 by default, by the clock of the time zone the
-- workspace configures. A workspace without one sends nothing (ELIGIBILITY.md: unknown denies).
CREATE TABLE sending_windows (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  timezone text NOT NULL CHECK (char_length(timezone) <= 100),
  days int[] NOT NULL DEFAULT '{1,2,3,4,5}' CHECK (cardinality(days) BETWEEN 1 AND 7 AND days <@ ARRAY[1,2,3,4,5,6,7]),
  opens time NOT NULL DEFAULT '09:00',
  closes time NOT NULL DEFAULT '17:00',
  CHECK (opens < closes)
);
ALTER TABLE sending_windows ENABLE ROW LEVEL SECURITY;
CREATE POLICY members_read ON sending_windows FOR SELECT TO osp_app USING (workspace_id = app_workspace_id());
CREATE POLICY managers_add ON sending_windows FOR INSERT TO osp_app WITH CHECK (workspace_id = app_workspace_id() AND app_workspace_manager());
CREATE POLICY managers_change ON sending_windows FOR UPDATE TO osp_app
  USING (workspace_id = app_workspace_id() AND app_workspace_manager()) WITH CHECK (workspace_id = app_workspace_id() AND app_workspace_manager());
GRANT SELECT, INSERT, UPDATE (timezone, days, opens, closes) ON sending_windows TO osp_app;

CREATE FUNCTION sending_window_zone() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.timezone) THEN
    RAISE EXCEPTION 'unknown time zone' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sending_windows_zone BEFORE INSERT OR UPDATE ON sending_windows FOR EACH ROW EXECUTE FUNCTION sending_window_zone();

-- Whether a moment is inside the workspace's window. Daylight saving follows from the time zone.
CREATE FUNCTION window_open(p_workspace uuid, p_moment timestamptz) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM sending_windows w WHERE w.workspace_id = p_workspace
    AND extract(isodow FROM p_moment AT TIME ZONE w.timezone)::int = ANY (w.days)
    AND (p_moment AT TIME ZONE w.timezone)::time >= w.opens AND (p_moment AT TIME ZONE w.timezone)::time < w.closes)
$$;
REVOKE ALL ON FUNCTION window_open(uuid, timestamptz) FROM PUBLIC;

-- The send guard's question, for the workspace in context only.
CREATE FUNCTION send_window_open() RETURNS boolean LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$ SELECT window_open(app_workspace_id(), clock_timestamp()) $$;
REVOKE ALL ON FUNCTION send_window_open() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION send_window_open() TO osp_app, osp_worker;

-- As in P05; nothing is queued while the window is closed, so it goes out when the window opens.
CREATE OR REPLACE FUNCTION outreach_schedule() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r record; j uuid; n int:=0;
BEGIN
 FOR r IN SELECT e.*, c.activated_by FROM enrollments e JOIN campaigns c ON c.id=e.campaign_id
 WHERE c.state='active' AND e.state='scheduled' AND e.due_at<=now() AND e.job_id IS NULL AND window_open(e.workspace_id, now())
 ORDER BY e.due_at LIMIT 20 FOR UPDATE OF e SKIP LOCKED LOOP
   j:=gen_random_uuid();
   INSERT INTO jobs(id,workspace_id,type,idempotency_key,created_by_id,updated_at)
   VALUES(j,r.workspace_id,'outreach.demo',j::text,r.activated_by,now());
   INSERT INTO job_outbox(job_id,workspace_id) VALUES(j,r.workspace_id);
   UPDATE enrollments SET job_id=j WHERE id=r.id;
   n:=n+1;
 END LOOP;
 RETURN n;
END $$;

-- As in P06; a message stopped by the window stays scheduled and the campaign stays active.
CREATE OR REPLACE FUNCTION outreach_finish(j uuid, d uuid, result text, proof text, token text, verdict text, reasons text[], policy int)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE e enrollments; c campaigns; next_state text;
BEGIN
 SELECT * INTO STRICT e FROM enrollments WHERE workspace_id=app_workspace_id() AND job_id=j AND state='sending' FOR UPDATE;
 SELECT * INTO STRICT c FROM campaigns WHERE id=e.campaign_id;
 INSERT INTO outreach_attempts(id,workspace_id,campaign_id,draft_id,suppress_hash,key_id,outcome,mailbox_proof,token_hash,policy_version,eligibility,reasons)
 SELECT j,e.workspace_id,c.id,m.id,m.hashes[1],m.key_id,result,proof,token,policy,verdict,reasons FROM message_drafts m WHERE m.id=d AND m.enrollment_id=e.id AND m.step=e.step;
 IF NOT FOUND THEN RAISE EXCEPTION 'wrong draft'; END IF;
 next_state:=CASE WHEN result='sent' THEN CASE WHEN e.step=cardinality(c.delays) THEN 'completed' ELSE 'scheduled' END
 WHEN result='blocked' AND reasons[1] IN ('budget','sending_window') THEN 'scheduled' ELSE result END;
 UPDATE enrollments SET state=next_state,reason=CASE WHEN result='blocked' THEN reasons[1] END,job_id=NULL,
 step=e.step+CASE WHEN result='sent' THEN 1 ELSE 0 END,
 due_at=CASE WHEN next_state='scheduled' THEN clock_timestamp()+CASE WHEN result='sent' THEN make_interval(hours=>c.delays[e.step+1])
   WHEN reasons[1]='sending_window' THEN interval '0' ELSE interval '1 hour' END END
 WHERE id=e.id;
 IF result='delivery_unknown' OR reasons[1] IN ('sender','inbox_unavailable') THEN UPDATE campaigns SET state='paused' WHERE id=c.id;
 ELSIF NOT EXISTS(SELECT FROM enrollments WHERE campaign_id=c.id AND state NOT IN ('completed','cancelled','unsubscribed','replied','bounced')) THEN
 UPDATE campaigns SET state='completed' WHERE id=c.id; END IF;
 INSERT INTO audit_logs(id,workspace_id,action,target_type,target_id) VALUES(gen_random_uuid(),e.workspace_id,'outreach.'||result,'draft',d::text);
END $$;
