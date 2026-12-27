---
name: gha-docker-security-cost-linter
version: 1.0.0
description: Free zero-dependency static security and CI cost linter for GitHub Actions workflows and Dockerfiles catching supply-chain risks, pull_request_target injection, runaway CI billing, root containers, and baked secrets.
author: Arnab Mondal (ZeroStack Studio)
license: MIT
tags:
  - github-actions
  - docker
  - devsecops
  - ci-cd
  - security
---

# GitHub Actions & Dockerfile Security + Cost Linter

Run an instant, offline, zero-dependency security and billing audit across every `.github/workflows/*.yml` file and `Dockerfile` in any repository before merging or deploying.

## What It Catches (11 Production Security & CI Cost Traps)

### GitHub Actions Workflows (`.github/workflows/*.yml`)
1. **`GHA_PR_TARGET_INJECTION` (`P0`):** `pull_request_target` combined with checking out untrusted PR head code or executing untrusted inputs (allows attackers to steal repo secrets from forks).
2. **`GHA_EXPRESSION_INJECTION` (`P0`):** Untrusted `${{ github.event.issue.title }}`, `pull_request.title`, `comment.body`, or `head_ref` interpolated directly inside `run:` shell scripts.
3. **`GHA_BROAD_PERMISSIONS` (`P0`):** `permissions: write-all` or missing least-privilege `permissions:` block.
4. **`GHA_UNPINNED_ACTION` (`P1`):** Third-party `uses: owner/action@v4` or `@main` not pinned to an immutable 40-character commit SHA (supply-chain tag takeover risk).
5. **`GHA_MISSING_TIMEOUT_MINUTES` (`P1`):** Job omits `timeout-minutes` (GitHub defaults to 360 minutes, turning hung tests into expensive CI bills).
6. **`GHA_MISSING_CONCURRENCY_CANCEL` (`P2`):** `push` / `pull_request` workflow lacks `concurrency` with `cancel-in-progress: true`, wasting duplicate runner minutes on rapid commits.

### Dockerfiles (`Dockerfile*`)
7. **`DOCKER_HARDCODED_ENV_SECRET` (`P0`):** `ENV` or `ARG` baking secrets/tokens/passwords permanently into container image layers.
8. **`DOCKER_RUNNING_AS_ROOT` (`P0`):** Final build stage has no non-root `USER` instruction.
9. **`DOCKER_UNPINNED_LATEST_TAG` (`P1`):** `FROM image:latest` or untagged base image breaking deterministic builds.
10. **`DOCKER_ADD_INSTEAD_OF_COPY` (`P1`):** `ADD` used for remote URLs or local files instead of explicit `COPY`.
11. **`DOCKER_CURL_PIPE_SH` (`P1`):** Unverified `curl ... | sh` / `wget ... | bash` execution during image build.

## Quick Usage

Audit any repository:

```bash
node scripts/lint_gha_docker.mjs /path/to/repo
```

CI/CD JSON gate (exits `1` if any `P0` blocker exists):

```bash
node scripts/lint_gha_docker.mjs /path/to/repo --json --fail-on-p0
```

## Agent Workflow Instructions
1. Run `node scripts/lint_gha_docker.mjs <repo_root> --json`.
2. Report findings grouped by `P0 BLOCKER`, `P1 HIGH`, and `P2 MEDIUM` with exact `file:line` pointers and concrete patches (SHA pinning, `permissions: { contents: read }`, `timeout-minutes: 15`, non-root `USER appuser`, BuildKit `--mount=type=secret`).
3. Re-run the linter after fixes to confirm `0` P0 blockers.

## Self-Test
Verify all 12 offline unit tests:

```bash
node scripts/lint_gha_docker.test.mjs
```

## More Zero-Dependency Guardrail Skills by ZeroStack Studio
If this free linter saved you from a CI supply-chain leak or surprise bill, check out our full production guardrail bundles on Agensi:
- **Cloud, Data & Security Dev Guardrails Bundle (4 Skills - Save 43%, $24):** BigQuery Cost & IAM Guard + dbt Warehouse Cost Auditor + Supabase & Next.js RLS Security Auditor + VoiceProof Ed25519 Seal (`https://www.agensi.io/bundles/cloud-data-security-dev-guardrails-bundle-4-skills`)
- **ZeroStack Production Guardrails Suite (4 Skills - Save 36%, $39):** MediPulse Voice ER + BioShield PubChem/openFDA + Bechna Sealed-Floor Negotiator + VoiceProof (`https://www.agensi.io/bundles/zerostack-production-guardrails-suite-4-skills`)
