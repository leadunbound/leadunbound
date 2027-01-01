# AI provider capability and security gates
API providers (OpenAI-compatible endpoints, OpenAI, Anthropic, OpenRouter, xAI and Ollama) are run by the worker. A local agent runner executes an operator's own CLI tool. **No real hosted provider has been verified, and real provider keys are not to be entered in this version** ([known limitations](KNOWN-LIMITATIONS.md)).

## Adapters
- **API gateway:** OpenAI API, Anthropic API, OpenRouter, xAI API, Ollama, custom compatible API providers.
- **Local Agent Runner:** an operator-configured custom CLI adapter. Claude Code and Codex CLI adapters are built, tested against a stand-in only, and cannot be enabled. Grok Build is not built.

## Capability declaration
Each adapter declares: structured output, tool-free execution, usage reporting, cancellation, data destination (local or remote) and authentication mode. A task is routed only to an adapter with the needed capabilities: structured output, tool-free execution and cancellation for every task (`ADAPTER_CAPABILITIES`; checked when a route is saved, when a task is created and before the call).

## Gates
Every adapter is **disabled by default** and can be enabled only when all apply:
1. Provider authorization for this use is documented (source and date checked).
2. Contract tests pass, including invalid output, timeout and cancellation.
3. Security tests pass for the exact version in use. CLI adapters: tools, MCP, hooks and project configuration are disabled; a canary-file and canary-network test proves no access to unrelated files, secrets or hosts.
4. The operator enables it explicitly (Owner or Admin). A live test is not mandatory; an untested configuration is shown as "not validated live".

A failed or unrun gate keeps the adapter disabled. A new CLI version must pass gate 3 again.

## OpenAI-compatible adapter
`createOpenAiCompatibleAdapter` in `@osp/ai-gateway` serves `openai_compatible` endpoints through an authorized transport and never sees a key. It is disabled unless created with `enabled: true`. It sends `POST /chat/completions` under the endpoint URL (include `/v1` there if the server needs it) with `response_format` of type `json_schema`; a server without that support is not usable. It offers no tools, refuses any answer that asks for one, accepts output only through `parseAiTaskOutput`, and does not retry. The adapter returns the provider's `usage` block as received; the worker interprets it. Instructions are limited to 8,000 characters and evidence to the shared schema's limits. Fixed instructions exist for company analysis, ICP suggestion, lead qualification, message drafting, reply labelling, reply drafting and the connection test. They have been exercised against fake providers only.

## Provider terms
You are responsible for complying with the terms of any provider you configure. Live use, managed hosting, bundled credentials and consumer subscription sign-in have not been reviewed or approved by this project.

## Vendor and Ollama adapters
`createOpenAiAdapter`, `createAnthropicAdapter`, `createOpenRouterAdapter`, `createXaiAdapter` and `createOllamaAdapter` behave like the compatible adapter above: disabled by default, no key handling, no tools, no retry, output accepted only through `parseAiTaskOutput`. Differences:
- **OpenAI:** `/chat/completions` with a strict `json_schema`.
- **Anthropic:** `/messages` with `output_config.format` and at most 8,192 output tokens. Array and pattern limits are left out of the schema sent; they are still enforced on the answer.
- **OpenRouter:** as OpenAI, plus `data_collection: "deny"`, `allow_fallbacks: false` and `require_parameters: true`. If no provider satisfies these for a model, the request fails; the restriction is never relaxed.
- **xAI:** `/chat/completions` with `search_parameters.mode: "off"`; an answer that reports a search or server-side tool use is rejected. xAI's documentation calls this endpoint deprecated in favour of its Responses API, and says API requests and responses are stored for 30 days by default.
- **Ollama:** the native `/api/chat`, so the endpoint URL has no `/v1`. Length, array and pattern limits are left out of the schema sent. Cloud models do not support structured output and are refused under local only.

None has been run against a real provider.

## Before live integration
- **Anthropic API version:** the gateway sends `anthropic-version: 2023-06-01` and keeps it for now. Review compatibility with `2026-10-21` before live integration. Read on 2026-12-26 in Anthropic's [migration guide](https://platform.claude.com/docs/en/api/migration-2026-10-21) (partly word for word): the new version rejects `temperature`, `top_p`, `top_k`, some `document` placements and user-text citations, none of which the adapter sends, and describes no change to response fields. This is a reading of documentation, not a test.
- **xAI**, all before live use:
  - Verify that search and tool execution are disabled.
  - Review compatibility with the current Responses API.
  - Prefer Zero Data Retention for sensitive customer data.
  - Do not use the provider's default 30-day retention for confidential or personal customer data without explicit authorization and the applicable privacy review.

## Local agent runner
`apps/local-agent-runner` is run by an operator: `node dist/main.js config.json`, with `OSP_RUNNER_PAIRING_CODE` on the first start. Only the operator's `custom` adapter can be enabled. **No vendor adapter can be enabled, no subscription sign-in exists, and no real account or model has been used.**

