#!/usr/bin/env node
/**
 * PySpark & Spark SQL Skew + OOM Partitioning Auditor (Zero-Dependency, Node.js 18+)
 * Usage:
 *   node scripts/audit_pyspark.mjs <targetDirOrFile> [--json] [--fail-on-p0]
 *   node scripts/audit_pyspark.mjs --generate-aqe-template
 */
import fs from 'fs';
import path from 'path';

const IGNORE_DIRS = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist', 'build', 'target', '.ipynb_checkpoints']);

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

function auditPySparkFile(raw, file, addFinding) {
  const isSparkFile = /pyspark|SparkSession|spark\.read|spark\.sql|spark\.table|F\.col|from\s+pyspark/i.test(raw);
  if (!isSparkFile) return false;

  const hasAqeEnabled = /spark\.sql\.adaptive\.enabled["']?\s*,\s*["']?true["']?/i.test(raw);
  const hasSkewJoinEnabled = /spark\.sql\.adaptive\.skewJoin\.enabled["']?\s*,\s*["']?true["']?/i.test(raw);

  // 1. Driver OOM: .collect() or .toPandas() without .limit()
  const oomRe = /\.(collect|toPandas)\s*\(\s*\)/g;
  let m;
  while ((m = oomRe.exec(raw)) !== null) {
    const lineStart = raw.lastIndexOf('\n', m.index) + 1;
    const lineTxt = raw.slice(lineStart, m.index + m[0].length);
    const prevWindow = raw.slice(Math.max(0, m.index - 140), m.index);
    if (!/\.limit\s*\(|\btake\s*\(|agg\s*\(|count\s*\(/i.test(prevWindow) && !/^\s*#/.test(lineTxt)) {
      addFinding(
        'P0',
        'SPARK_DRIVER_OOM_COLLECT',
        file,
        lineNumberOf(raw, m.index),
        `Unbounded .${m[1]}() pulls the full distributed DataFrame onto the single driver JVM (OutOfMemoryError risk).`,
        'Aggregate/filter in Spark first, write directly to distributed storage, or bound output with .limit(N) before collecting.'
      );
    }
  }

  // 2. Single-partition bottleneck: .repartition(1) or .coalesce(1)
  const singlePartRe = /\.(repartition|coalesce)\s*\(\s*1\s*\)/g;
  while ((m = singlePartRe.exec(raw)) !== null) {
    addFinding(
      'P0',
      'SPARK_SINGLE_PARTITION_BOTTLENECK',
      file,
      lineNumberOf(raw, m.index),
      `.${m[1]}(1) forces all cluster data through 1 executor core, causing severe write stalls and executor OOMs.`,
      'Target 128-256 MB output files via AQE coalescePartitions, option("maxRecordsPerFile", 500000), or repartition(N) by partition column.'
    );
  }

  // 3. Cross join explosion
  const crossRe = /\.crossJoin\s*\(|\bCROSS\s+JOIN\b/gi;
  while ((m = crossRe.exec(raw)) !== null) {
    addFinding(
      'P0',
      'SPARK_CROSS_JOIN_EXPLOSION',
      file,
      lineNumberOf(raw, m.index),
      'crossJoin / CROSS JOIN detected; Cartesian explosions rapidly exhaust shuffle disk and executor memory.',
      'Replace with an explicit keyed equi-join, range-bucket join, or pre-aggregate the right-hand side before joining.'
    );
  }

  // 4. Row-by-row Python UDF (excluding Arrow @pandas_udf)
  const udfRe = /(?:^|\s)@udf\b|\b(?:F\.|functions\.)?udf\s*\(|spark\.udf\.register\s*\(/gm;
  while ((m = udfRe.exec(raw)) !== null) {
    const around = raw.slice(Math.max(0, m.index - 20), m.index + 30);
    if (/pandas_udf/i.test(around)) continue;
    addFinding(
      'P1',
      'SPARK_PYTHON_UDF_SERIALIZATION',
      file,
      lineNumberOf(raw, m.index),
      'Row-by-row Python UDF forces JVM-to-Python pickling on every row and blocks Catalyst optimization.',
      'Rewrite with native pyspark.sql.functions expressions, or use Arrow-vectorized @pandas_udf if custom Python logic is unavoidable.'
    );
  }

  // 5. Missing AQE & SkewJoin configs on SparkSession.builder
  const builderMatch = raw.match(/SparkSession\.builder\b/);
  if (builderMatch && (!hasAqeEnabled || !hasSkewJoinEnabled)) {
    addFinding(
      'P1',
      'SPARK_MISSING_AQE_CONFIG',
      file,
      lineNumberOf(raw, builderMatch.index),
      'SparkSession.builder does not explicitly enable spark.sql.adaptive.enabled and spark.sql.adaptive.skewJoin.enabled.',
      'Add .config("spark.sql.adaptive.enabled", "true") and .config("spark.sql.adaptive.skewJoin.enabled", "true").'
    );
  }

  // 6. Small dim/lookup table join without broadcast()
  const dimJoinRe = /\.join\s*\(\s*([a-zA-Z0-9_]*(?:dim|lookup|ref|country|currency|map|codes)[a-zA-Z0-9_]*)\s*,/gi;
  while ((m = dimJoinRe.exec(raw)) !== null) {
    if (!/broadcast\s*\(/i.test(m[0])) {
      addFinding(
        'P1',
        'SPARK_JOIN_MISSING_BROADCAST_HINT',
        file,
        lineNumberOf(raw, m.index),
        `Joining against dimension/lookup DataFrame "${m[1]}" without F.broadcast(...) risks an unnecessary full sort-merge shuffle.`,
        `Wrap small dimension tables (<100 MB) in F.broadcast(${m[1]}) to run a map-side broadcast hash join.`
      );
    }
  }

  // 7. Skew-prone key join without AQE skewJoin enabled or salting
  const skewJoinRe = /\.join\s*\([^)]*["'](user_id|customer_id|merchant_id|account_id|org_id|tenant_id)["'][^)]*\)/gi;
  while ((m = skewJoinRe.exec(raw)) !== null) {
    const usesSaltOrBroadcast = /salt|broadcast\s*\(/i.test(m[0]) || /salt/i.test(raw.slice(Math.max(0, m.index - 200), m.index));
    if (!hasSkewJoinEnabled && !usesSaltOrBroadcast) {
      addFinding(
        'P1',
        'SPARK_SKEWED_JOIN_RISK',
        file,
        lineNumberOf(raw, m.index),
        `Join on skew-prone key "${m[1]}" without AQE skewJoin enabled or key salting can cause straggler tasks and executor OOMs.`,
        'Enable spark.sql.adaptive.skewJoin.enabled=true, filter NULL join keys before joining, or salt hot keys across N buckets.'
      );
    }
  }

  // 8. .cache() / .persist() without .unpersist()
  const cacheMatch = raw.match(/\.(cache|persist)\s*\(/);
  if (cacheMatch && !/\.unpersist\s*\(/i.test(raw)) {
    addFinding(
      'P1',
      'SPARK_CACHE_WITHOUT_UNPERSIST',
      file,
      lineNumberOf(raw, cacheMatch.index),
      `DataFrame .${cacheMatch[1]}() is never freed with .unpersist(), leaking executor storage memory across stages.`,
      'Call df.unpersist() as soon as downstream actions complete, or avoid caching DataFrames used only once.'
    );
  }

  // 9. SELECT * inside spark.sql("...")
  const sqlStarRe = /spark\.sql\s*\(\s*(?:f?"""|f?'''|f?"|f?')[\s\S]{0,120}\bSELECT\s+\*\s+FROM\b/gi;
  while ((m = sqlStarRe.exec(raw)) !== null) {
    addFinding(
      'P2',
      'SPARK_SELECT_STAR_COLUMNAR',
      file,
      lineNumberOf(raw, m.index),
      'SELECT * in spark.sql() defeats Parquet/Iceberg/Delta column pruning and inflates shuffle/IO overhead.',
      'Project only required columns explicitly before joins and aggregations.'
    );
  }

  // 10. Spark actions inside Python for loop
  const forLoopActionRe = /^\s*for\s+[^\n]+:\s*\n(?:[ \t]+[^\n]*\n){0,8}[ \t]+[^\n]*\.(?:count\s*\(|write\.|collect\s*\(|saveAsTable\s*\()/gm;
  while ((m = forLoopActionRe.exec(raw)) !== null) {
    addFinding(
      'P2',
      'SPARK_LOOP_ACTION_ANTI_PATTERN',
      file,
      lineNumberOf(raw, m.index),
      'Spark action (.count / .write / .collect) executed inside a Python for-loop triggers N sequential DAG jobs and small-file explosions.',
      'Replace iterative per-key jobs with a single partitioned groupBy/window expression or partitionBy(...) write.'
    );
  }

  return true;
}

function auditSparkSqlFile(raw, file, addFinding) {
  let matched = false;
  const starRe = /\bSELECT\s+\*\s+FROM\b/gi;
  let m;
  while ((m = starRe.exec(raw)) !== null) {
    matched = true;
    addFinding(
      'P2',
      'SPARK_SELECT_STAR_COLUMNAR',
      file,
      lineNumberOf(raw, m.index),
      'SELECT * in Spark SQL defeats columnar pruning on Parquet/Delta/Iceberg tables.',
      'Explicitly project required columns to cut IO and shuffle bytes.'
    );
  }
  const crossRe = /\bCROSS\s+JOIN\b/gi;
  while ((m = crossRe.exec(raw)) !== null) {
    matched = true;
    addFinding(
      'P0',
      'SPARK_CROSS_JOIN_EXPLOSION',
      file,
      lineNumberOf(raw, m.index),
      'CROSS JOIN detected in Spark SQL.',
      'Use an explicit keyed join or pre-aggregate smaller tables.'
    );
  }
  return matched;
}

export function auditSparkRepo(targetPath) {
  const absTarget = path.resolve(targetPath);
  if (!fs.existsSync(absTarget)) {
    throw new Error(`Target path does not exist: ${absTarget}`);
  }
  const baseDir = fs.statSync(absTarget).isDirectory() ? absTarget : path.dirname(absTarget);
  const files = walkFiles(absTarget);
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

  let sparkFilesScanned = 0;
  for (const f of files) {
    const ext = path.extname(f).toLowerCase();
    if (ext === '.py') {
      if (auditPySparkFile(fs.readFileSync(f, 'utf8'), f, addFinding)) sparkFilesScanned += 1;
    } else if (ext === '.sql') {
      const raw = fs.readFileSync(f, 'utf8');
      if (/USING\s+(?:DELTA|PARQUET|ICEBERG)|BROADCAST\s*\(|DISTRIBUTE\s+BY|CLUSTER\s+BY|SPARK/i.test(raw)) {
        auditSparkSqlFile(raw, f, addFinding);
        sparkFilesScanned += 1;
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
      spark_files_scanned: sparkFilesScanned,
      counts,
      passed: counts.P0 === 0,
    },
    findings,
  };
}

export function generateAqeTemplate() {
  return {
    title: 'Hardened PySpark 3.5+ AQE + SkewJoin + Broadcast Template',
    python: `from pyspark.sql import SparkSession, functions as F

spark = (
    SparkSession.builder
    .appName("hardened-etl-job")
    .config("spark.sql.adaptive.enabled", "true")
    .config("spark.sql.adaptive.coalescePartitions.enabled", "true")
    .config("spark.sql.adaptive.advisoryPartitionSizeInBytes", "134217728")  # 128 MB target
    .config("spark.sql.adaptive.skewJoin.enabled", "true")
    .config("spark.sql.adaptive.skewJoin.skewedPartitionFactor", "5")
    .config("spark.sql.adaptive.skewJoin.skewedPartitionThresholdInBytes", "268435456")  # 256 MB
    .config("spark.sql.autoBroadcastJoinThreshold", "67108864")  # 64 MB broadcast cap
    .getOrCreate()
)

# Project only needed columns, filter nulls before skew-prone joins, and broadcast small dims
events = (
    spark.read.parquet("s3://bucket/events/")
    .select("event_id", "user_id", "country_code", "amount_usd", "event_date")
    .filter(F.col("user_id").isNotNull())
)
dim_country = spark.read.parquet("s3://bucket/dim_country/").select("country_code", "region")

enriched = events.join(F.broadcast(dim_country), on="country_code", how="left")
(
    enriched.write
    .mode("overwrite")
    .option("maxRecordsPerFile", 500000)
    .partitionBy("event_date")
    .parquet("s3://bucket/curated/events/")
)`,
  };
}

// CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  const args = process.argv.slice(2);
  if (args.includes('--generate-aqe-template')) {
    console.log(JSON.stringify(generateAqeTemplate(), null, 2));
    process.exit(0);
  }
  const target = args.find((a) => !a.startsWith('--')) || '.';
  const asJson = args.includes('--json');
  const failOnP0 = args.includes('--fail-on-p0');
  const res = auditSparkRepo(target);

  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`PySpark & Spark SQL Skew + OOM Audit: ${res.summary.scanned_path}`);
    console.log(
      `Spark files: ${res.summary.spark_files_scanned} | P0: ${res.summary.counts.P0} | P1: ${res.summary.counts.P1} | P2: ${res.summary.counts.P2} | Status: ${res.summary.passed ? 'PASS' : 'FAIL'}`
    );
    for (const f of res.findings) {
      console.log(`\n[${f.severity}] ${f.rule} (${f.file}:${f.line})`);
      console.log(`  Issue: ${f.message}`);
      console.log(`  Fix:   ${f.fix}`);
    }
    if (res.findings.length === 0) console.log('\nPASS: Zero PySpark/Spark SQL skew or OOM issues detected.');
  }

  if (failOnP0 && !res.summary.passed) process.exit(1);
}
