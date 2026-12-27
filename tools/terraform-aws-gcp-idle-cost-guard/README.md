# Terraform AWS & GCP Idle Cost Preflight Guard (Free)

Zero-dependency Node.js 18+ static HCL cost linter for Terraform projects on AWS and Google Cloud. Catches unpartitioned BigQuery tables, oversized dev/staging RDS and Cloud SQL instances, unbounded CloudWatch log retention, missing S3/GCS lifecycle rules, expensive NAT Gateway S3 egress, fixed GKE node pools, and idle public IPv4 addresses before `terraform apply`.

## Real CLI Output Example

```text
Terraform AWS & GCP Idle Cost Audit: /repo/infra/staging
Terraform files scanned: 8 | P0: 2 | P1: 5 | P2: 1 | Status: FAIL

[P0] TF_GCP_BQ_TABLE_NO_PARTITION (bigquery.tf:4)
  Issue: google_bigquery_table "events" lacks time_partitioning/range_partitioning or require_partition_filter = true.
  Fix:   Add time_partitioning { type = "DAY" } and require_partition_filter = true to block accidental full-table scans.

[P0] TF_OVERSIZED_NONPROD_DB (staging/rds.tf:1)
  Issue: Non-prod database "staging_db" uses oversized instance class "db.r6g.2xlarge" or multi_az = true.
  Fix:   Downsize dev/staging databases (e.g. db.t4g.medium / db-custom-2-7680) and set multi_az = false outside prod.

[P1] TF_AWS_CLOUDWATCH_NO_RETENTION (logging.tf:2)
  Issue: aws_cloudwatch_log_group "app_logs" omits retention_in_days (retains logs indefinitely).
  Fix:   Set retention_in_days = 14 (or 30) to stop unbounded CloudWatch storage growth.
```

## Commands

```bash
# Audit any Terraform repo
node scripts/audit_terraform_cost.mjs ./infra

# CI/CD JSON output (exits 1 on any P0 blocker)
node scripts/audit_terraform_cost.mjs ./infra --json --fail-on-p0

# Run all 12 offline unit tests
node scripts/audit_terraform_cost.test.mjs
```

## Go Deeper With ZeroStack Cloud & Data Guardrails
Built by Arnab Mondal (https://www.agensi.io/creators/arnab-mondal):
- **Cloud, Data & Security Dev Guardrails Bundle (4 Skills - $24, Save 43%):** GCP BigQuery Cost & IAM Guard + dbt Warehouse Cost Auditor + Supabase & Next.js RLS Auditor + VoiceProof -> https://www.agensi.io/bundles/cloud-data-security-dev-guardrails-bundle-4-skills
- **GCP BigQuery Cost & IAM Guard ($9 -> $7 launch deal):** https://www.agensi.io/skills/gcp-bigquery-cost-guard
- **Book a 1:1 Cloud Cost & Architecture Review (Rs 199 on TopMate):** https://topmate.io/arnab14/2478561
