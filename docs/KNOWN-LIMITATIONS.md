# Known limitations
LeadUnbound is an experimental alpha. It has had **no independent security review, no accessibility audit and no legal review**, and claims no compliance certification. Use synthetic data only. **Do not use it in production or with real or sensitive data, and do not expose it to the internet.** A published source tree can be run by anyone; these limits apply to every copy and fork.

## Not available
- **Real email delivery.** Campaign and reply mail reach only a local or private test mail server, and only allow-listed `example.test` recipients.
- **Hosted AI providers.** Adapters are tested against fake servers only; none has been verified against a real provider. Do not enter real provider keys.
- **Live data sources.** TED, RSS and website reading (your own and companies') are off and not verified against the live services.
- **Claude Code and Codex CLI adapters.** Built and tested against a stand-in only; they cannot be enabled. Grok Build is not built. Only an operator's own CLI can be run.
- Contact verification services, managed hosting and billing.

## Simulated in the demo
AI answers, mail delivery, the sender's SPF/DKIM/DMARC result and all records are stand-ins or invented ([demo](DEMO.md)).

## Security limitations
- **The database trusts the API and the worker.** Row-level security defends against application defects, not against someone who obtains either service's database credentials. Keep them, and the host, private.
- **A restored or rolled-back database can bring back removed data or revoked access.** A hold detects many cases, not all. Follow the [restore safety procedure](BACKUP-RESTORE.md).
- **The local agent runner needs access to the container engine**, which on rootful Linux is equivalent to root on that host. Run it only on a host you dedicate to it.
- Password recovery is not verified for a real installation.
- A forged inbound message can stop sending to an address or block it; it cannot permit sending.
- Draft checks are a fixed English phrase list. A person must read every message before approving it.

## Operational limitations
- Not load tested on a production-like host.
- arm64 and real-network client addressing need verification ([release gates](RELEASE-GATES.md)).
- Screens are in English. The interface has automated accessibility checks, not a manual audit.
