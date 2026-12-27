---
name: pyspark-skew-oom-auditor
version: 1.0.0
description: Free zero-dependency static auditor for PySpark and Spark SQL jobs catching driver OOM collect/toPandas bombs, single-partition bottlenecks, Python UDF bottlenecks, skewed joins, missing AQE configs, and unpersisted cache leaks.
author: Arnab Mondal (ZeroStack Studio)
license: MIT
tags:
  - pyspark
  - apache-spark
  - data-engineering
  - big-data
  - performance
---

# PySpark & Spark SQL Skew + OOM Partitioning Auditor

Run an instant, offline, zero-dependency static audit across `.py` and `.sql` Apache Spark jobs to catch driver OutOfMemory crashes, skewed sort-merge shuffles, single-executor write bottlenecks, and slow Python UDFs before submitting to Databricks, EMR, or Dataproc.

## What It Catches (10 Real Spark Production Failure Modes)
1. **`SPARK_DRIVER_OOM_COLLECT` (`P0`):** `.collect()` or `.toPandas()` called without `.limit(...)`, pulling gigabytes onto the single driver JVM and crashing the job.
2. **`SPARK_SINGLE_PARTITION_BOTTLENECK` (`P0`):** `.repartition(1)` or `.coalesce(1)` before `.write`, funneling an entire distributed dataset through one executor core.
3. **`SPARK_CROSS_JOIN_EXPLOSION` (`P0`):** `.crossJoin(...)` or SQL `CROSS JOIN` causing Cartesian shuffle explosions and cluster OOMs.
4. **`SPARK_PYTHON_UDF_SERIALIZATION` (`P1`):** Row-by-row Python `@udf` / `F.udf(...)` / `spark.udf.register(...)` bypassing Catalyst optimization and Arrow vectorization (10x-50x slower than native `pyspark.sql.functions` or `@pandas_udf`).
5. **`SPARK_MISSING_AQE_CONFIG` (`P1`):** `SparkSession.builder` omits `spark.sql.adaptive.enabled` or `spark.sql.adaptive.skewJoin.enabled`.
6. **`SPARK_JOIN_MISSING_BROADCAST_HINT` (`P1`):** Joining against small dimension/lookup tables (`dim_*`, `lookup_*`, `ref_*`, `country_*`, `currency_*`) without `F.broadcast(...)`.
7. **`SPARK_CACHE_WITHOUT_UNPERSIST` (`P1`):** `.cache()` or `.persist()` called with no matching `.unpersist()`, leaking executor storage memory across stages.
8. **`SPARK_SKEWED_JOIN_RISK` (`P1`):** Joining on skew-prone keys (`user_id`, `merchant_id`, `customer_id`, `account_id`) without AQE skewJoin enabled or null/salt handling.
9. **`SPARK_SELECT_STAR_COLUMNAR` (`P2`):** `SELECT *` in Spark SQL / Parquet / Iceberg / Delta pipelines defeating columnar projection pushdown.
10. **`SPARK_LOOP_ACTION_ANTI_PATTERN` (`P2`):** Calling `.count()`, `.write`, or `.collect()` inside a Python `for` loop, triggering N sequential DAG plans and small-file explosions.

## Quick Usage

Audit any PySpark or Spark SQL repository:

```bash
node scripts/audit_pyspark.mjs /path/to/spark-repo
```

CI/CD JSON gate (exits `1` if any `P0` blocker exists):

```bash
node scripts/audit_pyspark.mjs /path/to/spark-repo --json --fail-on-p0
```

Generate a hardened SparkSession AQE + SkewJoin + Broadcast-Join + Salted-Join template:

```bash
node scripts/audit_pyspark.mjs --generate-aqe-template
```

## Agent Workflow Instructions
1. Run `node scripts/audit_pyspark.mjs <repo_path> --json`.
2. Present findings grouped by `P0 BLOCKER`, `P1 HIGH`, and `P2 MEDIUM` with exact `file:line` references and concrete Spark rewrites.
3. Use `--generate-aqe-template` when helping engineers configure Adaptive Query Execution (AQE), skew join handling, and broadcast thresholds cleanly.

## Self-Test
Verify all 12 offline unit tests:

```bash
node scripts/audit_pyspark.test.mjs
```

## Full Data & Cloud Engineering Guardrails by ZeroStack Studio
Built by Arnab Mondal (https://www.agensi.io/creators/arnab-mondal):
- **Cloud, Data & Security Dev Guardrails Bundle (4 Skills - $24, Save 43%):** GCP BigQuery Cost & IAM Guard ($7 deal) + dbt Warehouse Cost Auditor ($7 deal) + Supabase & Next.js RLS Auditor ($9 deal) + VoiceProof Ed25519 Seal ($9 deal) -> https://www.agensi.io/bundles/cloud-data-security-dev-guardrails-bundle-4-skills
- **1:1 Data Engineering & Cloud Architecture Review (Rs 199 on TopMate):** https://topmate.io/arnab14/2478561
