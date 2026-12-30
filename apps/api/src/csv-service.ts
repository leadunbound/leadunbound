/**
 * SF-14: CSV dry run, confirm and export, on the PG-07 parser and the SF-13 intake. For Owners and Admins. File
 * content and values are never logged.
 */
import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { PrismaClient, Tx } from '@osp/database';
import { CSV_LIMITS, CONTACT_FIELDS, ContactCsvError, dryRunContacts, toCsv, type ImportedContact } from '@osp/shared/csv';
import { normalizeAddress } from '@osp/shared/suppression';
import type { ApiConfig } from './config.js';
import { BASES, blockedContacts, contactFields, intakeContacts } from './contact-service.js';
import { eligibilityOf } from './eligibility-read.js';
import { assess, currentIcps } from './lead-score.js';
import { leadsOf } from './preview-service.js';
import { ApiError, CONFIG, DB, notFound, parse, uuid, type Actor } from './http.js';
import { addMonths, nameKey, retentionOf } from './signal-service.js';
import { audit, withManager } from './tenant-actions.js';

/** The file as base64, and room for the rest of the request. */
export const IMPORT_BODY_LIMIT = '7mb';

/** A file at the row limit takes seconds, more than the default transaction allows on a slow host. */
const TRANSACTION_MS = 60_000;

const importInput = z.strictObject({
  content: z.base64(),
  mapping: z.partialRecord(z.enum(CONTACT_FIELDS), z.string().max(CSV_LIMITS.headerChars)),
  delimiter: z.enum([',', ';', '\t']).optional(),
  sourceId: z.uuid(),
  basis: z.enum(BASES),
  collectedOn: z.iso.date().optional(),
  /** The digest of the dry run being confirmed. Without it nothing is written. */
  confirm: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});

const stored = z.object({
  email: contactFields.email,
  firstName: contactFields.firstName,
  lastName: contactFields.lastName,
  jobTitle: contactFields.jobTitle,
  company: z.string().max(200).nullable(),
  companyDomain: z.string().max(253).nullable(),
});

type CompanyPlan = { company: 'link'; id: string } | { company: 'new'; key: string } | { company: 'not_linked' | null };

interface Row {
  line: number;
  contact: ImportedContact;
  problems: Array<{ field: string | null; problem: string }>;
  outcome: 'create' | 'existing' | 'blocked' | 'rejected';
  plan: CompanyPlan;
}

interface NewCompany {
  id: string;
  name: string;
  nameKey: string;
  domain: string | null;
}

/**
 * A company is linked on its domain, or created from a name the workspace does not have. A name alone is weak
 * evidence (CR-004 3): when it is already there, a person decides, so the contact is stored without a company.
 */
async function planCompanies(tx: Tx, workspaceId: string, rows: Row[]): Promise<Map<string, NewCompany>> {
  const wanted = rows.filter((row) => row.outcome === 'create');
  const domains = wanted.flatMap((row) => row.contact.companyDomain ?? []);
  const names = wanted.flatMap((row) => (row.contact.company ? nameKey(row.contact.company) : []));
  const known = await tx.company.findMany({
    where: { workspaceId, OR: [{ domain: { in: domains } }, { nameKey: { in: names } }] },
    select: { id: true, domain: true, nameKey: true },
  });
  const byDomain = new Map(known.flatMap((company) => (company.domain ? [[company.domain, company.id]] : [])));
  const taken = new Set(known.map((company) => company.nameKey));
  const planned = new Map<string, NewCompany>();
  for (const row of wanted) {
    const { company: name, companyDomain: domain } = row.contact;
    if (!name && !domain) continue;
    const found = domain ? byDomain.get(domain) : undefined;
    if (found) {
      row.plan = { company: 'link', id: found };
      continue;
    }
    const folded = name ? nameKey(name) : null;
    const key = domain ? `domain ${domain}` : `name ${folded}`;
    if (planned.has(key)) row.plan = { company: 'new', key };
    else if (!name || taken.has(folded!)) row.plan = { company: 'not_linked' };
    else {
      planned.set(key, { id: randomUUID(), name, nameKey: folded!, domain });
      taken.add(folded!);
      row.plan = { company: 'new', key };
    }
  }
  return planned;
}

