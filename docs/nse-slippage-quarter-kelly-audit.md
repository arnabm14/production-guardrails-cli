# Why 90% of Retail Backtests Fail Live on NSE & Options: Lookahead Bias, 15-bps Slippage, and Quarter-Kelly Math (With Open-Source Audits)

> **Engineering Scope (`paper_only: true`):** Everything in this article covers offline research, static backtest auditing, transaction-cost modeling, and paper-trading risk verification. Nothing here is investment advice, and none of the referenced utilities connect to live brokerages or transmit live orders.

Most retail algorithmic strategies do not die because the underlying market regime changed overnight. They die because the backtest that approved them was mathematically broken before day one.

When you audit retail Python backtests built for Indian NSE equities, NIFTY/BANKNIFTY options, or US equities, the same three engineering bugs account for nearly all live-vs-backtest collapses:

1. **Silent look-ahead leakage** inside pandas pipelines (`.shift(-1)`, `.bfill()`, pre-split scalers, or same-bar close execution).
2. **Gross-vs-net cost blindness** (ignoring Indian STT, NSE exchange fees, 18% GST, Rs 20/order brokerage, bid-ask crossing, and square-root market impact).
3. **Negative-skew sizing traps** (chasing high win rates without checking post-cost break-even win rate `W_min = 1 / (1 + R_net)`, Quarter-Kelly caps, or 2D Spot x IV-crush stress).

This walkthrough breaks down each failure mode with reproducible numbers, runnable zero-dependency Python snippets, and open-source CLI audits you can run locally on your own backtest repository in under 60 seconds.

---

## 1. Killer #1: Silent Look-Ahead Bias in Pandas Backtests

A single leaked column can turn a negative-expectancy rule into a 3.5 Sharpe equity curve. Consider this realistic 25-line Python momentum script that shows up repeatedly in retail notebooks:

```python
import pandas as pd
from sklearn.preprocessing import StandardScaler

tickers = ["RELIANCE.NS", "TCS.NS", "HDFCBANK.NS", "INFY.NS", "ICICIBANK.NS"]

def run_leaky_backtest(df: pd.DataFrame) -> pd.Series:
    df = df.copy()
    # Bug 1: Backfill pulls future prices backward into earlier missing bars
    df["close"] = df["close"].bfill()

    # Bug 2: Global scaler fit on full history before train/test split
    scaler = StandardScaler()
    df["scaled_close"] = scaler.fit_transform(df[["close"]])

    # Bug 3: Centered rolling average peeks forward 10 bars
    df["sma_20"] = df["close"].rolling(20, center=True).mean()

    # Bug 4: Negative shift peeks directly into tomorrow's close
    df["future_edge"] = df["close"].shift(-1) > df["close"]
    df["signal"] = (df["close"] > df["sma_20"]).astype(int)

    # Bug 5: Same-bar close signal multiplied by current-bar return (missing shift(1))
    df["ret"] = df["close"].pct_change().fillna(0.0)
    df["strategy_ret"] = df["signal"] * df["ret"]
    return (1.0 + df["strategy_ret"]).cumprod()
```

Notice Bug 5 in particular (`df["signal"] * df["ret"]`). Because `df["signal"]` uses today's `close`, multiplying it by today's `pct_change()` assumes you observed the 3:30 PM closing price and teleported backward in time to buy at yesterday's close. On trending NSE stocks, omitting `.shift(1)` alone can fabricate +25% to +60% annualized phantom CAGR.

### Catching All 8 Hygiene Failures Automatically (MIT Open-Source CLI)

You can audit any `.py` file or strategy folder offline with our open-source MIT CLI (`production-guardrails-cli`, zero external dependencies):

```bash
git clone https://github.com/arnabm14/production-guardrails-cli.git
cd production-guardrails-cli
node bin/guardrails.mjs run backtest-leakage path/to/your_strategy.py --no-fail
```

Running the linter on the leaky snippet above fails all 8 gates (`5` P0 look-ahead blocks + `3` P1 realism warnings for missing brokerage/STT/slippage costs, hardcoded survivorship-biased tickers, and missing out-of-sample split):

