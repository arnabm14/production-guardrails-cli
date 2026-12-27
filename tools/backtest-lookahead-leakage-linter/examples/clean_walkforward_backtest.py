"""
Example clean walk-forward momentum paper backtest (educational research ONLY).
Strictly paper_only: true. Uses causal shift(1) execution, expanding/rolling stats,
explicit transaction costs, point-in-time constituent note, and OOS split.
"""

import pandas as pd

# Point-in-time universe loaded from historical_constituents including delisted names
UNIVERSE_SOURCE = "nse_point_in_time_constituent_history_with_delisted"


def run_clean_walkforward_backtest(
    df: pd.DataFrame,
    oos_start: str = "2023-01-01",
    brokerage_bps: float = 5.0,
    stt_and_slippage_bps: float = 7.0,
) -> dict:
    df = df.copy()
    # Causal forward-fill only (never bfill or interpolate)
    df["close"] = df["close"].ffill()

    # Strictly causal rolling indicators
    roll_mean = df["close"].rolling(20).mean()
    roll_std = df["close"].rolling(20).std()
    df["zscore"] = (df["close"] - roll_mean) / roll_std

    # Signal computed at bar close, shifted by +1 bar for next-bar execution
    df["raw_signal"] = (df["zscore"] > 0.5).astype(float)
    df["position"] = df["raw_signal"].shift(1).fillna(0.0)

    # Explicit brokerage, STT, and slippage deduction on turnover
    df["ret"] = df["close"].pct_change().fillna(0.0)
    turnover = df["position"].diff().abs().fillna(0.0)
    total_cost_rate = (brokerage_bps + stt_and_slippage_bps) / 10000.0
    df["strategy_ret"] = df["position"] * df["ret"] - turnover * total_cost_rate

    # Explicit out-of-sample evaluation split
    in_sample = df.loc[df.index < oos_start]
    out_of_sample = df.loc[df.index >= oos_start]
    return {
        "paper_only": True,
        "universe": UNIVERSE_SOURCE,
        "in_sample_bars": len(in_sample),
        "oos_bars": len(out_of_sample),
        "oos_equity_curve": (1.0 + out_of_sample["strategy_ret"]).cumprod(),
    }
