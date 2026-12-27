# production-guardrails-cli

**9 zero-dependency, 100% offline preflight security, cost, and reliability CLIs** for Cloud, DevOps, Data Engineering, Next.js, Quant Backtesting, and Single-Cell Genomics.

- **Zero external dependencies:** Pure Node.js 18+ standard library (plus Python 3.9+ parity CLIs for Quant & Genomics).
- **Zero network calls & zero API keys:** Safe for air-gapped CI/CD pipelines, GitHub Actions, and local pre-commit hooks.
- **Deterministic CI gates:** Every tool outputs human-readable reports or structured JSON with `--fail-on-p0` exit codes and ships its own offline unit test suite.

---

## Quick Start

```bash
git clone https://github.com/arnabm14/production-guardrails-cli.git
cd production-guardrails-cli

# List all 9 offline auditors
node bin/guardrails.mjs list

# Verify every single test suite offline (~100+ unit tests)
node bin/guardrails.mjs test

# Audit any local repository or infrastructure directory
node bin/guardrails.mjs run aws-s3-iam ./infra --fail-on-p0
node bin/guardrails.mjs run terraform-cost ./terraform --json
node bin/guardrails.mjs run llm-cost ./src --fail-on-p0
node bin/guardrails.mjs run nextjs-env ./apps/web --fail-on-p0
node bin/guardrails.mjs run cf-workers ./worker --fail-on-p0
node bin/guardrails.mjs run gha-docker . --fail-on-p0
node bin/guardrails.mjs run pyspark ./jobs --fail-on-p0
```

### Example Terminal Output (`aws-s3-iam` + `llm-cost`)

```text
$ node bin/guardrails.mjs run aws-s3-iam ./infra --fail-on-p0
ZeroStack AWS S3 & IAM Public Bucket Preflight Guard
Files: 4 | S3 Buckets: 2
Findings: 3 (P0: 2, P1: 1, P2: 0)

[P0] AWS_S3_WILDCARD_PRINCIPAL_POLICY - infra/policy.json:6
  Issue: Bucket or resource policy grants Effect: Allow to wildcard Principal: "*" without a Condition block.
  Fix:   Scope Principal to an explicit IAM role or CloudFront OAC service principal with AWS:SourceArn condition.

[P0] AWS_IAM_ADMIN_STAR_WILDCARD - infra/iam.tf:14
  Issue: Overly permissive IAM statement grants wildcard action (*, iam:*, or s3:*) on Resource: "*".
  Fix:   Replace wildcard actions with least-privilege verbs (s3:GetObject, s3:PutObject) scoped to exact bucket ARNs.
```

---

## 9 Free MIT Offline Preflight Tools Included Here

