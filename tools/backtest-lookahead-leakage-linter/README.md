# Backtest Look-Ahead & Data-Leakage Linter

Free, offline, zero-dependency static + Python AST linter that audits Python, pandas, backtrader, vectorbt, and freqtrade paper backtest scripts for silent look-ahead leaks and realism gaps. Strictly educational and backtest verification tooling (`paper_only: true`): never connects to live brokerages or submits orders.

## Why Run This Before Trusting Any Backtest Equity Curve
A single `.shift(-1)`, `.bfill()`, `StandardScaler().fit_transform(df)`, or unshifted `signal * ret` line can turn a losing strategy into a fake 4.0 Sharpe equity curve. This linter scans single `.py` files or entire strategy repositories in milliseconds across 8 deterministic gates:
- `FUTURE_SHIFT_LEAK` (`P0`): Negative `.shift(-k)` or `np.roll(..., -k)` future peeks.
- `BACKFILL_FUTURE_LEAK` (`P0`): `.bfill()`, `.fillna(method='bfill')`, and `.interpolate()`.
- `GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT` (`P0`): Unsplit scaler `.fit_transform()` and unwindowed global `.mean()`/`.std()`.
- `SAME_BAR_CLOSE_EXECUTION_LEAK` (`P0`): Multiplying current-bar signals by current-bar returns without `.shift(1)`.
- `CENTERED_ROLLING_WINDOW_LEAK` (`P0`): `.rolling(..., center=True)` and two-sided filters (`savgol_filter`, `hpfilter`, `filtfilt`).
- `MISSING_TRANSACTION_COSTS` (`P1`): No brokerage, STT, commission, or slippage deduction.
- `SURVIVORSHIP_BIAS_STATIC_UNIVERSE` (`P1`): Static hardcoded ticker list without delisted/point-in-time handling.
- `NO_OUT_OF_SAMPLE_SPLIT` (`P1`): Missing walk-forward or out-of-sample split.

## Run on Included Examples
```bash
# 1. Leaky momentum script (BLOCK_LEAKAGE_DETECTED)
python scripts/lint_backtest_leakage.py examples/leaky_momentum_backtest.py --no-fail
node scripts/lint_backtest_leakage.mjs examples/leaky_momentum_backtest.py --no-fail

# 2. Clean walk-forward script (PASS_CLEAN_BACKTEST)
python scripts/lint_backtest_leakage.py examples/clean_walkforward_backtest.py
node scripts/lint_backtest_leakage.mjs examples/clean_walkforward_backtest.py
```

## Run Full Unit Test Suite (20 Tests, Zero Dependencies)
```bash
node --test scripts/lint_backtest_leakage.test.mjs
python -m unittest discover -s scripts -p "test_*.py" -v
```

## Companion Paid Quant Risk Skills (ZeroStack Studio)
- **Quant Risk & Kelly Auditor:** Walk-forward expectancy, Deflated Sharpe, Quarter-Kelly sizing, and Monte Carlo anti-ruin gates.
  - Agensi.io: https://www.agensi.io/skills/quant-risk-kelly-auditor
  - UpiDrop (INR): https://upidrop-store.pages.dev/p/quant-risk-kelly-auditor-kit
- **Options Greeks, IV-Crush & Expiry Tail-Risk Guard:** Zero-dependency BSM Greeks, IV solver, 2D Spot x IV-crush stress matrix, and 0DTE gamma-pin cliff guard for NSE and US options books.
  - Agensi.io: https://www.agensi.io/skills/options-greeks-iv-crush-expiry-tail-risk-guard
  - UpiDrop (INR): https://upidrop-store.pages.dev/p/options-greeks-tail-risk-guard-kit
- **NSE & US Slippage + Transaction Cost Auditor:** Deterministic India NSE + US statutory fees, bid-ask spread, square-root market impact, and post-cost break-even win-rate audit.
  - Agensi.io: https://www.agensi.io/skills/nse-us-slippage-transaction-cost-auditor
  - UpiDrop (INR): https://upidrop-store.pages.dev/p/nse-us-slippage-cost-auditor-kit
- **Full 3-Skill Quant Risk, Options & Slippage Suite (Save 31%, $29):** https://www.agensi.io/bundles/full-quant-risk-options-slippage-cost-suite-3-skills
- **2-Skill Quant & Options Bundle (Save 30%, $21):** https://www.agensi.io/bundles/quant-options-tail-risk-audit-bundle-2-skills

## License
MIT License. Educational and paper-trading backtest hygiene tooling only; not investment advice.
