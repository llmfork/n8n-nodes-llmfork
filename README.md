# `n8n-nodes-llmfork`

Zero-runtime-dependency MIT community node for [n8n](https://n8n.io) connecting workflows (including **Evolution API** WhatsApp AI agents) to the **LLMFork** AI gateway (`https://api.llmfork.com`).

Built strictly on Node.js 22.12+ built-ins (`fetch`, `FormData`, `Blob`, `AbortSignal.timeout`) with zero third-party runtime packages and pure `BigInt` microdollar telemetry parsing.

---

## Key Capabilities

- **Honest `Auto-Cache` Framing:** Volatile RAM `Auto-Cache` saves **`~88%` strictly on repeated prompt input tokens** (`system` + `tools` on cache-read hits). Depending on output token share, typical multi-turn workflow bills drop by **`~50%–80%` overall** — uncached input and output tokens always bill at standard `1.00x` rates. Enabling or disabling `Auto-Cache` is configured on the virtual key in the LLMFork Console; this node optionally overrides the per-request cache TTL via `X-LLMFork-Cache-TTL-Policy` (`default_5m` or `auto_1h`).
- **Zero-Prompt-Storage (ZDR) Posture:** Prompts and workflow payloads are never written to disk by the gateway and never interpolated into node error strings. Error bodies returned by upstream HTTP failures are capped and scrubbed (`Bearer`, `sk-lfrk-*`, `sk-*`) before surfacing.
- **Workflow Spend Attribution:** Attach opaque `X-LLMFork-Tag` (max 64 chars) and `X-LLMFork-Session-Id` (max 64 chars, allowed: `[A-Za-z0-9._:/-]`) headers per execution for per-client or per-workflow budget reporting. Avoid placing phone numbers or customer PII in headers.
- **Explicit Opt-In Fallback Chains (`models[]`):** Pass a comma- or newline-separated list of fallback models alongside the primary model without mutating prompt content. Virtual models (`llmfork/ping`, `llmfork/budget-guard`) cannot be placed inside `models[]`.
- **Opt-In Budget Triage (`llmfork/budget-guard`):** Toggle `budgetGuard` to route requests through `llmfork/budget-guard` when no explicit custom model is specified. Cannot be combined with `fallbackModels`.
- **Exact `BigInt` Microdollar Telemetry:** Microdollar response headers (`X-LLMFork-Loop-Saved-Uusd`, `X-LLMFork-Key-Budget-Limit-Uusd`, `X-LLMFork-Key-Budget-Remaining-Uusd`, and dry-run/canary `X-LLMFork-Cost-Uusd`) are parsed strictly as integer microdollars (`$1.00 = 1,000,000 µUSD`) and formatted to exact 6-decimal USD strings using `BigInt` arithmetic (no floating-point rounding drift).

---

## Supported Operations

| Operation | HTTP Endpoint | Purpose |
| :--- | :--- | :--- |
| **`chatCompletion`** | `POST /v1/chat/completions` | Chat completions with optional `cacheTtlPolicy` (`X-LLMFork-Cache-TTL-Policy`: `default_5m` or `auto_1h`), optional `budgetGuard` (`llmfork/budget-guard`), fallback `models[]`, `temperature`, `maxTokens`, `workflowTag`, and `sessionId`. Enabling/disabling `Auto-Cache` itself is controlled on the virtual key in the LLMFork Console dashboard. |
| **`embeddings`** | `POST /v1/embeddings` | Vector embeddings for catalog/FAQ RAG workflows under the same virtual key (default `text-embedding-3-small`). |
| **`transcribeAudio`** | `POST /v1/audio/transcriptions` | Multipart Whisper audio transcription (`openai/whisper-1`) for WhatsApp / Evolution API voice notes (`base64` or `data:*;base64,...`, fail-closed 20 MiB decoded cap). |
| **`ping`** | `POST /v1/chat/completions` | `$0.00` dry-run connectivity and authentication check using virtual model `llmfork/ping`. |
| **`listModels`** | `GET /v1/models` | Fetch the active gateway model catalog using your Bearer virtual key. |

---

## Credentials (`LLMFork API`)

Configure the **`LLMFork API`** credential in n8n:

- **API Key** (`apiKey`, required, masked): Your virtual key (`sk-lfrk-v1-...`).
- **Base URL** (`baseUrl`, optional, default `https://api.llmfork.com`): Trailing slashes and an optional trailing `/v1` suffix are stripped automatically. `https://` is enforced for remote hosts; plaintext `http://` is permitted strictly for loopback development (`127.0.0.1`, `localhost`, `[::1]`). Credentials in URLs, query strings, fragments, and control characters are rejected.

The built-in credential test calls `GET /v1/models`.

---

## Telemetry Output Headers

Every operation extracts Glass-Box headers emitted by the live gateway into `telemetry`:

| Output Field | Source Header | Emitted On | Format |
| :--- | :--- | :--- | :--- |
| `requestId` | `x-request-id` | All routes | Gateway request ID |
| `resolvedModel` | `x-llmfork-resolved-model` | Paid routes (when resolved/aliased), `ping`, canary fallback | Resolved canonical model ID |
| `upstreamClass` | `x-llmfork-upstream-class` | Paid routes (`/v1/chat/completions`, `/v1/embeddings`, `/v1/audio/transcriptions`) | e.g. `class_a_us_closed`, `class_b_open_or_direct` |
| `cacheRatio` | `x-llmfork-cache-ratio` | Paid routes | Observed cache-read ratio (`0.00`..`1.00`) |
| `cacheTtl` | `x-llmfork-cache-ttl` | Paid routes (when applicable) | `5m` or `1h` |
| `loopSavedUusd` | `x-llmfork-loop-saved-uusd` | Paid routes | Raw integer microdollar string |
| `loopSavedUsd` | derived via `BigInt` | Paid routes | Exact 6-decimal USD string |
| `keyBudgetLimitUusd` | `x-llmfork-key-budget-limit-uusd` | Paid routes (when key budget cap is set) | Raw integer microdollar string |
| `keyBudgetLimitUsd` | derived via `BigInt` | Paid routes (when key budget cap is set) | Exact 6-decimal USD string |
| `keyBudgetRemainingUusd` | `x-llmfork-key-budget-remaining-uusd` | Paid routes (when key budget cap is set) | Raw remaining key budget (µUSD) |
| `keyBudgetRemainingUsd` | derived via `BigInt` | Paid routes (when key budget cap is set) | Exact 6-decimal USD string |
| `errorCode` | `x-llmfork-error-code` | Error responses (when present) | Machine-readable error code |
| `mode` | `x-llmfork-mode` | `llmfork/ping` / micro-canary only (`dry_run`, `canary_fallback_ping`, `micro_canary`) | Execution mode string |
| `costUusd` | `x-llmfork-cost-uusd` | `llmfork/ping` / micro-canary only (`0`) | Raw integer microdollar string |
| `costUsd` | derived via `BigInt` | `llmfork/ping` / micro-canary only | Exact 6-decimal USD string (`0.000000`) |
| `settlementStatus` | `x-llmfork-settlement-status` | `llmfork/ping` / micro-canary only (`PING_FREE`, `CANARY_FREE`) | Settlement status string |

---

## Typical `n8n` + `Evolution API` WhatsApp Pattern

1. Webhook receives an `Evolution API` message event.
2. If the payload contains an `audioMessage`, pass its base64 bytes to **LLMFork → `transcribeAudio`** (`openai/whisper-1`, `mimeType: audio/ogg`).
3. Optional: call **LLMFork → `embeddings`** to retrieve matching FAQ/catalog chunks.
4. Call **LLMFork → `chatCompletion`** with a stable `systemPrompt` prefix (with `Auto-Cache` enabled on your virtual key in LLMFork Console, and optional `cacheTtlPolicy: "default_5m"` or `"auto_1h"`), `workflowTag: "wa:support"`, opaque `sessionId`, and optional `fallbackModels`.
5. Run **LLMFork → `ping`** during onboarding to confirm auth and headers at `$0.00` cost.

---

## Compatibility

Requires Node.js `>=22.12.0` for ESM `require(esm)` loading in n8n hosts. If targeting older Node 20 LTS hosts prior to npm catalog publishing, compile to CommonJS before publishing.

---

## Build & Typecheck

```bash
npm run typecheck
npm run build
```

Requires Node.js `>=22.12.0`. No runtime dependencies are installed.

## License

MIT © 2026 LLMFork Ops (`ops@llmfork.com`)
