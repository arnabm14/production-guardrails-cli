---
name: cf-workers-d1-preflight
version: 1.0.0
description: Zero-dependency pre-deploy auditor for Cloudflare Workers, Pages Functions, and D1 SQLite databases that catches real production failures before wrangler deploy.
author: Arnab Mondal (ZeroStack Studio)
license: MIT
tags:
  - cloudflare-workers
  - cloudflare-d1
  - devops
  - security
  - sqlite
---

# Cloudflare Workers & D1 Production Preflight Auditor

Run a fast, offline, zero-dependency static preflight audit on any Cloudflare Workers, Pages Functions, or D1 SQLite repository before deploying to production.

## Why This Skill Exists
Cloudflare Workers and D1 fail in subtle ways that standard linters miss:
- **D1 SQLite 50-byte `LIKE` limit:** Running `LIKE '%<64-char-sha256>%'` works locally on short strings and crashes remotely in production D1 with `LIKE or GLOB pattern too complex`.
- **D1 compound `UNION ALL` limit:** Chaining 6+ `UNION ALL` clauses throws `SQLITE_ERROR: too many terms in compound SELECT` (`code: 7500`).
- **Missing `nodejs_compat`:** Importing `node:crypto` or `node:buffer` without `nodejs_compat` in `wrangler.toml` / `wrangler.jsonc` breaks edge builds.
- **Hardcoded secrets in Wrangler config:** Accidentally putting API keys, JWT secrets, or private keys in `[vars]` instead of `wrangler secret put`.
- **Blind production deploys:** Missing `observability` logs/traces or stale `compatibility_date` (> 180 days old).
- **SQL injection in `.prepare(...)`:** Template-literal interpolation (`${...}`) inside D1 SQL queries instead of `.bind(...)`.

## Quick Usage

Run the zero-dependency Node.js 18+ CLI directly on any project directory:

```bash
node scripts/preflight_audit.mjs /path/to/your-worker-repo
```

Optional JSON output for CI/CD gates (exits with code `1` if any `P0` blocker is found):

```bash
node scripts/preflight_audit.mjs /path/to/your-worker-repo --json --fail-on-p0
```

## Agent Workflow Instructions
1. Locate the user's Cloudflare Worker / Pages directory containing `wrangler.toml`, `wrangler.jsonc`, or `wrangler.json`.
2. Execute `node scripts/preflight_audit.mjs <project_dir> --json`.
3. Present findings grouped by severity (`P0 BLOCKER`, `P1 HIGH`, `P2 MEDIUM`) with exact `file:line` references and concrete fixes:
   - Replace `LIKE '%hash%'` with `json_extract(payload_json, '$.field') = ?` or an indexed equality column.
   - Replace interpolated D1 SQL with `.prepare('... WHERE id = ?').bind(id)`.
   - Move any secret in `[vars]` to `wrangler secret put <NAME>`.
   - Add `compatibility_flags = ["nodejs_compat"]` whenever `node:*` built-ins are imported.
   - Enable `observability.enabled = true` and `observability.traces.enabled = true`.
4. Re-run `preflight_audit.mjs` after applying fixes to confirm `0` P0 blockers before running `wrangler deploy`.

## Self-Test
Verify all 6 built-in audit detectors offline:

```bash
node scripts/preflight_audit.test.mjs
```
