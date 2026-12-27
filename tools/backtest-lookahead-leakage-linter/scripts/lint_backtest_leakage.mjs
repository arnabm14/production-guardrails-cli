#!/usr/bin/env node
/**
 * Backtest Look-Ahead & Data-Leakage Linter (Node.js 18+ ESM, zero npm dependencies).
 * Static hygiene auditor for Python, pandas, backtrader, vectorbt, and freqtrade
 * paper backtest scripts. Strictly paper_only: true (offline educational risk tooling).
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.venv',
  'venv',
  'dist',
  'build',
  '.tox',
  '.mypy_cache',
]);

export const RULE_META = {
  FUTURE_SHIFT_LEAK: {
    severity: 'P0',
    gate: 'no_future_shift_leak',
    title: 'Negative shift / future bar look-ahead',
  },
  BACKFILL_FUTURE_LEAK: {
    severity: 'P0',
    gate: 'no_backfill_future_leak',
    title: 'Backfill / two-sided interpolation pulling future values backward',
  },
  GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT: {
    severity: 'P0',
    gate: 'no_global_stats_before_split',
    title: 'Full-series scaler fit or unwindowed global normalization before split',
  },
  SAME_BAR_CLOSE_EXECUTION_LEAK: {
    severity: 'P0',
    gate: 'no_same_bar_close_execution',
    title: 'Same-bar close signal multiplied by current-bar return without shift(1)',
  },
  CENTERED_ROLLING_WINDOW_LEAK: {
    severity: 'P0',
    gate: 'no_centered_rolling_window',
    title: 'Centered rolling window or two-sided smoothing filter',
  },
  MISSING_TRANSACTION_COSTS: {
    severity: 'P1',
    gate: 'has_transaction_cost_model',
    title: 'No brokerage, STT, commission, or slippage fee deduction detected',
  },
  SURVIVORSHIP_BIAS_STATIC_UNIVERSE: {
    severity: 'P1',
    gate: 'survivorship_bias_addressed',
    title: 'Static hardcoded ticker universe without delisted/point-in-time handling',
  },
  NO_OUT_OF_SAMPLE_SPLIT: {
    severity: 'P1',
    gate: 'has_out_of_sample_validation',
    title: 'Backtest or parameter search lacks walk-forward or out-of-sample split',
  },
};

const COST_KEYWORDS_RE =
  /(?<![a-zA-Z0-9])(commission|slippage|brokerage|stt|fee|fees|cost_bps|fee_bps|slip_bps|transaction_cost|tc_bps|setcommission|set_slippage|spread_bps|impact_bps)(?![a-zA-Z0-9])/i;
const OOS_KEYWORDS_RE =
  /(?<![a-zA-Z0-9])(oos|out_of_sample|walk_forward|walkforward|train_test_split|TimeSeriesSplit|test_start|oos_start|val_start|in_sample|is_train|train_end|purge|embargo|wf_fold)(?![a-zA-Z0-9])/i;
const PIT_KEYWORDS_RE =
  /(?<![a-zA-Z0-9])(delisted|point_in_time|pit_universe|constituent_history|survivorship|historical_constituents)(?![a-zA-Z0-9])/i;
const BACKTEST_CONTEXT_RE =
  /\b(backtest|strategy|cerebro|backtrader|freqtrade|vectorbt|equity_curve|cumprod|cumsum|sharpe|pnl|strategy_ret|strat_ret|signal|position|positions|bt\.|portfolio)\b/i;
const SCALER_NAMES = [
  'StandardScaler',
  'MinMaxScaler',
  'RobustScaler',
  'MaxAbsScaler',
  'QuantileTransformer',
  'PowerTransformer',
  'Normalizer',
  'PCA',
  'SimpleImputer',
];
const SIGNAL_TOKEN_RE = /\b(signal|signals|sig|pos|position|positions|weight|weights|alpha|entry|side)\b/i;
const RET_TOKEN_RE = /\b(ret|rets|return|returns|pct_change|log_ret|bar_ret|daily_ret|fwd_ret)\b/i;
const SHIFT_LAG_RE = /\.shift\(\s*(?:periods\s*=\s*)?[+]?[1-9]\d*\s*\)/;
const SUPPRESS_RE = /#\s*(?:lint-ignore|noqa)\s*:\s*([A-Z0-9_,\s]+)/;

/**
 * Mask Python comments and triple-quoted docstrings while preserving exact line numbers.
 */