```text
Verdict: BLOCK_LEAKAGE_DETECTED | Mode: paper_only: true
P0 Leaks: 5 | P1 Warnings: 3
- [P0] BACKFILL_FUTURE_LEAK (line 9) - .bfill() copies future values backward
- [P0] GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT (line 13) - fit_transform() on unsplit df
- [P0] CENTERED_ROLLING_WINDOW_LEAK (line 16) - rolling(20, center=True)
- [P0] FUTURE_SHIFT_LEAK (line 19) - negative .shift(-1)
- [P0] SAME_BAR_CLOSE_EXECUTION_LEAK (line 24) - signal * ret without .shift(1)
- [P1] MISSING_TRANSACTION_COSTS
- [P1] SURVIVORSHIP_BIAS_STATIC_UNIVERSE
- [P1] NO_OUT_OF_SAMPLE_SPLIT
```

### The Causal Fix (Strict Next-Bar Execution + Explicit OOS Boundary)

```python
def run_causal_paper_backtest(
    df: pd.DataFrame,
    oos_start: str = "2023-01-01",
    brokerage_bps: float = 5.0,
    stt_and_slippage_bps: float = 10.0,
) -> pd.Series:
    df = df.copy()
    df["close"] = df["close"].ffill()

    # Strictly causal rolling stats (never global mean/std, never center=True)
    roll_mean = df["close"].rolling(20).mean()
    roll_std = df["close"].rolling(20).std()
    df["zscore"] = (df["close"] - roll_mean) / roll_std

    # Compute signal at bar t close, execute on bar t+1 via .shift(1)
    df["raw_signal"] = (df["zscore"] > 0.5).astype(float)
    df["position"] = df["raw_signal"].shift(1).fillna(0.0)

    # Deduct round-trip turnover costs explicitly
    df["ret"] = df["close"].pct_change().fillna(0.0)
    turnover = df["position"].diff().abs().fillna(0.0)
    cost_rate = (brokerage_bps + stt_and_slippage_bps) / 10000.0
    df["net_ret"] = df["position"] * df["ret"] - turnover * cost_rate

    oos = df.loc[df.index >= oos_start]
    return (1.0 + oos["net_ret"]).cumprod()
```

---

## 2. Killer #2: The NSE Statutory Fee + 15-bps Slippage Wall

Even after eliminating look-ahead bias, high-turnover Indian equity and F&O strategies regularly collapse when realistic statutory charges and order-book friction are applied.

### Current NSE Statutory Cost Structure (Post-Oct 2024 Revisions)

| NSE Segment | Discount Brokerage | STT | NSE Exchange Txn | SEBI + IPFT | Stamp Duty (Buy) | GST (18%) |
|---|---|---|---|---|---|---|
| **Equity Delivery** | Rs 0 (or capped) | `0.10%` buy & sell | `0.00297%` | `0.0002%` | `0.015%` | `18%` on brok+exch+SEBI+IPFT (+ Rs 15.93 DP on sell) |
| **Equity Intraday** | `min(0.03%, Rs 20)`/leg | `0.025%` sell | `0.00297%` | `0.0002%` | `0.003%` | `18%` on brok+exch+SEBI+IPFT |
| **F&O Options** | Rs 20 flat/order | `0.10%` sell premium | `0.03503%` | `0.0006%` | `0.003%` | `18%` on brok+exch+SEBI+IPFT |
| **F&O Futures** | `min(0.03%, Rs 20)`/leg | `0.02%` sell | `0.00173%` | `0.0002%` | `0.002%` | `18%` on brok+exch+SEBI+IPFT |

Statutory fees are only half the bill. Every market order also pays:
1. **Bid-Ask Half-Spread Crossing:** `0.5 * spread_bps / 10000 * leg_notional` on entry and exit.
2. **Almgren-Chriss Square-Root Market Impact:** `impact_coeff * daily_vol * sqrt(leg_notional / adv_notional) * leg_notional`.

### Reproducible Case Study: When a Gross NIFTY Options Scalper Flips Negative

Consider a 16-trade paper log of a NIFTY weekly options scalper (`2 lots x 75 = 150 units`, `5,00,000 INR` equity, targeting `+4.0` to `+4.5` pt winners vs `-2.5` to `-3.0` pt losers on Rs `100`-`132` premiums, `25 bps` option bid-ask spread, `15 Cr` ADV notional):

