#!/usr/bin/env node
/**
 * Next.js Env & Client Bundle Secret Leak Preflight (Zero-Dependency, Node.js 18+)
 * Usage: node scripts/preflight_secrets.mjs <targetDirOrFile> [--json] [--fail-on-p0]
 */
import fs from 'fs';
import path from 'path';

const IGNORE_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'coverage', '.vercel', '.turbo', '.venv']);
const SCAN_EXTS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.json', '.yml', '.yaml', '.toml']);

const SAFE_PUBLIC_VAR_RE =
  /^NEXT_PUBLIC_(?:SUPABASE_ANON_KEY|SUPABASE_URL|STRIPE_PUBLISHABLE_KEY|FIREBASE_API_KEY|FIREBASE_AUTH_DOMAIN|FIREBASE_PROJECT_ID|FIREBASE_APP_ID|POSTHOG_KEY|POSTHOG_HOST|GA_MEASUREMENT_ID|SENTRY_DSN|CLERK_PUBLISHABLE_KEY|TURNSTILE_SITE_KEY|RECAPTCHA_SITE_KEY|APP_URL|SITE_URL|API_URL)$/i;

const DANGEROUS_PUBLIC_VAR_RE =
  /\b(NEXT_PUBLIC_[A-Z0-9_]*(?:SECRET|SERVICE_ROLE|PRIVATE_KEY|PASSWORD|PASSWD|DATABASE_URL|DB_URL|OPENAI|ANTHROPIC|GEMINI|RESEND|TWILIO_AUTH|SENDGRID|ACCESS_KEY|AUTH_TOKEN|API_KEY)[A-Z0-9_]*)\b/g;

const SERVER_ONLY_SECRET_NAMES_RE =
  /\b(STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET|SUPABASE_SERVICE_ROLE_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|DATABASE_URL|FIREBASE_PRIVATE_KEY|AWS_SECRET_ACCESS_KEY|JWT_SECRET|NEXTAUTH_SECRET)\b/g;