```json
{"apiUrl": "https://osp.example.test", "name": "Office runner", "tokenFile": "/var/lib/osp-runner/token",
 "adapters": {"custom": {"image": "sha256:<image id>", "args": [], "env": [], "allowedHosts": [], "cliVersion": "1.0",
   "capabilities": {"structuredOutput": true, "toolFree": true, "reportsUsage": true, "cancellation": true, "dataDestination": "remote", "authentication": "none"}}}}
```

The CLI reads one JSON object on standard input (`model`, `instructions`, `evidence`, `outputSchema`) and prints `{"output": …, "usage": {"inputTokens": n, "outputTokens": n}}`, or `{"error": "auth_expired"}`. Each job gets one container from the fixed specification in `container.ts`, inspected before it starts and removed afterwards.

**Network.** With `allowedHosts` empty the job has none. To let the CLI reach its vendor or your own model server over public HTTPS, list `"name:port"` entries, declare `"dataDestination": "remote"`, build the proxy (`docker build --quiet apps/local-agent-runner/proxy`) and put the printed id in a top-level `proxyImage`. The job then sits on a network with no route out and no address of the host; its only exit is that proxy, set as `HTTPS_PROXY`, which tunnels to the listed names and refuses any that resolve to a private or host address. The CLI must honour `HTTPS_PROXY`. Data can leave through an allowed host.

**Not built:** a sign-in volume and subscription sign-in. An adapter whose last job answered `auth_expired` is shown as blocked.

### Claude Code and Codex adapters
`apps/local-agent-runner/cli` builds one image per CLI from the official npm package at an exact version (`claude/package-lock.json`, `codex/package-lock.json` hold the integrity hashes):

```bash
cd apps/local-agent-runner/cli
docker build --quiet -f claude/Dockerfile .    # Claude Code 2.1.358
docker build --quiet -f codex/Dockerfile .     # Codex CLI 0.180.0
```

Configure them as `claude_code` or `codex` beside or instead of `custom`. They take no `args`, and `env` may not name a session token. The runner lists them, disabled; the server refuses to enable them.

The CLI is not modified. A wrapper fixes its arguments and fails the task if the CLI reports or asks for anything beyond answering. What the model is offered, measured with these versions:

| Adapter | Offered to the model | Notes |
|---|---|---|
| Claude Code | `StructuredOutput`, and an inert `DeferredToolPlaceholder` | Retries are switched off |
| Codex | `message_user` (a question nobody can answer in a non-interactive run) | Needs the catalog and feature list written at image build. A model outside the CLI's bundled catalog is refused. The CLI's own request retries stay on |

Running Claude Code as part of a product is subject to [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance); you are responsible for meeting them and OpenAI's. Check them before using either image.

**Enabling:** run `pnpm test:isolation` on the runner host, then an Owner or Admin records that evidence when enabling. The tests cover the image built from `tests/fixtures/fake-cli`; another image or host needs its own run.

## Credentials
The platform never collects, transfers or intermediates personal subscription credentials or session tokens. A CLI user signs in through the provider's own flow on their own host. API keys are write-only, stored with public-key envelope encryption (the API encrypts; only the worker holds the private key and decrypts) and never appear in responses, prompts or logs.

## Execution and egress
No arbitrary shell. Fixed executable and argv, isolated execution (container or OS sandbox); a CLI that cannot authenticate and run tool-free inside it stays disabled. API providers run in the worker; CLI adapters run in the runner. The worker may also reach local model endpoints, including on the host, that the operator has approved by name . Nothing else on the host or private network is reachable. Model endpoints use an operator-only allowlist, separate from URL fetching, with redirect validation and DNS rebinding protection; link-local and metadata addresses are always refused. Custom compatible providers are OpenAI-compatible only in this version. There is no automatic provider fallback in this version. Ollama cloud models count as remote egress and need the same consent; "local" requires cloud features off. Custom base URLs are operator-only.

## Operator endpoints
The API and the worker load the file named by `AI_ENDPOINTS_FILE` at start; only the worker connects (empty: no local or custom endpoints). Mount it read-only into the `api` and `worker` containers, for example with a Compose override file, and restart both after a change. A file either cannot read or parse stops it. Under local only, an Ollama endpoint receives prompts only if it reports its cloud features off at `GET /api/status`.

```json
{"endpoints": {
  "office-ollama": {"kind": "ollama", "url": "http://10.0.0.5:11434", "location": "local"},
  "named-ollama": {"kind": "ollama", "url": "http://ollama.internal:11434", "location": "local", "addresses": ["10.0.0.5"]}
}}
```

Names are 1 to 64 characters of `a-z 0-9 _ -`. `kind` is `ollama` or `openai_compatible`. `location` is `local` (HTTP or HTTPS; loopback or private addresses) or `remote` (HTTPS; public addresses). URLs carry no credentials, query or fragment. A local HTTP endpoint named by host name must list `addresses`, its approved loopback or private IP addresses; it is refused if the name resolves to any other. No other entry takes the list. The vendor APIs have fixed URLs and take no entry. Turn Ollama's cloud features off before declaring its endpoint local: the gateway recognizes cloud models only by a `-cloud` or `:cloud` name. Details: .
