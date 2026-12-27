---
name: terraform-aws-gcp-idle-cost-guard
version: 1.0.0
description: Free zero-dependency static Terraform HCL preflight catching runaway NAT Gateways, unbounded CloudWatch log retention, missing S3/GCS lifecycle rules, unpartitioned BigQuery tables, oversized non-prod databases, and idle static IPs before terraform apply.
author: Arnab Mondal (ZeroStack Studio)
license: MIT
tags:
  - terraform
  - finops
  - aws
  - google-cloud
  - cloud-cost
---

# Terraform AWS & GCP Idle Cost Preflight Guard

Run an instant, offline, zero-dependency FinOps static audit across your Terraform `.tf` HCL files before running `terraform apply` to catch silent monthly cloud waste across AWS and Google Cloud.

## What It Catches (8 High-Impact AWS & GCP Cloud Cost Traps)
1. **`TF_GCP_BQ_TABLE_NO_PARTITION` (`P0`):** `google_bigquery_table` missing `time_partitioning` / `range_partitioning` or `require_partition_filter = true` (every downstream query scans full table history).
2. **`TF_OVERSIZED_NONPROD_DB` (`P0`):** `aws_db_instance`, `aws_rds_cluster_instance`, or `google_sql_database_instance` using `xlarge` / `2xlarge` / `4xlarge` / `db-custom-8+` sizing or `multi_az = true` in dev/staging/test environments.
3. **`TF_AWS_CLOUDWATCH_NO_RETENTION` (`P1`):** `aws_cloudwatch_log_group` without `retention_in_days` (retains gigabytes of logs forever by default).
4. **`TF_AWS_S3_NO_LIFECYCLE` (`P1`):** `aws_s3_bucket` with no matching `aws_s3_bucket_lifecycle_configuration` to abort incomplete multipart uploads and transition cold objects.
5. **`TF_GCP_GCS_NO_LIFECYCLE` (`P1`):** `google_storage_bucket` missing a `lifecycle_rule` block.
6. **`TF_AWS_NAT_GATEWAY_COST` (`P1`):** `aws_nat_gateway` deployed without VPC S3/DynamoDB Gateway Endpoints (pays `$0.045/GB` data processing on S3/Dynamo traffic that is `$0/GB` via Gateway Endpoints) or provisioned in non-prod environments.
7. **`TF_GCP_GKE_NO_AUTOSCALING` (`P1`):** `google_container_node_pool` pinned to `node_count >= 3` with no `autoscaling` block.
8. **`TF_IDLE_STATIC_IP` (`P2`):** `aws_eip` or `google_compute_address` not attached to an instance or NAT gateway (both AWS and GCP now bill idle public IPv4 addresses monthly).

## Quick Usage

Audit any Terraform directory:

```bash
node scripts/audit_terraform_cost.mjs /path/to/terraform-repo
```

CI/CD JSON gate (exits `1` if any `P0` cost blocker exists):

```bash
node scripts/audit_terraform_cost.mjs /path/to/terraform-repo --json --fail-on-p0
```

## Agent Workflow Instructions
1. Locate Terraform `.tf` directories (`infra/`, `terraform/`, `envs/`).
2. Run `node scripts/audit_terraform_cost.mjs <tf_dir> --json`.
3. Present findings grouped by `P0 BLOCKER`, `P1 HIGH`, and `P2 MEDIUM` with exact `file:line` references and concrete HCL remediation snippets.

## Self-Test
Verify all 12 offline unit tests:

```bash
node scripts/audit_terraform_cost.test.mjs
```

## Full Cloud, Data & Security Guardrails by ZeroStack Studio
Built by Arnab Mondal (https://www.agensi.io/creators/arnab-mondal):
- **Cloud, Data & Security Dev Guardrails Bundle (4 Skills - $24, Save 43%):** GCP BigQuery Cost & IAM Guard + dbt Warehouse Cost Auditor + Supabase & Next.js RLS Auditor + VoiceProof Ed25519 Seal -> https://www.agensi.io/bundles/cloud-data-security-dev-guardrails-bundle-4-skills
- **GCP BigQuery Cost & IAM Guard ($9 -> $7 launch deal):** https://www.agensi.io/skills/gcp-bigquery-cost-guard
- **1:1 Cloud Cost & Data Architecture Review (Rs 199 on TopMate):** https://topmate.io/arnab14/2478561
