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

function lineNumberOf(content, index) {
  return content.slice(0, Math.max(0, index)).split(/\r?\n/).length;
}

function extractResourceBlocks(raw) {
  const blocks = [];
  const headerRe = /resource\s+"([^"]+)"\s+"([^"]+)"\s*\{/g;
  let m;
  while ((m = headerRe.exec(raw)) !== null) {
    let depth = 1;
    let i = m.index + m[0].length;
    while (i < raw.length && depth > 0) {
      const ch = raw[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      i += 1;
    }
    blocks.push({
      type: m[1],
      name: m[2],
      index: m.index,
      line: lineNumberOf(raw, m.index),
      body: raw.slice(m.index, i),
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

  const addFinding = (severity, rule, file, line, message, fix) => {
    findings.push({
      severity,
      rule,
      file: path.relative(baseDir, file).replace(/\\/g, '/') || path.basename(file),
      line,
      message,
      fix,
    });
  };

  // Collect all blocks across the directory for cross-resource checks (e.g. S3 lifecycle, VPC endpoints, EIP refs)
  const allBlocks = [];
  let combinedRaw = '';
  for (const f of files) {
    const raw = fs.readFileSync(f, 'utf8');
    combinedRaw += `\n${raw}`;
    for (const blk of extractResourceBlocks(raw)) {
      allBlocks.push({ ...blk, file: f, rel: path.relative(baseDir, f).replace(/\\/g, '/') });
    }
  }

  const s3LifecycleRefs = new Set();
  for (const blk of allBlocks) {
    if (blk.type === 'aws_s3_bucket_lifecycle_configuration') {
      const refM = blk.body.match(/aws_s3_bucket\.([a-zA-Z0-9_-]+)/);
      if (refM) s3LifecycleRefs.add(refM[1]);
    }
  }
  const hasS3VpcEndpoint = allBlocks.some(
    (b) => b.type === 'aws_vpc_endpoint' && /s3|dynamodb/i.test(b.body) && /Gateway/i.test(b.body)
  );

  for (const blk of allBlocks) {
    const { type, name, line, body, file, rel } = blk;
    const isNonProd = /(?:^|\/|[_-])(dev|staging|stage|test|qa|sandbox|preview)(?:\/|[_-]|\.|$)/i.test(`${rel}/${name}`) ||
      /env(?:ironment)?\s*=\s*"(?:dev|staging|test|qa|sandbox)"/i.test(body);

    // 1. Unpartitioned or unguarded BigQuery table
    if (type === 'google_bigquery_table') {
      const hasPartition = /\b(?:time_partitioning|range_partitioning)\s*\{/.test(body);
      const requiresFilter = /require_partition_filter\s*=\s*true/.test(body);
      if (!hasPartition || !requiresFilter) {
        addFinding(
          'P0',
          'TF_GCP_BQ_TABLE_NO_PARTITION',
          file,
          line,
          `google_bigquery_table "${name}" is missing time_partitioning/range_partitioning or require_partition_filter = true.`,
          'Add time_partitioning { type = "DAY" } and require_partition_filter = true to stop full-table scan billing spikes.'
        );
      }
    }

    // 2. Oversized or Multi-AZ non-prod database
    if (type === 'aws_db_instance' || type === 'aws_rds_cluster_instance' || type === 'google_sql_database_instance') {
      const bigAws = /instance_class\s*=\s*"db\.[^"]*\.(?:xlarge|[2-9]xlarge|\d{2,}xlarge)"/i.test(body);
      const bigGcp = /tier\s*=\s*"db-(?:custom-(?:[8-9]|\d{2,})|n1-(?:standard|highmem)-(?:[8-9]|\d{2,}))/i.test(body);
      const multiAz = /multi_az\s*=\s*true|availability_type\s*=\s*"REGIONAL"/i.test(body);
      if (isNonProd && (bigAws || bigGcp || multiAz)) {
        addFinding(
          'P0',
          'TF_OVERSIZED_NONPROD_DB',
          file,
          line,
          `Non-prod database "${name}" provisions an oversized tier or multi-AZ/REGIONAL HA configuration.`,
          'Use smaller tiers (db.t4g.medium / db-custom-2-7680) and single-AZ / ZONAL availability in dev/staging environments.'
        );
      }
    }

    // 3. CloudWatch Log Group without retention_in_days
    if (type === 'aws_cloudwatch_log_group' && !/\bretention_in_days\s*=/.test(body)) {
      addFinding(
        'P1',
        'TF_AWS_CLOUDWATCH_NO_RETENTION',
        file,
        line,
        `aws_cloudwatch_log_group "${name}" omits retention_in_days and stores logs indefinitely.`,
        'Set retention_in_days = 14 or 30 (and 7 in dev/staging) to prevent unbounded CloudWatch storage bills.'
      );
    }

    // 4. S3 Bucket without lifecycle configuration
    if (type === 'aws_s3_bucket' && !s3LifecycleRefs.has(name) && !/\blifecycle_rule\s*\{/.test(body)) {
      addFinding(
        'P1',
        'TF_AWS_S3_NO_LIFECYCLE',
        file,
        line,
        `aws_s3_bucket "${name}" has no matching aws_s3_bucket_lifecycle_configuration.`,
        'Add an aws_s3_bucket_lifecycle_configuration to abort incomplete multipart uploads after 7 days and transition cold objects to Glacier/Intelligent-Tiering.'
      );
    }

    // 5. GCS Bucket without lifecycle_rule
    if (type === 'google_storage_bucket' && !/\blifecycle_rule\s*\{/.test(body)) {
      addFinding(
        'P1',
        'TF_GCP_GCS_NO_LIFECYCLE',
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
      const nodeCountM = body.match(/\bnode_count\s*=\s*(\d+)/);
      const hasAutoscale = /\bautoscaling\s*\{/.test(body);
      if (nodeCountM && Number(nodeCountM[1]) >= 3 && !hasAutoscale) {
        addFinding(
          'P1',
          'TF_GCP_GKE_NO_AUTOSCALING',
          file,
          line,
          `google_container_node_pool "${name}" hardcodes node_count = ${nodeCountM[1]} with no autoscaling block.`,
          'Configure autoscaling { min_node_count = 1, max_node_count = N } so idle clusters scale down off-peak.'
        );
      }
    }

    // 8. Unattached static IPv4 address (AWS EIP / GCP compute address)
    if (type === 'aws_eip') {
      const selfRef = new RegExp(`aws_eip\\.${name}\\b`);
      const attachedInline = /\b(?:instance|network_interface)\s*=/.test(body);
      const referencedElsewhere = allBlocks.some((other) => other !== blk && selfRef.test(other.body));
      if (!attachedInline && !referencedElsewhere) {
        addFinding(
          'P2',
          'TF_IDLE_STATIC_IP',
          file,
          line,
          `aws_eip "${name}" is not attached to any instance, ENI, or NAT gateway (AWS charges monthly for idle IPv4 addresses).`,
          'Attach the EIP to an active resource or remove the unused allocation.'
        );
      }
    }
    if (type === 'google_compute_address' && !/address_type\s*=\s*"INTERNAL"/i.test(body)) {
      const selfRef = new RegExp(`google_compute_address\\.${name}\\b`);
      const referencedElsewhere = allBlocks.some((other) => other !== blk && selfRef.test(other.body));
      if (!referencedElsewhere) {
        addFinding(
          'P2',
          'TF_IDLE_STATIC_IP',
          file,
          line,
          `google_compute_address "${name}" appears unreferenced in this module (GCP bills unused external IPv4 addresses hourly).`,
          'Bind this address to a forwarding rule/NAT/VM or delete the unused reservation.'
        );
      }
    }
  }

  const counts = {
    P0: findings.filter((x) => x.severity === 'P0').length,
    P1: findings.filter((x) => x.severity === 'P1').length,
    P2: findings.filter((x) => x.severity === 'P2').length,
  };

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
