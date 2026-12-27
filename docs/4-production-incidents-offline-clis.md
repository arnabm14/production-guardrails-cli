# 4 Production Incidents That Cost Us Hours (and Thousands) - and the Zero-Dependency Offline CLIs We Built to Catch Them Before Deploy

Most production outages and surprise cloud bills do not come from exotic distributed-systems bugs. They come from mundane, 3-line mistakes that pass TypeScript, pass ESLint, pass unit tests, and quietly ship straight into production.

Over the past year building data pipelines, SaaS backends, and cloud infrastructure, four specific mistakes kept showing up in postmortems:

1. A single unpartitioned BigQuery `SELECT *` inside a scheduled job that burned **$4,100 in 48 hours**.
2. A one-line PostgreSQL `CREATE INDEX` migration without `CONCURRENTLY` that held a write lock for **45 minutes** during peak traffic.
3. A Supabase table shipped with Row-Level Security disabled (plus a `service_role` key accidentally imported into a client bundle).
4. A Stripe webhook route behind `express.json()` that broke raw-body HMAC verification, combined with a retry handler that double-fulfilled paid orders.

Every one of those bugs is **100% detectable by static analysis before `git push`**. You do not need a heavy SaaS scanner, an external API key, or a cloud credential just to flag them in CI.

Here is the exact anatomy of each failure mode, the concrete before/after fix, and the open-source MIT CLI suite we published to catch them offline.

---

## 1. The $4,100 BigQuery `SELECT *` + Missing `maximum_bytes_billed` Trap

On BigQuery on-demand pricing ($6.25/TiB scanned), a columnar table with 140 columns and 18 TB of history punishes `SELECT *` mercilessly. Put it inside an hourly Airflow/dbt/Cloud Run job without a partition filter or `maximum_bytes_billed` guardrail, and a weekend bug turns into a $4,100 invoice before Monday standup.

**Before (silent billing bomb):**

```sql
SELECT *
FROM `prod-analytics.events.raw_clicks`
WHERE event_name = 'checkout_started';
```

**After (pruned partition + explicit column list + client cap):**

```sql
SELECT event_ts, user_id, session_id, cart_value_inr
FROM `prod-analytics.events.raw_clicks`
WHERE event_date >= DATE_SUB(CURRENT_DATE(), INTERVAL 7 DAY)
  AND event_name = 'checkout_started';
```

And in the BigQuery SDK client, always enforce a hard per-query byte ceiling so a bad query fails fast instead of draining your budget:

```python
job_config = bigquery.QueryJobConfig(
    maximum_bytes_billed=10 * 1024 * 1024 * 1024  # 10 GiB hard cap
)
```

---

## 2. The 45-Minute PostgreSQL Migration Lock Outage

Prisma, Drizzle, Alembic, and Flyway make schema migrations effortless - which also makes it effortless to lock a 40-million-row table on deploy.

**Before (freezes all writes on `orders` until the index finishes building):**

```sql
CREATE INDEX idx_orders_status ON orders (status);
ALTER TABLE orders ADD COLUMN billing_tier TEXT NOT NULL;
```

Even worse: without `SET lock_timeout`, an `ALTER TABLE` waiting behind a single 30-second analytics query enters the lock queue and **blocks every subsequent `SELECT` and `INSERT` behind it**.

**After (zero-downtime Expand-and-Contract pattern):**

```sql
SET lock_timeout = '3s';

-- 1. Add nullable column first (metadata-only, instant)
ALTER TABLE orders ADD COLUMN billing_tier TEXT;

-- 2. Add NOT NULL check constraint as NOT VALID (no full-table scan lock)
ALTER TABLE orders
  ADD CONSTRAINT orders_billing_tier_nn CHECK (billing_tier IS NOT NULL) NOT VALID;

-- 3. Backfill in small batches, then validate with SHARE UPDATE EXCLUSIVE
ALTER TABLE orders VALIDATE CONSTRAINT orders_billing_tier_nn;

-- 4. Build index without blocking writes
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_orders_status ON orders (status);
```

---

## 3. The Missing Supabase RLS + `NEXT_PUBLIC_` Secret Leak

Two separate traps routinely hit Next.js + Supabase apps right before launch:

