# Account email through your own SMTP server

Password reset and address verification can be sent through an SMTP server you operate or subscribe to. **It is off by default, and nothing else uses it.** Campaign and reply mail have their own, separate settings (below).

## Before you turn it on
1. Get authorization from whoever is responsible for the installation for this configuration and for one test, naming the server, the sender address and the test recipient. Record that decision.
2. Use a sender address in a domain you control, with SPF, DKIM and DMARC set up at your provider. The application does not check them for account mail.
3. `APP_URL` must be `https` ([HTTPS](HTTPS.md)): the links carry one-time tokens.

## Settings (`.env`)
| Name | Value |
|---|---|
| `SYSTEM_MAIL_ENABLED` | `true`. Any other value leaves it off |
| `SYSTEM_MAIL_HOST`, `SYSTEM_MAIL_PORT` | Your server. Port 587 by default |
| `SYSTEM_MAIL_TLS` | `starttls` or `implicit`. By default implicit on port 465, otherwise STARTTLS |
| `SYSTEM_MAIL_USER`, `SYSTEM_MAIL_PASSWORD` | Both required. Use a credential that can only send |
| `SYSTEM_MAIL_FROM` | One plain address, for example `no-reply@example.org` |
| `SYSTEM_MAIL_CA_FILE` | Only for a private authority: a path inside the worker container, to a file you mount |

Then `docker compose up -d --wait`. If a required setting is missing, the worker refuses to start.

## What holds
- TLS 1.2 or later with a verified certificate, or nothing is sent. There is no plain-text fallback, and the password is never sent before TLS.
- Only the worker holds these settings.
- The API queues an account and a one-time token, not an address or a link. The worker takes the address from the account and builds the link from `APP_URL`.
- Three links of a kind per account in 30 minutes. A message the server does not accept is not retried: ask for a new link.
- Neither the address nor the link is logged.

## The authorized test
Ask for a password reset for the named test account and check that the message arrives, the link opens your installation, and the old password stops working afterwards. Record the date, server and result. Until that is done, password recovery is **not verified** for a real installation.

# Campaign mailbox (SMTP and IMAP)
Built and **kept off**. It may be switched on only after separate authorization, and even then only allow-listed `example.test` recipients are accepted, so no message can reach a real person.

| Name (`.env`) | Value |
|---|---|
| `CAMPAIGN_MAIL_ENABLED` | Exactly `true`; anything else leaves it off |
| `MAILBOX_EXTERNAL_ENABLED` | Exactly `true` to allow a server with a public address |
| `CAMPAIGN_SMTP_HOST`, `CAMPAIGN_SMTP_PORT`, `CAMPAIGN_SMTP_TLS` | Port 587 by default; `starttls` or `implicit` |
| `CAMPAIGN_IMAP_HOST`, `CAMPAIGN_IMAP_PORT`, `CAMPAIGN_IMAP_TLS` | Port 993 by default |
| `CAMPAIGN_MAIL_USER`, `CAMPAIGN_MAIL_PASSWORD`, `CAMPAIGN_MAIL_FROM` | The mailbox |
| `CAMPAIGN_MAIL_AUTHSERV_ID` | The name your server writes in `Authentication-Results` |
| `CAMPAIGN_MAIL_CA_FILE` | Only for a private authority |

TLS with a verified certificate is required. It cannot be on together with the test mailbox.

**Inbound mail.** A message counts as verified when your server's own `Authentication-Results` shows `dmarc=pass` for the sender's domain, or when it answers a message this installation sent. An unverified message stops the sequence and is held for a person; it blocks, unsubscribes and pauses nothing. The mail server must remove `Authentication-Results` headers that arrive with its own name.

**Still needed before real sending** (not built): SPF, DKIM and DMARC checks of your sending domain (the screens use a mock check), a real sender identity, and removing the recipient allow-list.

