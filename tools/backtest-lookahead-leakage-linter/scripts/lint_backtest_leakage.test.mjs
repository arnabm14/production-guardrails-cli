import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  auditTarget,
  lintPythonSource,
  renderMarkdownReport,
  summarizeFindings,
} from './lint_backtest_leakage.mjs';

test('1. Clean walk-forward paper backtest passes all 8 gates (PASS_CLEAN_BACKTEST)', () => {
  const samplePath = path.resolve('examples/clean_walkforward_backtest.py');
  const rep = auditTarget(samplePath);
  assert.equal(rep.paper_only, true);
  assert.equal(rep.verdict, 'PASS_CLEAN_BACKTEST');
  assert.equal(rep.summary.total_findings, 0);
  assert.ok(Object.values(rep.gates).every(Boolean));
});

test('2. Catches negative .shift(-1) and np.roll(..., -2) future leaks (P0)', () => {
  const code = `
df['y'] = df['close'].shift(-1)
arr = np.roll(prices, -2)
`;
  const res = lintPythonSource(code, 'shift_leak.py');
  const codes = res.findings.map((f) => f.code);
  assert.equal(codes.filter((c) => c === 'FUTURE_SHIFT_LEAK').length, 2);
  assert.equal(res.findings[0].severity, 'P0');
});

test('3. Catches .bfill(), fillna(method="bfill"), and .interpolate() future leaks (P0)', () => {
  const code = `
a = df['close'].bfill()
b = df['close'].fillna(method='backfill')
c = df['close'].interpolate()
`;
  const res = lintPythonSource(code, 'bfill_leak.py');
  assert.equal(res.findings.filter((f) => f.code === 'BACKFILL_FUTURE_LEAK').length, 3);
});

test('4. Catches unsplit StandardScaler.fit_transform() and unwindowed global .mean()/.std() (P0)', () => {
  const code = `
scaler = StandardScaler()
X_scaled = scaler.fit_transform(df[['close', 'vol']])
df['zscore'] = (df['close'] - df['close'].mean()) / df['close'].std()
`;
  const res = lintPythonSource(code, 'global_norm.py');
  const hits = res.findings.filter((f) => f.code === 'GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT');
  assert.ok(hits.length >= 2, `Expected >= 2 global stats findings, got ${hits.length}`);
});

test('5. Catches same-bar close signal * return without .shift(1) execution lag (P0)', () => {
  const leaky = `
df['signal'] = (df['close'] > df['close'].rolling(20).mean()).astype(int)
df['strategy_ret'] = df['signal'] * df['ret']
`;
  const resLeaky = lintPythonSource(leaky, 'same_bar.py');
  assert.ok(resLeaky.findings.some((f) => f.code === 'SAME_BAR_CLOSE_EXECUTION_LEAK'));

  const clean = `
df['signal'] = (df['close'] > df['close'].rolling(20).mean()).astype(int)
df['position'] = df['signal'].shift(1)
df['strategy_ret'] = df['position'] * df['ret']
`;
  const resClean = lintPythonSource(clean, 'shifted_ok.py');
  assert.equal(resClean.findings.some((f) => f.code === 'SAME_BAR_CLOSE_EXECUTION_LEAK'), false);
});

test('6. Catches rolling(..., center=True) and savgol_filter two-sided leaks (P0)', () => {
  const code = `
df['ma'] = df['close'].rolling(15, center=True).mean()
smooth = savgol_filter(df['close'], 11, 2)
`;
  const res = lintPythonSource(code, 'centered.py');
  assert.equal(res.findings.filter((f) => f.code === 'CENTERED_ROLLING_WINDOW_LEAK').length, 2);
});

test('7. Flags missing costs, static survivorship universe, and missing OOS split as P1 warnings', () => {
  const code = `
tickers = ['RELIANCE.NS', 'TCS.NS', 'INFY.NS', 'HDFCBANK.NS']
df['position'] = df['signal'].shift(1)
df['strategy_ret'] = df['position'] * df['ret']
equity_curve = (1 + df['strategy_ret']).cumprod()
`;
  const res = lintPythonSource(code, 'realism.py');
  const rep = summarizeFindings('realism.py', 1, res.findings);
  assert.equal(rep.verdict, 'WARN_REALISM_GAPS');
  assert.equal(rep.gates.has_transaction_cost_model, false);
  assert.equal(rep.gates.survivorship_bias_addressed, false);
  assert.equal(rep.gates.has_out_of_sample_validation, false);
});

test('8. Respects # lint-ignore suppression and ignores comments and docstrings cleanly', () => {
  const code = `
"""
Docstring example: df['close'].shift(-1) and df.bfill() must NOT trigger inside docs.
"""
# Comment mention: df['close'].rolling(10, center=True).mean()
target_fwd = df['close'].shift(-1)  # lint-ignore: FUTURE_SHIFT_LEAK
`;
  const res = lintPythonSource(code, 'suppressed.py');
  assert.equal(res.findings.length, 0);
});

test('9. Scans a directory recursively across multiple .py files and skips __pycache__', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'leak-lint-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'strategies'));
    fs.mkdirSync(path.join(tmpDir, '__pycache__'));
    fs.writeFileSync(path.join(tmpDir, 'strategies', 'a.py'), "x = df['close'].shift(-1)\n", 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'strategies', 'b.py'), "y = df['close'].bfill()\n", 'utf8');
    fs.writeFileSync(path.join(tmpDir, '__pycache__', 'ignored.py'), "z = df['close'].shift(-5)\n", 'utf8');

    const rep = auditTarget(tmpDir);
    assert.equal(rep.files_scanned, 2);
    assert.equal(rep.verdict, 'BLOCK_LEAKAGE_DETECTED');
    assert.equal(rep.summary.p0_leakage_findings, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('10. Renders Markdown report with paper_only: true, 8 gates, and paid quant suite links', () => {
  const samplePath = path.resolve('examples/leaky_momentum_backtest.py');
  const rep = auditTarget(samplePath);
  const md = renderMarkdownReport(rep);
  assert.equal(rep.verdict, 'BLOCK_LEAKAGE_DETECTED');
  assert.ok(md.includes('paper_only: true'));
  assert.ok(md.includes('no_future_shift_leak'));
  assert.ok(md.includes('quant-risk-kelly-auditor'));
  assert.ok(md.includes('options-greeks-tail-risk-guard'));
  assert.equal(md.includes('\u2014'), false);
  assert.equal(md.includes('\u2013'), false);
});