const PROVIDER_SECRET_PATTERNS = [
  { label: 'Stripe live/restricted/webhook key', re: /\b(?:sk_live|rk_live|whsec)_[a-zA-Z0-9]{16,}\b/g },
  { label: 'OpenAI API key', re: /\bsk-(?:proj-)?[a-zA-Z0-9_-]{24,}\b/g },
  { label: 'Anthropic API key', re: /\bsk-ant-[a-zA-Z0-9_-]{20,}\b/g },
  { label: 'Google / Firebase API key', re: /\bAIzaSy[0-9A-Za-z_-]{30,}\b/g },
  { label: 'AWS Access Key ID', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { label: 'GitHub Personal Access Token', re: /\b(?:ghp_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{30,})\b/g },
  { label: 'Private Key PEM block', re: /-----BEGIN\s+(?:RSA\s+|EC\s+)?PRIVATE\s+KEY-----/g },
  { label: 'Database URL with embedded password', re: /\b(?:postgres(?:ql)?|mongodb(?:\+srv)?|mysql|redis):\/\/[^/\s:@]+:[^/\s@]{6,}@[^\s'"]+/gi },
];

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

function isPlaceholder(matchStr) {
  return /(?:example|placeholder|changeme|your_|dummy|fake|test_only|localhost:5432|user:pass@)/i.test(matchStr);
}

export function scanNextjsSecrets(targetPath) {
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

  // Read root .gitignore to check whether .env files are ignored
  const gitignorePath = path.join(baseDir, '.gitignore');
  const gitignoreRaw = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
  const ignoresEnv = /^\s*\.env(?:\*|\.local|\.production)?\s*$/m.test(gitignoreRaw);

  for (const f of files) {
    const base = path.basename(f);
    const lowerBase = base.toLowerCase();
    const rel = path.relative(baseDir, f).replace(/\\/g, '/');
    const ext = path.extname(f).toLowerCase();

    const isEnvFile = lowerBase === '.env' || lowerBase.startsWith('.env.');
    const isEnvTemplate = /\.(?:example|sample|template)$/i.test(lowerBase);

    if (!isEnvFile && !SCAN_EXTS.has(ext)) continue;

    // 1. Unignored .env file check (excluding .env.example / .env.sample)
    if (isEnvFile && !isEnvTemplate && !ignoresEnv) {
      addFinding(
        'P0',
        'UNIGNORED_DOTENV_FILE',
        f,
        1,
        `Secret environment file "${rel}" is present in the repo without a .env ignore rule in .gitignore.`,
        'Add ".env*" and "!.env.example" to .gitignore and run git rm --cached .env* if already tracked.'
      );
    }

    const raw = fs.readFileSync(f, 'utf8');

    // 2. Dangerous NEXT_PUBLIC_* variable names
    DANGEROUS_PUBLIC_VAR_RE.lastIndex = 0;
    let m;
    while ((m = DANGEROUS_PUBLIC_VAR_RE.exec(raw)) !== null) {
      const varName = m[1];
      if (SAFE_PUBLIC_VAR_RE.test(varName)) continue;
      addFinding(
        'P0',
        'NEXT_PUBLIC_SECRET_VAR',
        f,
        lineNumberOf(raw, m.index),
        `Browser-exposed variable "${varName}" will be inlined into public Next.js client JavaScript bundles.`,
        'Remove the NEXT_PUBLIC_ prefix, move usage to Server Components or Route Handlers, and rotate the exposed credential.'
      );
    }

    // 3. Hardcoded live provider credentials (skip .env.example placeholders)
    for (const pat of PROVIDER_SECRET_PATTERNS) {
      pat.re.lastIndex = 0;
      while ((m = pat.re.exec(raw)) !== null) {
        if (isPlaceholder(m[0])) continue;
        // In actual .env files, values are expected if gitignored; flag hardcoded keys in code/config/unignored env
        if (isEnvFile && ignoresEnv && !isEnvTemplate) continue;
        addFinding(
          'P0',
          'HARDCODED_PROVIDER_KEY',
          f,
          lineNumberOf(raw, m.index),
          `Hardcoded ${pat.label} detected (value redacted for safety).`,
          'Revoke and rotate this key immediately, purge from git history if committed, and load from server environment variables.'
        );
      }
    }

    if (isEnvFile) continue;

    // 4. Client component referencing server-only secret env names
    const isClientFile = /^\s*['"]use client['"]/m.test(raw) || /(?:^|\/)components\//i.test(rel);
    if (isClientFile) {
      SERVER_ONLY_SECRET_NAMES_RE.lastIndex = 0;
      while ((m = SERVER_ONLY_SECRET_NAMES_RE.exec(raw)) !== null) {
        addFinding(
          'P0',
          'CLIENT_COMPONENT_SERVER_ENV',
          f,
          lineNumberOf(raw, m.index),
          `Client component references server-only secret "${m[1]}".`,
          'Keep secret keys strictly inside server Route Handlers or Server Actions and return only sanitized data to the client.'
        );
      }
    }

    // 5. next.config.* env: { ... } inlining sensitive keys into client bundles
    if (/^next\.config\.(?:js|mjs|cjs|ts)$/i.test(base)) {
      const envBlock = raw.match(/\benv\s*:\s*\{([\s\S]{0,800}?)\}/);
      if (envBlock && /(?:SECRET|SERVICE_ROLE|PRIVATE_KEY|PASSWORD|OPENAI|ANTHROPIC|STRIPE_SECRET|DATABASE_URL)/i.test(envBlock[1])) {
        addFinding(
          'P1',
          'NEXT_CONFIG_ENV_INLINING',
          f,
          lineNumberOf(raw, envBlock.index),
          'next.config env: { ... } block inlines server secrets into browser JavaScript bundles at build time.',
          'Remove secret keys from next.config env: { ... }; Next.js already exposes process.env on the server without bundling them.'
        );
      }
    }

    // 6. Dumping raw process.env in responses or JSON.stringify
    const rawEnvDump = raw.match(/(?:JSON\.stringify|NextResponse\.json|Response\.json)\s*\(\s*(?:\{[^}]*)?process\.env\b/);
    if (rawEnvDump) {
      addFinding(
        'P1',
        'RAW_ENV_EXPOSURE_IN_RESPONSE',
        f,
        lineNumberOf(raw, rawEnvDump.index),
        'Serializing or returning raw process.env can leak every server secret in the runtime environment.',
        'Return only explicit, non-sensitive configuration fields.'
      );
    }
  }

  const counts = {
    P0: findings.filter((x) => x.severity === 'P0').length,
    P1: findings.filter((x) => x.severity === 'P1').length,
  };

  return {
    summary: {
      scanned_path: absTarget,
      files_scanned: files.length,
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
  const res = scanNextjsSecrets(target);

  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`Next.js Secret Leak Preflight: ${res.summary.scanned_path}`);
    console.log(
      `Files scanned: ${res.summary.files_scanned} | P0: ${res.summary.counts.P0} | P1: ${res.summary.counts.P1} | Status: ${res.summary.passed ? 'PASS' : 'FAIL'}`
    );
    for (const f of res.findings) {
      console.log(`\n[${f.severity}] ${f.rule} (${f.file}:${f.line})`);
      console.log(`  Issue: ${f.message}`);
      console.log(`  Fix:   ${f.fix}`);
    }
    if (res.findings.length === 0) console.log('\nPASS: Zero Next.js secret leaks detected.');
  }

  if (failOnP0 && !res.summary.passed) process.exit(1);
}
