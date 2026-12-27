#!/usr/bin/env node
/**
 * production-guardrails-cli
 * Zero-dependency dispatcher and unified test runner for all 9 MIT offline preflight auditors.
 * No network calls. No external packages.
 */

import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const TOOLS = {
  'aws-s3-iam': {
    dir: 'tools/aws-s3-iam-public-bucket-preflight',
    cli: 'scripts/audit_aws_s3_iam.mjs',
    test: 'scripts/audit_aws_s3_iam.test.mjs',
    summary: 'AWS S3 public ACLs, wildcard Principal:* policies, BlockPublicAccess, and IAM star wildcards (TF/CFN/CDK)',
  },
  'terraform-cost': {
    dir: 'tools/terraform-aws-gcp-idle-cost-guard',
    cli: 'scripts/audit_terraform_cost.mjs',
    test: 'scripts/audit_terraform_cost.test.mjs',
    summary: 'AWS & GCP Terraform idle cost traps (NAT Gateways, unattached EBS/PD, oversized RDS/Cloud SQL, lifecycle)',
  },
  'llm-cost': {
    dir: 'tools/llm-api-token-retry-cost-guard',
    cli: 'scripts/audit_llm_cost.mjs',
    test: 'scripts/audit_llm_cost.test.mjs',
    summary: 'Python & TS OpenAI/Anthropic/Gemini missing max_tokens, retry storms, timeouts, caching, and spend caps',
  },
  'cf-workers': {
    dir: 'tools/cf-workers-d1-preflight',
    cli: 'scripts/preflight_audit.mjs',
    test: 'scripts/preflight_audit.test.mjs',
    summary: 'Cloudflare Workers & D1 SQLite limits, secret leaks, CORS, and Wrangler misconfigurations',
  },
  'gha-docker': {
    dir: 'tools/gha-docker-security-cost-linter',
    cli: 'scripts/lint_gha_docker.mjs',
    test: 'scripts/lint_gha_docker.test.mjs',
    summary: 'GitHub Actions unpinned actions, pull_request_target injection, runner waste, and Dockerfile root/bloat',
  },
  'nextjs-env': {
    dir: 'tools/nextjs-env-secret-leak-preflight',
    cli: 'scripts/preflight_secrets.mjs',
    test: 'scripts/preflight_secrets.test.mjs',
    summary: 'Next.js NEXT_PUBLIC_ secret leaks, client bundle env exposure, and unignored .env files',
  },
  'pyspark': {
    dir: 'tools/pyspark-skew-oom-auditor',
    cli: 'scripts/audit_pyspark.mjs',
    test: 'scripts/audit_pyspark.test.mjs',
    summary: 'PySpark & Spark SQL driver OOM (.collect), data skew joins, Python UDF traps, and small-file explosions',
  },
  'backtest-leakage': {
    dir: 'tools/backtest-lookahead-leakage-linter',
    cli: 'scripts/lint_backtest_leakage.mjs',
    test: 'scripts/lint_backtest_leakage.test.mjs',
    summary: 'Quantitative backtest look-ahead bias, shift(-k) future leaks, global scaler leakage, and survivorship gaps (paper_only)',
  },
  'single-cell-qc': {
    dir: 'tools/single-cell-anndata-qc-preflight',
    cli: 'scripts/preflight_auditor.mjs',
    test: 'scripts/test_preflight.mjs',
    summary: 'Single-cell AnnData & RNA-seq QC preflight catching patient split leakage, Excel gene mangling, and QC gaps (RUO)',
  },
};

function printHelp() {
  console.log('production-guardrails-cli (MIT, Zero Dependencies, 100% Offline)\n');
  console.log('Usage:');
  console.log('  node bin/guardrails.mjs list');
  console.log('  node bin/guardrails.mjs run <tool> <target-path> [flags]');
  console.log('  node bin/guardrails.mjs test\n');
  console.log('Available Tools (9 Free Offline Preflight Auditors):');
  for (const [key, t] of Object.entries(TOOLS)) {
    console.log(`  ${key.padEnd(18)} ${t.summary}`);
  }
  console.log('\nPro Production Guardrails (Postgres, Kubernetes, BigQuery, dbt, Supabase RLS, Stripe, Next.js RSC, Quant Risk):');
  console.log('  0%-Fee Storefront:  https://upidrop-store.pages.dev/');
  console.log('  1:1 Architecture:   https://topmate.io/arnab14');
}

function runSingleTest(key, t) {
  return new Promise((resolve) => {
    const testPath = path.join(ROOT, t.dir, t.test);
    const child = spawn(process.execPath, [testPath], {
      cwd: path.join(ROOT, t.dir),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => {
      resolve({ key, status: code ?? 1, stdout, stderr });
    });
    child.on('error', (err) => {
      resolve({ key, status: 1, stdout, stderr: String(err) });
    });
  });
}

async function runAllTests() {
  let passedTools = 0;
  let failedTools = 0;
  console.log('Running offline unit test suites across all 9 free preflight auditors...\n');

  const results = await Promise.all(
    Object.entries(TOOLS).map(([key, t]) => runSingleTest(key, t))
  );

  for (const res of results) {
    if (res.status === 0) {
      passedTools++;
      const lastLine = res.stdout.trim().split(/\r?\n/).pop() || 'PASS';
      console.log(`[PASS] ${res.key.padEnd(18)} ${lastLine}`);
    } else {
      failedTools++;
      console.error(`[FAIL] ${res.key.padEnd(18)} exit=${res.status}`);
      if (res.stdout) console.error(res.stdout);
      if (res.stderr) console.error(res.stderr);
    }
  }

  console.log(`\nSummary: ${passedTools}/${Object.keys(TOOLS).length} tool test suites passed.`);
  process.exit(failedTools > 0 ? 1 : 0);
}

const [cmd, toolKey, ...rest] = process.argv.slice(2);

if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'list') {
  printHelp();
  process.exit(0);
}

if (cmd === 'test') {
  await runAllTests();
}

if (cmd === 'run') {
  const tool = TOOLS[toolKey];
  if (!tool) {
    console.error(`Unknown tool "${toolKey || ''}". Run "node bin/guardrails.mjs list" to see all 9 tools.`);
    process.exit(2);
  }
  const scriptPath = path.join(ROOT, tool.dir, tool.cli);
  const res = spawnSync(process.execPath, [scriptPath, ...rest], { stdio: 'inherit' });
  process.exit(res.status ?? 1);
}

console.error(`Unknown command "${cmd}". Use "list", "run", or "test".`);
process.exit(2);
