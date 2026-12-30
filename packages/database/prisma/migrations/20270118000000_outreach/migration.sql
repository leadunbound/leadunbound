-- P05. Only the synthetic mailbox exists. No credentials or live transport.
CREATE TABLE demo_mailboxes (
 workspace_id uuid PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE,
 connected boolean NOT NULL, spf boolean NOT NULL, dkim boolean NOT NULL, dmarc boolean NOT NULL,
 daily_limit int NOT NULL CHECK(daily_limit BETWEEN 1 AND 3),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE campaigns (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
 agent_id uuid NOT NULL UNIQUE, goal text NOT NULL, tone text NOT NULL, language text NOT NULL CHECK(language='en'),
 delays int[] NOT NULL CHECK(cardinality(delays) BETWEEN 1 AND 10 AND delays[1]=0 AND 24 <= ALL(delays[2:])),
 budget int NOT NULL CHECK(budget BETWEEN 1 AND 3),
 state text NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','active','paused','completed','cancelled')),
 activated_by text, UNIQUE(workspace_id,id),
 FOREIGN KEY(workspace_id,agent_id) REFERENCES agents(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE enrollments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, campaign_id uuid NOT NULL, contact_id uuid NOT NULL,
 address text NOT NULL, step int NOT NULL DEFAULT 1, due_at timestamptz DEFAULT now(), job_id uuid,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','scheduled','sending','delivery_unknown','blocked','completed','cancelled','unsubscribed')),
 reason text, UNIQUE(workspace_id,id), UNIQUE(campaign_id,contact_id),
 FOREIGN KEY(job_id,workspace_id) REFERENCES jobs(id,workspace_id) ON DELETE SET NULL (job_id),
 FOREIGN KEY(workspace_id,campaign_id) REFERENCES campaigns(workspace_id,id) ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,contact_id) REFERENCES contacts(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE message_drafts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, enrollment_id uuid NOT NULL,
 step int NOT NULL, version int NOT NULL, subject text NOT NULL, body text NOT NULL, evidence jsonb NOT NULL,
 author text NOT NULL, decision text NOT NULL DEFAULT 'pending' CHECK(decision IN ('pending','approved','rejected')),
 approved_domain text, decided_by text, decided_at timestamptz, hashes text[], key_id text,
 UNIQUE(workspace_id,id), UNIQUE(enrollment_id,step,version),
 FOREIGN KEY(workspace_id,enrollment_id) REFERENCES enrollments(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE outreach_attempts (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE, campaign_id uuid NOT NULL,
 -- Erasure removes the draft. The attempt stays for the daily limits and keeps the opt-out link working.
 draft_id uuid, suppress_hash text, key_id text, attempted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 outcome text NOT NULL CHECK(outcome IN ('sent','delivery_unknown','not_accepted','blocked')),
 mailbox_proof text CHECK(mailbox_proof IN ('found','not_accepted','unknown')), token_hash text UNIQUE, policy_version int, eligibility text NOT NULL, reasons text[] NOT NULL,
 FOREIGN KEY(workspace_id,draft_id) REFERENCES message_drafts(workspace_id,id) ON DELETE SET NULL (draft_id)
);
CREATE UNIQUE INDEX one_delivery ON outreach_attempts(draft_id) WHERE outcome IN ('sent','delivery_unknown');
CREATE INDEX outreach_budget ON outreach_attempts(workspace_id,attempted_at);
CREATE INDEX outreach_due ON enrollments(due_at) WHERE state='scheduled' AND job_id IS NULL;
ALTER TABLE demo_mailboxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE message_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE outreach_attempts ENABLE ROW LEVEL SECURITY;
CREATE POLICY managers ON demo_mailboxes TO osp_app USING(workspace_id=app_workspace_id() AND app_workspace_manager());
CREATE POLICY campaigns_read ON campaigns FOR SELECT TO osp_app USING(workspace_id=app_workspace_id());
CREATE POLICY campaigns_new ON campaigns FOR INSERT TO osp_app WITH CHECK(workspace_id=app_workspace_id() AND state='draft');
CREATE POLICY managers ON campaigns FOR UPDATE TO osp_app USING(workspace_id=app_workspace_id() AND app_workspace_manager());
CREATE POLICY enroll_read ON enrollments FOR SELECT TO osp_app USING(workspace_id=app_workspace_id());
CREATE POLICY enroll_new ON enrollments FOR INSERT TO osp_app WITH CHECK(workspace_id=app_workspace_id() AND state='queued');
CREATE POLICY managers ON enrollments FOR UPDATE TO osp_app USING(workspace_id=app_workspace_id() AND app_workspace_manager());
CREATE POLICY draft_read ON message_drafts FOR SELECT TO osp_app USING(workspace_id=app_workspace_id());
CREATE POLICY draft_new ON message_drafts FOR INSERT TO osp_app WITH CHECK(workspace_id=app_workspace_id() AND decision='pending' AND author=app_user_id());
CREATE POLICY draft_review ON message_drafts FOR UPDATE TO osp_app USING(workspace_id=app_workspace_id() AND app_workspace_manager() AND decision='pending')
 WITH CHECK(workspace_id=app_workspace_id() AND app_workspace_manager() AND decided_by=app_user_id() AND decision IN ('approved','rejected'));
CREATE POLICY managers ON outreach_attempts TO osp_app USING(workspace_id=app_workspace_id() AND app_workspace_manager());
GRANT SELECT, INSERT, UPDATE(connected,spf,dkim,dmarc,daily_limit) ON demo_mailboxes TO osp_app;
GRANT SELECT, INSERT, UPDATE(goal,tone,language,delays,budget,state,activated_by) ON campaigns TO osp_app;
GRANT SELECT, INSERT, UPDATE(state,reason,job_id,due_at,step) ON enrollments TO osp_app;
GRANT SELECT, INSERT, UPDATE(approved_domain,decision,decided_by,decided_at,hashes,key_id) ON message_drafts TO osp_app;
GRANT SELECT, UPDATE(outcome) ON outreach_attempts TO osp_app;

-- The scheduler only publishes a job reference. Delayed jobs never carry message text or permissions.
CREATE FUNCTION outreach_schedule() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r record; j uuid; n int:=0;
BEGIN
 FOR r IN SELECT e.*, c.activated_by FROM enrollments e JOIN campaigns c ON c.id=e.campaign_id
 WHERE c.state='active' AND e.state='scheduled' AND e.due_at<=now() AND e.job_id IS NULL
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
REVOKE ALL ON FUNCTION outreach_schedule() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outreach_schedule() TO osp_worker;

-- Return only the facts of a claimed job in the worker's current workspace.
CREATE FUNCTION outreach_claim(j uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE w uuid:=app_workspace_id(); payload jsonb;
BEGIN
 PERFORM id FROM workspaces WHERE id=w FOR UPDATE;
 SELECT jsonb_build_object(
 'retry',q.attempts>1,'draft',d.id,'subject',d.subject,'body',d.body,'email',p.email,'address',e.address,
 'approved',d.decision='approved' AND EXISTS(SELECT FROM memberships WHERE workspace_id=w AND user_id=d.decided_by AND role IN ('owner','admin')),
 'active',EXISTS(SELECT FROM memberships WHERE workspace_id=w AND user_id=c.activated_by AND role IN ('owner','admin')),
 'sender',m.connected AND m.spf AND m.dkim AND m.dmarc,
 'retained',p.collected_at+make_interval(months=>coalesce(s.contact_months,12))>clock_timestamp() AND EXISTS(SELECT FROM processing_records WHERE workspace_id=w AND contact_id=p.id),
 'reviewed',l.state='approved' AND p.verification<>'bounced',
 'duplicate',EXISTS(SELECT FROM outreach_attempts a JOIN message_drafts x ON x.id=a.draft_id JOIN enrollments y ON y.id=x.enrollment_id
 WHERE a.workspace_id=w AND a.outcome IN ('sent','delivery_unknown') AND y.address=e.address AND (y.id<>e.id OR x.step>=e.step OR a.attempted_at>clock_timestamp()-interval '24 hours')),
 'limit',m.daily_limit,'budget',c.budget,'days',floor(extract(epoch FROM now()-m.created_at)/86400),
 'used',(SELECT count(*) FROM outreach_attempts WHERE workspace_id=w AND outcome IN ('sent','delivery_unknown') AND attempted_at>clock_timestamp()-interval '24 hours'),
 'campaignUsed',(SELECT count(*) FROM outreach_attempts a WHERE a.workspace_id=w AND a.campaign_id=c.id AND a.outcome IN ('sent','delivery_unknown') AND a.attempted_at>clock_timestamp()-interval '24 hours'),
 'blocklist',CASE WHEN d.key_id IS NULL OR coalesce(cardinality(d.hashes),0)<2 OR d.approved_domain IS DISTINCT FROM company.domain OR EXISTS(SELECT FROM suppression_entries WHERE workspace_id=w AND key_id<>d.key_id) THEN 'unavailable'
 WHEN EXISTS(SELECT FROM suppression_entries WHERE workspace_id=w AND hash=ANY(d.hashes)) THEN 'blocked' ELSE 'clear' END,
 'jurisdiction',p.country,'policy',CASE WHEN pol.id IS NOT NULL THEN jsonb_build_object('id',pol.id,'version',pol.version,'permittedBases',pol.permitted_bases,'consentEvidenceRequired',pol.consent_evidence_required,'reviewedOn',pol.reviewed_on) END,
 'permission',CASE WHEN perm.id IS NOT NULL THEN jsonb_build_object('policyId',perm.policy_id,'basis',perm.basis,'consentEvidence',perm.consent_evidence_id IS NOT NULL,'withdrawnAt',perm.withdrawn_at,'voidedAt',perm.voided_at,'expiresAt',perm.expires_at) END
 ) INTO payload FROM enrollments e JOIN campaigns c ON c.id=e.campaign_id JOIN contacts p ON p.id=e.contact_id
 JOIN jobs q ON q.id=e.job_id AND q.workspace_id=w AND q.type='outreach.demo' AND q.status='running'
 LEFT JOIN companies company ON company.id=p.company_id AND company.workspace_id=w
 LEFT JOIN demo_mailboxes m ON m.workspace_id=w LEFT JOIN retention_settings s ON s.workspace_id=w LEFT JOIN lead_reviews l ON l.contact_id=p.id
 JOIN LATERAL (SELECT * FROM message_drafts WHERE enrollment_id=e.id AND step=e.step ORDER BY version DESC LIMIT 1) d ON true
 LEFT JOIN LATERAL (SELECT * FROM eligibility_policies WHERE workspace_id=w AND jurisdiction=p.country AND channel='email' ORDER BY version DESC LIMIT 1) pol ON true
 LEFT JOIN LATERAL (SELECT * FROM contact_permissions WHERE workspace_id=w AND contact_id=p.id AND channel='email' ORDER BY decided_at DESC,id DESC LIMIT 1) perm ON true
 WHERE e.workspace_id=w AND e.job_id=j AND e.state='scheduled' AND (c.state='active' OR q.attempts>1) AND e.due_at<=now() FOR UPDATE OF e,p;
 IF payload IS NOT NULL THEN UPDATE enrollments SET state='sending' WHERE workspace_id=w AND job_id=j; END IF;
 RETURN payload;
END $$;
REVOKE ALL ON FUNCTION outreach_claim(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outreach_claim(uuid) TO osp_worker;

CREATE FUNCTION outreach_finish(j uuid, d uuid, result text, proof text, token text, verdict text, reasons text[], policy int)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE e enrollments; c campaigns; next_state text;
BEGIN
 SELECT * INTO STRICT e FROM enrollments WHERE workspace_id=app_workspace_id() AND job_id=j AND state='sending' FOR UPDATE;
 SELECT * INTO STRICT c FROM campaigns WHERE id=e.campaign_id;
 INSERT INTO outreach_attempts(id,workspace_id,campaign_id,draft_id,suppress_hash,key_id,outcome,mailbox_proof,token_hash,policy_version,eligibility,reasons)
 SELECT j,e.workspace_id,c.id,m.id,m.hashes[1],m.key_id,result,proof,token,policy,verdict,reasons FROM message_drafts m WHERE m.id=d AND m.enrollment_id=e.id AND m.step=e.step;
 IF NOT FOUND THEN RAISE EXCEPTION 'wrong draft'; END IF;
 next_state:=CASE WHEN result='sent' THEN CASE WHEN e.step=cardinality(c.delays) THEN 'completed' ELSE 'scheduled' END
 WHEN result='blocked' AND reasons[1]='budget' THEN 'scheduled' ELSE result END;
 UPDATE enrollments SET state=next_state,reason=CASE WHEN result='blocked' THEN reasons[1] END,job_id=NULL,
 step=e.step+CASE WHEN result='sent' THEN 1 ELSE 0 END,
 due_at=CASE WHEN next_state='scheduled' THEN clock_timestamp()+CASE WHEN result='sent' THEN make_interval(hours=>c.delays[e.step+1]) ELSE interval '1 hour' END END
 WHERE id=e.id;
 IF result='delivery_unknown' OR reasons[1]='sender' THEN UPDATE campaigns SET state='paused' WHERE id=c.id;
 ELSIF NOT EXISTS(SELECT FROM enrollments WHERE campaign_id=c.id AND state NOT IN ('completed','cancelled','unsubscribed')) THEN
 UPDATE campaigns SET state='completed' WHERE id=c.id; END IF;
 INSERT INTO audit_logs(id,workspace_id,action,target_type,target_id) VALUES(gen_random_uuid(),e.workspace_id,'outreach.'||result,'draft',d::text);
END $$;
REVOKE ALL ON FUNCTION outreach_finish(uuid,uuid,text,text,text,text,text[],int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outreach_finish(uuid,uuid,text,text,text,text,text[],int) TO osp_worker;

-- Capability lookup never returns an address. Suppress the approved address even after a contact edit.
CREATE FUNCTION outreach_optout(h text, apply_change boolean) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE w uuid; r record;
BEGIN
 SELECT workspace_id INTO w FROM outreach_attempts WHERE token_hash=h AND outcome IN ('sent','delivery_unknown');
 IF w IS NULL THEN RETURN false; END IF;
 IF NOT apply_change THEN RETURN true; END IF;
 PERFORM id FROM workspaces WHERE id=w FOR UPDATE;
 SELECT a.id,a.suppress_hash,a.key_id,e.address INTO r FROM outreach_attempts a
 LEFT JOIN message_drafts d ON d.id=a.draft_id LEFT JOIN enrollments e ON e.id=d.enrollment_id WHERE a.token_hash=h AND a.workspace_id=w;
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO suppression_entries(id,workspace_id,kind,hash,key_id,created_by_id)
 VALUES(gen_random_uuid(),w,'email',r.suppress_hash,r.key_id,'unsubscribe') ON CONFLICT DO NOTHING;
 IF FOUND THEN INSERT INTO audit_logs(id,workspace_id,action,target_type,target_id) VALUES(gen_random_uuid(),w,'contact.suppressed','delivery',r.id::text); END IF;
 UPDATE enrollments SET state='unsubscribed',job_id=NULL WHERE workspace_id=w AND address=r.address AND state NOT IN ('cancelled','unsubscribed');
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION outreach_optout(text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outreach_optout(text,boolean) TO osp_app;

CREATE TABLE outreach_proposals (
 task_id uuid PRIMARY KEY, workspace_id uuid NOT NULL, campaign_id uuid NOT NULL, contact_id uuid NOT NULL, step int NOT NULL,
 fingerprint text NOT NULL,
 FOREIGN KEY(task_id,workspace_id) REFERENCES ai_tasks(id,workspace_id) ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,campaign_id) REFERENCES campaigns(workspace_id,id) ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,contact_id) REFERENCES contacts(workspace_id,id) ON DELETE CASCADE
);
ALTER TABLE outreach_proposals ENABLE ROW LEVEL SECURITY;
CREATE POLICY managers ON outreach_proposals TO osp_app USING(workspace_id=app_workspace_id() AND app_workspace_manager());
GRANT SELECT, INSERT ON outreach_proposals TO osp_app;
