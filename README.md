# production-guardrails-cli

**9 zero-dependency, 100% offline preflight security, cost, and reliability CLIs** for Cloud, DevOps, Data Engineering, Next.js, Quant Backtesting, and Single-Cell Genomics.

- **Zero external dependencies:** Pure Node.js 18+ standard library (plus Python 3.9+ parity CLIs for Quant & Genomics).
- **Zero network calls & zero API keys:** Safe for air-gapped CI/CD pipelines, GitHub Actions, and local pre-commit hooks.
- **Deterministic CI gates:** Every tool outputs human-readable reports or structured JSON with `--fail-on-p0` exit codes and ships its own offline unit test suite.
- **1-Click Edge Downloads & 0%-Fee Pro Kits:** Hosted directly on Cloudflare at [upidrop-store.pages.dev](https://upidrop-store.pages.dev/).

> **Try all 6 static scanners live in your browser (zero install, zero upload):** https://upidrop-store.pages.dev/playground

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

### Example Terminal Output (`aws-s3-iam`)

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

## 9 Free MIT Offline Preflight Tools Included Here (Instant .zip Download)

| CLI Key | Preflight Auditor | What It Catches Offline | Direct Cloudflare .zip |
| :--- | :--- | :--- | :--- |
| `pyspark` | PySpark Skew & Driver OOM Auditor | Driver `.collect()` / `.toPandas()` OOMs, skewed joins, slow Python UDFs, cartesian cross-joins, small-file explosions | [Download Free](https://upidrop-store.pages.dev/p/pyspark-skew-oom-auditor) |
| `aws-s3-iam` | AWS S3 & IAM Public Bucket Preflight Guard | Public ACLs, `Principal: "*"` policies, disabled/missing BlockPublicAccess, `iam:*`/`s3:*` wildcards, missing TLS deny & encryption (TF/CFN/CDK) | [Download Free](https://upidrop-store.pages.dev/p/aws-s3-iam-public-bucket-preflight) |
| `terraform-cost` | Terraform AWS & GCP Idle Cost Preflight Guard | NAT Gateway data traps, unattached EBS/PD volumes, oversized RDS/Cloud SQL instances, missing storage lifecycle rules | [Download Free](https://upidrop-store.pages.dev/p/terraform-aws-gcp-idle-cost-guard) |
| `llm-cost` | LLM API Token, Retry & Spend Cap Guard | Missing `max_tokens`, unbounded `while True` / `maxRetries` retry storms, missing timeouts, uncached prompts, `Promise.all` fan-out, hardcoded keys | [Download Free](https://upidrop-store.pages.dev/p/llm-api-token-retry-spend-cap-guard) |
| `cf-workers` | Cloudflare Workers & D1 Preflight | D1 SQLite limits, `LIKE` byte traps, exposed secrets, CORS wildcards, and Wrangler config hazards | [Download Free](https://upidrop-store.pages.dev/p/cf-workers-d1-preflight) |
| `gha-docker` | GitHub Actions & Dockerfile Security/Cost Linter | Unpinned third-party actions, `pull_request_target` injection, missing concurrency cancel, root containers, unpinned base tags | [Download Free](https://upidrop-store.pages.dev/p/gha-docker-security-cost-linter) |
| `nextjs-env` | Next.js Env & Secret Leak Preflight | Secret keys prefixed with `NEXT_PUBLIC_`, server secrets imported into client components, committed `.env` files | [Download Free](https://upidrop-store.pages.dev/p/nextjs-env-secret-leak-preflight) |
| `backtest-leakage` | Backtest Look-Ahead & Data-Leakage Linter | Future `shift(-k)` leaks, full-sample scaler/imputation leakage, missing walk-forward splits (`paper_only: true`) | [Download Free](https://upidrop-store.pages.dev/p/backtest-lookahead-leakage-linter) |
| `single-cell-qc` | Single-Cell AnnData & RNA-seq QC Preflight | Patient-level train/test leakage, Excel date-mangled gene symbols, mitochondrial QC gaps, batch-effect checks (RUO) | [Download Free](https://upidrop-store.pages.dev/p/single-cell-anndata-qc-preflight) |

---

## Pro Production Guardrails & Discounted INR Bundles (0%-Fee Direct UPI on Cloudflare)

Need deeper database, Kubernetes, Next.js App Router, billing, data-warehouse, or quantitative backtest preflights? All **14 Pro Guardrails** and **5 Discounted Bundles** are hosted directly on our own **0%-commission Cloudflare storefront** ([upidrop-store.pages.dev](https://upidrop-store.pages.dev/)) with direct UPI settlement and instant signed WhatsApp delivery.

### 5 Discounted Pro Bundles (Save up to 43% - Direct 0%-Fee UPI)

| Bundle | Included Pro Kits | Bundle Price | Savings |
| :--- | :--- | :--- | :--- |
| **[Full-Stack SaaS Billing, DB & RLS Bundle (3 Kits)](https://upidrop-store.pages.dev/p/bundle-saas-billing-db-rls)** | Supabase RLS Auditor + Stripe Raw-Body/Idempotency Guard + Postgres Zero-Downtime Migration Guard | **Rs 1,499** | Save Rs 998 (40% off) |
| **[Quant & Options Tail-Risk Audit Bundle (2 Kits)](https://upidrop-store.pages.dev/p/bundle-quant-options-tail-risk)** | Quant Risk Kelly Auditor + Options Greeks, IV-Crush & Expiry Tail-Risk Guard (`paper_only: true`) | **Rs 1,699** | Save Rs 299 (15% off) |
| **[Cloud, Data & Security Dev Bundle (4 Kits)](https://upidrop-store.pages.dev/p/bundle-cloud-data-security-dev)** | GCP BigQuery Cost Guard + dbt Warehouse Cost Auditor + Supabase RLS Auditor + VoiceProof Audio Seal | **Rs 1,999** | Save Rs 1,497 (43% off) |
| **[Full Quant Risk, Options & Slippage Suite (3 Kits)](https://upidrop-store.pages.dev/p/bundle-full-quant-risk-suite)** | Quant Risk Kelly Auditor + Options Greeks Guard + NSE & US Slippage + Transaction Cost Auditor (`paper_only: true`) | **Rs 2,299** | Save Rs 598 (21% off) |
| **[ZeroStack Production Guardrails Suite (4 Kits)](https://upidrop-store.pages.dev/p/bundle-zerostack-production-suite)** | MediPulse Voice ER + BioShield Drug Safety Screener + Bechna Sealed-Floor Negotiator + VoiceProof Audio Seal | **Rs 2,999** | Save Rs 1,997 (40% off) |

### All 14 Individual Pro Guardrails (Direct 0%-Fee UPI)

| Domain | Pro Guardrail | Price (INR) | Link |
| :--- | :--- | :--- | :--- |
| Databases | Postgres Zero-Downtime Migration Guard Kit | **Rs 749** | [Get via UPI](https://upidrop-store.pages.dev/p/postgres-zero-downtime-migration-kit) |
| Kubernetes | Kubernetes OOM, Autoscaling & Cost Guard Kit | **Rs 749** | [Get via UPI](https://upidrop-store.pages.dev/p/kubernetes-oom-cost-guard-kit) |
| Next.js | Next.js App Router Cache, RSC & N+1 Auditor Kit | **Rs 749** | [Get via UPI](https://upidrop-store.pages.dev/p/nextjs-app-router-cache-n-plus-1-kit) |
| Billing Security | Stripe Raw-Body, Replay & Double-Charge Audit Kit | **Rs 749** | [Get via UPI](https://upidrop-store.pages.dev/p/stripe-webhook-idempotency-kit) |
| Data Warehouse | GCP & BigQuery Cost + IAM Guard Kit | **Rs 749** | [Get via UPI](https://upidrop-store.pages.dev/p/gcp-bigquery-cost-guard-kit) |
| Data Warehouse | dbt & SQL Warehouse Cost + Incremental Safety Kit | **Rs 749** | [Get via UPI](https://upidrop-store.pages.dev/p/dbt-warehouse-cost-auditor-kit) |
| Quant Backtests | NSE & US Slippage + Transaction Cost Auditor Kit (`paper_only: true`) | **Rs 899** | [Get via UPI](https://upidrop-store.pages.dev/p/nse-us-slippage-cost-auditor-kit) |
| Auth & RLS | Supabase & Next.js RLS Security Audit Kit | **Rs 999** | [Get via UPI](https://upidrop-store.pages.dev/p/supabase-nextjs-rls-kit) |
| Media Integrity | VoiceProof Ed25519 + SHA-256 Audio Seal Kit | **Rs 999** | [Get via UPI](https://upidrop-store.pages.dev/p/voiceproof-audio-seal-verifier-kit) |
| Quant Backtests | Quant Risk, Expectancy & Walk-Forward Strategy Auditor (`paper_only: true`) | **Rs 999** | [Get via UPI](https://upidrop-store.pages.dev/p/quant-risk-kelly-auditor-kit) |
| Quant Backtests | Options Greeks, IV-Crush & Expiry Tail-Risk Guard (`paper_only: true`) | **Rs 999** | [Get via UPI](https://upidrop-store.pages.dev/p/options-greeks-tail-risk-guard-kit) |
| Commerce | Bechna Sealed-Floor Negotiator & Receipts Kit | **Rs 1,249** | [Get via UPI](https://upidrop-store.pages.dev/p/bechna-sealed-floor-negotiator-kit) |
| Drug Safety | BioShield Live PubChem & openFDA Safety Kit (RUO) | **Rs 1,249** | [Get via UPI](https://upidrop-store.pages.dev/p/bioshield-drug-safety-screener-kit) |
| Clinical Triage | MediPulse Voice ER Triage & Lab Explainer Kit | **Rs 1,499** | [Get via UPI](https://upidrop-store.pages.dev/p/medipulse-voice-er-triage-kit) |

- **Primary 0%-Fee Storefront (All 23 Skills + 5 INR Bundles):** https://upidrop-store.pages.dev/
- **Book a 1:1 Architecture, Cloud Cost & Security Review (Rs 199):** https://topmate.io/arnab14
- *(Non-India USD fallback mirror: [agensi.io/creators/arnab-mondal](https://www.agensi.io/creators/arnab-mondal))*

---


## Technical Deep Dives

- [Why 90% of Retail Backtests Fail Live on NSE & Options: Lookahead Bias, 15-bps Slippage, and Quarter-Kelly Math](docs/nse-slippage-quarter-kelly-audit.md) (`paper_only: true`, runnable Python verification)
- [4 Production Incidents That Cost Us Hours (and Thousands) - and the Zero-Dependency Offline CLIs We Built to Catch Them Before Deploy](docs/4-production-incidents-offline-clis.md) (BigQuery, Postgres locks, Supabase RLS, Stripe webhooks)

## License

MIT License. See [LICENSE](./LICENSE).
