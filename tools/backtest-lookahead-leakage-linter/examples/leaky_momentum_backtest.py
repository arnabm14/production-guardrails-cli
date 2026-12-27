"""
Example leaky momentum backtest (paper research example ONLY).
Intentionally triggers P0 look-ahead leaks and P1 realism warnings.
"""

import pandas as pd
from sklearn.preprocessing import StandardScaler

# Static list of today's winning tickers (survivorship bias)
tickers = ["RELIANCE.NS", "TCS.NS", "HDFCBANK.NS", "INFY.NS", "ICICIBANK.NS"]


def run_leaky_backtest(df: pd.DataFrame) -> pd.Series:
    df = df.copy()
    # P0: Backfill leaks future prices backward into earlier missing bars
    df["close"] = df["close"].bfill()

    # P0: Global scaler fit across entire series before splitting
    scaler = StandardScaler()
    df["scaled_close"] = scaler.fit_transform(df[["close"]])

    # P0: Centered rolling average peaks into future bars
    df["sma_20"] = df["close"].rolling(20, center=True).mean()

    # P0: Negative shift looks ahead into tomorrow's close
    df["future_edge"] = df["close"].shift(-1) > df["close"]
    df["signal"] = (df["close"] > df["sma_20"]).astype(int)

    # P0: Same-bar close signal multiplied directly by current-bar return without shift(1)
    df["ret"] = df["close"].pct_change().fillna(0.0)
    df["strategy_ret"] = df["signal"] * df["ret"]

    # P1: Missing brokerage/STT/slippage deductions and missing OOS split
    equity_curve = (1.0 + df["strategy_ret"]).cumprod()
    return equity_curve
