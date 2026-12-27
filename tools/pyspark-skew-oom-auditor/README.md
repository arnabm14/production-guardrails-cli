# PySpark & Spark SQL Skew + OOM Partitioning Auditor (Free)

Zero-dependency Node.js 18+ static auditor for PySpark and Spark SQL jobs on Databricks, AWS EMR, GCP Dataproc, and open-source Apache Spark. Catches driver OOM bombs (`.collect()`, `.toPandas()`), `repartition(1)` bottlenecks, Python UDF slowdowns, missing AQE skew-join configs, and memory leaks in milliseconds.

## Real CLI Output Example

```text
PySpark & Spark SQL Skew + OOM Audit: /repo/etl-pipelines
Files scanned: 14 | P0: 3 | P1: 5 | P2: 2 | Status: FAIL

[P0] SPARK_DRIVER_OOM_COLLECT (jobs/daily_rollup.py:18)
  Issue: Unbounded .toPandas() pulls the full distributed DataFrame onto the single driver JVM.
  Fix:   Aggregate in Spark first or bound output with .limit(N) before calling .toPandas() / .collect().

[P0] SPARK_SINGLE_PARTITION_BOTTLENECK (jobs/daily_rollup.py:24)
  Issue: .coalesce(1) funnels all cluster data through 1 executor core (severe OOM and runtime bottleneck).
  Fix:   Use maxRecordsPerFile / AQE coalescing or target 128-256 MB Parquet files via repartition(N).

[P1] SPARK_PYTHON_UDF_SERIALIZATION (jobs/daily_rollup.py:9)
  Issue: Row-by-row Python UDF (@udf / F.udf) forces JVM-to-Python serialization on every row.
  Fix:   Rewrite using native pyspark.sql.functions expressions or Arrow-backed @pandas_udf.
```

## Commands

```bash
# Audit any PySpark / Spark SQL repo
node scripts/audit_pyspark.mjs ./spark-jobs

# Machine-readable JSON + CI fail gate on P0 findings
node scripts/audit_pyspark.mjs ./spark-jobs --json --fail-on-p0

# Generate hardened SparkSession AQE + SkewJoin + Salted-Join boilerplate
node scripts/audit_pyspark.mjs --generate-aqe-template

# Run all 12 offline unit tests
node scripts/audit_pyspark.test.mjs
```

## Next-Level Data Engineering & Cloud Guardrails (ZeroStack Studio)
- **Book a 1:1 Data Engineering & Cloud Architecture Review (Rs 199 on TopMate):** https://topmate.io/arnab14/2478561
