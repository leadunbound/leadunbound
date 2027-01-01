# Release gates
**LeadUnbound is not approved for production or network-exposed use.** These gates must be closed, with evidence and a maintainer's approval, before it is. "Verified" below means tested with synthetic data in a controlled environment; it is not a certification or an independent review.

| Gate | Requirement | State |
|---|---|---|
| G1 | HTTPS: TLS at the edge, secure cookies, HSTS | Verified with a private certificate authority. A public certificate on a real host is untested |
| G2 | Password reset and email verification in a real installation | **Open.** Built and tested against a local test server; no real message has been sent |
| G3 | Fresh install and full tests on linux/amd64 and linux/arm64, natively | **Open.** amd64 verified; arm64 needs a current run |
| G4 | The API sees each external client's own address on the target host | **Open** |
| G5 | CI green on the hosting forge | Verified on GitHub for linux/amd64 (lint, typecheck, build, unit, integration and browser tests). arm64 is G3 |
| G6 | Licence obligations checked on every shipped image | **Open.** Checks and notices exist ([third-party](THIRD-PARTY.md)); legal reading pending |
| G7 | A private channel for security reports | Verified: GitHub private vulnerability reporting is on ([security policy](../SECURITY.md)) |
| G8 | Backup and restore, including erasure applied again after a restore | Verified on one host with synthetic data ([guide](BACKUP-RESTORE.md)) |
| G9 | Jurisdiction and privacy review before real data or outreach | **Open** |
| G10 | The migration step does not expose the database administrator credential | Verified |
| G11 | Workspace deletion: waiting period, second Owner's approval, audit record | Verified |
| G12 | Database time limits and fair use between accounts, measured on the target host | **Open.** Limits are built and tested; not measured on a target host |
| G13 | Reads of workspace data are serialized with membership changes | Verified |
| G14 | Migration rollback rehearsed | Verified |
| G15 | Sending windows enforced by the send guard | Verified with the test mailbox |

See also [known limitations](KNOWN-LIMITATIONS.md).