function stripCommentsAndDocstrings(source) {
  const out = [];
  let i = 0;
  const n = source.length;
  let state = 'CODE'; // CODE | SQ | DQ | TSQ | TDQ | COMMENT
  while (i < n) {
    const ch = source[i];
    const next3 = source.slice(i, i + 3);

    if (state === 'COMMENT') {
      if (ch === '\n') {
        out.push('\n');
        state = 'CODE';
      } else {
        out.push(' ');
      }
      i++;
      continue;
    }

    if (state === 'TSQ' || state === 'TDQ') {
      const endDelim = state === 'TSQ' ? "'''" : '"""';
      if (ch === '\\' && i + 1 < n) {
        out.push(' ', source[i + 1] === '\n' ? '\n' : ' ');
        i += 2;
        continue;
      }
      if (next3 === endDelim) {
        out.push(' ', ' ', ' ');
        i += 3;
        state = 'CODE';
        continue;
      }
      out.push(ch === '\n' ? '\n' : ' ');
      i++;
      continue;
    }

    if (state === 'SQ' || state === 'DQ') {
      const quote = state === 'SQ' ? "'" : '"';
      if (ch === '\\' && i + 1 < n) {
        out.push(ch, source[i + 1]);
        i += 2;
        continue;
      }
      out.push(ch);
      if (ch === quote || ch === '\n') state = 'CODE';
      i++;
      continue;
    }

    // CODE state
    if (ch === '#') {
      state = 'COMMENT';
      out.push(' ');
      i++;
    } else if (next3 === "'''") {
      state = 'TSQ';
      out.push(' ', ' ', ' ');
      i += 3;
    } else if (next3 === '"""') {
      state = 'TDQ';
      out.push(' ', ' ', ' ');
      i += 3;
    } else if (ch === "'") {
      state = 'SQ';
      out.push(ch);
      i++;
    } else if (ch === '"') {
      state = 'DQ';
      out.push(ch);
      i++;
    } else {
      out.push(ch);
      i++;
    }
  }
  return out.join('');
}

function getLineSuppressions(rawLines) {
  const map = new Map();
  for (let i = 0; i < rawLines.length; i++) {
    const m = rawLines[i].match(SUPPRESS_RE);
    if (m) {
      const codes = new Set(
        m[1]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      );
      map.set(i + 1, codes);
    }
  }
  return map;
}

function isSuppressed(suppressed, lineno, code) {
  for (const ln of [lineno, lineno - 1]) {
    const set = suppressed.get(ln);
    if (set && (set.has(code) || set.has('ALL'))) return true;
  }
  return false;
}

