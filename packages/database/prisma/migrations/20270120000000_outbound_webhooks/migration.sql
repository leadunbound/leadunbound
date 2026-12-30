-- P06. Signed outgoing webhooks. An event carries ids only; the workspace reads the record through the API.
CREATE TABLE webhook_endpoints (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 url text NOT NULL CHECK(char_length(url) <= 2048),
 -- The signing secret, sealed with the worker's public key: the API cannot read it back.
 ciphertext bytea NOT NULL, wrapped_key bytea NOT NULL, key_id text NOT NULL, algorithm text NOT NULL,
 created_by_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,id)
);
CREATE TABLE webhook_deliveries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, endpoint_id uuid NOT NULL,
 -- The event id a receiver deduplicates on: the same at every attempt.
 event_id uuid NOT NULL, event_type text NOT NULL, body text NOT NULL,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','delivered','failed')),
 attempts int NOT NULL DEFAULT 0, next_at timestamptz NOT NULL DEFAULT now(), last_status int,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(endpoint_id,event_id),
 FOREIGN KEY(workspace_id,endpoint_id) REFERENCES webhook_endpoints(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX webhook_deliveries_due ON webhook_deliveries(next_at) WHERE state='queued';
ALTER TABLE webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_deliveries ENABLE ROW LEVEL SECURITY;
CREATE POLICY endpoints_manage ON webhook_endpoints TO osp_app
 USING(workspace_id=app_workspace_id() AND app_workspace_manager()) WITH CHECK(workspace_id=app_workspace_id() AND app_workspace_manager());
CREATE POLICY deliveries_read ON webhook_deliveries FOR SELECT TO osp_app USING(workspace_id=app_workspace_id() AND app_workspace_manager());
GRANT SELECT, INSERT, DELETE ON webhook_endpoints TO osp_app;
GRANT SELECT ON webhook_deliveries TO osp_app;

-- Every event is already an audit record, written in the transaction of what happened. So none is lost or invented.
CREATE FUNCTION webhook_events() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE kind text; event uuid:=gen_random_uuid();
BEGIN
 kind:=CASE NEW.action WHEN 'signal.created' THEN 'signal.received' WHEN 'lead.approved' THEN 'contact.qualified'
  WHEN 'draft.approved' THEN 'draft.approved' WHEN 'campaign.activate' THEN 'campaign.activated' WHEN 'outreach.sent' THEN 'message.sent'
  WHEN 'inbound.reply' THEN 'message.replied' WHEN 'inbound.bounce' THEN 'message.bounced'
  WHEN 'contact.suppressed' THEN 'contact.suppressed' WHEN 'suppression.added' THEN 'contact.suppressed' END;
 IF kind IS NULL THEN RETURN NULL; END IF;
 INSERT INTO webhook_deliveries(workspace_id,endpoint_id,event_id,event_type,body)
  SELECT NEW.workspace_id, p.id, event, kind, json_build_object('id',event,'type',kind,'createdAt',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'workspaceId',NEW.workspace_id,'data',json_build_object('type',NEW.target_type,'id',NEW.target_id))::text
  FROM webhook_endpoints p WHERE p.workspace_id=NEW.workspace_id;
 RETURN NULL;
END $$;
CREATE TRIGGER audit_webhooks AFTER INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION webhook_events();

-- Takes due deliveries and leases them: a lost worker leaves them to be tried again after the back-off.
CREATE FUNCTION webhook_claim(n int) RETURNS TABLE(id uuid, workspace_id uuid, endpoint_id uuid, event_id uuid, body text, url text,
 ciphertext bytea, wrapped_key bytea, key_id text, algorithm text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
#variable_conflict use_column
BEGIN
 DELETE FROM webhook_deliveries d WHERE d.state<>'queued' AND d.created_at<now()-interval '30 days';
 RETURN QUERY WITH due AS (
  SELECT d.id FROM webhook_deliveries d WHERE d.state='queued' AND d.next_at<=now() ORDER BY d.next_at LIMIT n FOR UPDATE SKIP LOCKED),
 taken AS (
  UPDATE webhook_deliveries d SET attempts=d.attempts+1,
   next_at=now()+(ARRAY['1 minute','5 minutes','30 minutes','2 hours','12 hours','12 hours'])[d.attempts+1]::interval
  FROM due WHERE d.id=due.id RETURNING d.*)
 SELECT t.id,t.workspace_id,t.endpoint_id,t.event_id,t.body,p.url,p.ciphertext,p.wrapped_key,p.key_id,p.algorithm
 FROM taken t JOIN webhook_endpoints p ON p.id=t.endpoint_id;
END $$;
CREATE FUNCTION webhook_finish(delivery uuid, delivered boolean, status int) RETURNS void LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
 UPDATE webhook_deliveries SET last_status=status, state=CASE WHEN delivered THEN 'delivered' WHEN attempts>=6 THEN 'failed' ELSE 'queued' END WHERE id=delivery $$;
REVOKE ALL ON FUNCTION webhook_claim(int), webhook_finish(uuid,boolean,int), webhook_events() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION webhook_claim(int), webhook_finish(uuid,boolean,int) TO osp_worker;