| CLI Key | Preflight Auditor | What It Catches Offline | Agensi Package |
| :--- | :--- | :--- | :--- |
| `aws-s3-iam` | AWS S3 & IAM Public Bucket Preflight Guard | Public ACLs, `Principal: "*"` policies, disabled/missing BlockPublicAccess, `iam:*`/`s3:*` wildcards, missing TLS deny & encryption (TF/CFN/CDK) | [Free Skill](https://www.agensi.io/skills/zerostack-aws-s3-iam-public-bucket-preflight-guard) |
| `terraform-cost` | Terraform AWS & GCP Idle Cost Preflight Guard | NAT Gateway data traps, unattached EBS/PD volumes, oversized RDS/Cloud SQL instances, missing storage lifecycle rules | [Free Skill](https://www.agensi.io/skills/terraform-aws-gcp-idle-cost-preflight-guard) |
| `llm-cost` | LLM API Token, Retry & Spend Cap Guard | Missing `max_tokens`, unbounded `while True` / `maxRetries` retry storms, missing timeouts, uncached prompts, `Promise.all` fan-out, hardcoded keys | [Free Skill](https://www.agensi.io/skills/zerostack-llm-api-token-retry-spend-cap-guard) |
| `cf-workers` | Cloudflare Workers & D1 Preflight | D1 SQLite limits, `LIKE` byte traps, exposed secrets, CORS wildcards, and Wrangler config hazards | [Free Skill](https://www.agensi.io/skills/cf-workers-d1-preflight) |
| `gha-docker` | GitHub Actions & Dockerfile Security/Cost Linter | Unpinned third-party actions, `pull_request_target` injection, missing concurrency cancel, root containers, unpinned base tags | [Free Skill](https://www.agensi.io/skills/gha-docker-security-cost-linter) |
| `nextjs-env` | Next.js Env & Secret Leak Preflight | Secret keys prefixed with `NEXT_PUBLIC_`, server secrets imported into client components, committed `.env` files | [Free Skill](https://www.agensi.io/skills/nextjs-env-secret-leak-preflight) |
| `pyspark` | PySpark Skew & OOM Auditor | Driver `.collect()` / `.toPandas()` OOMs, skewed joins, slow Python UDFs, cartesian cross-joins, small-file explosions | [Free Skill](https://www.agensi.io/skills/pyspark-skew-oom-auditor) |
| `backtest-leakage` | Backtest Look-Ahead & Data-Leakage Linter | Future `shift(-k)` leaks, full-sample scaler/imputation leakage, missing walk-forward splits (`paper_only: true`) | [Free Skill](https://www.agensi.io/skills/backtest-look-ahead-data-leakage-linter) |
| `single-cell-qc` | Single-Cell AnnData & RNA-seq QC Preflight | Patient-level train/test leakage, Excel date-mangled gene symbols, mitochondrial QC gaps, batch-effect checks (RUO) | [Free Skill](https://www.agensi.io/skills/single-cell-anndata-rna-seq-qc-preflight) |

---

## Pro Production Guardrails & Discounted Bundles (ZeroStack Studio)

Need deeper database, Kubernetes, billing, data-warehouse, or quantitative backtest preflights? All **14 Pro Guardrails** run 100% offline with zero external dependencies and ship with hardened template generators.

### 5 Discounted Pro Bundles (Agensi.io - Instant Download)

| Bundle | Included Pro Skills | Bundle Price | Savings |
| :--- | :--- | :--- | :--- |
| **[Full-Stack SaaS Billing, DB & RLS Security Bundle (3 Skills)](https://www.agensi.io/bundles/full-stack-saas-billing-db-rls-security-bundle-3-skills)** | Supabase RLS Auditor + Stripe Raw-Body/Idempotency Guard + Postgres Zero-Downtime Migration Guard | **$19** | Save $11 (37% off) |
| **[Quant & Options Tail-Risk Audit Bundle (2 Skills)](https://www.agensi.io/bundles/quant-options-tail-risk-audit-bundle-2-skills)** | Quant Risk Kelly Auditor + Options Greeks, IV-Crush & Expiry Tail-Risk Guard (`paper_only: true`) | **$21** | Save $9 (30% off) |
| **[Cloud, Data & Security Dev Guardrails Bundle (4 Skills)](https://www.agensi.io/bundles/cloud-data-security-dev-guardrails-bundle-4-skills)** | GCP BigQuery Cost Guard + dbt Warehouse Cost Auditor + Supabase RLS Auditor + VoiceProof Audio Seal | **$24** | Save $18 (43% off) |
| **[Full Quant Risk, Options & Slippage Cost Suite (3 Skills)](https://www.agensi.io/bundles/full-quant-risk-options-slippage-cost-suite-3-skills)** | Quant Risk Kelly Auditor + Options Greeks Guard + NSE & US Slippage + Transaction Cost Auditor (`paper_only: true`) | **$29** | Save $13 (31% off) |
| **[ZeroStack Production Guardrails Suite (4 Skills)](https://www.agensi.io/bundles/zerostack-production-guardrails-suite-4-skills)** | MediPulse Voice ER + BioShield Drug Safety Screener + Bechna Sealed-Floor Negotiator + VoiceProof Audio Seal | **$39** | Save $22 (36% off) |

### All 14 Individual Pro Guardrails (7-Day Launch Deals Active)

| Domain | Pro Guardrail | Launch Deal | Link |
| :--- | :--- | :--- | :--- |
| Databases | ZeroStack Postgres Zero-Downtime Migration Guard | $9 -> **$7** | [Get on Agensi](https://www.agensi.io/skills/zerostack-postgres-zero-downtime-migration-guard) |
| Kubernetes | ZeroStack Kubernetes OOM, Autoscaling & Cost Preflight Guard | $9 -> **$7** | [Get on Agensi](https://www.agensi.io/skills/zerostack-kubernetes-oom-autoscaling-cost-preflight-guard) |
| Next.js | ZeroStack Next.js App Router Cache, RSC & N+1 Auditor | $9 -> **$7** | [Get on Agensi](https://www.agensi.io/skills/zerostack-next-js-app-router-cache-rsc-n-1-auditor) |
| Billing Security | ZeroStack Stripe Raw-Body, Replay & Double-Charge Guard | $9 -> **$7** | [Get on Agensi](https://www.agensi.io/skills/zerostack-stripe-raw-body-replay-double-charge-guard) |
| Data Warehouse | GCP BigQuery Cost & IAM Guard | $9 -> **$7** | [Get on Agensi](https://www.agensi.io/skills/gcp-bigquery-cost-guard) |
| Data Warehouse | dbt & SQL Warehouse Cost + Incremental Safety Auditor | $9 -> **$7** | [Get on Agensi](https://www.agensi.io/skills/dbt-warehouse-cost-auditor) |
| Auth & RLS | Supabase & Next.js RLS Security Auditor | $12 -> **$9** | [Get on Agensi](https://www.agensi.io/skills/supabase-nextjs-rls-auditor) |
| Media Integrity | VoiceProof - Ed25519 + SHA-256 Audio Seal & Verifier | $12 -> **$9** | [Get on Agensi](https://www.agensi.io/skills/voiceproof-ed25519-sha-256-audio-seal-verifier) |
| Quant Backtests | NSE & US Slippage + Transaction Cost Auditor (`paper_only: true`) | $12 -> **$9** | [Get on Agensi](https://www.agensi.io/skills/nse-us-slippage-transaction-cost-auditor) |
| Quant Backtests | Quant Risk Kelly Auditor (`paper_only: true`) | $15 -> **$11** | [Get on Agensi](https://www.agensi.io/skills/quant-risk-kelly-auditor) |
| Quant Backtests | Options Greeks, IV-Crush & Expiry Tail-Risk Guard (`paper_only: true`) | $15 -> **$11** | [Get on Agensi](https://www.agensi.io/skills/options-greeks-iv-crush-expiry-tail-risk-guard) |
| Commerce | Bechna Agentic Web - Sealed-Floor Negotiator & Receipts | $15 -> **$11** | [Get on Agensi](https://www.agensi.io/skills/bechna-agentic-web-sealed-floor-negotiator-receipts) |
| Drug Safety | BioShield - Live PubChem & openFDA Drug Safety Screener (RUO) | $15 -> **$11** | [Get on Agensi](https://www.agensi.io/skills/bioshield-live-pubchem-openfda-drug-safety-screener) |
| Clinical Triage | MediPulse Voice ER - Multilingual Triage & Lab Explainer | $19 -> **$14** | [Get on Agensi](https://www.agensi.io/skills/medipulse-voice-er-multilingual-triage-lab-explainer) |

- **Browse All 23 Skills (Global):** https://www.agensi.io/creators/arnab-mondal
- **India Direct-UPI Storefront (15 Kits in INR, 0% Platform Fee):** https://upidrop-store.pages.dev/
- **Book a 1:1 Architecture, Cloud Cost & Security Review (Rs 199):** https://topmate.io/arnab14

---

## License

MIT License. See [LICENSE](./LICENSE).
