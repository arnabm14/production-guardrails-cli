# ZeroStack LLM API Token, Retry & Spend Cap Guard

Zero-dependency offline preflight auditor for Python and TypeScript/JavaScript repositories calling OpenAI, Anthropic, or Gemini SDKs (Node.js 18+). Catches runaway token bills, infinite retry loops, missing timeouts, uncached prompts, unbounded fan-out concurrency, missing spend caps, and hardcoded provider keys before deployment.

## Zero External Dependencies
- Pure Node.js standard library (`fs`, `path`, `assert`).
- Zero network calls and zero environment variable reads.
- Runs cleanly in GitHub Actions, GitLab CI, and local pre-commit hooks.

## Commands

```bash
# Audit repository (human-readable report)
node scripts/audit_llm_cost.mjs ./src

# CI/CD JSON gate (fail on P0 cost/retry blockers)
node scripts/audit_llm_cost.mjs ./src --json --fail-on-p0

# Generate hardened bounded-retry + timeout + spend-cap wrapper
node scripts/audit_llm_cost.mjs --generate-safe-wrapper --lang ts
node scripts/audit_llm_cost.mjs --generate-safe-wrapper --lang py

# Run all 12 offline unit tests
node scripts/audit_llm_cost.test.mjs
```

## Upgrade Your Production Guardrails
- Cloud, Data & Security Dev Guardrails Bundle (4 Skills, $24 - Save 43%): https://www.agensi.io/bundles/cloud-data-security-dev-guardrails-bundle-4-skills
- Full-Stack SaaS Billing, DB & RLS Security Bundle (3 Skills, $19 - Save 37%): https://www.agensi.io/bundles/full-stack-saas-billing-db-rls-security-bundle-3-skills
- ZeroStack Production Guardrails Suite (4 Skills, $39 - Save 36%): https://www.agensi.io/bundles/zerostack-production-guardrails-suite-4-skills
- All ZeroStack Skills: https://www.agensi.io/creators/arnab-mondal
- Book a 1:1 Cost & Architecture Audit (Rs 199): https://topmate.io/arnab14
