-- P06. Replies and bounces of the local test mailbox. No mail credential is stored here.
ALTER TABLE enrollments DROP CONSTRAINT enrollments_state_check;
ALTER TABLE enrollments ADD CONSTRAINT enrollments_state_check
 CHECK(state IN ('queued','scheduled','sending','delivery_unknown','blocked','completed','cancelled','unsubscribed','replied','bounced'));
-- Reports are read from the attempts, which outlive an erased contact.
ALTER TABLE outreach_attempts ADD COLUMN replied_at timestamptz, ADD COLUMN bounced_at timestamptz, ADD COLUMN unsubscribed_at timestamptz;

CREATE TABLE inbox_cursor (mailbox text PRIMARY KEY, uid_validity text NOT NULL, last_uid bigint NOT NULL);
CREATE TABLE conversations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, enrollment_id uuid NOT NULL, contact_id uuid NOT NULL,
 address text NOT NULL,
 label text NOT NULL CHECK(label IN ('interested','not_interested','unsubscribe','neutral','out_of_office','bounce','uncertain')),
 label_source text NOT NULL DEFAULT 'rule' CHECK(label_source IN ('rule','ai','person')),
 -- Until a person decides, no campaign writes to this address (N18).
 held boolean NOT NULL,
 last_message_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,id), UNIQUE(workspace_id,enrollment_id),
 FOREIGN KEY(workspace_id,enrollment_id) REFERENCES enrollments(workspace_id,id) ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,contact_id) REFERENCES contacts(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX conversations_held ON conversations(workspace_id,address) WHERE held;
CREATE TABLE inbox_messages (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, conversation_id uuid NOT NULL,
 direction text NOT NULL CHECK(direction IN ('in','out')),
 message_id text NOT NULL CHECK(char_length(message_id) <= 998),
 subject text NOT NULL CHECK(char_length(subject) <= 500), body text NOT NULL CHECK(char_length(body) <= 20000),
 at timestamptz NOT NULL DEFAULT now(),
 send_state text CHECK(send_state IN ('queued','sent','delivery_unknown','blocked')), reason text, author text, job_id uuid,
 UNIQUE(workspace_id,message_id),
 FOREIGN KEY(workspace_id,conversation_id) REFERENCES conversations(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX inbox_messages_thread ON inbox_messages(conversation_id,at);
ALTER TABLE inbox_cursor ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE inbox_messages ENABLE ROW LEVEL SECURITY;
-- A conversation that asked to stop would tell a Member who is on the blocklist (ELIGIBILITY.md).
CREATE POLICY conversations_read ON conversations FOR SELECT TO osp_app
 USING(workspace_id=app_workspace_id() AND (label<>'unsubscribe' OR app_workspace_manager()));
CREATE POLICY conversations_change ON conversations FOR UPDATE TO osp_app
 USING(workspace_id=app_workspace_id() AND app_workspace_manager()) WITH CHECK(workspace_id=app_workspace_id() AND app_workspace_manager());
CREATE POLICY messages_read ON inbox_messages FOR SELECT TO osp_app
 USING(workspace_id=app_workspace_id() AND EXISTS(SELECT FROM conversations c WHERE c.id=conversation_id));
CREATE POLICY messages_send ON inbox_messages FOR INSERT TO osp_app
 WITH CHECK(workspace_id=app_workspace_id() AND app_workspace_manager() AND direction='out' AND send_state='queued' AND author=app_user_id());
GRANT SELECT, UPDATE(label,label_source,held) ON conversations TO osp_app;
GRANT SELECT, INSERT ON inbox_messages TO osp_app;

-- Binds an AI task to the message it was asked about, so its answer cannot be applied to another.
CREATE TABLE inbox_proposals (
 task_id uuid PRIMARY KEY, workspace_id uuid NOT NULL, conversation_id uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('classify','reply')),
 message_id uuid NOT NULL,
 FOREIGN KEY(workspace_id,conversation_id) REFERENCES conversations(workspace_id,id) ON DELETE CASCADE
);
ALTER TABLE inbox_proposals ENABLE ROW LEVEL SECURITY;
CREATE POLICY proposals_manage ON inbox_proposals TO osp_app
 USING(workspace_id=app_workspace_id() AND app_workspace_manager()) WITH CHECK(workspace_id=app_workspace_id() AND app_workspace_manager());
GRANT SELECT, INSERT ON inbox_proposals TO osp_app;

CREATE FUNCTION inbox_cursor_get(box text) RETURNS TABLE(uid_validity text, last_uid bigint) LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$ SELECT c.uid_validity, c.last_uid FROM inbox_cursor c WHERE c.mailbox=box $$;
CREATE FUNCTION inbox_cursor_set(box text, validity text, uid bigint) RETURNS void LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
 INSERT INTO inbox_cursor VALUES(box,validity,uid) ON CONFLICT(mailbox) DO UPDATE SET uid_validity=excluded.uid_validity,last_uid=excluded.last_uid $$;

-- One inbound message: dedupe, match, stop what is pending, block on a stop request, record. It finds its workspace
-- from what was sent, so the worker passes no workspace and reads no tenant table.
-- m: messageId, from, subject, body, refs (our ids found in the thread headers), label, stop, bounce, permanent, own.
CREATE FUNCTION inbox_ingest(m jsonb) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE refs uuid[]:=ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(m->'refs'));
 addr text:=lower(m->>'from'); ids uuid[]; spaces int; t record; conv uuid; n int:=0;
 bounced boolean:=(m->>'bounce')::boolean; stop boolean:=(m->>'stop')::boolean; label text:=m->>'label';
BEGIN
 -- A copy of our own message in the mailbox proves the server accepted it.
 IF (m->>'own')::boolean THEN
   UPDATE outreach_attempts SET mailbox_proof='found' WHERE draft_id=ANY(refs) AND outcome='delivery_unknown';
   FOR t IN UPDATE inbox_messages SET send_state='sent' WHERE id=ANY(refs) AND send_state='delivery_unknown' RETURNING job_id LOOP
     UPDATE outreach_attempts SET outcome='sent',mailbox_proof='found' WHERE id=t.job_id AND outcome='delivery_unknown';
   END LOOP;
   RETURN 0;
 END IF;
 ids:=ARRAY(SELECT a.id FROM outreach_attempts a WHERE a.draft_id=ANY(refs) AND a.outcome IN ('sent','delivery_unknown'));
 IF cardinality(ids)=0 THEN
   ids:=ARRAY(SELECT a.id FROM outreach_attempts a JOIN message_drafts d ON d.id=a.draft_id JOIN enrollments e ON e.id=d.enrollment_id
     WHERE e.address=addr AND a.outcome IN ('sent','delivery_unknown'));
 END IF;
 SELECT count(DISTINCT workspace_id) INTO spaces FROM outreach_attempts WHERE id=ANY(ids);
 FOR t IN SELECT DISTINCT ON (a.workspace_id) a.workspace_id, e.id AS enrollment_id, e.contact_id, e.address, e.campaign_id, a.suppress_hash, a.key_id
   FROM outreach_attempts a JOIN message_drafts d ON d.id=a.draft_id JOIN enrollments e ON e.id=d.enrollment_id
   WHERE a.id=ANY(ids) ORDER BY a.workspace_id, a.attempted_at DESC LOOP
   PERFORM id FROM workspaces WHERE id=t.workspace_id FOR UPDATE;
   CONTINUE WHEN EXISTS(SELECT FROM inbox_messages WHERE workspace_id=t.workspace_id AND message_id=m->>'messageId');
   INSERT INTO conversations AS c(workspace_id,enrollment_id,contact_id,address,label,held)
     VALUES(t.workspace_id,t.enrollment_id,t.contact_id,t.address,label,label NOT IN ('unsubscribe','bounce'))
     ON CONFLICT(workspace_id,enrollment_id) DO UPDATE SET label=excluded.label,label_source='rule',last_message_at=now(),
       held=CASE WHEN excluded.label='unsubscribe' THEN false ELSE c.held OR excluded.held END
     RETURNING id INTO conv;
   -- Without a thread reference the sender's address may belong to several workspaces: none of them gets the text.
   INSERT INTO inbox_messages(workspace_id,conversation_id,direction,message_id,subject,body)
     VALUES(t.workspace_id,conv,'in',m->>'messageId',CASE WHEN spaces=1 THEN m->>'subject' ELSE '' END,CASE WHEN spaces=1 THEN m->>'body' ELSE '' END);
   UPDATE enrollments SET state=CASE WHEN bounced THEN 'bounced' ELSE 'replied' END,job_id=NULL
     WHERE workspace_id=t.workspace_id AND address=t.address AND state IN ('queued','scheduled','sending','blocked','delivery_unknown','completed');
   UPDATE outreach_attempts a SET replied_at=CASE WHEN bounced THEN a.replied_at ELSE coalesce(a.replied_at,now()) END,
     bounced_at=CASE WHEN bounced THEN coalesce(a.bounced_at,now()) ELSE a.bounced_at END,
     unsubscribed_at=CASE WHEN stop THEN coalesce(a.unsubscribed_at,now()) ELSE a.unsubscribed_at END
     WHERE a.id=ANY(ids) AND a.workspace_id=t.workspace_id;
   IF stop AND t.suppress_hash IS NOT NULL THEN
     INSERT INTO suppression_entries(id,workspace_id,kind,hash,key_id,created_by_id)
       VALUES(gen_random_uuid(),t.workspace_id,'email',t.suppress_hash,t.key_id,'reply') ON CONFLICT DO NOTHING;
     IF FOUND THEN INSERT INTO audit_logs(id,workspace_id,action,target_type,target_id) VALUES(gen_random_uuid(),t.workspace_id,'contact.suppressed','conversation',conv::text); END IF;
     UPDATE enrollments SET state='unsubscribed',job_id=NULL WHERE workspace_id=t.workspace_id AND address=t.address AND state<>'cancelled';
   END IF;
   IF bounced AND (m->>'permanent')::boolean THEN
     UPDATE contacts SET verification='bounced' WHERE workspace_id=t.workspace_id AND id=t.contact_id;
     -- A permanent bounce pauses the campaign (ELIGIBILITY.md: bounces pause automatically).
     UPDATE campaigns SET state='paused' WHERE id=t.campaign_id AND state='active';
   END IF;
   UPDATE campaigns c SET state='completed' WHERE c.workspace_id=t.workspace_id AND c.state='active'
     AND NOT EXISTS(SELECT FROM enrollments e WHERE e.campaign_id=c.id AND e.state NOT IN ('completed','cancelled','unsubscribed','replied','bounced'));
   INSERT INTO audit_logs(id,workspace_id,action,target_type,target_id)
     VALUES(gen_random_uuid(),t.workspace_id,CASE WHEN bounced THEN 'inbound.bounce' ELSE 'inbound.reply' END,'conversation',conv::text);
   n:=n+1;
 END LOOP;
 RETURN n;
END $$;

-- The send guard's question for a claimed job: is this address waiting for a person?
CREATE FUNCTION outreach_held(j uuid) RETURNS boolean LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT FROM enrollments e JOIN conversations c ON c.workspace_id=e.workspace_id AND c.address=e.address
   WHERE e.workspace_id=app_workspace_id() AND e.job_id=j AND c.held) $$;