| Metric | Gross (Pre-Cost) | Net (Post-Cost) |
|---|---:|---:|
| **Total PnL (INR)** | `+1,800.00` | `-1,241.63` |
| **Annualized Sharpe** | `+1.686` | `-1.165` |
| **Profit Factor** | `1.558` | `0.738` |
| **Win Rate** | `50.00%` | `50.00%` |
| **Payoff Ratio (`R = avg_win / avg_loss`)** | `1.558` | `0.738` |
| **Break-Even Win Rate `W_min = 1 / (1 + R)`** | `39.09%` | `57.54%` |
| **Total Cost Drag (% of Gross Profit)** | `0.0%` | `168.98%` (`108.67 bps` RT) |

Look closely at what happened to the break-even threshold:
- Before costs, `50.0%` win rate beat `W_min = 39.09%` by `+10.9` percentage points, generating a `1.69` gross Sharpe.
- After `1,280.01 INR` of statutory fees (`640 INR` brokerage, `280.95 INR` STT, `199.56 INR` NSE/SEBI/IPFT, `8.37 INR` stamp, `151.12 INR` GST) plus `1,761.62 INR` of half-spread and square-root market impact, total friction reached `3,041.63 INR`.
- Winners shrank and losers grew, slashing `R` from `1.558` down to `0.738`, which pushed the required break-even win rate up to **`57.54%`** (above the strategy's `50.0%` win rate).

### Runnable Python Snippet: Exact NSE F&O Options Round-Trip Cost Calculator

```python
import math

def nse_option_roundtrip_cost(
    buy_price: float,
    sell_price: float,
    units: int,
    spread_bps: float = 20.0,
    adv_notional: float = 150_000_000.0,
    daily_vol: float = 0.35,
    impact_coeff: float = 0.50,
) -> dict:
    buy_val = buy_price * units
    sell_val = sell_price * units
    turnover = buy_val + sell_val

    brokerage = 40.0  # Rs 20 buy + Rs 20 sell
    stt = sell_val * 0.001  # 0.10% on option sell premium
    exch = turnover * 0.0003503  # NSE flat options txn fee
    sebi_ipft = turnover * (0.000001 + 0.000005)
    stamp = buy_val * 0.00003
    gst = 0.18 * (brokerage + exch + sebi_ipft)
    statutory = brokerage + stt + exch + sebi_ipft + stamp + gst

    spread_cost = turnover * (0.5 * spread_bps / 10000.0)
    imp_buy = min(0.05, impact_coeff * daily_vol * math.sqrt(buy_val / adv_notional)) * buy_val
    imp_sell = min(0.05, impact_coeff * daily_vol * math.sqrt(sell_val / adv_notional)) * sell_val
    total_cost = statutory + spread_cost + imp_buy + imp_sell

    gross_pnl = (sell_price - buy_price) * units
    avg_notional = 0.5 * turnover
    return {
        "gross_pnl": round(gross_pnl, 2),
        "statutory": round(statutory, 2),
        "slippage_and_impact": round(spread_cost + imp_buy + imp_sell, 2),
        "total_cost": round(total_cost, 2),
        "net_pnl": round(gross_pnl - total_cost, 2),
        "round_trip_bps": round((total_cost / avg_notional) * 10000.0, 2),
    }

print(nse_option_roundtrip_cost(buy_price=120.0, sell_price=124.0, units=150))
```

In contrast, when we run the exact same engine on a 12-trade liquid US large-cap swing book (holding multi-day moves of `+7%` to `+11%` on `800M` ADV stocks with `2 bps` spreads), total friction is only `1.23%` of gross profit (`4.18 bps` round-trip), Net Sharpe stays `2.03`, and the strategy remains profitable even under `2.0x` live slippage stress. **Edge per trade must exceed friction per trade by at least 3x to 5x.**

---

## 3. Killer #3: Break-Even Expectancy, Negative Skew, and Quarter-Kelly Math

Social media trading feeds obsess over **win rate** (`W`). Quantitative risk desks obsess over **post-cost payoff ratio (`R_net = avg_net_win / avg_net_loss`)** and **fractional Kelly sizing**.

The exact break-even win rate for any strategy is:

$$W_{\min} = \frac{1}{1 + R_{\text{net}}}$$

And the theoretical full-Kelly capital fraction `f*` is:

$$f^* = W - \frac{1 - W}{R_{\text{net}}}$$

Because `W` and `R_net` are estimated from noisy finite samples (especially when `N < 100` out-of-sample trades), betting Full Kelly (`1.0 * f*`) produces severe drawdowns and high blowup risk. Institutional practice caps position sizing at **Quarter-Kelly (`0.25 * f*`)** and enforces a hard `1%-2%` max equity stop-loss risk per trade.

### Exact Expectancy & Quarter-Kelly Reference Table

| Payoff Ratio (`R_net`) | Typical Strategy Archetype | Break-Even Win Rate `W_min = 1/(1+R)` | Example Observed Win Rate (`W`) | Post-Cost Edge (`W - W_min`) | Full Kelly (`f*`) | Quarter-Kelly Cap (`0.25 * f*`) |
|---:|---|---:|---:|---:|---:|---:|
| `0.20` | Unhedged short-gamma / Martingale trap | `83.33%` | `85.00%` | `+1.67%` (fragile) | `10.00%` | `2.50%` (high tail-skew hazard) |
| `0.50` | Tight-profit mean reversion | `66.67%` | `70.00%` | `+3.33%` | `10.00%` | `2.50%` |
| `1.00` | Symmetric 1:1 swing | `50.00%` | `56.00%` | `+6.00%` | `12.00%` | `3.00%` |
| `1.50` | Disciplined breakout / trend | `40.00%` | `48.00%` | `+8.00%` | `13.33%` | `3.33%` |
| `2.00` | Multi-day momentum with trailing stops | `33.33%` | `45.00%` | `+11.67%` | `17.50%` | `4.38%` |
| `3.00` | Asymmetric convexity / tail trend | `25.00%` | `35.00%` | `+10.00%` | `13.33%` | `3.33%` |

Look at Row 1 (`R_net = 0.20`): a strategy boasting an `85%` win rate has barely `+1.67%` margin above break-even. One gap-open morning where slippage widens from `5 bps` to `25 bps` or one tail loss hits `-8x` average win flips `f*` negative immediately.

### Runnable Python Snippet: Post-Cost Break-Even & Quarter-Kelly Check

```python
def kelly_audit(net_trade_pnls: list[float], max_quarter_kelly: float = 0.25) -> dict:
    wins = [x for x in net_trade_pnls if x > 0]
    losses = [abs(x) for x in net_trade_pnls if x < 0]
    n = len(net_trade_pnls)
    if not wins or not losses:
        return {"error": "Need both winning and losing trades"}

    w = len(wins) / n
    avg_win = sum(wins) / len(wins)
    avg_loss = sum(losses) / len(losses)
    r_net = avg_win / avg_loss
    w_min = 1.0 / (1.0 + r_net)
    full_kelly = max(0.0, w - (1.0 - w) / r_net)
    quarter_kelly = min(max_quarter_kelly, 0.25 * full_kelly)
    worst_loss_mult = max(losses) / avg_win

    return {
        "trades_n": n,
        "win_rate_pct": round(w * 100, 2),
        "r_net": round(r_net, 3),
        "breakeven_win_rate_pct": round(w_min * 100, 2),
        "edge_margin_pct": round((w - w_min) * 100, 2),
        "full_kelly_pct": round(full_kelly * 100, 2),
        "quarter_kelly_pct": round(quarter_kelly * 100, 2),
        "worst_loss_to_avg_win_x": round(worst_loss_mult, 2),
        "negative_skew_warning": r_net < 0.50 and worst_loss_mult >= 5.0,
    }
```

In our own walk-forward research (`R33` through `R38`, strictly paper mode), enforcing `N >= 100` blind out-of-sample trades, `t >= 2.0`, `10-15 bps/leg` friction, and negative-skew rejection eliminated over 80% of flashy social-media trade concepts (including unhedged high-win-rate directional grids and standalone order-block scalpers) before a single paper rupee was risked.

---

## 4. Options Tail Risk: Why Delta-Neutral Weekly Strangles Blow Up

Options traders often verify Delta neutrality (`Net Delta ~ 0`) and stop there. On expiry week, **Gamma pin cliffs** and **2D Spot x IV shifts** dominate everything else.

Running exact Black-Scholes-Merton repricing across a 36-cell 2D Spot (`-15%` to `+15%`) x Implied Volatility (`-40%` post-event crush to `+100%` panic spike) matrix exposes the difference immediately on NIFTY (`Spot = 25,700`, `lot_size = 75`):

| Options Structure (Paper Audit) | Daily Theta | Max Expiry Loss | Worst 2D Spot x IV Stress | 0DTE/1DTE Gamma Pin Legs | Audit Verdict |
|---|---:|---:|---:|---:|---|
| **1-DTE Naked Short Strangle** (`25500P / 25900C`, 2 lots, `15L` equity) | `+12,837 INR/day` | `UNBOUNDED` (naked call) | `-1,089,230 INR` (`-72.62%` equity) | `2` legs within `+/-1.5%` | `BLOCK_TAIL_RISK` |
| **14-DTE Defined-Risk Iron Condor** (`24500/24900P`, `26500/26900C`, 1 lot, `25L` equity) | `+354.55 INR/day` | `25,202 INR` (`1.01%` equity) | `-25,127 INR` (`-1.01%` equity) | `0` legs | `PASS_PAPER_SAFE` |

The 1-DTE naked strangle looks 36x richer on daily Theta carry (`+12,837 INR/day` vs `+355 INR/day`), yet a single gap move wipes out `72.6%` of equity and breaches SPAN margin limits. Defined-risk wings cap worst-case expiry and stress drawdown at `1.01%` of equity across every cell of the 36-scenario matrix.

---

## 5. A 4-Step Pre-Paper Verification Pipeline (Zero Dependencies)

Before deploying any systematic strategy even into a paper-trading desk, run all four deterministic checks in order:

1. **Static Look-Ahead & Hygiene Lint (Free MIT Open-Source CLI):**
   Catch `.shift(-1)`, `.bfill()`, pre-split scaling, same-bar close execution, missing fee deductions, and survivorship bias on your Python codebase:
   - GitHub MIT Repo: https://github.com/arnabm14/production-guardrails-cli
   - Standalone Offline Bundle: https://upidrop-store.pages.dev/p/backtest-lookahead-leakage-linter

2. **NSE & US Statutory Fee + Square-Root Slippage Audit:**
   Convert gross backtest JSON logs into exact post-cost Net CAGR, Net Sharpe, Net Profit Factor, `W_min = 1 / (1 + R_net)`, and a `0.5x / 1.0x / 1.5x / 2.0x` slippage sensitivity ladder across NSE Delivery, Intraday, Options, Futures, US Equities, US Options, and Crypto Perps:
   - Offline Node + Python Kit (`Rs 899`): https://upidrop-store.pages.dev/p/nse-us-slippage-cost-auditor-kit

3. **Walk-Forward Expectancy, Deflated Sharpe & Quarter-Kelly Anti-Ruin Audit:**
   Verify chronological blind OOS splits (`N >= 100`, `t >= 2.0`), Bailey & Lopez de Prado Deflated Sharpe Ratio, top-3 outlier removal, 2,000-path bootstrap drawdown risk, and Quarter-Kelly leverage caps:
   - Offline Node + Python Kit (`Rs 999`): https://upidrop-store.pages.dev/p/quant-risk-kelly-auditor-kit

4. **Options Greeks, IV-Crush & Expiry Tail-Risk Guard:**
   Audit multi-leg NSE and US options books across exact BSM Greeks (`Delta`, `Gamma`, `Vega`, `Theta`, `Rho`, `Vanna`), implied volatility bisection, 36-cell 2D Spot x IV stress, unbounded call risk, and 0DTE/1DTE expiry gamma-pin cliffs:
   - Offline Node + Python Kit (`Rs 999`): https://upidrop-store.pages.dev/p/options-greeks-tail-risk-guard-kit

### Discounted Multi-Kit Bundles (0%-Commission Direct Storefront)
All offline dual-runtime (Node.js 18+ ESM & Python 3.9+ stdlib, zero external dependencies, strictly `paper_only: true`) kits and bundles are available directly at [upidrop-store.pages.dev](https://upidrop-store.pages.dev/):
- **Quant & Options Guard Bundle (`Rs 1,699`):** https://upidrop-store.pages.dev/p/bundle-quant-options-tail-risk
- **Full 3-Kit Quant Risk Suite (`Rs 2,299`):** https://upidrop-store.pages.dev/p/bundle-full-quant-risk-suite

---

## Closing Engineering Rule

Never ask *"How high is my backtest Sharpe?"* until your code has survived four adversarial gates: zero look-ahead leakage, exact post-STT/slippage break-even win rate `W_min = 1 / (1 + R_net)`, Quarter-Kelly anti-ruin sizing on `N >= 100` blind out-of-sample trades, and full 2D tail-stress verification. Every strategy you reject in paper auditing is real capital you keep intact.
