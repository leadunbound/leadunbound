# LeadUnbound local demo: walkthrough (synthetic data only)

## Open it
From the repository, run `scripts/demo/demo.sh up <new directory>` (the default is `~/osp-demo`), then open <http://localhost:3330/login>. On a remote server, first keep a tunnel open: `ssh -L 3330:localhost:3330 <user>@<server>`.
Accounts: `owner@example.test`, `co-owner@example.test`, `member@example.test`, one password, in `DEMO-LOGIN.txt` in that directory. Run the commands below there.

## Simulated, and unavailable
| Simulated here | What really happens |
|---|---|
| AI (qualification, suggestions, drafts, labels) | A stand-in returns fixed DEMO text. It is no measure of quality |
| Email sending and replies | A test mail server inside the demo. Nothing can reach a real person; recipients are limited to `buyer@`, `review@`, `second@`, `third@example.test` |
| SPF, DKIM, DMARC check of the sender | A fixed result you choose on the sender screen |
| Contacts, companies, signals, legal reviewer | Invented. The "review" of the DE policy is not a legal review |
| Sending window | Open at all hours here; a new workspace starts with Monday to Friday, 09:00 to 17:00 |

**Not available:** real email delivery; live TED, RSS or website reading (so no company-website analysis, and no agent "run" that fetches); real AI providers; contact verification; Claude Code, Codex and Grok adapters (the first two are built but cannot be enabled); HTTPS. Account mail to a real server is not verified.

## Walkthrough
**1. Create an agent.** Agents → New agent. Name it, tick **DEMO list**, *Save and continue*. Choose **DEMO German utilities** (or *New ICP*), *Continue to sample*, *Show sample*. Then *Finish: sourcing only*. (Outreach below uses the seeded **DEMO agent**: one campaign per agent.)

**2. Discovery.** Discover shows the three seeded signals: filter, save, dismiss, convert to a company. To receive a new one the way an outside system would: Settings → Manage sources and webhooks → *Add source* (kind **webhook**) → *New secret* → *Issue secret*. Copy the secret and the address, then on the server:
```sh
read -rp 'Address: ' url; read -rsp 'Secret: ' secret; echo
body='{"type":"signal.received","signal":{"title":"DEMO tender: pump maintenance","url":"https://news.example.test/demo-1"}}'
ts=$(date +%s); id=demo-$ts
sig=$(printf '%s' "$ts.$id.$body" | openssl dgst -sha256 -hmac "$secret" | awk '{print $NF}')
curl -sS -X POST "$url" -H 'content-type: application/json' -H "x-osp-timestamp: $ts" -H "x-osp-event-id: $id" -H "x-osp-signature: v1=$sig" --data-binary "$body"; echo
```
It answers `accepted`; reload Discover.

**3. Qualification.** Leads → **Rita DEMO** → *AI qualification* → *Ask for a qualification*. The claims show their evidence. It grants no permission to contact.

**4. Outreach approval.** Review queue. Try *Approve version* on the draft first: refused until the lead is approved. *Approve* the lead, then *Approve version*. Agents → DEMO agent → Campaign → *Activate campaign* (after *Continue to checklist* if shown). Then:
```sh
scripts/demo/demo.sh mail review@example.test    # the delivered message, with its opt-out link
```

**5. Inbox.**
```sh
scripts/demo/demo.sh reply "Yes, a demonstration would help. When?"
```
Within half a minute: Inbox → *Check again* → open the conversation. The sequence has stopped and waits for a person. Try *Suggest a label with AI* or *Propose a reply with AI* → *Load the answer*, correct the label, *Send reply*. A reply on the same day as the campaign message is expected to show **Not sent · budget**: the warm-up allows one message on day one.

**6. Reports.** Reports (sent, replied, contacts by origin), Activity, and Settings → *View audit trail*.

**Also worth trying:** DEMO sandbox → Settings → delete the workspace as owner, approve as co-owner in a private window, cancel. Sign in as member to see what is withheld. Password reset from the sign-in page, then `scripts/demo/demo.sh mail member@example.test`.

"Too many attempts" means the limit of 20 writes a minute: wait a minute.

## Start, stop
`scripts/demo/demo.sh stop|start` keeps the data; `destroy` removes it.
