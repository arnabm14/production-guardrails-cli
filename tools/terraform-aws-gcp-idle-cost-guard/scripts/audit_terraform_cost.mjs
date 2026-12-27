#!/usr/bin/env node
/**
 * Terraform AWS & GCP Idle Cost Preflight Guard (Zero-Dependency, Node.js 18+)
 * Usage: node scripts/audit_terraform_cost.mjs <targetDirOrFile> [--json] [--fail-on-p0]
 */
import fs from 'fs';
import path from 'path';

const IGNORE_DIRS = new Set(['node_modules', '.git', '.terraform', 'dist', 'build', '.venv', 'venv']);

function walkFiles(targetPath, out = []) {
  const st = fs.statSync(targetPath);
  if (st.isFile()) {
    out.push(targetPath);
    return out;
  }
  let entries = [];
  try {
    entries = fs.readdirSync(targetPath, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (IGNORE_DIRS.has(ent.name)) continue;
    const full = path.join(targetPath, ent.name);
    if (ent.isDirectory()) walkFiles(full, out);
    else if (ent.isFile()) out.push(full);
  }
  return out;
}

const RESOURCE_HEADER_RE = /resource\s+"([^"]+)"\s+"([^"]+)"\s*\{/g;
const S3_BUCKET_REF_RE = /aws_s3_bucket\.([a-zA-Z0-9_-]+)/;
const AWS_EIP_REF_RE = /\baws_eip\.([a-zA-Z0-9_-]+)\b/g;
const GCP_ADDR_REF_RE = /\bgoogle_compute_address\.([a-zA-Z0-9_-]+)\b/g;
const VPC_ENDPOINT_SVC_RE = /s3|dynamodb/i;
const VPC_ENDPOINT_GW_RE = /Gateway/i;
const NONPROD_PATH_RE = /(?:^|\/|[_-])(dev|staging|stage|test|qa|sandbox|preview)(?:\/|[_-]|\.|$)/i;
const NONPROD_ENV_RE = /env(?:ironment)?\s*=\s*"(?:dev|staging|test|qa|sandbox)"/i;
const BQ_PARTITION_RE = /\b(?:time_partitioning|range_partitioning)\s*\{/;
const BQ_REQ_FILTER_RE = /require_partition_filter\s*=\s*true/;
const BIG_AWS_DB_RE = /instance_class\s*=\s*"db\.[^"]*\.(?:xlarge|[2-9]xlarge|\d{2,}xlarge)"/i;
const BIG_GCP_DB_RE = /tier\s*=\s*"db-(?:custom-(?:[8-9]|\d{2,})|n1-(?:standard|highmem)-(?:[8-9]|\d{2,}))/i;
const MULTI_AZ_RE = /multi_az\s*=\s*true|availability_type\s*=\s*"REGIONAL"/i;
const CW_RETENTION_RE = /\bretention_in_days\s*=/;
const LIFECYCLE_RULE_RE = /\blifecycle_rule\s*\{/;
const GKE_NODE_COUNT_RE = /\bnode_count\s*=\s*(\d+)/;
const GKE_AUTOSCALE_RE = /\bautoscaling\s*\{/;
const EIP_ATTACHED_INLINE_RE = /\b(?:instance|network_interface)\s*=/;
const GCP_INTERNAL_ADDR_RE = /address_type\s*=\s*"INTERNAL"/i;
const MULTI_REF = Symbol('MULTI_REF');

function extractResourceBlocks(raw) {
  const blocks = [];
  RESOURCE_HEADER_RE.lastIndex = 0;
  let m;
  let cursor = 0;
  let line = 1;
  while ((m = RESOURCE_HEADER_RE.exec(raw)) !== null) {
    const matchIdx = m.index;
    while (cursor < matchIdx) {
      const nl = raw.indexOf('\n', cursor);
      if (nl === -1 || nl >= matchIdx) break;
      line += 1;
      cursor = nl + 1;
    }
    cursor = matchIdx;

    let depth = 1;
    let i = matchIdx + m[0].length;
    const len = raw.length;
    while (i < len && depth > 0) {
      const ch = raw.charCodeAt(i);
      if (ch === 123) depth += 1; // '{'
      else if (ch === 125) depth -= 1; // '}'
      i += 1;
    }
    blocks.push({
      type: m[1],
      name: m[2],
      index: matchIdx,
      line,
      body: raw.slice(matchIdx, i),
    });
  }
  return blocks;
}

export function auditTerraformCosts(targetPath) {
  const absTarget = path.resolve(targetPath);
  if (!fs.existsSync(absTarget)) {
    throw new Error(`Target path does not exist: ${absTarget}`);
  }
  const baseDir = fs.statSync(absTarget).isDirectory() ? absTarget : path.dirname(absTarget);
  const files = walkFiles(absTarget).filter((f) => f.endsWith('.tf'));
  const findings = [];
  const counts = { P0: 0, P1: 0, P2: 0 };

  const addFinding = (severity, rule, rel, file, line, message, fix) => {
    counts[severity] += 1;
    findings.push({
      severity,
      rule,
      file: rel || path.basename(file),
      line,
      message,
      fix,
    });
  };

  // Single-pass extraction + O(B) cross-resource reference indices (replaces O(B^2) scans)
  const allBlocks = [];
  const s3LifecycleRefs = new Set();
  const eipRefOwner = new Map();
  const gcpAddrRefOwner = new Map();
  let hasS3VpcEndpoint = false;

  const recordRef = (map, refName, ownerBlk) => {
    const prev = map.get(refName);
    if (prev === undefined) map.set(refName, ownerBlk);
    else if (prev !== ownerBlk) map.set(refName, MULTI_REF);
  };

  for (const f of files) {
    const raw = fs.readFileSync(f, 'utf8');
    const rel = path.relative(baseDir, f).replace(/\\/g, '/');
    const fileHasEipRef = raw.includes('aws_eip.');
    const fileHasGcpRef = raw.includes('google_compute_address.');
    const blocks = extractResourceBlocks(raw);
    for (const blk of blocks) {
      blk.file = f;
      blk.rel = rel;
      allBlocks.push(blk);

      if (blk.type === 'aws_s3_bucket_lifecycle_configuration') {
        const refM = S3_BUCKET_REF_RE.exec(blk.body);
        if (refM) s3LifecycleRefs.add(refM[1]);
      } else if (!hasS3VpcEndpoint && blk.type === 'aws_vpc_endpoint') {
        if (VPC_ENDPOINT_SVC_RE.test(blk.body) && VPC_ENDPOINT_GW_RE.test(blk.body)) {
          hasS3VpcEndpoint = true;
        }
      }

      if (fileHasEipRef && blk.body.includes('aws_eip.')) {
        AWS_EIP_REF_RE.lastIndex = 0;
        let rm;
        while ((rm = AWS_EIP_REF_RE.exec(blk.body)) !== null) {
          recordRef(eipRefOwner, rm[1], blk);
        }
      }
      if (fileHasGcpRef && blk.body.includes('google_compute_address.')) {
        GCP_ADDR_REF_RE.lastIndex = 0;
        let rm;
        while ((rm = GCP_ADDR_REF_RE.exec(blk.body)) !== null) {
          recordRef(gcpAddrRefOwner, rm[1], blk);
        }
      }
    }
  }

  for (const blk of allBlocks) {
    const { type, name, line, body, file, rel } = blk;
    const isNonProd = NONPROD_PATH_RE.test(`${rel}/${name}`) || NONPROD_ENV_RE.test(body);

    // 1. Unpartitioned or unguarded BigQuery table
    if (type === 'google_bigquery_table') {
      const hasPartition = BQ_PARTITION_RE.test(body);
      const requiresFilter = BQ_REQ_FILTER_RE.test(body);
      if (!hasPartition || !requiresFilter) {
        addFinding(
          'P0',
          'TF_GCP_BQ_TABLE_NO_PARTITION',
          rel,
          file,
          line,
          `google_bigquery_table "${name}" is missing time_partitioning/range_partitioning or require_partition_filter = true.`,
          'Add time_partitioning { type = "DAY" } and require_partition_filter = true to stop full-table scan billing spikes.'
        );
      }
    }

    // 2. Oversized or Multi-AZ non-prod database
    if (type === 'aws_db_instance' || type === 'aws_rds_cluster_instance' || type === 'google_sql_database_instance') {
      if (isNonProd && (BIG_AWS_DB_RE.test(body) || BIG_GCP_DB_RE.test(body) || MULTI_AZ_RE.test(body))) {
        addFinding(
          'P0',
          'TF_OVERSIZED_NONPROD_DB',
          rel,
          file,
          line,
          `Non-prod database "${name}" provisions an oversized tier or multi-AZ/REGIONAL HA configuration.`,
          'Use smaller tiers (db.t4g.medium / db-custom-2-7680) and single-AZ / ZONAL availability in dev/staging environments.'
        );
      }
    }

    // 3. CloudWatch Log Group without retention_in_days
    if (type === 'aws_cloudwatch_log_group' && !CW_RETENTION_RE.test(body)) {
      addFinding(
        'P1',
        'TF_AWS_CLOUDWATCH_NO_RETENTION',
        rel,
        file,
        line,
        `aws_cloudwatch_log_group "${name}" omits retention_in_days and stores logs indefinitely.`,
        'Set retention_in_days = 14 or 30 (and 7 in dev/staging) to prevent unbounded CloudWatch storage bills.'
      );
    }

    // 4. S3 Bucket without lifecycle configuration
    if (type === 'aws_s3_bucket' && !s3LifecycleRefs.has(name) && !LIFECYCLE_RULE_RE.test(body)) {
      addFinding(
        'P1',
        'TF_AWS_S3_NO_LIFECYCLE',
        rel,
        file,
        line,
        `aws_s3_bucket "${name}" has no matching aws_s3_bucket_lifecycle_configuration.`,
        'Add an aws_s3_bucket_lifecycle_configuration to abort incomplete multipart uploads after 7 days and transition cold objects to Glacier/Intelligent-Tiering.'
      );
    }

    // 5. GCS Bucket without lifecycle_rule
    if (type === 'google_storage_bucket' && !LIFECYCLE_RULE_RE.test(body)) {
      addFinding(
        'P1',
        'TF_GCP_GCS_NO_LIFECYCLE',
        rel,
        file,
        line,
        `google_storage_bucket "${name}" omits lifecycle_rule (old object versions and multipart parts accumulate indefinitely).`,
        'Add a lifecycle_rule block (e.g. Delete after 90 days or SetStorageClass to NEARLINE/COLDLINE).'
      );
    }

    // 6. AWS NAT Gateway cost check (missing S3/DynamoDB Gateway Endpoint or non-prod NAT)
    if (type === 'aws_nat_gateway' && (isNonProd || !hasS3VpcEndpoint)) {
      addFinding(
        'P1',
        'TF_AWS_NAT_GATEWAY_COST',
        rel,
        file,
        line,
        isNonProd
          ? `aws_nat_gateway "${name}" provisioned in a non-prod environment (~$32/mo + $0.045/GB per gateway).`
          : `aws_nat_gateway "${name}" deployed without a free AWS S3/DynamoDB Gateway VPC Endpoint ($0.045/GB processing fee on S3 traffic).`,
        'Add aws_vpc_endpoint (vpc_endpoint_type = "Gateway") for S3/DynamoDB, and share a single NAT or NAT instance in non-prod.'
      );
    }

    // 7. GKE node pool with fixed node_count >= 3 and no autoscaling
    if (type === 'google_container_node_pool') {
      const nodeCountM = GKE_NODE_COUNT_RE.exec(body);
      if (nodeCountM && Number(nodeCountM[1]) >= 3 && !GKE_AUTOSCALE_RE.test(body)) {
        addFinding(
          'P1',
          'TF_GCP_GKE_NO_AUTOSCALING',
          rel,
          file,
          line,
          `google_container_node_pool "${name}" hardcodes node_count = ${nodeCountM[1]} with no autoscaling block.`,
          'Configure autoscaling { min_node_count = 1, max_node_count = N } so idle clusters scale down off-peak.'
        );
      }
    }

    // 8. Unattached static IPv4 address (AWS EIP / GCP compute address) - O(1) lookup
    if (type === 'aws_eip') {
      const attachedInline = EIP_ATTACHED_INLINE_RE.test(body);
      const owner = eipRefOwner.get(name);
      const referencedElsewhere = owner !== undefined && owner !== blk;
      if (!attachedInline && !referencedElsewhere) {
        addFinding(
          'P2',
          'TF_IDLE_STATIC_IP',
          rel,
          file,
          line,
          `aws_eip "${name}" is not attached to any instance, ENI, or NAT gateway (AWS charges monthly for idle IPv4 addresses).`,
          'Attach the EIP to an active resource or remove the unused allocation.'
        );
      }
    }
    if (type === 'google_compute_address' && !GCP_INTERNAL_ADDR_RE.test(body)) {
      const owner = gcpAddrRefOwner.get(name);
      const referencedElsewhere = owner !== undefined && owner !== blk;
      if (!referencedElsewhere) {
        addFinding(
          'P2',
          'TF_IDLE_STATIC_IP',
          rel,
          file,
          line,
          `google_compute_address "${name}" appears unreferenced in this module (GCP bills unused external IPv4 addresses hourly).`,
          'Bind this address to a forwarding rule/NAT/VM or delete the unused reservation.'
        );
      }
    }
  }

  return {
    summary: {
      scanned_path: absTarget,
      tf_files_scanned: files.length,
      resources_scanned: allBlocks.length,
      counts,
      passed: counts.P0 === 0,
    },
    findings,
  };
}

// CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  const args = process.argv.slice(2);
  const target = args.find((a) => !a.startsWith('--')) || '.';
  const asJson = args.includes('--json');
  const failOnP0 = args.includes('--fail-on-p0');
  const res = auditTerraformCosts(target);

  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`Terraform AWS & GCP Idle Cost Audit: ${res.summary.scanned_path}`);
    console.log(
      `Files: ${res.summary.tf_files_scanned} | Resources: ${res.summary.resources_scanned} | P0: ${res.summary.counts.P0} | P1: ${res.summary.counts.P1} | P2: ${res.summary.counts.P2} | Status: ${res.summary.passed ? 'PASS' : 'FAIL'}`
    );
    for (const f of res.findings) {
      console.log(`\n[${f.severity}] ${f.rule} (${f.file}:${f.line})`);
      console.log(`  Issue: ${f.message}`);
      console.log(`  Fix:   ${f.fix}`);
    }
    if (res.findings.length === 0) console.log('\nPASS: Zero Terraform idle-cost traps detected.');
  }

  if (failOnP0 && !res.summary.passed) process.exit(1);
}
