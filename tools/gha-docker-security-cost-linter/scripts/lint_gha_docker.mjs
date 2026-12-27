#!/usr/bin/env node
/**
 * GitHub Actions & Dockerfile Security + Cost Linter (Zero-Dependency, Node.js 18+)
 * Usage: node scripts/lint_gha_docker.mjs <targetDirOrFile> [--json] [--fail-on-p0]
 */
import fs from 'fs';
import path from 'path';

const IGNORE_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'coverage', '.venv', 'venv', 'target']);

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

function auditWorkflow(raw, file, addFinding) {
  // 1. permissions: write-all or missing top-level permissions
  const writeAll = raw.match(/^\s*permissions\s*:\s*write-all\b/m);
  if (writeAll) {
    addFinding(
      'P0',
      'GHA_BROAD_PERMISSIONS',
      file,
      lineNumberOf(raw, writeAll.index),
      'Workflow grants permissions: write-all to GITHUB_TOKEN.',
      'Set minimal explicit permissions at top level (e.g. permissions: { contents: read }).'
    );
  } else if (!/^\s*permissions\s*:/m.test(raw)) {
    addFinding(
      'P1',
      'GHA_MISSING_PERMISSIONS',
      file,
      1,
      'Workflow omits explicit top-level permissions: block.',
      'Add top-level "permissions: { contents: read }" and grant elevated scopes only to specific jobs.'
    );
  }

  // 2. pull_request_target + untrusted PR head checkout
  const prTarget = raw.match(/\bpull_request_target\b/);
  if (prTarget) {
    const checksOutPrHead =
      /github\.event\.pull_request\.head\.(?:sha|ref)|refs\/pull\/\$\{\{\s*github\.event\.pull_request\.number\s*\}\}\/head/i.test(raw);
    if (checksOutPrHead) {
      addFinding(
        'P0',
        'GHA_PR_TARGET_INJECTION',
        file,
        lineNumberOf(raw, prTarget.index),
        'Workflow triggers on pull_request_target and checks out untrusted PR head code (direct secret exfiltration risk).',
        'Switch to pull_request for building/testing untrusted fork code, or split secret-access steps into workflow_run.'
      );
    }
  }

  // 3. Expression injection inside run: blocks using untrusted GitHub event fields
  const untrustedExprRe = /\$\{\{\s*github\.event\.(?:issue\.title|issue\.body|pull_request\.title|pull_request\.body|comment\.body|review\.body|head_commit\.message|commits\[\d+\]\.message)|github\.head_ref\s*\}\}/g;
  let m;
  while ((m = untrustedExprRe.exec(raw)) !== null) {
    const lineStart = raw.lastIndexOf('\n', m.index) + 1;
    const prevBlock = raw.slice(Math.max(0, lineStart - 160), m.index + m[0].length);
    if (!/\benv\s*:\s*\n[\s\S]*$/m.test(prevBlock) && /\brun\s*:/i.test(raw.slice(Math.max(0, lineStart - 300), m.index))) {
      addFinding(
        'P0',
        'GHA_EXPRESSION_INJECTION',
        file,
        lineNumberOf(raw, m.index),
        `Untrusted GitHub event expression "${m[0]}" interpolated directly in a shell run step.`,
        'Pass untrusted inputs via a step env: variable and quote "$VAR" in bash instead of inline ${{ ... }} interpolation.'
      );
    }
  }

  // 4. Unpinned third-party actions (not pinned to a 40-hex commit SHA)
  const usesRe = /^\s*-?\s*uses\s*:\s*['"]?([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_./-]+)@([^\s#'"]+)['"]?/gm;
  while ((m = usesRe.exec(raw)) !== null) {
    const action = m[1];
    const ref = m[2];
    if (action.startsWith('./')) continue; // local repo action
    if (!/^[a-f0-9]{40}$/i.test(ref)) {
      addFinding(
        'P1',
        'GHA_UNPINNED_ACTION',
        file,
        lineNumberOf(raw, m.index),
        `Action "${action}@${ref}" is pinned to a mutable tag/branch instead of a 40-char commit SHA.`,
        `Pin "${action}" to its full 40-character commit SHA with a version comment (e.g. @<40-char-sha> # ${ref}).`
      );
    }
  }

  // 5. Missing timeout-minutes on jobs (default 360 min runaway billing trap)
  if (/^\s*jobs\s*:/m.test(raw) && !/^\s*timeout-minutes\s*:/m.test(raw)) {
    const jIdx = raw.search(/^\s*jobs\s*:/m);
    addFinding(
      'P1',
      'GHA_MISSING_TIMEOUT_MINUTES',
      file,
      lineNumberOf(raw, jIdx),
      'Workflow jobs do not set timeout-minutes (GitHub defaults to 360 minutes, risking runaway CI billing on hung builds).',
      'Set timeout-minutes: 15 (or an explicit upper bound) on every job.'
    );
  }

  // 6. Missing concurrency cancel-in-progress on push / pull_request workflows
  const hasPushOrPr = /\b(?:push|pull_request)\b/.test(raw.slice(0, Math.min(raw.length, 600)));
  if (hasPushOrPr && !/cancel-in-progress\s*:\s*true/i.test(raw)) {
    addFinding(
      'P2',
      'GHA_MISSING_CONCURRENCY_CANCEL',
      file,
      1,
      'push/pull_request workflow lacks concurrency with cancel-in-progress: true, wasting runner minutes on superseded commits.',
      'Add top-level concurrency: { group: "${{ github.workflow }}-${{ github.ref }}", cancel-in-progress: true }.'
    );
  }
}

