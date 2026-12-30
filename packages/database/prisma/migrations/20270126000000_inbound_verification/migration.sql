-- R-46. A message whose sender cannot be shown (no thread reference to what we sent, no passed authentication) stops
-- what is pending and waits for a person. It blocks no address, marks no contact and pauses no campaign by itself.
ALTER TABLE conversations ADD COLUMN verified boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION inbox_ingest(m jsonb) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE refs uuid[]:=ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(m->'refs'));
 addr text:=lower(m->>'from'); ids uuid[]; spaces int; t record; conv uuid; n int:=0;
 verified boolean:=coalesce((m->>'authenticated')::boolean,false); bounced boolean:=(m->>'bounce')::boolean; stop boolean:=(m->>'stop')::boolean; label text:=m->>'label';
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
 -- Naming a message we sent shows the writer has seen it (R-46).
 verified:=verified OR cardinality(ids)>0;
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
   INSERT INTO conversations AS c(workspace_id,enrollment_id,contact_id,address,label,held,verified)
     VALUES(t.workspace_id,t.enrollment_id,t.contact_id,t.address,label,NOT verified OR label NOT IN ('unsubscribe','bounce'),verified)
     ON CONFLICT(workspace_id,enrollment_id) DO UPDATE SET label=excluded.label,label_source='rule',last_message_at=now(),
       verified=excluded.verified,
       held=CASE WHEN excluded.label='unsubscribe' AND excluded.verified THEN false ELSE c.held OR excluded.held END
     RETURNING id INTO conv;
   -- Without a thread reference the sender's address may belong to several workspaces: none of them gets the text.
   INSERT INTO inbox_messages(workspace_id,conversation_id,direction,message_id,subject,body)
     VALUES(t.workspace_id,conv,'in',m->>'messageId',CASE WHEN spaces=1 THEN m->>'subject' ELSE '' END,CASE WHEN spaces=1 THEN m->>'body' ELSE '' END);
   UPDATE enrollments SET state=CASE WHEN bounced THEN 'bounced' ELSE 'replied' END,job_id=NULL
     WHERE workspace_id=t.workspace_id AND address=t.address AND state IN ('queued','scheduled','sending','blocked','delivery_unknown','completed');
   UPDATE outreach_attempts a SET replied_at=CASE WHEN bounced THEN a.replied_at ELSE coalesce(a.replied_at,now()) END,
     bounced_at=CASE WHEN bounced AND verified THEN coalesce(a.bounced_at,now()) ELSE a.bounced_at END,
     unsubscribed_at=CASE WHEN stop AND verified THEN coalesce(a.unsubscribed_at,now()) ELSE a.unsubscribed_at END
     WHERE a.id=ANY(ids) AND a.workspace_id=t.workspace_id;
   IF stop AND verified AND t.suppress_hash IS NOT NULL THEN
     INSERT INTO suppression_entries(id,workspace_id,kind,hash,key_id,created_by_id)
       VALUES(gen_random_uuid(),t.workspace_id,'email',t.suppress_hash,t.key_id,'reply') ON CONFLICT DO NOTHING;
     IF FOUND THEN INSERT INTO audit_logs(id,workspace_id,action,target_type,target_id) VALUES(gen_random_uuid(),t.workspace_id,'contact.suppressed','conversation',conv::text); END IF;
     UPDATE enrollments SET state='unsubscribed',job_id=NULL WHERE workspace_id=t.workspace_id AND address=t.address AND state<>'cancelled';
   END IF;
   IF bounced AND verified AND (m->>'permanent')::boolean THEN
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
