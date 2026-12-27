#!/usr/bin/env python3
"""
Backtest Look-Ahead & Data-Leakage Linter (Python 3.9+ stdlib, zero dependencies).
Static + AST hygiene auditor for Python, pandas, backtrader, vectorbt, and freqtrade
paper backtest scripts. Strictly paper_only: true (offline educational risk tooling).
"""

from __future__ import annotations

import argparse
import ast
import json
import os
import re
import sys
from pathlib import Path
from typing import Any

SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build", ".tox", ".mypy_cache"}

RULE_META = {
    "FUTURE_SHIFT_LEAK": {
        "severity": "P0",
        "gate": "no_future_shift_leak",
        "title": "Negative shift / future bar look-ahead",
    },
    "BACKFILL_FUTURE_LEAK": {
        "severity": "P0",
        "gate": "no_backfill_future_leak",
        "title": "Backfill / two-sided interpolation pulling future values backward",
    },
    "GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT": {
        "severity": "P0",
        "gate": "no_global_stats_before_split",
        "title": "Full-series scaler fit or unwindowed global normalization before split",
    },
    "SAME_BAR_CLOSE_EXECUTION_LEAK": {
        "severity": "P0",
        "gate": "no_same_bar_close_execution",
        "title": "Same-bar close signal multiplied by current-bar return without shift(1)",
    },
    "CENTERED_ROLLING_WINDOW_LEAK": {
        "severity": "P0",
        "gate": "no_centered_rolling_window",
        "title": "Centered rolling window or two-sided smoothing filter",
    },
    "MISSING_TRANSACTION_COSTS": {
        "severity": "P1",
        "gate": "has_transaction_cost_model",
        "title": "No brokerage, STT, commission, or slippage fee deduction detected",
    },
    "SURVIVORSHIP_BIAS_STATIC_UNIVERSE": {
        "severity": "P1",
        "gate": "survivorship_bias_addressed",
        "title": "Static hardcoded ticker universe without delisted/point-in-time handling",
    },
    "NO_OUT_OF_SAMPLE_SPLIT": {
        "severity": "P1",
        "gate": "has_out_of_sample_validation",
        "title": "Backtest or parameter search lacks walk-forward or out-of-sample split",
    },
}

COST_KEYWORDS_RE = re.compile(
    r"(?<![a-zA-Z0-9])(commission|slippage|brokerage|stt|fee|fees|cost_bps|fee_bps|slip_bps|transaction_cost|tc_bps|setcommission|set_slippage|spread_bps|impact_bps)(?![a-zA-Z0-9])",
    re.IGNORECASE,
)
OOS_KEYWORDS_RE = re.compile(
    r"(?<![a-zA-Z0-9])(oos|out_of_sample|walk_forward|walkforward|train_test_split|TimeSeriesSplit|test_start|oos_start|val_start|in_sample|is_train|train_end|purge|embargo|wf_fold)(?![a-zA-Z0-9])",
    re.IGNORECASE,
)
PIT_KEYWORDS_RE = re.compile(
    r"(?<![a-zA-Z0-9])(delisted|point_in_time|pit_universe|constituent_history|survivorship|historical_constituents)(?![a-zA-Z0-9])",
    re.IGNORECASE,
)
BACKTEST_CONTEXT_RE = re.compile(
    r"\b(backtest|strategy|cerebro|backtrader|freqtrade|vectorbt|equity_curve|cumprod|cumsum|sharpe|pnl|strategy_ret|strat_ret|signal|position|positions|bt\.|portfolio)\b",
    re.IGNORECASE,
)
SCALER_NAMES = {
    "StandardScaler",
    "MinMaxScaler",
    "RobustScaler",
    "MaxAbsScaler",
    "QuantileTransformer",
    "PowerTransformer",
    "Normalizer",
    "PCA",
    "SimpleImputer",
}
GLOBAL_STAT_FUNCS = {"mean", "std", "var", "median", "quantile", "min", "max", "rank"}
SIGNAL_TOKEN_RE = re.compile(r"\b(signal|signals|sig|pos|position|positions|weight|weights|alpha|entry|side)\b", re.IGNORECASE)
RET_TOKEN_RE = re.compile(r"\b(ret|rets|return|returns|pct_change|log_ret|bar_ret|daily_ret|fwd_ret)\b", re.IGNORECASE)
SHIFT_LAG_RE = re.compile(r"\.shift\(\s*(?:periods\s*=\s*)?[+]?[1-9]\d*\s*\)")
SUPPRESS_RE = re.compile(r"#\s*(?:lint-ignore|noqa)\s*:\s*([A-Z0-9_,\s]+)")