function auditDockerfile(raw, file, addFinding) {
  const lines = raw.split(/\r?\n/);

  // Track stages so we check USER in the FINAL stage specifically
  let stageCount = 0;
  let finalStageHasNonRootUser = false;
  let finalStageLine = 1;

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // 1. FROM base image tag check (:latest or untagged)
    const fromMatch = trimmed.match(/^FROM\s+(?:--platform=[^\s]+\s+)?([^\s]+)/i);
    if (fromMatch) {
      stageCount += 1;
      finalStageHasNonRootUser = false;
      finalStageLine = lineNo;
      const img = fromMatch[1];
      const lowerImg = img.toLowerCase();
      if (lowerImg !== 'scratch' && !img.includes('$')) {
        const hasDigest = img.includes('@sha256:');
        const hasExplicitTag = img.includes(':') && !/:latest$/i.test(img);
        if (!hasDigest && !hasExplicitTag) {
          addFinding(
            'P1',
            'DOCKER_UNPINNED_LATEST_TAG',
            file,
            lineNo,
            `Base image "${img}" uses :latest or an unpinned tag, breaking reproducible builds.`,
            'Pin to a specific minor version and digest (e.g. node:22.14-alpine@sha256:...).'
          );
        }
      }
      continue;
    }

    // 2. USER check in current/final stage
    const userMatch = trimmed.match(/^USER\s+([^\s:]+)/i);
    if (userMatch) {
      const u = userMatch[1].toLowerCase();
      if (u !== 'root' && u !== '0') {
        finalStageHasNonRootUser = true;
      } else {
        finalStageHasNonRootUser = false;
      }
      continue;
    }

    // 3. Hardcoded secrets in ENV or ARG
    const secretMatch = trimmed.match(/^(?:ENV|ARG)\s+([A-Z0-9_]*(?:SECRET|TOKEN|API_KEY|PRIVATE_KEY|PASSWORD|PASSWD)[A-Z0-9_]*)(?:\s*=\s*|\s+)([^\s#]+)/i);
    if (secretMatch) {
      const val = secretMatch[2].replace(/^["']|["']$/g, '');
      if (val.length >= 6 && !val.startsWith('$') && !/^(example|placeholder|changeme|dummy|test|your_)/i.test(val)) {
        addFinding(
          'P0',
          'DOCKER_HARDCODED_ENV_SECRET',
          file,
          lineNo,
          `Dockerfile ${trimmed.split(/\s+/)[0].toUpperCase()} bakes hardcoded secret candidate "${secretMatch[1]}" into image layers.`,
          'Inject secrets at runtime via environment/secret manager or at build time via BuildKit --mount=type=secret.'
        );
      }
      continue;
    }

    // 4. ADD instead of COPY (especially remote URLs)
    if (/^ADD\s+/i.test(trimmed)) {
      addFinding(
        'P1',
        'DOCKER_ADD_INSTEAD_OF_COPY',
        file,
        lineNo,
        'Dockerfile uses ADD instead of COPY (implicit tar extraction or unverified remote URL fetch).',
        'Replace ADD with COPY for local files, or use RUN curl with explicit SHA-256 verification for remote downloads.'
      );
      continue;
    }

    // 5. curl | sh / wget | bash inside RUN
    if (/^RUN\s+/i.test(trimmed) && /(?:curl|wget)[^|\n]+\|\s*(?:ba)?sh\b/i.test(trimmed)) {
      addFinding(
        'P1',
        'DOCKER_CURL_PIPE_SH',
        file,
        lineNo,
        'Dockerfile pipes remote curl/wget output directly into a shell without integrity verification.',
        'Download the script/binary to a file, verify its SHA-256 checksum, and then execute.'
      );
    }
  }

  if (stageCount > 0 && !finalStageHasNonRootUser) {
    addFinding(
      'P0',
      'DOCKER_RUNNING_AS_ROOT',
      file,
      finalStageLine,
      'Final Docker stage runs as root (no non-root USER instruction found).',
      'Add a non-root user (e.g. USER node or RUN adduser -D app && USER app) before CMD/ENTRYPOINT.'
    );
  }
}

export function lintRepo(targetPath) {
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

  let workflowCount = 0;
  let dockerCount = 0;

  for (const f of files) {
    const rel = path.relative(baseDir, f).replace(/\\/g, '/');
    const base = path.basename(f);

    if (/(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i.test(rel)) {
      workflowCount += 1;
      auditWorkflow(fs.readFileSync(f, 'utf8'), f, addFinding);
    } else if (/^Dockerfile(?:\.[a-zA-Z0-9_-]+)?$/i.test(base) || /\.dockerfile$/i.test(base)) {
      dockerCount += 1;
      auditDockerfile(fs.readFileSync(f, 'utf8'), f, addFinding);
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
      workflows_scanned: workflowCount,
      dockerfiles_scanned: dockerCount,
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
  const res = lintRepo(target);

  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`GitHub Actions & Dockerfile Security + Cost Audit: ${res.summary.scanned_path}`);
    console.log(
      `Workflows: ${res.summary.workflows_scanned} | Dockerfiles: ${res.summary.dockerfiles_scanned} | P0: ${res.summary.counts.P0} | P1: ${res.summary.counts.P1} | P2: ${res.summary.counts.P2} | Status: ${res.summary.passed ? 'PASS' : 'FAIL'}`
    );
    for (const f of res.findings) {
      console.log(`\n[${f.severity}] ${f.rule} (${f.file}:${f.line})`);
      console.log(`  Issue: ${f.message}`);
      console.log(`  Fix:   ${f.fix}`);
    }
    if (res.findings.length === 0) console.log('\nPASS: Zero GitHub Actions or Dockerfile issues detected.');
  }

  if (failOnP0 && !res.summary.passed) process.exit(1);
}