-- A reply written by a person. The same facts as a campaign message, read in the sending transaction.
CREATE FUNCTION reply_claim(j uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE w uuid:=app_workspace_id(); payload jsonb;
BEGIN
 PERFORM id FROM workspaces WHERE id=w FOR UPDATE;
 SELECT jsonb_build_object(
 'retry',q.attempts>1,'message',x.id,'subject',x.subject,'body',x.body,'email',p.email,'address',c.address,
 'thread',(SELECT coalesce(jsonb_agg(r.message_id ORDER BY r.at),'[]'::jsonb) FROM inbox_messages r WHERE r.conversation_id=c.id AND r.direction='in'),
 'approved',EXISTS(SELECT FROM memberships WHERE workspace_id=w AND user_id=x.author AND role IN ('owner','admin')),
 'sender',m.connected AND m.spf AND m.dkim AND m.dmarc,
 'retained',p.collected_at+make_interval(months=>coalesce(s.contact_months,12))>clock_timestamp() AND EXISTS(SELECT FROM processing_records WHERE workspace_id=w AND contact_id=p.id),
 'bounced',p.verification='bounced','limit',m.daily_limit,'days',floor(extract(epoch FROM now()-m.created_at)/86400),
 'used',(SELECT count(*) FROM outreach_attempts WHERE workspace_id=w AND outcome IN ('sent','delivery_unknown') AND attempted_at>clock_timestamp()-interval '24 hours'),
 'blocklist',CASE WHEN d.key_id IS NULL OR d.approved_domain IS DISTINCT FROM company.domain OR EXISTS(SELECT FROM suppression_entries WHERE workspace_id=w AND key_id<>d.key_id) THEN 'unavailable'
 WHEN EXISTS(SELECT FROM suppression_entries WHERE workspace_id=w AND hash=ANY(d.hashes)) THEN 'blocked' ELSE 'clear' END,
 'jurisdiction',p.country,'policy',CASE WHEN pol.id IS NOT NULL THEN jsonb_build_object('id',pol.id,'version',pol.version,'permittedBases',pol.permitted_bases,'consentEvidenceRequired',pol.consent_evidence_required,'reviewedOn',pol.reviewed_on) END,
 'permission',CASE WHEN perm.id IS NOT NULL THEN jsonb_build_object('policyId',perm.policy_id,'basis',perm.basis,'consentEvidence',perm.consent_evidence_id IS NOT NULL,'withdrawnAt',perm.withdrawn_at,'voidedAt',perm.voided_at,'expiresAt',perm.expires_at) END
 ) INTO payload FROM inbox_messages x
 JOIN jobs q ON q.id=x.job_id AND q.workspace_id=w AND q.type='outreach.reply' AND q.status='running'
 JOIN conversations c ON c.id=x.conversation_id JOIN contacts p ON p.id=c.contact_id
 LEFT JOIN companies company ON company.id=p.company_id AND company.workspace_id=w
 LEFT JOIN demo_mailboxes m ON m.workspace_id=w LEFT JOIN retention_settings s ON s.workspace_id=w
 -- The approved campaign message this conversation answers carries the screened hashes.
 LEFT JOIN LATERAL (SELECT * FROM message_drafts WHERE enrollment_id=c.enrollment_id AND decision='approved' ORDER BY decided_at DESC LIMIT 1) d ON true
 LEFT JOIN LATERAL (SELECT * FROM eligibility_policies WHERE workspace_id=w AND jurisdiction=p.country AND channel='email' ORDER BY version DESC LIMIT 1) pol ON true
 LEFT JOIN LATERAL (SELECT * FROM contact_permissions WHERE workspace_id=w AND contact_id=p.id AND channel='email' ORDER BY decided_at DESC,id DESC LIMIT 1) perm ON true
 WHERE x.workspace_id=w AND x.job_id=j AND x.send_state='queued' FOR UPDATE OF x,p;
 RETURN payload;
END $$;

CREATE FUNCTION reply_finish(j uuid, result text, proof text, token text, verdict text, reasons text[], policy int)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE x inbox_messages; c conversations; e enrollments; h text; k text;
BEGIN
 SELECT * INTO STRICT x FROM inbox_messages WHERE workspace_id=app_workspace_id() AND job_id=j AND send_state='queued' FOR UPDATE;
 SELECT * INTO STRICT c FROM conversations WHERE id=x.conversation_id;
 SELECT * INTO STRICT e FROM enrollments WHERE id=c.enrollment_id;
 SELECT hashes[1], key_id INTO h, k FROM message_drafts WHERE enrollment_id=e.id AND decision='approved' ORDER BY decided_at DESC LIMIT 1;
 INSERT INTO outreach_attempts(id,workspace_id,campaign_id,suppress_hash,key_id,outcome,mailbox_proof,token_hash,policy_version,eligibility,reasons)
   VALUES(j,x.workspace_id,e.campaign_id,h,k,result,proof,token,policy,verdict,reasons);
 UPDATE inbox_messages SET send_state=result, reason=CASE WHEN result='blocked' THEN reasons[1] END, at=clock_timestamp() WHERE id=x.id;
 INSERT INTO audit_logs(id,workspace_id,action,target_type,target_id) VALUES(gen_random_uuid(),x.workspace_id,'outreach.'||result,'conversation',c.id::text);
END $$;

-- As in P05, and the report records when the recipient opted out.
CREATE OR REPLACE FUNCTION outreach_optout(h text, apply_change boolean) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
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
 UPDATE outreach_attempts SET unsubscribed_at=coalesce(unsubscribed_at,now()) WHERE id=r.id;
 INSERT INTO suppression_entries(id,workspace_id,kind,hash,key_id,created_by_id)
 VALUES(gen_random_uuid(),w,'email',r.suppress_hash,r.key_id,'unsubscribe') ON CONFLICT DO NOTHING;
 IF FOUND THEN INSERT INTO audit_logs(id,workspace_id,action,target_type,target_id) VALUES(gen_random_uuid(),w,'contact.suppressed','delivery',r.id::text); END IF;
 UPDATE enrollments SET state='unsubscribed',job_id=NULL WHERE workspace_id=w AND address=r.address AND state NOT IN ('cancelled','unsubscribed');
 RETURN true;
END $$;

-- As in P05; a recipient who replied or bounced no longer keeps a campaign open.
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
 WHEN result='blocked' AND reasons[1]='budget' THEN 'scheduled' ELSE result END;
 UPDATE enrollments SET state=next_state,reason=CASE WHEN result='blocked' THEN reasons[1] END,job_id=NULL,
 step=e.step+CASE WHEN result='sent' THEN 1 ELSE 0 END,
 due_at=CASE WHEN next_state='scheduled' THEN clock_timestamp()+CASE WHEN result='sent' THEN make_interval(hours=>c.delays[e.step+1]) ELSE interval '1 hour' END END
 WHERE id=e.id;
 IF result='delivery_unknown' OR reasons[1] IN ('sender','inbox_unavailable') THEN UPDATE campaigns SET state='paused' WHERE id=c.id;
 ELSIF NOT EXISTS(SELECT FROM enrollments WHERE campaign_id=c.id AND state NOT IN ('completed','cancelled','unsubscribed','replied','bounced')) THEN
 UPDATE campaigns SET state='completed' WHERE id=c.id; END IF;
 INSERT INTO audit_logs(id,workspace_id,action,target_type,target_id) VALUES(gen_random_uuid(),e.workspace_id,'outreach.'||result,'draft',d::text);
END $$;

-- Reports are for every role, the attempts only for managers: a Member gets sums, and none that could tell who
-- was blocked or opted out (ELIGIBILITY.md).
CREATE FUNCTION outreach_report(since timestamptz, until timestamptz) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object(
  'messages',jsonb_build_object('sent',count(*) FILTER (WHERE outcome='sent'),'deliveryUnknown',count(*) FILTER (WHERE outcome='delivery_unknown'),
   'notAccepted',count(*) FILTER (WHERE outcome='not_accepted'),'blocked',CASE WHEN app_workspace_manager() THEN count(*) FILTER (WHERE outcome='blocked') END),
  'replied',count(*) FILTER (WHERE outcome='sent' AND replied_at IS NOT NULL),
  'bounced',count(*) FILTER (WHERE outcome='sent' AND bounced_at IS NOT NULL),
  'unsubscribed',CASE WHEN app_workspace_manager() THEN count(*) FILTER (WHERE outcome='sent' AND unsubscribed_at IS NOT NULL) END)
 FROM outreach_attempts WHERE workspace_id=app_workspace_id() AND attempted_at BETWEEN since AND until
  AND EXISTS(SELECT FROM memberships WHERE workspace_id=app_workspace_id() AND user_id=app_user_id()) $$;
REVOKE ALL ON FUNCTION outreach_report(timestamptz,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outreach_report(timestamptz,timestamptz) TO osp_app;

REVOKE ALL ON FUNCTION inbox_cursor_get(text), inbox_cursor_set(text,text,bigint), inbox_ingest(jsonb), outreach_held(uuid),
 reply_claim(uuid), reply_finish(uuid,text,text,text,text,text[],int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION inbox_cursor_get(text), inbox_cursor_set(text,text,bigint), inbox_ingest(jsonb), outreach_held(uuid),
 reply_claim(uuid), reply_finish(uuid,text,text,text,text,text[],int) TO osp_worker;