def _line_suppressions(raw_lines: list[str]) -> dict[int, set[str]]:
    suppressed: dict[int, set[str]] = {}
    for idx, line in enumerate(raw_lines, start=1):
        m = SUPPRESS_RE.search(line)
        if m:
            codes = {c.strip() for c in m.group(1).split(",") if c.strip()}
            suppressed[idx] = codes
    return suppressed


def _is_suppressed(suppressed: dict[int, set[str]], lineno: int, code: str) -> bool:
    for ln in (lineno, lineno - 1):
        codes = suppressed.get(ln)
        if codes and (code in codes or "ALL" in codes):
            return True
    return False


def _const_number(node: ast.AST | None) -> float | None:
    if node is None:
        return None
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
        return float(node.value)
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
        inner = _const_number(node.operand)
        return -inner if inner is not None else None
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.UAdd):
        return _const_number(node.operand)
    return None


def _const_str(node: ast.AST | None) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    return None


def _const_bool(node: ast.AST | None) -> bool | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, bool):
        return node.value
    return None


def _call_chain_names(node: ast.AST) -> list[str]:
    names: list[str] = []
    cur = node
    while True:
        if isinstance(cur, ast.Attribute):
            names.append(cur.attr)
            cur = cur.value
        elif isinstance(cur, ast.Call):
            cur = cur.func
        elif isinstance(cur, ast.Subscript):
            cur = cur.value
        elif isinstance(cur, ast.Name):
            names.append(cur.id)
            break
        else:
            break
    return names


def _code_without_comments_and_strings(source: str) -> str:
    """Strip Python comments and string literals using AST line/token hygiene for keyword heuristics."""
    lines = []
    for line in source.splitlines():
        # Strip inline comments outside quotes (simple state machine)
        out = []
        in_sq = False
        in_dq = False
        esc = False
        for ch in line:
            if esc:
                out.append(ch)
                esc = False
                continue
            if ch == "\\":
                out.append(ch)
                esc = True
                continue
            if ch == "'" and not in_dq:
                in_sq = not in_sq
            elif ch == '"' and not in_sq:
                in_dq = not in_dq
            elif ch == "#" and not in_sq and not in_dq:
                break
            out.append(ch)
        lines.append("".join(out))
    return "\n".join(lines)


def _node_text(source_lines: list[str], node: ast.AST) -> str:
    ln = getattr(node, "lineno", 1)
    end_ln = getattr(node, "end_lineno", ln)
    return " ".join(source_lines[ln - 1 : end_ln]).strip()


