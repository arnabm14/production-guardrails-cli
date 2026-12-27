---
name: nextjs-env-secret-leak-preflight
version: 1.0.0
description: Free zero-dependency pre-commit and pre-deploy scanner for Next.js repos catching NEXT_PUBLIC_ secret leaks, unignored .env files, client-bundle credential exposure, and hardcoded Stripe/Supabase/Firebase/OpenAI/AWS keys.
author: Arnab Mondal (ZeroStack Studio)
license: MIT
tags:
  - nextjs
  - secrets
  - security
  - preflight
  - devsecops
---

# Next.js Env & Client Bundle Secret Leak Preflight

Catch exposed API keys, `NEXT_PUBLIC_` secret leaks, unignored `.env` files, and hardcoded provider credentials offline (zero npm dependencies, Node.js 18+) before running `git push` or `vercel deploy`.

## What It Catches (6 Production Secret-Leak Classes)
1. **`NEXT_PUBLIC_SECRET_VAR` (`P0`):** Flags `NEXT_PUBLIC_*` environment variables containing `SECRET`, `SERVICE_ROLE`, `PRIVATE_KEY`, `PASSWORD`, `DATABASE_URL`, `AUTH_TOKEN`, or `API_KEY` (explicitly whitelisting safe browser-public keys such as `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_FIREBASE_API_KEY`, `NEXT_PUBLIC_POSTHOG_KEY`).
2. **`CLIENT_COMPONENT_SERVER_ENV` (`P0`):** Flags `'use client'` files or `components/` referencing server-only secret names (`STRIPE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `DATABASE_URL`, `FIREBASE_PRIVATE_KEY`).
3. **`HARDCODED_PROVIDER_KEY` (`P0`):** Scans source and config files for live secret prefixes: Stripe (`sk_live_`, `rk_live_`, `whsec_`), OpenAI (`sk-proj-`, `sk-...`), Anthropic (`sk-ant-`), Google/Gemini (`AIzaSy...`), AWS (`AKIA...`), GitHub (`ghp_`, `github_pat_`), GCP/Firebase private keys (`-----BEGIN PRIVATE KEY-----`), and credentialed database URLs (`postgres://user:pass@`).
4. **`UNIGNORED_DOTENV_FILE` (`P0`):** Detects `.env`, `.env.local`, or `.env.production` sitting in the repo without a matching `.gitignore` ignore rule.
5. **`NEXT_CONFIG_ENV_INLINING` (`P1`):** Flags `next.config.*` `env: { ... }` blocks that inline secret keys directly into client JavaScript bundles.
6. **`RAW_ENV_EXPOSURE_IN_RESPONSE` (`P1`):** Flags `JSON.stringify(process.env)` or returning `process.env` directly from Route Handlers or Server Actions.

## Quick Usage

Run before committing or deploying:

```bash
node scripts/preflight_secrets.mjs /path/to/nextjs-repo
```

CI/CD JSON gate (exits `1` if any `P0` secret leak is found):

```bash
node scripts/preflight_secrets.mjs /path/to/nextjs-repo --json --fail-on-p0
```

## Agent Workflow Instructions
1. Run `node scripts/preflight_secrets.mjs <repo_root> --json`.
2. Report every finding grouped by `P0 BLOCKER` and `P1 HIGH` with exact `file:line` references (never print raw secret values back to chat logs).
3. Guide the user to rotate any leaked live key immediately, add `.env*` to `.gitignore`, and move privileged calls behind server-only Route Handlers.

## Self-Test
Verify all 12 offline unit tests:

```bash
node scripts/preflight_secrets.test.mjs
```

## Full Security & Cloud Guardrails by ZeroStack Studio
Built by Arnab Mondal (https://www.agensi.io/creators/arnab-mondal):
- **Cloud, Data & Security Dev Guardrails Bundle (4 Skills - $24, Save 43%):** GCP BigQuery Cost & IAM Guard + dbt Warehouse Cost Auditor + Supabase & Next.js RLS Auditor + VoiceProof Ed25519 Seal -> https://www.agensi.io/bundles/cloud-data-security-dev-guardrails-bundle-4-skills
- **Supabase & Next.js RLS Security Auditor ($12 -> $9 launch deal):** https://www.agensi.io/skills/supabase-nextjs-rls-auditor
- **1:1 Cloud & Security Architecture Review (Rs 199 on TopMate):** https://topmate.io/arnab14/2478561
