# AGENTS.md

Series-level recurring expense, renewal, and cash-flow auditor built on Cloudflare Workers with Static Assets, D1, Cron Triggers, Workers AI, and Cloudflare Email Sending, exposing a dual-auth MCP server (`/mcp`).

## Status (as of 2027-01-01)
- Core detection engine, expected-vs-actual matcher, 90-day forecast, checking cash-flow safety, backtest engine, dual-auth MCP/OAuth 2.1 server, Pass 2 Tier A & Tier B services, and executive-polished responsive React SPA (desktop sidebar + mobile nav, SVG charts for 8-week horizon / amount history / cash-flow safety curves, merchant avatars, paginated 435+ series & 363+ accounts tables) implemented.
- Automated tests: **20 passed (20)** across `tests/engine.test.ts` (17) and `tests/mcp-auth.test.ts` (3); `tsc --noEmit` and `vite build` pass.
- Live Monarch MCP sync verified end-to-end (Streamable HTTP `initialize` + `Mcp-Session-Id` + FastMCP `structuredContent.result` unwrap + $O(T)$ indexed engine): 363 accounts, 5,337 transactions (18-month backfill `2025-07-05` → `2026-12-31`), 435 detected series.
- Live Gemini custom MCP OAuth 2.1 connection verified end-to-end (DCR → PKCE S256 consent behind Access PIN → token exchange → `/mcp` Streamable HTTP with `run_worker_first` + `202 Accepted` for `notifications/initialized`).
- Provisioned & deployed live on Cloudflare: Worker `recurring-auditor` (`workers_dev: false`, `preview_urls: false`, cron `0 */6 * * *`), custom domain attached, Workers Builds auto-deploy on `master` verified live, D1 database `recurring-db` (`103122de-08f8-42b7-9a17-8be7a7db3082`, migration `0001_init.sql` applied remotely), and all 3 Access apps verified externally (`/` and `/oauth/authorize` → 302 Access PIN, `/.well-known/oauth-protected-resource` → 200 JSON, `/mcp` unauth → 401 with `resource_metadata`).
- Deploy path: push to `master` = deploy via Cloudflare Workers Builds (D1 migrations first, then `vite build` + Worker deploy). Rollback via Cloudflare Workers Deployments or `git revert`.

## Where work picks up next
- Run real-history Backtest on Accounts, test Yahoo MCP email receipt sync, confirm the green dot on the index health check, and verify the polished UI in Microsoft Edge and iPad Safari.

## Layout
- `src/engine/` — Pure TypeScript detection, normalization, expected-vs-actual matching, forecasting, cash-flow safety, card optimization, inflation index, quarterly review, backtest, and generic synthetic fixtures.
- `src/worker/` — Cloudflare Worker entrypoint (`index.ts`), D1 layer (`db.ts`), REST API (`api.ts`), dual-auth MCP + OAuth 2.1/PKCE/DCR server (`mcp-server.ts`), upstream MCP chunked sync & email parser (`mcp-client.ts`), Workers AI helpers (`ai.ts`), and Email Sending digest (`digest.ts`).
- `src/ui/` — Vite + React 19 responsive SPA (`Dashboard`, `Series` + Detail + What-If, `Forecast` + Cash-Flow Safety, `Findings`, `Review`, `Insights`, `Accounts`, `Settings`).
- `migrations/0001_init.sql` — D1 schema.
- `tests/` — Vitest unit tests for engine and MCP/OAuth auth.

## Rules (do not regress)
- Posted transactions only for detection and price-creep; pair/exclude refunds within 21 days.
- Stale accounts must render `unknown_stale`, never `overdue`.
- Checking Cash-Flow Safety must strictly exclude credit-card-billed subscriptions so CC autopay is never double-counted.
- User corrections (`series_corrections`, `merchant_aliases`) survive re-detection forever; dismissed items never re-ask.
- Public-repo safety: keep `recurring-auditor-spec.md` git-ignored; zero personal names, emails, secrets, or private hostnames in committed files.
- Non-printing footer `Build <7-char sha>` on every deployed page.
- Whole-host Access app policies must read `Nick only`, `Index health check`.

## OAuth Revocation
To instantly revoke all OAuth 2.1 grants without affecting the static bearer token:
```bash
npx wrangler d1 execute recurring-db --remote --command "UPDATE oauth_tokens SET revoked = 1; DELETE FROM oauth_codes;"
```

## Working rules
- Follow global conventions in `C:\dev\dev-backup-scripts\AGENTS-global.md`.
- Default branch is `master` (LF line endings via `.gitattributes`).

## Environment
- Windows 11, PowerShell 5.1, Node v26.15.1, npm 11.21.3.

## Decided: do not raise again
- Cloudflare Worker with Static Assets chosen over Cloudflare Pages (2027-01-01) — single deployable with native Cron Triggers, D1, Workers AI, Email Sending, and clean `/mcp` + `/.well-known/*` routing.

## History
- 2027-01-01: Initial full autonomous build (v1 + Pass 2 Tier A & B + dual-auth MCP/OAuth 2.1 + D1 migrations + responsive SPA).