const EXPORT_COLUMNS = ['email', 'firstName', 'lastName', 'jobTitle', 'company', 'companyDomain', 'country', 'language', 'verification', 'firstOrigin', 'collectedAt', 'retentionUntil', 'eligibility', 'score', 'scoreBand', 'review'];

@Injectable()
export class CsvService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly config: ApiConfig,
  ) {}

  import(actor: Actor, workspaceId: string, body: unknown) {
    const workspace = uuid(workspaceId);
    return withManager(this.db, actor, workspace, 'workspace.update', async (tx) => {
      const input = parse(importInput, body);
      const source = await tx.signalSource.findUnique({ where: { workspaceId_id: { workspaceId: workspace, id: input.sourceId } }, select: { kind: true } });
      if (!source) throw notFound();
      if (source.kind !== 'manual') throw new ApiError(422, 'validation_failed', 'Invalid fields: sourceId');
      const collectedAt = new Date(input.collectedOn ?? new Date().toISOString().slice(0, 10));
      if (collectedAt.getTime() > Date.now()) throw new ApiError(422, 'validation_failed', 'Invalid fields: collectedOn');
      if (addMonths(collectedAt, (await retentionOf(tx, workspace)).contactMonths).getTime() <= Date.now()) {
        throw new ApiError(409, 'past_retention', 'The collection date is older than the retention period for contacts');
      }
      const rows = await this.read(tx, workspace, input);
      const planned = await planCompanies(tx, workspace, rows);
      // Everything that decides what a confirm would store.
      const digest = createHash('sha256')
        .update(
          JSON.stringify([
            createHash('sha256').update(input.content).digest('hex'),
            Object.entries(input.mapping).sort(),
            input.delimiter ?? null,
            input.sourceId,
            input.basis,
            collectedAt.toISOString(),
            rows.map((row) => [row.line, row.outcome, row.plan.company, 'id' in row.plan ? row.plan.id : null]),
          ]),
        )
        .digest('hex');
      const of = (outcome: Row['outcome']) => rows.filter((row) => row.outcome === outcome).length;
      const report = {
        digest,
        summary: { total: rows.length, create: of('create'), existing: of('existing'), blocked: of('blocked'), rejected: of('rejected') },
        rows: rows.map(({ line, contact, problems, outcome, plan }) => ({ line, outcome, problems, contact, company: plan.company })),
      };
      if (input.confirm === undefined) return report;
      if (input.confirm !== digest) throw new ApiError(409, 'dry_run_changed', 'What would be imported is not what that dry run showed. Run it again');

      const companies = [...planned.values()];
      await tx.company.createMany({ data: companies.map((company) => ({ ...company, workspaceId: workspace, firstOrigin: 'imported' })) });
      await tx.companySource.createMany({ data: companies.map((company) => ({ workspaceId: workspace, companyId: company.id, origin: 'imported' })) });
      await intakeContacts(
        tx,
        this.config.suppressionKey,
        workspace,
        actor.id,
        rows
          .filter((row) => row.outcome === 'create' || row.outcome === 'existing')
          .map(({ contact: { email, firstName, lastName, jobTitle, country, language }, plan }) => ({
            origin: 'imported' as const,
            sourceId: input.sourceId,
            basis: input.basis,
            collectedAt,
            contact: {
              email,
              firstName,
              lastName,
              jobTitle,
              country,
              language,
              companyId: plan.company === 'link' ? plan.id : plan.company === 'new' ? planned.get(plan.key)!.id : null,
            },
          })),
      );
      await audit(tx, workspace, actor.id, 'contacts.imported', 'import', randomUUID());
      return report;
    }, TRANSACTION_MS);
  }

  /** Parses, validates as manual entry does, and marks what is blocked or already there. Writes nothing. */
  private async read(tx: Tx, workspaceId: string, input: z.infer<typeof importInput>): Promise<Row[]> {
    let parsed;
    try {
      parsed = dryRunContacts(Buffer.from(input.content, 'base64'), input.mapping, input.delimiter);
    } catch (error) {
      if (!(error instanceof ContactCsvError)) throw error;
      // A code and a line only.
      throw new ApiError(422, `csv_${error.code}`, error.line === null ? 'The file cannot be imported' : `The file cannot be imported (line ${error.line})`);
    }
    const rows: Row[] = parsed.rows.map(({ line, contact, problems }) => {
      const checked = problems.length ? null : stored.safeParse(contact);
      const invalid = checked && !checked.success ? checked.error.issues.map((issue) => ({ field: String(issue.path[0]), problem: 'invalid' })) : [];
      const all = [...problems, ...invalid];
      return { line, contact, problems: all, outcome: all.length ? 'rejected' : 'create', plan: { company: null } };
    });
    const usable = rows.filter((row) => row.outcome === 'create');
    const blocked = await blockedContacts(
      tx,
      this.config.suppressionKey,
      workspaceId,
      usable.map(({ contact }) => ({ email: contact.email, domains: [contact.companyDomain] })),
    );
    const keys = usable.map(({ contact }) => (contact.email ? normalizeAddress(contact.email) : null));
    const found = await tx.contact.findMany({ where: { workspaceId, emailKey: { in: keys.filter((key): key is string => key !== null) } }, select: { emailKey: true } });
    const existing = new Set(found.map((contact) => contact.emailKey));
    // Two spellings of one address that PG-07 kept apart are still one contact.
    const seen = new Set<string>();
    for (const [index, row] of usable.entries()) {
      const key = keys[index];
      if (blocked[index]) row.outcome = 'blocked';
      else if (key && seen.has(key)) {
        row.outcome = 'rejected';
        row.problems.push({ field: 'email', problem: 'duplicate' });
      } else if (key && existing.has(key)) row.outcome = 'existing';
      if (key) seen.add(key);
    }
    return rows;
  }

  export(actor: Actor, workspaceId: string): Promise<string> {
    const workspace = uuid(workspaceId);
    return withManager(this.db, actor, workspace, 'workspace.update', async (tx) => {
      const contacts = await tx.contact.findMany({ where: { workspaceId: workspace }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
      const companies = await tx.company.findMany({
        where: { workspaceId: workspace, id: { in: [...new Set(contacts.flatMap((contact) => contact.companyId ?? []))] } },
        select: { id: true, name: true, domain: true },
      });
      const byId = new Map(companies.map((company) => [company.id, company]));
      const { contactMonths } = await retentionOf(tx, workspace);
      // Each row carries the decision of the moment (ELIGIBILITY.md). It is a record, not a permission to send: the
      // send guard of P05 decides again.
      const blocked = await blockedContacts(
        tx,
        this.config.suppressionKey,
        workspace,
        contacts.map((contact) => ({ email: contact.email, domains: [contact.companyId ? (byId.get(contact.companyId)?.domain ?? null) : null] })),
      );
      const eligibility = await eligibilityOf(tx, workspace, contacts, blocked.map((one) => (one ? 'blocked' : 'clear')));
      // Blocked and expired contacts get no score: they are not leads.
      const sources = (await tx.signalSource.findMany({ where: { workspaceId: workspace }, select: { id: true } })).map((source) => source.id);
      const leads = await leadsOf(tx, this.config.suppressionKey, workspace, sources, contacts.map((contact) => contact.id));
      const icps = await currentIcps(tx, workspace);
      const scores = new Map(leads.map((lead) => [lead.contact.id, assess(lead, icps).score]));
      const reviews = new Map((await tx.leadReview.findMany({ where: { workspaceId: workspace }, select: { contactId: true, state: true } })).map((one) => [one.contactId, one.state]));
      await audit(tx, workspace, actor.id, 'contacts.exported', 'workspace', workspace);
      return toCsv(
        EXPORT_COLUMNS,
        contacts.map((contact, index) => {
          const company = contact.companyId ? byId.get(contact.companyId) : undefined;
          return [
            contact.email,
            contact.firstName,
            contact.lastName,
            contact.jobTitle,
            company?.name ?? null,
            company?.domain ?? null,
            contact.country,
            contact.language,
            contact.verification,
            contact.firstOrigin,
            contact.collectedAt.toISOString(),
            addMonths(contact.collectedAt, contactMonths).toISOString(),
            eligibility[index]!.result,
            scores.get(contact.id)?.total.toString() ?? null,
            scores.get(contact.id)?.band ?? null,
            reviews.get(contact.id) ?? 'needs_review',
          ];
        }),
      );
    }, TRANSACTION_MS);
  }
}