export function lintPythonSource(source, filename = '<memory>.py') {
  const rawLines = source.split(/\r?\n/);
  const cleanSource = stripCommentsAndDocstrings(source);
  const cleanLines = cleanSource.split(/\r?\n/);
  const suppressed = getLineSuppressions(rawLines);

  const findings = [];
  const seen = new Set();

  function addFinding(code, lineno, message, snippet = '') {
    if (isSuppressed(suppressed, lineno, code)) return;
    const key = `${code}:${lineno}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({
      file: filename,
      line: lineno,
      code,
      severity: RULE_META[code].severity,
      message,
      snippet: snippet.trim().slice(0, 140),
    });
  }

  // Pass 1: track shifted variables and scaler variable names
  const shiftedVars = new Set();
  const scalerVars = new Set();
  const scalerInitRe = new RegExp(`^\\s*([a-zA-Z_]\\w*)\\s*=\\s*(?:[a-zA-Z_]\\w*\\.)?(?:${SCALER_NAMES.join('|')})\\s*\\(`);

  for (let i = 0; i < cleanLines.length; i++) {
    const line = cleanLines[i];
    const assignMatch = line.match(/^\s*([a-zA-Z_]\w*(?:\[['"][^'"]+['"]\])?)\s*=\s*(.+)$/);
    if (assignMatch && SHIFT_LAG_RE.test(assignMatch[2])) {
      const lhs = assignMatch[1];
      const bracketKey = lhs.match(/\[['"]([^'"]+)['"]\]/);
      shiftedVars.add(bracketKey ? bracketKey[1] : lhs);
    }
    const scMatch = line.match(scalerInitRe);
    if (scMatch) scalerVars.add(scMatch[1]);
  }

  const scalerClassCallRe = new RegExp(`(?:${SCALER_NAMES.join('|')})\\s*\\([^)]*\\)\\s*\\.(fit_transform|fit)\\s*\\(([^)]*)\\)`);

  // Pass 2: line-by-line structural scanning on comment/docstring-stripped Python code
  for (let i = 0; i < cleanLines.length; i++) {
    const ln = i + 1;
    const line = cleanLines[i];
    const raw = rawLines[i] || '';
    if (!line.trim()) continue;

    // Rule 1: FUTURE_SHIFT_LEAK
    const shiftNeg = line.match(/\.shift\(\s*(?:periods\s*=\s*)?-\s*(\d+(?:\.\d+)?)\s*\)/);
    if (shiftNeg) {
      addFinding(
        'FUTURE_SHIFT_LEAK',
        ln,
        `Negative .shift(-${shiftNeg[1]}) pulls future bars into the current timestamp.`,
        raw
      );
    }
    const rollNeg = line.match(/\broll\(\s*[^,]+,\s*-\s*(\d+(?:\.\d+)?)/);
    if (rollNeg) {
      addFinding(
        'FUTURE_SHIFT_LEAK',
        ln,
        `Negative np.roll shift (-${rollNeg[1]}) leaks future bars backward.`,
        raw
      );
    }

    // Rule 2: BACKFILL_FUTURE_LEAK
    const bfillMatch = line.match(/\.(bfill|backfill)\s*\(/);
    if (bfillMatch) {
      addFinding(
        'BACKFILL_FUTURE_LEAK',
        ln,
        `Calling .${bfillMatch[1]}() copies future non-null values backward into earlier timestamps.`,
        raw
      );
    }
    const fillnaBfill = line.match(/\.fillna\([^)]*method\s*=\s*['"](bfill|backfill)['"]/i);
    if (fillnaBfill) {
      addFinding(
        'BACKFILL_FUTURE_LEAK',
        ln,
        `.fillna(method='${fillnaBfill[1]}') copies future values backward across missing bars.`,
        raw
      );
    }
    if (/\.interpolate\s*\(/.test(line)) {
      addFinding(
        'BACKFILL_FUTURE_LEAK',
        ln,
        '.interpolate() uses future endpoints to fill earlier missing bars (look-ahead leak).',
        raw
      );
    }

    // Rule 3: GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT
    const directScaler = line.match(scalerClassCallRe);
    if (directScaler) {
      const argTxt = directScaler[2].trim();
      if (!/\b(train|x_train|tr_|fold_train|is_df|in_sample)\b/i.test(argTxt)) {
        addFinding(
          'GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT',
          ln,
          `Scaler .${directScaler[1]}() called on unsplit dataset (${argTxt || 'full series'}) instead of train-only fold.`,
          raw
        );
      }
    }
    for (const sv of scalerVars) {
      const varCallRe = new RegExp(`\\b${sv}\\.(fit_transform|fit)\\s*\\(([^)]*)\\)`);
      const m = line.match(varCallRe);
      if (m) {
        const argTxt = m[2].trim();
        if (!/\b(train|x_train|tr_|fold_train|is_df|in_sample)\b/i.test(argTxt)) {
          addFinding(
            'GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT',
            ln,
            `Scaler .${m[1]}() called on unsplit dataset (${argTxt || 'full series'}) instead of train-only fold.`,
            raw
          );
        }
      }
    }

    // Rule 3b: Unwindowed global .mean()/.std()/.min()/.max()/.quantile()/.rank() in feature/signal normalization
    const globalStatMatch = line.match(/[-/]\s*[a-zA-Z_]\w*(?:\[['"][^'"]+['"]\]|\.[a-zA-Z_]\w*)?\.(mean|std|var|median|quantile|min|max|rank)\s*\(/);
    if (globalStatMatch) {
      const hasWindow = /\.(rolling|expanding|ewm|groupby)\s*\(/.test(line) || /\b(train|x_train|is_df)\b/i.test(line);
      const isSummary = /\b(sharpe|sortino|cagr|vol|annual|metric|stat|score|summary|print|return|report)\b/i.test(line);
      const isFeatureExpr = /\b(zscore|z_score|norm|scaled|signal|feat|feature|alpha|close|price|df\[)\b/i.test(line);
      if (!hasWindow && !isSummary && isFeatureExpr) {
        addFinding(
          'GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT',
          ln,
          `Unwindowed full-series .${globalStatMatch[1]}() used in feature/signal normalization (use .rolling() or .expanding() instead).`,
          raw
        );
      }
    }

    // Rule 4: SAME_BAR_CLOSE_EXECUTION_LEAK
    if (line.includes('*')) {
      const eqIdx = line.indexOf('=');
      const expr = eqIdx >= 0 && line[eqIdx + 1] !== '=' ? line.slice(eqIdx + 1) : line;
      const multParts = expr.split('*');
      if (multParts.length >= 2) {
        for (let k = 0; k < multParts.length - 1; k++) {
          const left = multParts[k];
          const right = multParts[k + 1];
          const sigL = SIGNAL_TOKEN_RE.test(left);
          const retR = RET_TOKEN_RE.test(right);
          const sigR = SIGNAL_TOKEN_RE.test(right);
          const retL = RET_TOKEN_RE.test(left);
          if ((sigL && retR) || (sigR && retL)) {
            const sigExpr = sigL ? left : right;
            const hasInlineShift = SHIFT_LAG_RE.test(sigExpr);
            const usesShiftedVar = [...shiftedVars].some((v) => new RegExp(`\\b${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(sigExpr));
            if (!hasInlineShift && !usesShiftedVar) {
              addFinding(
                'SAME_BAR_CLOSE_EXECUTION_LEAK',
                ln,
                'Signal/position multiplied directly by current-bar returns without .shift(1) execution lag.',
                raw
              );
            }
          }
        }
      }
    }

    // Rule 5: CENTERED_ROLLING_WINDOW_LEAK
    if (/\.rolling\([^)]*center\s*=\s*True/.test(line)) {
      addFinding(
        'CENTERED_ROLLING_WINDOW_LEAK',
        ln,
        '.rolling(..., center=True) uses future bars to compute the current bar average.',
        raw
      );
    }
    const twoSided = line.match(/\b(savgol_filter|hpfilter|filtfilt)\s*\(/);
    if (twoSided) {
      addFinding(
        'CENTERED_ROLLING_WINDOW_LEAK',
        ln,
        `Two-sided filter ${twoSided[1]}() uses future observations and leaks future trend into past bars.`,
        raw
      );
    }

    // Rule 7: SURVIVORSHIP_BIAS_STATIC_UNIVERSE
    const uniMatch = line.match(/^\s*([a-zA-Z_]\w*)\s*=\s*[\[(]([^\])]+)[\])]/);
    if (uniMatch && /(ticker|symbol|universe|stock|asset|constituent)/i.test(uniMatch[1])) {
      const strItems = uniMatch[2].match(/['"][^'"]+['"]/g) || [];
      if (strItems.length >= 3 && !PIT_KEYWORDS_RE.test(cleanSource)) {
        addFinding(
          'SURVIVORSHIP_BIAS_STATIC_UNIVERSE',
          ln,
          `Static hardcoded universe (${strItems.length} tickers) with no delisted or point-in-time constituent handling.`,
          raw
        );
      }
    }
  }

  // File-level P1 realism gates (use comment/docstring-stripped code so '# TODO: add slippage' never bypasses)
  const isBacktestFile = BACKTEST_CONTEXT_RE.test(cleanSource);
  if (isBacktestFile) {
    if (!COST_KEYWORDS_RE.test(cleanSource)) {
      addFinding(
        'MISSING_TRANSACTION_COSTS',
        1,
        'Backtest computes strategy returns without brokerage, STT, commission, or slippage cost deductions.',
        rawLines[0] || ''
      );
    }
    if (!OOS_KEYWORDS_RE.test(cleanSource)) {
      addFinding(
        'NO_OUT_OF_SAMPLE_SPLIT',
        1,
        'Backtest has no visible out-of-sample (OOS), train/test, or walk-forward validation boundary.',
        rawLines[0] || ''
      );
    }
  }

  findings.sort((a, b) => {
    const sDiff = (a.severity === 'P0' ? 0 : 1) - (b.severity === 'P0' ? 0 : 1);
    if (sDiff !== 0) return sDiff;
    if (a.line !== b.line) return a.line - b.line;
    return a.code.localeCompare(b.code);
  });

  return {
    paper_only: true,
    file: filename,
    parse_error: null,
    findings,
  };
}

