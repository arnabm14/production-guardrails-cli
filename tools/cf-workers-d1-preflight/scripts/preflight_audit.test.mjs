import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditDirectory } from './preflight_audit.mjs';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-preflight-test-'));

try {
  // Test 1: Bad Worker repo catches all 6 classes of issues
  const badDir = path.join(tmpRoot, 'bad');
  fs.mkdirSync(path.join(badDir, 'src'), { recursive: true });
  const fakeStripe = ['sk', 'live', '1234567890abcdef'].join('_');
  fs.writeFileSync(
    path.join(badDir, 'wrangler.toml'),
    `name = "demo-worker"\ncompatibility_date = "2024-01-01"\n[vars]\nSTRIPE_SECRET_KEY = "${fakeStripe}"\n`
  );
  fs.writeFileSync(
    path.join(badDir, 'src', 'index.mjs'),
    `import crypto from 'node:crypto';
export default {
  async fetch(req, env) {
    const id = new URL(req.url).searchParams.get('id');
    await env.DB.prepare(\`SELECT * FROM orders WHERE id = '\${id}'\`).first();
    await env.DB.prepare("SELECT * FROM ledger WHERE payload LIKE '%sha256_digest%'").all();
    const bigSql = "SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6";
    return new Response("<h1>Hi</h1>", { headers: { "Content-Type": "text/html" } });
  }
};`
  );

  const badRes = auditDirectory(badDir);
  const rules = new Set(badRes.findings.map((f) => f.rule));
  assert.equal(badRes.summary.passed, false, 'Bad repo should fail P0 gate');
  assert.ok(rules.has('WRANGLER_HARDCODED_SECRET'), 'Must detect hardcoded secret');
  assert.ok(rules.has('WRANGLER_MISSING_NODEJS_COMPAT'), 'Must detect missing nodejs_compat');
  assert.ok(rules.has('D1_SQL_INTERPOLATION'), 'Must detect SQL template interpolation');
  assert.ok(rules.has('D1_LIKE_50BYTE_TRAP'), 'Must detect D1 50-byte LIKE hash trap');
  assert.ok(rules.has('D1_COMPOUND_UNION_LIMIT'), 'Must detect compound UNION ALL limit');
  assert.ok(rules.has('WORKER_MISSING_HTML_SEC_HEADERS'), 'Must detect missing HTML security headers');
  console.log('TEST 1-6 (All 6 failure detectors): PASS');

  // Test 2: Clean production Worker repo passes cleanly with 0 P0/P1/P2
  const goodDir = path.join(tmpRoot, 'good');
  fs.mkdirSync(path.join(goodDir, 'src'), { recursive: true });
  const today = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(
    path.join(goodDir, 'wrangler.toml'),
    `name = "clean-worker"\ncompatibility_date = "${today}"\ncompatibility_flags = ["nodejs_compat"]\n[observability]\nenabled = true\n`
  );
  fs.writeFileSync(
    path.join(goodDir, 'src', 'index.mjs'),
    `import crypto from 'node:crypto';
export default {
  async fetch(req, env) {
    const id = new URL(req.url).searchParams.get('id');
    await env.DB.prepare("SELECT * FROM orders WHERE json_extract(payload_json, '$.utr_sha256') = ?").bind(id).first();
    return new Response("<h1>Clean</h1>", {
      headers: {
        "Content-Type": "text/html",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'self'"
      }
    });
  }
};`
  );

  const goodRes = auditDirectory(goodDir);
  assert.equal(goodRes.summary.passed, true, 'Clean repo must pass');
  assert.equal(goodRes.findings.length, 0, `Expected 0 findings, got ${JSON.stringify(goodRes.findings)}`);
  console.log('TEST 7 (Clean production Worker repo = 0 findings): PASS');
  console.log('ALL 7/7 TESTS PASSED');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