def lint_python_source(source: str, filename: str = "<memory>.py") -> dict[str, Any]:
    raw_lines = source.splitlines()
    suppressed = _line_suppressions(raw_lines)
    findings: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, int]] = set()

    def add_finding(code: str, lineno: int, message: str, snippet: str = "") -> None:
        if _is_suppressed(suppressed, lineno, code):
            return
        key = (code, lineno)
        if key in seen_keys:
            return
        seen_keys.add(key)
        meta = RULE_META[code]
        findings.append(
            {
                "file": filename,
                "line": lineno,
                "code": code,
                "severity": meta["severity"],
                "message": message,
                "snippet": snippet.strip()[:140],
            }
        )

    try:
        tree = ast.parse(source, filename=filename)
    except SyntaxError as exc:
        return {
            "paper_only": True,
            "file": filename,
            "parse_error": f"SyntaxError at line {exc.lineno}: {exc.msg}",
            "findings": [],
        }

    # Track variables that already hold shifted signals (e.g. pos = signal.shift(1))
    shifted_vars: set[str] = set()
    scaler_vars: set[str] = set()
    train_split_line: int | None = None

    for idx, line in enumerate(raw_lines, start=1):
        code_part = line.split("#", 1)[0]
        if train_split_line is None and OOS_KEYWORDS_RE.search(code_part):
            train_split_line = idx

    # Pass 1: collect shifted variables and scaler instances
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign):
            rhs_txt = _node_text(raw_lines, node.value)
            if SHIFT_LAG_RE.search(rhs_txt):
                for tgt in node.targets:
                    if isinstance(tgt, ast.Name):
                        shifted_vars.add(tgt.id)
                    elif isinstance(tgt, ast.Subscript) and isinstance(tgt.slice, ast.Constant) and isinstance(tgt.slice.value, str):
                        shifted_vars.add(tgt.slice.value)
            if isinstance(node.value, ast.Call):
                fn_names = _call_chain_names(node.value.func)
                if any(n in SCALER_NAMES for n in fn_names):
                    for tgt in node.targets:
                        if isinstance(tgt, ast.Name):
                            scaler_vars.add(tgt.id)

    # Pass 2: AST checks for P0 leakage patterns
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            ln = getattr(node, "lineno", 1)
            snip = raw_lines[ln - 1] if 1 <= ln <= len(raw_lines) else ""
            chain = _call_chain_names(node.func)
            method = chain[0] if chain else ""

            # Rule 1: FUTURE_SHIFT_LEAK (.shift(-k), .shift(periods=-k), np.roll(x, -k))
            if method == "shift":
                val = _const_number(node.args[0]) if node.args else None
                for kw in node.keywords:
                    if kw.arg == "periods":
                        val = _const_number(kw.value)
                if val is not None and val < 0:
                    add_finding(
                        "FUTURE_SHIFT_LEAK",
                        ln,
                        f"Negative .shift({int(val) if val.is_integer() else val}) pulls future bars into the current timestamp.",
                        snip,
                    )
            elif method == "roll" and len(node.args) >= 2:
                val = _const_number(node.args[1])
                if val is not None and val < 0:
                    add_finding(
                        "FUTURE_SHIFT_LEAK",
                        ln,
                        f"Negative np.roll shift ({int(val) if val.is_integer() else val}) leaks future bars backward.",
                        snip,
                    )

            # Rule 2: BACKFILL_FUTURE_LEAK (.bfill(), .backfill(), .fillna(method='bfill'), .interpolate())
            if method in ("bfill", "backfill"):
                add_finding(
                    "BACKFILL_FUTURE_LEAK",
                    ln,
                    f"Calling .{method}() copies future non-null values backward into earlier timestamps.",
                    snip,
                )
            elif method == "fillna":
                for kw in node.keywords:
                    if kw.arg == "method":
                        mv = _const_str(kw.value)
                        if mv and mv.lower() in ("bfill", "backfill"):
                            add_finding(
                                "BACKFILL_FUTURE_LEAK",
                                ln,
                                f".fillna(method='{mv}') copies future values backward across missing bars.",
                                snip,
                            )
            elif method == "interpolate":
                add_finding(
                    "BACKFILL_FUTURE_LEAK",
                    ln,
                    ".interpolate() uses future endpoints to fill earlier missing bars (look-ahead leak).",
                    snip,
                )

            # Rule 3: GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT
            if method in ("fit_transform", "fit"):
                # Flag if fitting on a full dataframe/X/features before split or on scaler_vars/Scaler()
                is_scaler = any(n in SCALER_NAMES for n in chain) or any(n in scaler_vars for n in chain)
                if is_scaler:
                    arg_txt = " ".join(_node_text(raw_lines, a) for a in node.args)
                    looks_train_only = bool(re.search(r"\b(train|x_train|tr_|fold_train|is_df|in_sample)\b", arg_txt, re.IGNORECASE))
                    if not looks_train_only:
                        add_finding(
                            "GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT",
                            ln,
                            f"Scaler .{method}() called on unsplit dataset ({arg_txt or 'full series'}) instead of train-only fold.",
                            snip,
                        )

            # Rule 5: CENTERED_ROLLING_WINDOW_LEAK
            if method == "rolling":
                for kw in node.keywords:
                    if kw.arg == "center" and _const_bool(kw.value) is True:
                        add_finding(
                            "CENTERED_ROLLING_WINDOW_LEAK",
                            ln,
                            ".rolling(..., center=True) uses future bars to compute the current bar average.",
                            snip,
                        )
            elif method in ("savgol_filter", "hpfilter", "filtfilt"):
                add_finding(
                    "CENTERED_ROLLING_WINDOW_LEAK",
                    ln,
                    f"Two-sided filter {method}() uses future observations and leaks future trend into past bars.",
                    snip,
                )

        # Rule 3b: Full-series z-score / normalization: (x - x.mean()) / x.std() without rolling/expanding
        if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Sub, ast.Div)):
            ln = getattr(node, "lineno", 1)
            snip = raw_lines[ln - 1] if 1 <= ln <= len(raw_lines) else ""
            # Check if RHS or LHS calls .mean() / .std() / .max() / .min() directly on a series/dataframe
            for sub in (node.left, node.right):
                if isinstance(sub, ast.Call):
                    ch = _call_chain_names(sub.func)
                    if ch and ch[0] in GLOBAL_STAT_FUNCS:
                        if not any(w in ch for w in ("rolling", "expanding", "ewm", "groupby", "train", "x_train", "is_df")):
                            # Ignore scalar performance summary lines like sharpe = ret.mean() / ret.std()
                            if not re.search(r"\b(sharpe|sortino|cagr|vol|annual|metric|stat|score|summary|print|return|report)\b", snip, re.IGNORECASE):
                                if re.search(r"\b(zscore|z_score|norm|scaled|signal|feat|feature|alpha|close|price|df\[)\b", snip, re.IGNORECASE):
                                    add_finding(
                                        "GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT",
                                        ln,
                                        f"Unwindowed full-series .{ch[0]}() used in feature/signal normalization (use .rolling() or .expanding() instead).",
                                        snip,
                                    )

        # Rule 4: SAME_BAR_CLOSE_EXECUTION_LEAK (signal * returns without .shift(1))
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mult):
            ln = getattr(node, "lineno", 1)
            snip = raw_lines[ln - 1] if 1 <= ln <= len(raw_lines) else ""
            left_txt = _node_text(raw_lines, node.left)
            right_txt = _node_text(raw_lines, node.right)
            has_sig_l = bool(SIGNAL_TOKEN_RE.search(left_txt))
            has_ret_r = bool(RET_TOKEN_RE.search(right_txt))
            has_sig_r = bool(SIGNAL_TOKEN_RE.search(right_txt))
            has_ret_l = bool(RET_TOKEN_RE.search(left_txt))
            if (has_sig_l and has_ret_r) or (has_sig_r and has_ret_l):
                sig_expr = left_txt if has_sig_l else right_txt
                has_inline_shift = bool(SHIFT_LAG_RE.search(sig_expr))
                uses_shifted_var = any(re.search(rf"\b{re.escape(v)}\b", sig_expr) for v in shifted_vars)
                if not has_inline_shift and not uses_shifted_var:
                    add_finding(
                        "SAME_BAR_CLOSE_EXECUTION_LEAK",
                        ln,
                        "Signal/position multiplied directly by current-bar returns without .shift(1) execution lag.",
                        snip,
                    )

        # Rule 7: SURVIVORSHIP_BIAS_STATIC_UNIVERSE (static list >= 3 uppercase ticker strings)
        if isinstance(node, ast.Assign):
            ln = getattr(node, "lineno", 1)
            snip = raw_lines[ln - 1] if 1 <= ln <= len(raw_lines) else ""
            if isinstance(node.value, (ast.List, ast.Tuple)) and len(node.value.elts) >= 3:
                tgt_names = [t.id.lower() for t in node.targets if isinstance(t, ast.Name)]
                if any(k in t for t in tgt_names for k in ("ticker", "symbol", "universe", "stock", "asset", "constituent")):
                    str_elts = [e.value for e in node.value.elts if isinstance(e, ast.Constant) and isinstance(e.value, str)]
                    if len(str_elts) >= 3 and not PIT_KEYWORDS_RE.search(_code_without_comments_and_strings(source)):
                        add_finding(
                            "SURVIVORSHIP_BIAS_STATIC_UNIVERSE",
                            ln,
                            f"Static hardcoded universe ({len(str_elts)} tickers) with no delisted or point-in-time constituent handling.",
                            snip,
                        )

    # File-level P1 realism gates (use comment-stripped code so '# TODO: add slippage' never bypasses)
    stripped_code = _code_without_comments_and_strings(source)
    is_backtest_file = bool(BACKTEST_CONTEXT_RE.search(stripped_code))
    if is_backtest_file:
        if not COST_KEYWORDS_RE.search(stripped_code):
            add_finding(
                "MISSING_TRANSACTION_COSTS",
                1,
                "Backtest computes strategy returns without brokerage, STT, commission, or slippage cost deductions.",
                raw_lines[0] if raw_lines else "",
            )
        if not OOS_KEYWORDS_RE.search(stripped_code):
            add_finding(
                "NO_OUT_OF_SAMPLE_SPLIT",
                1,
                "Backtest has no visible out-of-sample (OOS), train/test, or walk-forward validation boundary.",
                raw_lines[0] if raw_lines else "",
            )

    findings.sort(key=lambda f: (0 if f["severity"] == "P0" else 1, f["line"], f["code"]))
    return {
        "paper_only": True,
        "file": filename,
        "parse_error": None,
        "findings": findings,
    }