1. Creating a migration table (`CREATE TABLE invoices (...)`) without running `ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;` - leaving the entire table readable via the public `anon` key over PostgREST.
2. Prefixing a server credential with `NEXT_PUBLIC_` or referencing `process.env.STRIPE_SECRET_KEY` inside a `'use client'` file, inlining it directly into the browser JavaScript bundle.

**Before:**

```sql
CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  amount_cents integer NOT NULL
);
-- No ENABLE ROW LEVEL SECURITY! Any user with the anon key can SELECT * from invoices.
```

**After:**

```sql
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;

CREATE POLICY "users_read_own_invoices"
ON invoices
FOR SELECT
USING (auth.uid() = user_id);
```

And in Next.js App Router, never trust `supabase.auth.getSession()` on the server (it reads cookie payload without re-verifying against the Auth server) - always call `supabase.auth.getUser()`.

---

## 4. The Stripe Raw-Body HMAC Bug & Webhook Replay Double-Charge

Stripe signs webhook payloads over the **exact raw request bytes**. If Express parses the body first with `app.use(express.json())` or a Next.js Route Handler calls `await req.json()` instead of `await req.text()`, `stripe.webhooks.constructEvent(...)` fails - and teams under deadline pressure too often "fix" it by commenting out signature verification.

Even when verification works, Stripe guarantees **at-least-once delivery**. Without storing `event.id` in a unique database column before fulfilling an order, a single retried webhook credits the customer twice.

**After (raw bytes + idempotent `event.id` dedupe):**

```ts
export async function POST(req: Request) {
  const rawBody = await req.text();
  const sig = req.headers.get('stripe-signature');
  if (!sig) return new Response('Missing signature', { status: 400 });

  const event = stripe.webhooks.constructEvent(rawBody, sig, webhookSecret);

  // Deduplicate atomically with UNIQUE(stripe_event_id)
  const inserted = await db.insertWebhookEventIfNew(event.id, event.type);
  if (!inserted) return Response.json({ received: true, duplicate: true });

  // Safe to fulfill order exactly once
  await fulfillOrder(event);
  return Response.json({ received: true });
}
```

---

## Run 9 Offline Preflight Scanners Free (MIT, Zero Dependencies)

We extracted our core cloud, security, DevOps, Next.js, PySpark, and backtest preflight rules into a **zero-dependency MIT open-source CLI suite** that runs 100% offline with zero external npm/pip packages and zero network calls:

```bash
git clone https://github.com/arnabm14/production-guardrails-cli.git
cd production-guardrails-cli

# Verify all 9 Node.js + 2 Python test suites offline
node bin/guardrails.mjs test

# Audit Terraform, AWS S3/IAM, Next.js env secrets, Cloudflare Workers, GHA/Docker, PySpark, or token spend
node bin/guardrails.mjs run aws-s3-iam ./infra --fail-on-p0
node bin/guardrails.mjs run terraform-cost ./terraform --json
node bin/guardrails.mjs run nextjs-env ./apps/web --fail-on-p0
node bin/guardrails.mjs run llm-cost ./src --fail-on-p0
```

Sample output when a leaky S3 policy or wildcard IAM statement sneaks into a PR:

```text
ZeroStack AWS S3 & IAM Public Bucket Preflight Guard
Files: 4 | S3 Buckets: 2
Findings: 3 (P0: 2, P1: 1, P2: 0)

[P0] AWS_S3_WILDCARD_PRINCIPAL_POLICY - infra/policy.json:6
  Issue: Bucket or resource policy grants Effect: Allow to wildcard Principal: "*" without a Condition block.
  Fix:   Scope Principal to an explicit IAM role or CloudFront OAC service principal with AWS:SourceArn condition.
```

- **Open-Source MIT CLI (9 Free Scanners, Green CI):** https://github.com/arnabm14/production-guardrails-cli
- **0%-Fee Cloudflare Storefront (All 23 Skills + 9 Instant Free .zip Downloads + 5 Discounted INR Bundles on Direct UPI):** https://upidrop-store.pages.dev/
- **1:1 Cloud Cost & Architecture Review (Rs 199):** https://topmate.io/arnab14

If your team has a gnarly production postmortem rule you think belongs in the free MIT suite, open an issue or PR on GitHub - happy to add it with unit tests.
