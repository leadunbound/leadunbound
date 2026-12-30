/** Logic of /activity, kept apart so it can be tested. The API decides what each role sees; nothing is added here. */

export type Role = 'owner' | 'admin' | 'member';

export interface Activity {
  id: string;
  at: string;
  type: string;
  actorId: string | null;
  entity: { type: string; id: string; removed: boolean };
  status?: string;
  trigger?: string;
}

/** Events members can see, as the API's allow-list does: offered in their filter. */
const MEMBER_EVENTS: Record<string, string> = {
  'agent.run': 'Agent run',
  'agent.created': 'Agent created',
  'agent.updated': 'Agent changed',
  'agent.paused': 'Agent paused',
  'agent.resumed': 'Agent resumed',
  'source.fetch': 'Source fetch',
  'signal.created': 'Signal added',
  'signal.converted': 'Signal converted to a company',
  'signal.corrected': 'Signal corrected',
  'signal.deleted': 'Signal deleted',
  'company.created': 'Company added',
  'company.corrected': 'Company corrected',
  'company.deleted': 'Company deleted',
  'contact.corrected': 'Contact corrected',
  'lead.feedback': 'Lead feedback given',
  'preview.created': 'Lead sample made',
  'list.created': 'List created',
};

/** Owner and Admin events of outreach and the inbox. */
const OUTREACH_EVENTS: Record<string, string> = {
  'mailbox.checked': 'Test mailbox checked',
  'campaign.saved': 'Campaign saved',
  'campaign.activate': 'Campaign activated',
  'campaign.resume': 'Campaign resumed',
  'campaign.pause': 'Campaign paused',
  'campaign.cancel': 'Campaign cancelled',
  'draft.prepared': 'Draft prepared',
  'draft.approved': 'Draft approved',
  'draft.rejected': 'Draft rejected',
  'outreach.sent': 'Message sent',
  'outreach.blocked': 'Message stopped by a check',
  'outreach.delivery_unknown': 'Message delivery unknown',
  'delivery.found': 'Delivery confirmed',
  'delivery.not_accepted': 'Delivery confirmed as not accepted',
  'delivery.unknown': 'Delivery still unknown',
  'inbound.reply': 'Reply received',
  'inbound.bounce': 'Bounce received',
  'contact.suppressed': 'Address blocked',
  'reply.queued': 'Reply queued',
  'conversation.labelled': 'Reply label corrected',
  'conversation.classified': 'Reply label suggested by AI',
  'conversation.released': 'Reply released',
  'conversation.suppressed': 'Reply decided: blocked',
  'webhook.endpoint_added': 'Webhook endpoint added',
  'webhook.endpoint_removed': 'Webhook endpoint removed',
  'activity.exported': 'Activity exported',
  'audit.exported': 'Audit trail exported',
  'ai.task': 'Runner task',
};

const MANAGER_EVENTS: Record<string, string> = {
  'website.read': 'Website read',
  'source.created': 'Source added',
  'source.reviewed': 'Source terms review recorded',
  'source.enabled': 'Source switched on',
  'source.disabled': 'Source switched off',
  'source.deleted': 'Source deleted',
  'source.exclusion_added': 'Source exclusion added',
  'source.exclusion_removed': 'Source exclusion removed',
  'webhook.secret_issued': 'Webhook secret issued',
  'webhook.secret_revoked': 'Webhook secret revoked',
  'contact.deleted': 'Contact deleted',
  'contact.erased': 'Contact erased',
  'contact.exported': 'Contact exported',
  'contacts.exported': 'Contacts exported',
  'contacts.imported': 'Contacts imported',
  'suppression.added': 'Blocklist entry added',
  'suppression.removed': 'Blocklist entry removed',
  'retention.changed': 'Retention changed',
  'knowledge.changed': 'Company knowledge changed',
  'icp.created': 'ICP created',
  'icp.changed': 'ICP changed',
  'icp.proposal_requested': 'ICP suggestion requested',
  'icp.proposal_accepted': 'ICP suggestion accepted',
  'icp.proposal_discarded': 'ICP suggestion discarded',
  'invitation.created': 'Invitation created',
  'invitation.accepted': 'Invitation accepted',
  'invitation.revoked': 'Invitation revoked',
  'ownership.offered': 'Ownership offered',
  'ownership.accepted': 'Ownership accepted',
  'workspace.created': 'Workspace created',
  'workspace.updated': 'Workspace changed',
  'ai_provider.created': 'AI provider added',
  'ai_provider.updated': 'AI provider changed',
  'ai_provider.enabled': 'AI provider enabled',
  'ai_provider.disabled': 'AI provider disabled',
  'ai_provider.retired': 'AI provider retired',
  'ai_credential.set': 'AI provider key set',
  'ai_credential.rotated': 'AI provider key replaced',
  'ai_credential.revoked': 'AI provider key removed',
  'ai_route.changed': 'AI task routing changed',
  'ai_settings.changed': 'AI settings changed',
};