export function collectPythonFiles(targetPath) {
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) return [targetPath];
  const files = [];
  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) walk(path.join(dir, ent.name));
      } else if (ent.isFile() && ent.name.endsWith('.py')) {
        files.push(path.join(dir, ent.name));
      }
    }
  }
  walk(targetPath);
  return files;
}

export function summarizeFindings(targetLabel, filesScanned, findings, parseErrors = []) {
  const codesHit = new Set(findings.map((f) => f.code));
  const gates = {};
  for (const [code, meta] of Object.entries(RULE_META)) {
    gates[meta.gate] = !codesHit.has(code);
  }
  const p0Count = findings.filter((f) => f.severity === 'P0').length;
  const p1Count = findings.filter((f) => f.severity === 'P1').length;

  let verdict = 'PASS_CLEAN_BACKTEST';
  if (p0Count > 0 || parseErrors.length > 0) verdict = 'BLOCK_LEAKAGE_DETECTED';
  else if (p1Count > 0) verdict = 'WARN_REALISM_GAPS';

  return {
    paper_only: true,
    verdict,
    target: targetLabel,
    files_scanned: filesScanned,
    summary: {
      p0_leakage_findings: p0Count,
      p1_realism_warnings: p1Count,
      total_findings: findings.length,
      parse_errors: parseErrors.length,
    },
    gates,
    parse_errors: parseErrors,
    findings,
  };
}

