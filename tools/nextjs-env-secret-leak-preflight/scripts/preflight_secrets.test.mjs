import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanNextjsSecrets } from './preflight_secrets.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nextjs-secret-test-'));

try {
  // Tests 1-10: Vulnerable Next.js repo catches all leak classes & provider prefixes
  const bad = path.join(tmp, 'bad');
  fs.mkdirSync(path.join(bad, 'src', 'components'), { recursive: true });
  fs.mkdirSync(path.join(bad, 'src', 'app', 'api', 'debug'), { recursive: true });

  const fakeOpenAi = ['sk', 'proj', '1234567890abcdefghijklmnop'].join('-');
  const fakeGoogle = ['AIza', 'SyA1234567890123456789012345678901'].join('');
  const fakeStripe = ['sk', 'live', '1234567890abcdefghij'].join('_');
  const fakeAws = ['AKIA', '1234567890ABCDEF'].join('');
  fs.writeFileSync(path.join(bad, '.env.local'), `NEXT_PUBLIC_OPENAI_API_KEY=${fakeOpenAi}\n`);
  fs.writeFileSync(
    path.join(bad, 'src', 'components', 'ChatBox.tsx'),
    `'use client';\nexport const k = process.env.STRIPE_SECRET_KEY;\nexport const g = "${fakeGoogle}";\n`
  );
  fs.writeFileSync(
    path.join(bad, 'src', 'lib_keys.ts'),
    `export const s = "${fakeStripe}";\nexport const a = "${fakeAws}";\nexport const db = "postgresql://admin:Sup3rS3cret!@db.prod.internal:5432/app";\n`
  );
  fs.writeFileSync(
    path.join(bad, 'next.config.mjs'),
    `export default { env: { DATABASE_URL: process.env.DATABASE_URL } };\n`
  );
  fs.writeFileSync(
    path.join(bad, 'src', 'app', 'api', 'debug', 'route.ts'),
    `import { NextResponse } from 'next/server';\nexport async function GET() { return NextResponse.json(process.env); }\n`
  );

  const badRes = scanNextjsSecrets(bad);
  const rules = new Set(badRes.findings.map((f) => f.rule));
  assert.equal(badRes.summary.passed, false, 'Vulnerable Next.js repo must fail P0 gate');
  assert.ok(rules.has('UNIGNORED_DOTENV_FILE'), 'Test 1: UNIGNORED_DOTENV_FILE');
  assert.ok(rules.has('NEXT_PUBLIC_SECRET_VAR'), 'Test 2: NEXT_PUBLIC_SECRET_VAR');
  assert.ok(rules.has('CLIENT_COMPONENT_SERVER_ENV'), 'Test 3: CLIENT_COMPONENT_SERVER_ENV');
  assert.ok(rules.has('HARDCODED_PROVIDER_KEY'), 'Test 4: HARDCODED_PROVIDER_KEY');
  assert.ok(rules.has('NEXT_CONFIG_ENV_INLINING'), 'Test 5: NEXT_CONFIG_ENV_INLINING');
  assert.ok(rules.has('RAW_ENV_EXPOSURE_IN_RESPONSE'), 'Test 6: RAW_ENV_EXPOSURE_IN_RESPONSE');

  const keyHits = badRes.findings.filter((f) => f.rule === 'HARDCODED_PROVIDER_KEY');
  assert.ok(keyHits.length >= 5, `Tests 7-10: Expected >= 5 provider key hits (OpenAI, Google, Stripe, AWS, Postgres), got ${keyHits.length}`);
  console.log('TESTS 1-10 (All Next.js env, gitignore, bundle, and provider key detectors): PASS');

  // Test 11: Safe public keys (NEXT_PUBLIC_SUPABASE_ANON_KEY, STRIPE_PUBLISHABLE_KEY, FIREBASE_API_KEY) + gitignored .env.local = 0 false positives
  const good = path.join(tmp, 'good');
  fs.mkdirSync(path.join(good, 'src', 'components'), { recursive: true });
  fs.writeFileSync(path.join(good, '.gitignore'), 'node_modules\n.env*\n!.env.example\n');
  const fakeStripeGood = ['sk', 'live', '9876543210abcdefghijkl'].join('_');
  fs.writeFileSync(
    path.join(good, '.env.local'),
    `NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJ_public_anon\nNEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_live_12345\nSTRIPE_SECRET_KEY=${fakeStripeGood}\n`
  );
  fs.writeFileSync(
    path.join(good, 'src', 'components', 'Pricing.tsx'),
    `'use client';\nexport const pk = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;\nexport const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;\nexport const fb = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;\n`
  );
  const goodRes = scanNextjsSecrets(good);
  assert.equal(goodRes.summary.passed, true, 'Clean repo must pass');
  assert.equal(goodRes.findings.length, 0, `Expected 0 findings on clean repo, got ${JSON.stringify(goodRes.findings)}`);
  console.log('TEST 11 (Safe NEXT_PUBLIC_ whitelist + gitignored .env.local = 0 false positives): PASS');

  // Test 12: Server Route Handler reading process.env.STRIPE_SECRET_KEY cleanly = 0 findings
  const srv = path.join(tmp, 'srv');
  fs.mkdirSync(path.join(srv, 'src', 'app', 'api', 'checkout'), { recursive: true });
  fs.writeFileSync(
    path.join(srv, 'src', 'app', 'api', 'checkout', 'route.ts'),
    `import Stripe from 'stripe';\nconst stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);\nexport async function POST() { return Response.json({ ok: true }); }\n`
  );
  const srvRes = scanNextjsSecrets(srv);
  assert.equal(srvRes.findings.length, 0, `Expected 0 findings on server route, got ${JSON.stringify(srvRes.findings)}`);
  console.log('TEST 12 (Server-only secret usage = 0 false positives): PASS');
  console.log('ALL 12/12 TESTS PASSED');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
