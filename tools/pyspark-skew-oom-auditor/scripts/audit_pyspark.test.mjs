import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditSparkRepo, generateAqeTemplate } from './audit_pyspark.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pyspark-audit-test-'));

try {
  // Tests 1-10: Vulnerable Spark job triggers all 10 failure detectors
  const bad = path.join(tmp, 'bad');
  fs.mkdirSync(bad, { recursive: true });
  fs.writeFileSync(
    path.join(bad, 'bad_etl.py'),
    `from pyspark.sql import SparkSession, functions as F
spark = SparkSession.builder.appName("bad-job").getOrCreate()

@udf("string")
def clean_str(x):
    return str(x).strip()

df = spark.sql("SELECT * FROM raw_events").cache()
dim_country = spark.read.parquet("s3://b/dim_country")
joined = df.join(dim_country, "country_code").join(df, "user_id").crossJoin(dim_country)
pdf = joined.toPandas()
joined.coalesce(1).write.parquet("s3://b/out")

for region in ["us", "eu", "in"]:
    cnt = df.filter(F.col("region") == region).count()
`
  );

  const badRes = auditSparkRepo(bad);
  const rules = new Set(badRes.findings.map((f) => f.rule));
  assert.equal(badRes.summary.passed, false, 'Vulnerable Spark job must fail P0 gate');
  assert.ok(rules.has('SPARK_DRIVER_OOM_COLLECT'), 'Test 1: SPARK_DRIVER_OOM_COLLECT');
  assert.ok(rules.has('SPARK_SINGLE_PARTITION_BOTTLENECK'), 'Test 2: SPARK_SINGLE_PARTITION_BOTTLENECK');
  assert.ok(rules.has('SPARK_CROSS_JOIN_EXPLOSION'), 'Test 3: SPARK_CROSS_JOIN_EXPLOSION');
  assert.ok(rules.has('SPARK_PYTHON_UDF_SERIALIZATION'), 'Test 4: SPARK_PYTHON_UDF_SERIALIZATION');
  assert.ok(rules.has('SPARK_MISSING_AQE_CONFIG'), 'Test 5: SPARK_MISSING_AQE_CONFIG');
  assert.ok(rules.has('SPARK_JOIN_MISSING_BROADCAST_HINT'), 'Test 6: SPARK_JOIN_MISSING_BROADCAST_HINT');
  assert.ok(rules.has('SPARK_SKEWED_JOIN_RISK'), 'Test 7: SPARK_SKEWED_JOIN_RISK');
  assert.ok(rules.has('SPARK_CACHE_WITHOUT_UNPERSIST'), 'Test 8: SPARK_CACHE_WITHOUT_UNPERSIST');
  assert.ok(rules.has('SPARK_SELECT_STAR_COLUMNAR'), 'Test 9: SPARK_SELECT_STAR_COLUMNAR');
  assert.ok(rules.has('SPARK_LOOP_ACTION_ANTI_PATTERN'), 'Test 10: SPARK_LOOP_ACTION_ANTI_PATTERN');
  console.log('TESTS 1-10 (All 10 PySpark skew, OOM, and performance detectors): PASS');

  // Test 11: Hardened AQE template passes cleanly with 0 findings
  const good = path.join(tmp, 'good');
  fs.mkdirSync(good, { recursive: true });
  const tpl = generateAqeTemplate();
  fs.writeFileSync(path.join(good, 'good_etl.py'), tpl.python);
  const goodRes = auditSparkRepo(good);
  assert.equal(goodRes.summary.passed, true, 'Hardened Spark job must pass');
  assert.equal(goodRes.findings.length, 0, `Expected 0 findings, got ${JSON.stringify(goodRes.findings)}`);
  console.log('TEST 11 (Hardened AQE + Broadcast Spark job = 0 findings): PASS');

  // Test 12: Arrow @pandas_udf is NOT falsely flagged as row-by-row Python UDF
  const arrowDir = path.join(tmp, 'arrow');
  fs.mkdirSync(arrowDir, { recursive: true });
  fs.writeFileSync(
    path.join(arrowDir, 'arrow_job.py'),
    `from pyspark.sql import SparkSession, functions as F
from pyspark.sql.functions import pandas_udf
spark = SparkSession.builder.config("spark.sql.adaptive.enabled", "true").config("spark.sql.adaptive.skewJoin.enabled", "true").getOrCreate()
@pandas_udf("double")
def norm(s):
    return s / 100.0
df = spark.read.parquet("s3://b/x").select("val").cache()
df.withColumn("n", norm(F.col("val"))).limit(10).collect()
df.unpersist()
`
  );
  const arrowRes = auditSparkRepo(arrowDir);
  assert.equal(arrowRes.findings.length, 0, `Expected 0 findings for Arrow pandas_udf + bounded collect + unpersist, got ${JSON.stringify(arrowRes.findings)}`);
  console.log('TEST 12 (Arrow @pandas_udf + bounded limit().collect() + unpersist = 0 false positives): PASS');
  console.log('ALL 12/12 TESTS PASSED');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