export function auditTarget(targetPath) {
  const files = collectPythonFiles(targetPath);
  const isSingle = fs.statSync(targetPath).isFile();
  const allFindings = [];
  const parseErrors = [];

  for (const fp of files) {
    const rel = isSingle ? path.basename(fp) : path.relative(targetPath, fp).replace(/\\/g, '/');
    const src = fs.readFileSync(fp, 'utf8');
    const res = lintPythonSource(src, rel);
    if (res.parse_error) parseErrors.push({ file: rel, error: res.parse_error });
    allFindings.push(...res.findings);
  }

  return summarizeFindings(targetPath, files.length, allFindings, parseErrors);
}

export function renderMarkdownReport(report) {
  const s = report.summary;
  const lines = [
    '# Backtest Look-Ahead & Data-Leakage Linter Report',
    `- **Verdict:** \`${report.verdict}\` | **Mode:** \`paper_only: true\``,
    `- **Target:** \`${report.target}\` | **Files Scanned:** \`${report.files_scanned}\` | **P0 Leaks:** \`${s.p0_leakage_findings}\` | **P1 Warnings:** \`${s.p1_realism_warnings}\``,
    '',
    '## 1. Hygiene Gate Checklist (8 Gates)',
  ];
  for (const [gate, ok] of Object.entries(report.gates)) {
    lines.push(`- [${ok ? 'x' : ' '}] \`${gate}\`: **${ok ? 'PASS' : 'FAIL'}**`);
  }
  lines.push('', '## 2. Findings');
  if (report.findings.length === 0 && report.parse_errors.length === 0) {
    lines.push('- None. All 8 look-ahead leakage, cost, survivorship, and OOS hygiene gates passed.');
  } else {
    for (const err of report.parse_errors) {
      lines.push(`- **[PARSE_ERROR] \`${err.file}\`:** ${err.error}`);
    }
    for (const f of report.findings) {
      const snip = f.snippet ? ` (\`${f.snippet}\`)` : '';
      lines.push(`- **[${f.severity}] \`${f.code}\`** \`${f.file}:${f.line}\` - ${f.message}${snip}`);
    }
  }
  lines.push(
    '',
    '## 3. Next Verification Steps (ZeroStack Quant Suite)',
    '- **Walk-Forward Kelly & Anti-Ruin Audit:** `quant-risk-kelly-auditor` (Agensi.io: https://www.agensi.io/skills/quant-risk-kelly-auditor | UpiDrop INR: https://upidrop-store.pages.dev/p/quant-risk-kelly-auditor-kit)',
    '- **Options Greeks, IV-Crush & 0DTE Tail-Risk Audit:** `options-greeks-tail-risk-guard` (Agensi.io: https://www.agensi.io/skills/options-greeks-iv-crush-expiry-tail-risk-guard | UpiDrop INR: https://upidrop-store.pages.dev/p/options-greeks-tail-risk-guard-kit)',
    '- **NSE & US Slippage + Transaction Cost Audit:** `nse-us-slippage-transaction-cost-auditor` (Agensi.io: https://www.agensi.io/skills/nse-us-slippage-transaction-cost-auditor | UpiDrop INR: https://upidrop-store.pages.dev/p/nse-us-slippage-cost-auditor-kit)',
    '- **Full 3-Skill Quant Risk, Options & Slippage Suite (Save 31%, $29):** https://www.agensi.io/bundles/full-quant-risk-options-slippage-cost-suite-3-skills',
    '- **2-Skill Quant & Options Risk Bundle (Save 30%, $21):** https://www.agensi.io/bundles/quant-options-tail-risk-audit-bundle-2-skills'
  );
  return `${lines.join('\n')}\n`;
}

function parseArgs(argv) {
  const out = { target: null, format: 'md', strict: false, noFail: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--format' && argv[i + 1]) {
      out.format = argv[++i];
    } else if (a === '--strict') {
      out.strict = true;
    } else if (a === '--no-fail') {
      out.noFail = true;
    } else if (!a.startsWith('-')) {
      out.target = a;
    }
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.target) {
    console.error('Usage: node scripts/lint_backtest_leakage.mjs <file_or_dir> [--format md|markdown|json] [--strict] [--no-fail]');
    process.exit(2);
  }
  const report = auditTarget(args.target);
  if (args.format === 'json') {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(renderMarkdownReport(report));
  }
  if (!args.noFail) {
    if (report.verdict === 'BLOCK_LEAKAGE_DETECTED') process.exit(1);
    if (args.strict && report.verdict === 'WARN_REALISM_GAPS') process.exit(1);
  }
}
