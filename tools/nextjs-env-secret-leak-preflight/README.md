# Next.js Env & Client Bundle Secret Leak Preflight (Free)

Zero-dependency Node.js 18+ pre-commit and pre-deploy scanner for Next.js App Router and Pages Router repositories. Catches `NEXT_PUBLIC_` secret leaks, unignored `.env` files, `next.config` client bundle inlining, and hardcoded Stripe, Supabase, Firebase, OpenAI, Anthropic, and AWS keys offline in milliseconds.

## Real CLI Output Example

```text
Next.js Secret Leak Preflight: /repo/my-nextjs-app
Files scanned: 38 | P0: 4 | P1: 1 | Status: FAIL

[P0] NEXT_PUBLIC_SECRET_VAR (.env.local:2)
  Issue: Browser-exposed env var "NEXT_PUBLIC_STRIPE_SECRET_KEY" will be bundled into client JavaScript.
  Fix:   Remove the NEXT_PUBLIC_ prefix, read strictly in server Route Handlers/Server Actions, and rotate the key.

[P0] UNIGNORED_DOTENV_FILE (.env.local:1)
  Issue: Secret file ".env.local" is not ignored by .gitignore.
  Fix:   Add ".env*" (with !.env.example) to .gitignore before pushing to git.

[P0] HARDCODED_PROVIDER_KEY (src/lib/payments.ts:3)
  Issue: Hardcoded Stripe live secret prefix detected (redacted).
  Fix:   Revoke key immediately, purge from git history, and load from server environment variables.
```

## Commands

```bash
# Scan your Next.js repo before git push / deploy
node scripts/preflight_secrets.mjs .

# JSON output + CI fail gate on any P0 leak
node scripts/preflight_secrets.mjs . --json --fail-on-p0

# Run all 12 offline unit tests
node scripts/preflight_secrets.test.mjs
```

## Lock Down the Rest of Your Stack (ZeroStack Studio)
Built by Arnab Mondal (https://www.agensi.io/creators/arnab-mondal):
- **Cloud, Data & Security Dev Guardrails Bundle (4 Skills - $24, Save 43%):** GCP BigQuery Cost & IAM Guard + dbt Warehouse Cost Auditor + Supabase & Next.js RLS Security Auditor + VoiceProof -> https://www.agensi.io/bundles/cloud-data-security-dev-guardrails-bundle-4-skills
- **Supabase & Next.js RLS Security Auditor ($12 -> $9 launch deal):** https://www.agensi.io/skills/supabase-nextjs-rls-auditor
- **Book a 1:1 Security & Architecture Review (Rs 199 on TopMate):** https://topmate.io/arnab14/2478561
