# Branding

The product is named LeadUnbound. It was developed under the working name Open Sales Platform. The project website is <https://leadunbound.xyz>. The name has not been legally cleared or registered as a trademark, and no social account is claimed here.

| | |
|---|---|
| Name | LeadUnbound (this capitalization) |
| Lowercase identifier | leadunbound |
| Tagline | Own your pipeline. |
| Secondary tagline | Your agents. Your AI. Your data. |
| Positioning | Open-source, self-hosted AI sales intelligence and human-approved outreach. |

## Logo
An open ring (nothing fenced in), a lead at its centre and an arrow leaving upwards. The wordmark is drawn as paths, so it needs no font. Accent: #0F6E6E on light, #4FC3BD on dark.

| File | Use |
|---|---|
| [mark, light](brand/leadunbound-mark-light.svg), [mark, dark](brand/leadunbound-mark-dark.svg) | Square mark |
| [wordmark, light](brand/leadunbound-wordmark-light.svg), [wordmark, dark](brand/leadunbound-wordmark-dark.svg) | Name, for light and dark backgrounds |
| `apps/web/src/app/icon.svg` | Favicon; follows the system theme |

Shapes and texts live in `apps/web/src/lib/brand.ts`; a test keeps the files in step with it.

## Fetcher identity
Pages, feeds and source requests are sent as `LeadUnbound`. robots.txt is read twice, as `leadunbound` and as `opensalesplatform` (each with its named group, or `*` if the file names it nowhere), and a page is fetched only if **both** allow it. So a site that allows only one of the names while `*` refuses is still refused.

## What other servers see
Fetches and outgoing webhooks send `User-Agent: LeadUnbound`. A webhook receiver that filtered on the former value must be changed; signatures, headers and payloads are as before. The only other former-name text still sent is in the `x-osp-*` and `OSP-Runner-Protocol` header names below. The former robots token is only read, never sent.

## Identifiers that keep the older spelling
Renaming these would break installations, upgrades, integrations or evidence.

| Identifier | Why it stays |
|---|---|
| Compose project `open-sales-platform` | Names the data volumes; a new name starts an empty installation beside the old data |
| Images `open-sales-platform`, `open-sales-platform-migrate`; variables `OSP_*` | Existing `.env` files, scripts and release checks use them |
| Database `osp`, roles `osp_migrator`, `osp_app`, `osp_worker` | Migrations, grants, backups and restore commands depend on them |
| Packages `@osp/*`, root package `open-sales-platform` | Internal; not published |
| Headers `x-osp-timestamp`, `x-osp-event-id`, `x-osp-signature`, `OSP-Runner-Protocol`, `x-osp-client-ip` | Contract with receivers, senders, the runner and the edge |
| HMAC and key labels `osp-webhook-secret-v1`, `osp-suppression-key-id` | Changing them invalidates webhook secrets and suppression key ids |
| Queues `osp-ai`, `osp-jobs`; store key `osp:installation` | Waiting jobs and the restore guard |
| Runner label `osp.local-agent-runner`, `osp-job-*`, `osp-proxy` | Cleanup and isolation of job containers |
| Browser event `osp:changed`; demo directory and project `osp-demo` | Internal; existing demo data |
| Robots token `opensalesplatform` | Still honoured beside `leadunbound`, so rules written for the old name hold |
