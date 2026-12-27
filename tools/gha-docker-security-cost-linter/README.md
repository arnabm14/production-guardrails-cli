# GitHub Actions & Dockerfile Security + Cost Linter (Free)

Zero-dependency Node.js 18+ static linter that audits `.github/workflows/*.yml` and `Dockerfile*` files offline in milliseconds. Catches supply-chain unpinned actions, `pull_request_target` secret exfiltration, hung 6-hour CI billing traps, root Docker containers, and secrets baked into `ENV` layers.

## Real CLI Output Example

```text
GitHub Actions & Dockerfile Security + Cost Audit: /repo/my-service
Files scanned: 4 (2 workflows, 2 Dockerfiles) | P0: 4 | P1: 5 | P2: 1 | Status: FAIL

[P0] GHA_PR_TARGET_INJECTION (.github/workflows/ci.yml:4)
  Issue: Workflow uses pull_request_target and checks out untrusted PR head code.
  Fix:   Use pull_request for untrusted code builds, or never checkout PR head ref under pull_request_target.

[P0] GHA_BROAD_PERMISSIONS (.github/workflows/ci.yml:1)
  Issue: Workflow grants permissions: write-all.
  Fix:   Set least-privilege top-level permissions (e.g. permissions: { contents: read }).

[P0] DOCKER_HARDCODED_ENV_SECRET (Dockerfile:6)
  Issue: Dockerfile ENV/ARG embeds a hardcoded secret candidate ("API_SECRET_KEY").
  Fix:   Remove hardcoded secrets from Dockerfile and inject via runtime env or BuildKit --mount=type=secret.

[P0] DOCKER_RUNNING_AS_ROOT (Dockerfile:1)
  Issue: Final Docker stage runs as root (no non-root USER instruction found).
  Fix:   Create and switch to a non-root user (e.g. USER node or adduser + USER appuser) before CMD/ENTRYPOINT.
```

## Commands

```bash
# Audit current repo
node scripts/lint_gha_docker.mjs .

# JSON output + CI fail gate on P0 findings
node scripts/lint_gha_docker.mjs . --json --fail-on-p0

# Run all 12 offline unit tests
node scripts/lint_gha_docker.test.mjs
```

## Upgrade Your Full Stack with ZeroStack Guardrail Bundles
Built by Arnab Mondal at ZeroStack Studio (https://www.agensi.io/creators/arnab-mondal):
- **Cloud, Data & Security Dev Guardrails Bundle (4 Skills - $24, Save 43%):** GCP BigQuery Cost & IAM Guard + dbt Warehouse Cost Auditor + Supabase & Next.js RLS Security Auditor + VoiceProof Ed25519 Audio Seal -> https://www.agensi.io/bundles/cloud-data-security-dev-guardrails-bundle-4-skills
- **ZeroStack Production Guardrails Suite (4 Skills - $39, Save 36%):** MediPulse Voice ER + BioShield Drug Safety Screener + Bechna Sealed-Floor Negotiator + VoiceProof -> https://www.agensi.io/bundles/zerostack-production-guardrails-suite-4-skills