def collect_python_files(target_path: str) -> list[Path]:
    p = Path(target_path)
    if p.is_file():
        return [p]
    files: list[Path] = []
    for dp, dn, fn in os.walk(p):
        dn[:] = sorted(d for d in dn if d not in SKIP_DIRS)
        for name in sorted(fn):
            if name.endswith(".py"):
                files.append(Path(dp) / name)
    return files


def audit_target(target_path: str) -> dict[str, Any]:
    files = collect_python_files(target_path)
    all_findings: list[dict[str, Any]] = []
    parse_errors: list[dict[str, str]] = []
    base = Path(target_path)

    for fp in files:
        rel = fp.name if base.is_file() else str(fp.relative_to(base)).replace("\\", "/")
        src = fp.read_text(encoding="utf-8", errors="replace")
        res = lint_python_source(src, filename=rel)
        if res["parse_error"]:
            parse_errors.append({"file": rel, "error": res["parse_error"]})
        all_findings.extend(res["findings"])

    return summarize_findings(str(target_path), len(files), all_findings, parse_errors)


def summarize_findings(
    target_label: str,
    files_scanned: int,
    findings: list[dict[str, Any]],
    parse_errors: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    parse_errors = parse_errors or []
    codes_hit = {f["code"] for f in findings}
    gates = {meta["gate"]: (code not in codes_hit) for code, meta in RULE_META.items()}
    p0_count = sum(1 for f in findings if f["severity"] == "P0")
    p1_count = sum(1 for f in findings if f["severity"] == "P1")

    if p0_count > 0 or parse_errors:
        verdict = "BLOCK_LEAKAGE_DETECTED"
    elif p1_count > 0:
        verdict = "WARN_REALISM_GAPS"
    else:
        verdict = "PASS_CLEAN_BACKTEST"

    return {
        "paper_only": True,
        "verdict": verdict,
        "target": target_label,
        "files_scanned": files_scanned,
        "summary": {
            "p0_leakage_findings": p0_count,
            "p1_realism_warnings": p1_count,
            "total_findings": len(findings),
            "parse_errors": len(parse_errors),
        },
        "gates": gates,
        "parse_errors": parse_errors,
        "findings": findings,
    }


def render_markdown_report(report: dict[str, Any]) -> str:
    s = report["summary"]
    lines = [
        "# Backtest Look-Ahead & Data-Leakage Linter Report",
        f"- **Verdict:** `{report['verdict']}` | **Mode:** `paper_only: true`",
        f"- **Target:** `{report['target']}` | **Files Scanned:** `{report['files_scanned']}` | **P0 Leaks:** `{s['p0_leakage_findings']}` | **P1 Warnings:** `{s['p1_realism_warnings']}`",
        "",
        "## 1. Hygiene Gate Checklist (8 Gates)",
    ]
    for gate, ok in report["gates"].items():
        lines.append(f"- [{'x' if ok else ' '}] `{gate}`: **{'PASS' if ok else 'FAIL'}**")

    lines.extend(["", "## 2. Findings"])
    if not report["findings"] and not report["parse_errors"]:
        lines.append("- None. All 8 look-ahead leakage, cost, survivorship, and OOS hygiene gates passed.")
    else:
        for err in report["parse_errors"]:
            lines.append(f"- **[PARSE_ERROR] `{err['file']}`:** {err['error']}")
        for f in report["findings"]:
            snip = f" (`{f['snippet']}`)" if f["snippet"] else ""
            lines.append(f"- **[{f['severity']}] `{f['code']}`** `{f['file']}:{f['line']}` - {f['message']}{snip}")

    lines.extend(
        [
            "",
            "## 3. Next Verification Steps (ZeroStack Quant Suite)",
            "- **Walk-Forward Kelly & Anti-Ruin Audit:** `quant-risk-kelly-auditor` (Agensi.io: https://www.agensi.io/skills/quant-risk-kelly-auditor | UpiDrop INR: https://upidrop-store.pages.dev/p/quant-risk-kelly-auditor-kit)",
            "- **Options Greeks, IV-Crush & 0DTE Tail-Risk Audit:** `options-greeks-tail-risk-guard` (Agensi.io: https://www.agensi.io/skills/options-greeks-iv-crush-expiry-tail-risk-guard | UpiDrop INR: https://upidrop-store.pages.dev/p/options-greeks-tail-risk-guard-kit)",
            "- **NSE & US Slippage + Transaction Cost Audit:** `nse-us-slippage-transaction-cost-auditor` (Agensi.io: https://www.agensi.io/skills/nse-us-slippage-transaction-cost-auditor | UpiDrop INR: https://upidrop-store.pages.dev/p/nse-us-slippage-cost-auditor-kit)",
            "- **Full 3-Skill Quant Risk, Options & Slippage Suite (Save 31%, $29):** https://www.agensi.io/bundles/full-quant-risk-options-slippage-cost-suite-3-skills",
            "- **2-Skill Quant & Options Risk Bundle (Save 30%, $21):** https://www.agensi.io/bundles/quant-options-tail-risk-audit-bundle-2-skills",
        ]
    )
    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description="Backtest Look-Ahead & Data-Leakage Linter (Paper-Only)")
    parser.add_argument("target_path", help="Python backtest file or directory to scan")
    parser.add_argument("--format", choices=("md", "markdown", "json"), default="md")
    parser.add_argument("--strict", action="store_true", help="Exit 1 on P1 realism warnings as well as P0 leaks")
    parser.add_argument("--no-fail", action="store_true", help="Always exit 0 even when leaks are found")
    args = parser.parse_args()

    report = audit_target(args.target_path)
    if args.format == "json":
        print(json.dumps(report, indent=2))
    else:
        print(render_markdown_report(report))

    if not args.no_fail:
        if report["verdict"] == "BLOCK_LEAKAGE_DETECTED":
            sys.exit(1)
        if args.strict and report["verdict"] == "WARN_REALISM_GAPS":
            sys.exit(1)


if __name__ == "__main__":
    main()
