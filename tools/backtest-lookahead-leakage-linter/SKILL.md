---
name: backtest-lookahead-leakage-linter
version: 1.0.0
description: Free zero-dependency Python AST and static linter that catches look-ahead bias, .shift(-1) future leaks, bfill/interpolate leakage, pre-split scaling, same-bar close execution, survivorship bias, and missing brokerage/STT/slippage costs in pandas, backtrader, vectorbt, and freqtrade paper backtests.
author: Arnab Mondal (ZeroStack Studio)
license: MIT
tags:
  - quantitative-finance
  - backtesting
  - lookahead-bias
  - data-leakage
  - python-ast
  - algorithmic-trading
  - risk-management
---

# Backtest Look-Ahead & Data-Leakage Linter

Catch silent future-data leaks before trusting any paper backtest equity curve. Ships identical zero-dependency static analyzers for **Python 3.9+ AST** (`scripts/lint_backtest_leakage.py`) and **Node.js 18+ ESM** (`scripts/lint_backtest_leakage.mjs`). Strictly offline educational and backtest hygiene tooling (`paper_only: true`, zero brokerage execution).

## What It Catches (8 Deterministic Backtest Hygiene Gates)
1. **`FUTURE_SHIFT_LEAK` (`P0`):** Negative `.shift(-k)`, `.shift(periods=-k)`, or `np.roll(..., -k)` pulling future bars into the current timestamp.
2. **`BACKFILL_FUTURE_LEAK` (`P0`):** `.bfill()`, `.backfill()`, `.fillna(method='bfill')`, or `.interpolate()` copying future prices backward across missing bars.
3. **`GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT` (`P0`):** `StandardScaler` / `MinMaxScaler` / `PCA` `.fit_transform()` called on unsplit datasets, or unwindowed full-series `.mean()` / `.std()` / `.quantile()` / `.rank()` used in feature normalization instead of `.rolling()` or `.expanding()`.
4. **`SAME_BAR_CLOSE_EXECUTION_LEAK` (`P0`):** Current-bar `signal` or `position` multiplied directly by current-bar `ret` / `returns` without `.shift(1)` execution lag.
5. **`CENTERED_ROLLING_WINDOW_LEAK` (`P0`):** `.rolling(..., center=True)` or two-sided smoothing filters (`savgol_filter`, `hpfilter`, `filtfilt`) peeking into future bars.
6. **`MISSING_TRANSACTION_COSTS` (`P1`):** Strategy returns or equity curves computed without brokerage, STT, commission, fee, or slippage deductions.
7. **`SURVIVORSHIP_BIAS_STATIC_UNIVERSE` (`P1`):** Static hardcoded list of winning tickers (`>= 3` symbols) without delisted or point-in-time constituent handling.
8. **`NO_OUT_OF_SAMPLE_SPLIT` (`P1`):** Backtest script lacks any visible out-of-sample (OOS), train/test, or walk-forward validation boundary.

## Quick Usage

### Python 3.9+ AST Linter (0 pip dependencies)
```bash
python scripts/lint_backtest_leakage.py examples/leaky_momentum_backtest.py --no-fail
python scripts/lint_backtest_leakage.py examples/clean_walkforward_backtest.py
python scripts/lint_backtest_leakage.py ./my_strategies_dir --format json
```

### Node.js 18+ ESM Linter (0 npm dependencies)
```bash
node scripts/lint_backtest_leakage.mjs examples/leaky_momentum_backtest.py --no-fail
node scripts/lint_backtest_leakage.mjs examples/clean_walkforward_backtest.py
node scripts/lint_backtest_leakage.mjs ./my_strategies_dir --format markdown --strict
```

### Inline Suppression for Verified Forward Targets
If a supervised-learning script intentionally builds an isolated forward label column `y_fwd`, add `# lint-ignore: FUTURE_SHIFT_LEAK` on that line to suppress only that check.

## Verdicts & Exit Codes
- `PASS_CLEAN_BACKTEST` (exit `0`): All 8 leakage and realism gates passed.
- `WARN_REALISM_GAPS` (exit `0`, or `1` with `--strict`): Zero `P0` future leaks, but missing transaction costs, OOS split, or survivorship protection.
- `BLOCK_LEAKAGE_DETECTED` (exit `1`, or `0` with `--no-fail`): One or more `P0` look-ahead leaks or syntax errors found.

## Complete Your Paper-Quant Verification Stack (ZeroStack Studio)
Once your backtest code passes all 8 leakage gates cleanly, run full statistical expectancy, Kelly sizing, and options tail-risk checks:
- **Walk-Forward Kelly & Anti-Ruin Auditor (`quant-risk-kelly-auditor`):** Deflated Sharpe, Sortino, break-even win-rate after fees, fractional Quarter-Kelly leverage cap, and Monte Carlo ruin guard.
  - Agensi.io (USD): https://www.agensi.io/skills/quant-risk-kelly-auditor
  - UpiDrop (INR UPI): https://upidrop-store.pages.dev/p/quant-risk-kelly-auditor-kit
- **Options Greeks, IV-Crush & Expiry Tail-Risk Guard (`options-greeks-tail-risk-guard`):** Exact Black-Scholes-Merton Greeks, implied volatility solver, 36-cell 2D Spot x IV-crush stress matrix, and 0DTE expiry gamma-pin cliff guard for NSE and US options books.
  - Agensi.io (USD): https://www.agensi.io/skills/options-greeks-iv-crush-expiry-tail-risk-guard
  - UpiDrop (INR UPI): https://upidrop-store.pages.dev/p/options-greeks-tail-risk-guard-kit
- **NSE & US Slippage + Transaction Cost Auditor (`nse-us-slippage-transaction-cost-auditor`):** Exact India NSE (Delivery, Intraday, Options, Futures: STT, NSE txn fees, SEBI, stamp duty, 18% GST, brokerage) and US Equity/Options statutory fees + bid-ask spread & square-root market impact slippage audit.
  - Agensi.io (USD): https://www.agensi.io/skills/nse-us-slippage-transaction-cost-auditor
  - UpiDrop (INR UPI): https://upidrop-store.pages.dev/p/nse-us-slippage-cost-auditor-kit
- **Save 31% with the Full 3-Skill Quant Risk, Options & Slippage Suite ($29):** https://www.agensi.io/bundles/full-quant-risk-options-slippage-cost-suite-3-skills
- **Save 30% with the 2-Skill Quant & Options Bundle ($21):** https://www.agensi.io/bundles/quant-options-tail-risk-audit-bundle-2-skills
