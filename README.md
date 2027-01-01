# Recurring Auditor

Series-level recurring expense, renewal, and cash-flow auditor running on a single **Cloudflare Worker with Static Assets + D1 + Cron Triggers + Workers AI + Cloudflare Email Sending**, with a built-in dual-auth MCP server (`/mcp`).

## Deploy & Rollback

- **Deploy path:** Push to `master` = automated production deploy via Cloudflare Workers Builds (runs `wrangler d1 migrations apply recurring-db --remote`, builds static assets with `npm run build`, and deploys the Worker). No manual deploys.
- **Rollback:** Roll back to any previous Worker version in Cloudflare Workers → Deployments (or `git revert <sha> && git push origin master`).

## Architecture

- **Runtime:** Single Cloudflare Worker (`src/worker/index.ts`) serving:
  - Static React SPA (`dist/` via `ASSETS` binding, `no-cache` on HTML)
  - REST API (`/api/*`) backed by Cloudflare D1 (`DB`)
  - Dual-auth MCP server (`/mcp`) + OAuth 2.1/PKCE + DCR (`/.well-known/oauth-*`, `/oauth/*`)
  - Scheduled Cron Trigger (`0 */6 * * *`) for chunked upstream sync, transactional email receipt ingestion, and anti-nag digest delivery
- **Pure Detection & Forecasting Engine (`src/engine/`):** Zero runtime coupling; fully covered by Vitest unit tests (`tests/engine.test.ts`, `tests/mcp-auth.test.ts`).

## Detection Rules

1. **Posted transactions only:** Pending transactions are excluded from detection and price-creep (shown visually as `pending_match` only). Paired refunds/credits within 21 days are excluded so refunded renewals never count as paid cycles.
2. **Series-level clustering:** Normalizes payment-processor prefixes (`SQ *`, `TST*`, `PAYPAL *`, etc.) and store numbers, then clusters by `(normalized_merchant, account, amount_cluster, anchor_day)` and cadence fit. Same-merchant/same-account subscriptions (e.g., multiple Apple charges) remain distinct, while chronological price step-changes and trial→paid conversions stay in a single series.
3. **Cadences:** Weekly, biweekly, twice-monthly (any two anchor days, e.g. 5th & 20th), monthly, quarterly, semiannual, annual, and custom. Single-occurrence annual charges (e.g., insurance, domains) are predicted in the Review queue with cancel-by dates—never silently dropped.
4. **Staleness-aware expected-vs-actual matching:** Overdue alerts fire only after the date window closes **and** the account's `last_synced_at` is fresh. Stale accounts render `unknown_stale` instead of false overdue.
5. **Cross-account card-change continuity:** When a series stops on one card right before resuming on another for the same merchant and similar amount, surfaces a `moved_card_suspected` merge suggestion instead of noisy separate `series_stopped` + `new_series` alerts.
6. **Checking Cash-Flow Safety vs. Recurring Burn:** Strictly separated so credit card subscriptions are never double-counted alongside credit card autopay payments.
7. **Permanent user corrections:** Dismiss, cancel, rename, cadence/amount overrides, merges, owner tags, tax flags, and notes are stored in `series_corrections` and `merchant_aliases` in D1 and re-applied deterministically on every detection run. Dismissed items never re-ask.

## Required Secrets & Configuration

Store all secrets as Cloudflare Worker secrets (`wrangler secret put <NAME>`) or local git-ignored `.dev.vars` — never commit values:

| Secret / Var | Purpose |
|---|---|
| `PUBLIC_ORIGIN` | Public custom domain origin (e.g., `https://<custom-domain>`) for OAuth issuer/audience and digest links |
| `MONARCH_MCP_URL` | Upstream finance MCP `/mcp` endpoint URL |
| `MONARCH_MCP_TOKEN` | Static bearer token for server-to-server calls to upstream finance MCP |
| `YAHOO_MCP_URL` | Upstream email MCP `/mcp` endpoint URL (Pass 2 transactional receipt ingestion) |
| `YAHOO_MCP_TOKEN` | Static bearer token for read-only calls to upstream email MCP |
| `MCP_BEARER_TOKEN_HASH` | Lowercase SHA-256 hex hash of the static bearer token for this app's `/mcp` endpoint |
| `DIGEST_TO_EMAIL` | Verified destination email address for Cloudflare Email Sending digests |
| `DIGEST_FROM_EMAIL` | Verified sender address on the onboarded Cloudflare Email Sending domain |
| `OAUTH_STATIC_CLIENT_ID` *(optional)* | Optional pre-configured static OAuth client ID fallback |
| `OAUTH_STATIC_CLIENT_SECRET_HASH` *(optional)* | SHA-256 hex hash of the optional static OAuth client secret |

## Local Development & Verification

```bash
npm install
npm run db:migrate:local
npm test
npm run typecheck
npm run build
npm run dev:worker
```

## Digest & Anti-Nag Setup

- Silent by default: digests send only when new un-emailed open findings exist, or on the quarterly review schedule (Jan 1 / Apr 1 / Jul 1 / Oct 1).
- Low-confidence and email-predicted items live in the Review queue (badge count + summary line in digest, never per-item pings).
- Uses Cloudflare Email Sending via the native `EMAIL` Worker binding with both HTML and plain-text bodies.
