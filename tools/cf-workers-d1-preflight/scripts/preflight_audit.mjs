#!/usr/bin/env node
/**
 * Cloudflare Workers & D1 Production Preflight Auditor (Zero-Dependency, Node.js 18+)
 * Usage: node scripts/preflight_audit.mjs <targetDir> [--json] [--fail-on-p0]
 */
import fs from 'fs';
import path from 'path';

const IGNORE_DIRS = new Set(['node_modules', '.git', '.wrangler', 'dist', 'build', '.next', 'coverage']);
const CODE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.tsx', '.sql']);

function walkFiles(dir, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (IGNORE_DIRS.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkFiles(full, out);
    } else if (ent.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function lineNumberOf(content, index) {
  return content.slice(0, index).split(/\r?\n/).length;
}

export function auditDirectory(targetDir) {
  const absDir = path.resolve(targetDir);
  if (!fs.existsSync(absDir)) {
    throw new Error(`Target directory does not exist: ${absDir}`);
  }

  const files = walkFiles(absDir);
  const findings = [];
  const addFinding = (severity, rule, file, line, message, fix) => {
    findings.push({
      severity,
      rule,
      file: path.relative(absDir, file).replace(/\\/g, '/'),
      line,
      message,
      fix,
    });
  };

  // 1. Inspect wrangler.toml / wrangler.jsonc / wrangler.json
  const wranglerFiles = files.filter((f) => /^wrangler\.(toml|jsonc|json)$/i.test(path.basename(f)));
  let hasNodejsCompat = false;

  for (const wf of wranglerFiles) {
    const raw = fs.readFileSync(wf, 'utf8');
    if (/nodejs_compat/i.test(raw)) hasNodejsCompat = true;

    // Check compatibility_date freshness (> 180 days)
    const dateMatch = raw.match(/compatibility_date["']?\s*[:=]\s*["'](\d{4}-\d{2}-\d{2})["']/);
    if (!dateMatch) {
      addFinding('P1', 'WRANGLER_MISSING_COMPAT_DATE', wf, 1, 'Missing compatibility_date in Wrangler config.', 'Set compatibility_date to a recent YYYY-MM-DD release date.');
    } else {
      const parsed = Date.parse(dateMatch[1]);
      const ageDays = Math.floor((Date.now() - parsed) / (1000 * 60 * 60 * 24));
      if (Number.isFinite(ageDays) && ageDays > 180) {
        addFinding('P2', 'WRANGLER_STALE_COMPAT_DATE', wf, lineNumberOf(raw, dateMatch.index), `compatibility_date (${dateMatch[1]}) is ${ageDays} days old.`, 'Update compatibility_date to stay on current Workers runtime behavior.');
      }
    }

    // Check observability
    if (!/observability/i.test(raw)) {
      addFinding('P2', 'WRANGLER_MISSING_OBSERVABILITY', wf, 1, 'Missing observability config in Wrangler file.', 'Add [observability] enabled = true and traces enabled = true for production debugging.');
    }

    // Check hardcoded secrets inside config
    const secretRe = /^\s*["']?([A-Z0-9_]*(?:SECRET|TOKEN|API_KEY|PRIVATE_KEY|PASSWORD)[A-Z0-9_]*)["']?\s*[:=]\s*["']([^"'\r\n]{8,})["']/gm;
    let m;
    while ((m = secretRe.exec(raw)) !== null) {
      const val = m[2];
      if (/^(example|placeholder|changeme|your_|test_|dummy)/i.test(val)) continue;
      addFinding('P0', 'WRANGLER_HARDCODED_SECRET', wf, lineNumberOf(raw, m.index), `Hardcoded secret candidate "${m[1]}" found in Wrangler config.`, `Remove "${m[1]}" from config and store it with: wrangler secret put ${m[1]}`);
    }
  }

  // 2. Scan JS/TS/SQL files for D1 and Workers runtime traps
  let usesNodeBuiltins = false;
  let firstNodeImport = null;

  for (const f of files) {
    const ext = path.extname(f).toLowerCase();
    if (!CODE_EXTS.has(ext)) continue;
    const raw = fs.readFileSync(f, 'utf8');

    // Detect node:* built-in imports
    const nodeImp = raw.match(/from\s+['"]node:(crypto|buffer|stream|util|path|fs|url|events|async_hooks)['"]/);
    if (nodeImp && !usesNodeBuiltins) {
      usesNodeBuiltins = true;
      firstNodeImport = { file: f, line: lineNumberOf(raw, nodeImp.index), mod: nodeImp[1] };
    }

    // Detect D1 SQLite SQL injection in .prepare(`... ${...}`)
    const sqliRe = /\.prepare\(\s*`[^`]*\$\{[^}]+\}[^`]*`\s*\)/g;
    let sm;
    while ((sm = sqliRe.exec(raw)) !== null) {
      addFinding('P0', 'D1_SQL_INTERPOLATION', f, lineNumberOf(raw, sm.index), 'Template interpolation inside D1 .prepare(`... ${...}`) risks SQL injection.', 'Use positional placeholders (?) and pass values through .bind(...).');
    }

    // Detect SQLite 50-byte LIKE pattern trap on hashes / sha256 / tokens / payloads
    const likeTrapRe = /LIKE\s+['"]%[^'"\n]*(?:sha256|hash|digest|signature|token|utr|payload)[^'"\n]*%['"]|LIKE\s+\?\s*[\s\S]{0,80}(?:sha256|hash|digest)/gi;
    let lm;
    while ((lm = likeTrapRe.exec(raw)) !== null) {
      addFinding('P1', 'D1_LIKE_50BYTE_TRAP', f, lineNumberOf(raw, lm.index), 'LIKE pattern on long hash/token strings can fail in D1 SQLite with "LIKE or GLOB pattern too complex" (>50 bytes).', "Use exact column equality or json_extract(payload_json, '$.field') = ? instead of LIKE.");
    }

    // Detect compound UNION ALL (> 5 terms) which triggers D1 SQLITE_ERROR 7500
    const unionCount = (raw.match(/\bUNION\s+ALL\b/gi) || []).length;
    if (unionCount >= 5) {
      const idx = raw.search(/\bUNION\s+ALL\b/i);
      addFinding('P1', 'D1_COMPOUND_UNION_LIMIT', f, lineNumberOf(raw, idx), `Query contains ${unionCount} UNION ALL clauses, which can hit D1 SQLite compound SELECT limits (code 7500).`, 'Rewrite as a single-row scalar subquery SELECT or split into D1 db.batch([...]).');
    }

    // Detect raw HTML response without security headers
    if (/text\/html/i.test(raw) && /new\s+Response\s*\(/i.test(raw) && !/Content-Security-Policy|X-Content-Type-Options/i.test(raw)) {
      const idx = raw.search(/text\/html/i);
      addFinding('P2', 'WORKER_MISSING_HTML_SEC_HEADERS', f, lineNumberOf(raw, idx), 'HTML Response detected without Content-Security-Policy or X-Content-Type-Options headers.', 'Set X-Content-Type-Options: nosniff and a strict Content-Security-Policy on HTML responses.');
    }
  }

  if (usesNodeBuiltins && wranglerFiles.length > 0 && !hasNodejsCompat) {
    addFinding(
      'P0',
      'WRANGLER_MISSING_NODEJS_COMPAT',
      firstNodeImport.file,
      firstNodeImport.line,
      `Imports "node:${firstNodeImport.mod}" but no Wrangler config enables compatibility_flags = ["nodejs_compat"].`,
      'Add compatibility_flags = ["nodejs_compat"] to wrangler.toml / wrangler.jsonc.'
    );
  }

  const summary = {
    scanned_dir: absDir,
    files_scanned: files.length,
    wrangler_configs: wranglerFiles.length,
    counts: {
      P0: findings.filter((x) => x.severity === 'P0').length,
      P1: findings.filter((x) => x.severity === 'P1').length,
      P2: findings.filter((x) => x.severity === 'P2').length,
    },
    passed: findings.filter((x) => x.severity === 'P0').length === 0,
  };

  return { summary, findings };
}

// CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  const args = process.argv.slice(2);
  const targetDir = args.find((a) => !a.startsWith('--')) || '.';
  const asJson = args.includes('--json');
  const failOnP0 = args.includes('--fail-on-p0');

  const result = auditDirectory(targetDir);
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`Cloudflare Workers & D1 Preflight Audit: ${result.summary.scanned_dir}`);
    console.log(`Files scanned: ${result.summary.files_scanned} | P0: ${result.summary.counts.P0} | P1: ${result.summary.counts.P1} | P2: ${result.summary.counts.P2}`);
    for (const f of result.findings) {
      console.log(`\n[${f.severity}] ${f.rule} (${f.file}:${f.line})`);
      console.log(`  Issue: ${f.message}`);
      console.log(`  Fix:   ${f.fix}`);
    }
    if (result.findings.length === 0) {
      console.log('\nPASS: Zero issues detected.');
    }
  }
  if (failOnP0 && result.summary.counts.P0 > 0) {
    process.exit(1);
  }
}