export const eventLabel = (type: string): string =>
  MEMBER_EVENTS[type] ?? MANAGER_EVENTS[type] ?? OUTREACH_EVENTS[type] ?? type.replaceAll(/[._]/g, ' ').replace(/^./, (first) => first.toUpperCase());

export const eventTypes = (role: Role): string[] => Object.keys(role === 'member' ? MEMBER_EVENTS : { ...MEMBER_EVENTS, ...MANAGER_EVENTS, ...OUTREACH_EVENTS });

const RECORDS: Record<string, { label: string; managers?: true; href?: (id: string) => string }> = {
  agent: { label: 'Agent', href: (id) => `/agents/${id}/overview` },
  signal: { label: 'Signal', href: () => '/signals' },
  company: { label: 'Company', href: (id) => `/leads/companies/${id}` },
  contact: { label: 'Contact', href: (id) => `/leads/${id}` },
  list: { label: 'List', href: () => '/leads' },
  preview: { label: 'Lead sample' },
  job: { label: 'Fetch' },
  campaign: { label: 'Campaign', managers: true, href: (id) => `/campaigns/${id}` },
  draft: { label: 'Draft', managers: true },
  enrollment: { label: 'Recipient', managers: true },
  delivery: { label: 'Delivery', managers: true },
  conversation: { label: 'Conversation', managers: true, href: (id) => `/inbox/${id}` },
  webhook_endpoint: { label: 'Webhook endpoint', managers: true, href: () => '/settings/integrations' },
  ai_task: { label: 'AI task', managers: true },
  signal_source: { label: 'Source', managers: true, href: () => '/settings/integrations' },
  icp: { label: 'ICP', managers: true, href: () => '/knowledge' },
  suppression: { label: 'Blocklist entry', managers: true, href: () => '/settings/privacy' },
  invitation: { label: 'Invitation', managers: true, href: () => '/settings' },
  user: { label: 'Person', managers: true, href: () => '/settings' },
  workspace: { label: 'Workspace', managers: true },
  import: { label: 'Import', managers: true, href: () => '/leads' },
  ai_provider: { label: 'AI provider', managers: true, href: () => '/settings/ai' },
  ai_route: { label: 'AI routing', managers: true, href: () => '/settings/ai' },
  ai_settings: { label: 'AI settings', managers: true, href: () => '/settings/ai' },
};

export const recordLabel = (kind: string): string => RECORDS[kind]?.label ?? kind.replaceAll('_', ' ');

export const recordKinds = (role: Role): string[] => Object.keys(RECORDS).filter((kind) => role !== 'member' || !RECORDS[kind]!.managers);

/** Null where there is nothing to open: removed, no screen for it, or not this person's to open. */
export function recordLink({ type, entity }: Activity, role: Role): string | null {
  // A website read is a job, and is shown on the knowledge screen.
  if (type === 'website.read') return role === 'member' ? null : '/knowledge';
  const record = RECORDS[entity.type];
  if (entity.removed || !record?.href || (record.managers && role === 'member')) return null;
  return record.href(encodeURIComponent(entity.id));
}

export function actorText({ actorId, trigger }: Pick<Activity, 'actorId' | 'trigger'>, names: ReadonlyMap<string, string>, me: string): string {
  if (actorId === null) return trigger === 'schedule' ? 'Scheduled' : 'Not recorded';
  return actorId === me ? 'You' : (names.get(actorId) ?? 'A former member');
}

export interface ActivityFilters {
  type: string;
  actorId: string;
  entityType: string;
  from: string;
  to: string;
}

export function activityQuery(filters: ActivityFilters, cursor?: string | null): string {
  const set = Object.entries({ ...filters, cursor: cursor ?? '' }).filter(([, value]) => value);
  return set.length ? `?${new URLSearchParams(set)}` : '';
}
