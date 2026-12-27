import tempfile
import unittest
from pathlib import Path

from lint_backtest_leakage import (
    audit_target,
    lint_python_source,
    render_markdown_report,
    summarize_findings,
)

ROOT = Path(__file__).resolve().parent.parent


class TestBacktestLookaheadLeakageLinter(unittest.TestCase):
    def test_01_clean_walkforward_backtest_passes_all_8_gates(self) -> None:
        rep = audit_target(str(ROOT / "examples" / "clean_walkforward_backtest.py"))
        self.assertTrue(rep["paper_only"])
        self.assertEqual(rep["verdict"], "PASS_CLEAN_BACKTEST")
        self.assertEqual(rep["summary"]["total_findings"], 0)
        self.assertTrue(all(rep["gates"].values()))

    def test_02_catches_negative_shift_and_np_roll(self) -> None:
        code = "df['y'] = df['close'].shift(-1)\narr = np.roll(prices, -2)\n"
        res = lint_python_source(code, "shift_leak.py")
        hits = [f for f in res["findings"] if f["code"] == "FUTURE_SHIFT_LEAK"]
        self.assertEqual(len(hits), 2)
        self.assertEqual(hits[0]["severity"], "P0")

    def test_03_catches_bfill_and_interpolate(self) -> None:
        code = (
            "a = df['close'].bfill()\n"
            "b = df['close'].fillna(method='backfill')\n"
            "c = df['close'].interpolate()\n"
        )
        res = lint_python_source(code, "bfill_leak.py")
        hits = [f for f in res["findings"] if f["code"] == "BACKFILL_FUTURE_LEAK"]
        self.assertEqual(len(hits), 3)

    def test_04_catches_global_scaler_and_unwindowed_stats(self) -> None:
        code = (
            "scaler = StandardScaler()\n"
            "X_scaled = scaler.fit_transform(df[['close', 'vol']])\n"
            "df['zscore'] = (df['close'] - df['close'].mean()) / df['close'].std()\n"
        )
        res = lint_python_source(code, "global_norm.py")
        hits = [f for f in res["findings"] if f["code"] == "GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT"]
        self.assertGreaterEqual(len(hits), 2)

    def test_05_catches_same_bar_close_execution_without_shift(self) -> None:
        leaky = (
            "df['signal'] = (df['close'] > df['close'].rolling(20).mean()).astype(int)\n"
            "df['strategy_ret'] = df['signal'] * df['ret']\n"
        )
        res_leaky = lint_python_source(leaky, "same_bar.py")
        self.assertTrue(any(f["code"] == "SAME_BAR_CLOSE_EXECUTION_LEAK" for f in res_leaky["findings"]))

        clean = (
            "df['signal'] = (df['close'] > df['close'].rolling(20).mean()).astype(int)\n"
            "df['position'] = df['signal'].shift(1)\n"
            "df['strategy_ret'] = df['position'] * df['ret']\n"
        )
        res_clean = lint_python_source(clean, "shifted_ok.py")
        self.assertFalse(any(f["code"] == "SAME_BAR_CLOSE_EXECUTION_LEAK" for f in res_clean["findings"]))

    def test_06_catches_centered_rolling_and_two_sided_filters(self) -> None:
        code = (
            "df['ma'] = df['close'].rolling(15, center=True).mean()\n"
            "smooth = savgol_filter(df['close'], 11, 2)\n"
        )
        res = lint_python_source(code, "centered.py")
        hits = [f for f in res["findings"] if f["code"] == "CENTERED_ROLLING_WINDOW_LEAK"]
        self.assertEqual(len(hits), 2)

    def test_07_flags_missing_costs_survivorship_and_oos_split(self) -> None:
        code = (
            "tickers = ['RELIANCE.NS', 'TCS.NS', 'INFY.NS', 'HDFCBANK.NS']\n"
            "df['position'] = df['signal'].shift(1)\n"
            "df['strategy_ret'] = df['position'] * df['ret']\n"
            "equity_curve = (1 + df['strategy_ret']).cumprod()\n"
        )
        res = lint_python_source(code, "realism.py")
        rep = summarize_findings("realism.py", 1, res["findings"])
        self.assertEqual(rep["verdict"], "WARN_REALISM_GAPS")
        self.assertFalse(rep["gates"]["has_transaction_cost_model"])
        self.assertFalse(rep["gates"]["survivorship_bias_addressed"])
        self.assertFalse(rep["gates"]["has_out_of_sample_validation"])

    def test_08_respects_inline_suppression_and_ignores_comments_docstrings(self) -> None:
        code = (
            '"""\n'
            "Docstring example: df['close'].shift(-1) and df.bfill() must NOT trigger.\n"
            '"""\n'
            "# Comment mention: df['close'].rolling(10, center=True).mean()\n"
            "target_fwd = df['close'].shift(-1)  # lint-ignore: FUTURE_SHIFT_LEAK\n"
        )
        res = lint_python_source(code, "suppressed.py")
        self.assertEqual(len(res["findings"]), 0)

    def test_09_scans_directory_recursively_and_skips_pycache(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tpath = Path(tmp)
            (tpath / "strategies").mkdir()
            (tpath / "__pycache__").mkdir()
            (tpath / "strategies" / "a.py").write_text("x = df['close'].shift(-1)\n", encoding="utf-8")
            (tpath / "strategies" / "b.py").write_text("y = df['close'].bfill()\n", encoding="utf-8")
            (tpath / "__pycache__" / "ignored.py").write_text("z = df['close'].shift(-5)\n", encoding="utf-8")

            rep = audit_target(str(tpath))
            self.assertEqual(rep["files_scanned"], 2)
            self.assertEqual(rep["verdict"], "BLOCK_LEAKAGE_DETECTED")
            self.assertEqual(rep["summary"]["p0_leakage_findings"], 2)

    def test_10_markdown_report_contains_gates_and_suite_links(self) -> None:
        rep = audit_target(str(ROOT / "examples" / "leaky_momentum_backtest.py"))
        md = render_markdown_report(rep)
        self.assertEqual(rep["verdict"], "BLOCK_LEAKAGE_DETECTED")
        self.assertIn("paper_only: true", md)
        self.assertIn("no_future_shift_leak", md)
        self.assertIn("quant-risk-kelly-auditor", md)
        self.assertIn("options-greeks-tail-risk-guard", md)
        self.assertNotIn("\u2014", md)
        self.assertNotIn("\u2013", md)


if __name__ == "__main__":
    unittest.main()
