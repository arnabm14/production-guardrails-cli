import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditTerraformCosts } from './audit_terraform_cost.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-cost-test-'));

try {
  // Tests 1-10: Wasteful AWS + GCP Terraform triggers all 8 cost rules
  const bad = path.join(tmp, 'bad');
  fs.mkdirSync(path.join(bad, 'staging'), { recursive: true });
  fs.writeFileSync(
    path.join(bad, 'staging', 'main.tf'),
    `resource "google_bigquery_table" "events" {
  dataset_id = "analytics"
  table_id   = "events"
}

resource "aws_db_instance" "staging_pg" {
  instance_class = "db.r6g.2xlarge"
  multi_az       = true
}

resource "google_sql_database_instance" "dev_sql" {
  settings {
    tier              = "db-custom-8-32768"
    availability_type = "REGIONAL"
  }
}

resource "aws_cloudwatch_log_group" "api" {
  name = "/aws/app/api"
}

resource "aws_s3_bucket" "raw_logs" {
  bucket = "acme-raw-logs"
}

resource "google_storage_bucket" "ml_artifacts" {
  name     = "acme-ml-artifacts"
  location = "US"
}

resource "aws_nat_gateway" "gw" {
  subnet_id = "subnet-123"
}

resource "google_container_node_pool" "primary" {
  node_count = 5
}

resource "aws_eip" "orphan_ip" {
  domain = "vpc"
}

resource "google_compute_address" "unused_gcp_ip" {
  name = "unused-ip"
}
`
  );

  const badRes = auditTerraformCosts(bad);
  const rules = new Set(badRes.findings.map((f) => f.rule));
  assert.equal(badRes.summary.passed, false, 'Wasteful TF config must fail P0 gate');
  assert.ok(rules.has('TF_GCP_BQ_TABLE_NO_PARTITION'), 'Test 1: TF_GCP_BQ_TABLE_NO_PARTITION');
  assert.ok(rules.has('TF_OVERSIZED_NONPROD_DB'), 'Test 2: TF_OVERSIZED_NONPROD_DB');
  assert.ok(rules.has('TF_AWS_CLOUDWATCH_NO_RETENTION'), 'Test 3: TF_AWS_CLOUDWATCH_NO_RETENTION');
  assert.ok(rules.has('TF_AWS_S3_NO_LIFECYCLE'), 'Test 4: TF_AWS_S3_NO_LIFECYCLE');
  assert.ok(rules.has('TF_GCP_GCS_NO_LIFECYCLE'), 'Test 5: TF_GCP_GCS_NO_LIFECYCLE');
  assert.ok(rules.has('TF_AWS_NAT_GATEWAY_COST'), 'Test 6: TF_AWS_NAT_GATEWAY_COST');
  assert.ok(rules.has('TF_GCP_GKE_NO_AUTOSCALING'), 'Test 7: TF_GCP_GKE_NO_AUTOSCALING');
  const ipHits = badRes.findings.filter((f) => f.rule === 'TF_IDLE_STATIC_IP');
  assert.equal(ipHits.length, 2, 'Tests 8-9: Both AWS EIP and GCP compute address caught');
  const dbHits = badRes.findings.filter((f) => f.rule === 'TF_OVERSIZED_NONPROD_DB');
  assert.equal(dbHits.length, 2, 'Test 10: Both AWS RDS and GCP Cloud SQL non-prod oversized DBs caught');
  console.log('TESTS 1-10 (All AWS & GCP Terraform idle-cost detectors): PASS');

  // Tests 11-12: FinOps-hardened prod Terraform passes cleanly with 0 findings
  const good = path.join(tmp, 'good');
  fs.mkdirSync(path.join(good, 'prod'), { recursive: true });
  fs.writeFileSync(
    path.join(good, 'prod', 'main.tf'),
    `resource "google_bigquery_table" "events" {
  dataset_id               = "analytics"
  table_id                 = "events"
  require_partition_filter = true
  time_partitioning {
    type = "DAY"
  }
}

resource "aws_db_instance" "prod_pg" {
  instance_class = "db.r6g.xlarge"
  multi_az       = true
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/app/api"
  retention_in_days = 30
}

resource "aws_s3_bucket" "raw_logs" {
  bucket = "acme-raw-logs"
}

resource "aws_s3_bucket_lifecycle_configuration" "raw_logs_lc" {
  bucket = aws_s3_bucket.raw_logs.id
}

resource "google_storage_bucket" "ml_artifacts" {
  name     = "acme-ml-artifacts"
  location = "US"
  lifecycle_rule {
    action { type = "Delete" }
  }
}

resource "aws_vpc_endpoint" "s3" {
  service_name      = "com.amazonaws.us-east-1.s3"
  vpc_endpoint_type = "Gateway"
}

resource "aws_eip" "nat_ip" {
  domain = "vpc"
}

resource "aws_nat_gateway" "gw" {
  allocation_id = aws_eip.nat_ip.id
  subnet_id     = "subnet-123"
}

resource "google_container_node_pool" "primary" {
  autoscaling {
    min_node_count = 1
    max_node_count = 6
  }
}
`
  );

  const goodRes = auditTerraformCosts(good);
  assert.equal(goodRes.summary.passed, true, 'Hardened prod Terraform must pass');
  assert.equal(goodRes.findings.length, 0, `Expected 0 findings on hardened prod TF, got ${JSON.stringify(goodRes.findings)}`);
  console.log('TESTS 11-12 (Hardened prod AWS + GCP Terraform + attached EIP + S3 Gateway Endpoint = 0 findings): PASS');
  console.log('ALL 12/12 TESTS PASSED');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
