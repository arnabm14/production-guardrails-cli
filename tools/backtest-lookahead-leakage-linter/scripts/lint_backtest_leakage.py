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


_STRIP_INLINE_COMMENT_RE = re.compile(
    r"""('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*")|#[^\n]*"""
)
_TRAIN_ONLY_RE = re.compile(r"\b(train|x_train|tr_|fold_train|is_df|in_sample)\b", re.IGNORECASE)
_SUMMARY_METRIC_RE = re.compile(
    r"\b(sharpe|sortino|cagr|vol|annual|metric|stat|score|summary|print|return|report)\b", re.IGNORECASE
)
_FEATURE_NORM_RE = re.compile(
    r"\b(zscore|z_score|norm|scaled|signal|feat|feature|alpha|close|price|df\[)\b", re.IGNORECASE
)
_IDENT_RE = re.compile(r"[A-Za-z_]\w*")
_WINDOW_SCOPES = frozenset(("rolling", "expanding", "ewm", "groupby", "train", "x_train", "is_df"))
_TICKER_KEYWORDS = ("ticker", "symbol", "universe", "stock", "asset", "constituent")
_LEAF_AST_TYPES = frozenset(
    (
        ast.Name,
        ast.Constant,
        ast.Load,
        ast.Store,
        ast.Del,
        ast.Add,
        ast.Sub,
        ast.Mult,
        ast.Div,
        ast.FloorDiv,
        ast.Mod,
        ast.Pow,
        ast.BitAnd,
        ast.BitOr,
        ast.BitXor,
        ast.LShift,
        ast.RShift,
        ast.MatMult,
        ast.And,
        ast.Or,
        ast.Not,
        ast.Invert,
        ast.UAdd,
        ast.USub,
        ast.Eq,
        ast.NotEq,
        ast.Lt,
        ast.LtE,
        ast.Gt,
        ast.GtE,
        ast.Is,
        ast.IsNot,
        ast.In,
        ast.NotIn,
        ast.Pass,
        ast.Break,
        ast.Continue,
        ast.Import,
        ast.ImportFrom,
        ast.Global,
        ast.Nonlocal,
    )
)
_NON_COMPOUND_TYPES = _LEAF_AST_TYPES | frozenset((str, int, float, bool, bytes, type(None)))


def _code_without_comments_and_strings(source: str) -> str:
    """Strip inline Python # comments outside quotes using C-level regex (fast path when no '#')."""
    if "#" not in source:
        return source
    return _STRIP_INLINE_COMMENT_RE.sub(lambda m: m.group(1) or "", source)


def _node_text(source_lines: list[str], node: ast.AST) -> str:
    ln = node.lineno
    end_ln = node.end_lineno or ln
    if ln == end_ln:
        return source_lines[ln - 1].strip()
    return " ".join(source_lines[ln - 1 : end_ln]).strip()


_WATCHED_CALL_HEADS = frozenset(
    (
        "shift",
        "roll",
        "bfill",
        "backfill",
        "fillna",
        "interpolate",
        "fit_transform",
        "fit",
        "rolling",
        "savgol_filter",
        "hpfilter",
        "filtfilt",
    )
)
_BFILL_NAMES = frozenset(("bfill", "backfill"))
_FIT_NAMES = frozenset(("fit_transform", "fit"))
_TWO_SIDED_NAMES = frozenset(("savgol_filter", "hpfilter", "filtfilt"))


def lint_python_source(source: str, filename: str = "<memory>.py") -> dict[str, Any]:
    raw_lines = source.splitlines()
    suppressed = _line_suppressions(raw_lines) if "#" in source else {}
    findings: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, int]] = set()

    def add_finding(code: str, lineno: int, message: str, snippet: str = "") -> None:
        if suppressed and _is_suppressed(suppressed, lineno, code):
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

    # Pre-bind locals for tight single-pass AST traversal
    Assign = ast.Assign
    Call = ast.Call
    BinOp = ast.BinOp
    Attribute = ast.Attribute
    Name = ast.Name
    Subscript = ast.Subscript
    Constant = ast.Constant
    List = ast.List
    Tuple = ast.Tuple
    Mult = ast.Mult
    Sub = ast.Sub
    Div = ast.Div
    AST = ast.AST
    list_type = list
    non_compound = _NON_COMPOUND_TYPES
    watched_heads = _WATCHED_CALL_HEADS
    n_lines = len(raw_lines)
    file_has_shift = ".shift(" in source

    shifted_vars: set[str] = set()
    scaler_vars: set[str] = set()
    pending_scaler_calls: list[tuple[int, str, list[str], str, str]] = []
    pending_mult_ops: list[tuple[int, str, str, str]] = []
    pending_static_universes: list[tuple[int, int, str]] = []

    stack: list[ast.AST] = [tree]
    stack_pop = stack.pop
    stack_append = stack.append

    while stack:
        node = stack_pop()
        ntype = type(node)

        if ntype is Call:
            fn = node.func
            ft = type(fn)
            if ft is Attribute:
                method = fn.attr
            elif ft is Name:
                method = fn.id
            else:
                method = ""

            if method in watched_heads:
                if method == "shift":
                    val = _const_number(node.args[0]) if node.args else None
                    for kw in node.keywords:
                        if kw.arg == "periods":
                            val = _const_number(kw.value)
                    if val is not None and val < 0:
                        ln = node.lineno
                        snip = raw_lines[ln - 1] if 1 <= ln <= n_lines else ""
                        add_finding(
                            "FUTURE_SHIFT_LEAK",
                            ln,
                            f"Negative .shift({int(val) if val.is_integer() else val}) pulls future bars into the current timestamp.",
                            snip,
                        )
                elif method == "roll":
                    if len(node.args) >= 2:
                        val = _const_number(node.args[1])
                        if val is not None and val < 0:
                            ln = node.lineno
                            snip = raw_lines[ln - 1] if 1 <= ln <= n_lines else ""
                            add_finding(
                                "FUTURE_SHIFT_LEAK",
                                ln,
                                f"Negative np.roll shift ({int(val) if val.is_integer() else val}) leaks future bars backward.",
                                snip,
                            )
                elif method in _BFILL_NAMES:
                    ln = node.lineno
                    snip = raw_lines[ln - 1] if 1 <= ln <= n_lines else ""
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
                            if mv and mv.lower() in _BFILL_NAMES:
                                ln = node.lineno
                                snip = raw_lines[ln - 1] if 1 <= ln <= n_lines else ""
                                add_finding(
                                    "BACKFILL_FUTURE_LEAK",
                                    ln,
                                    f".fillna(method='{mv}') copies future values backward across missing bars.",
                                    snip,
                                )
                elif method == "interpolate":
                    ln = node.lineno
                    snip = raw_lines[ln - 1] if 1 <= ln <= n_lines else ""
                    add_finding(
                        "BACKFILL_FUTURE_LEAK",
                        ln,
                        ".interpolate() uses future endpoints to fill earlier missing bars (look-ahead leak).",
                        snip,
                    )
                elif method in _FIT_NAMES:
                    chain = _call_chain_names(fn)
                    ln = node.lineno
                    snip = raw_lines[ln - 1] if 1 <= ln <= n_lines else ""
                    arg_txt = " ".join(_node_text(raw_lines, a) for a in node.args)
                    if any(n in SCALER_NAMES for n in chain):
                        if not _TRAIN_ONLY_RE.search(arg_txt):
                            add_finding(
                                "GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT",
                                ln,
                                f"Scaler .{method}() called on unsplit dataset ({arg_txt or 'full series'}) instead of train-only fold.",
                                snip,
                            )
                    else:
                        pending_scaler_calls.append((ln, method, chain, arg_txt, snip))
                elif method == "rolling":
                    for kw in node.keywords:
                        if kw.arg == "center" and _const_bool(kw.value) is True:
                            ln = node.lineno
                            snip = raw_lines[ln - 1] if 1 <= ln <= n_lines else ""
                            add_finding(
                                "CENTERED_ROLLING_WINDOW_LEAK",
                                ln,
                                ".rolling(..., center=True) uses future bars to compute the current bar average.",
                                snip,
                            )
                elif method in _TWO_SIDED_NAMES:
                    ln = node.lineno
                    snip = raw_lines[ln - 1] if 1 <= ln <= n_lines else ""
                    add_finding(
                        "CENTERED_ROLLING_WINDOW_LEAK",
                        ln,
                        f"Two-sided filter {method}() uses future observations and leaks future trend into past bars.",
                        snip,
                    )

        elif ntype is Assign:
            val_node = node.value
            val_type = type(val_node)
            if file_has_shift:
                rhs_txt = _node_text(raw_lines, val_node)
                if ".shift(" in rhs_txt and SHIFT_LAG_RE.search(rhs_txt):
                    for tgt in node.targets:
                        tt = type(tgt)
                        if tt is Name:
                            shifted_vars.add(tgt.id)
                        elif tt is Subscript and type(tgt.slice) is Constant and type(tgt.slice.value) is str:
                            shifted_vars.add(tgt.slice.value)
            if val_type is Call:
                vfn = val_node.func
                vft = type(vfn)
                vhead = vfn.id if vft is Name else (vfn.attr if vft is Attribute else "")
                if vhead in SCALER_NAMES:
                    for tgt in node.targets:
                        if type(tgt) is Name:
                            scaler_vars.add(tgt.id)
                elif vft is not Name and vft is not Attribute:
                    fn_names = _call_chain_names(vfn)
                    if any(n in SCALER_NAMES for n in fn_names):
                        for tgt in node.targets:
                            if type(tgt) is Name:
                                scaler_vars.add(tgt.id)
            elif (val_type is List or val_type is Tuple) and len(val_node.elts) >= 3:
                tgt_names = [t.id.lower() for t in node.targets if type(t) is Name]
                if any(k in t for t in tgt_names for k in _TICKER_KEYWORDS):
                    str_count = sum(1 for e in val_node.elts if type(e) is Constant and type(e.value) is str)
                    if str_count >= 3:
                        ln = node.lineno
                        snip = raw_lines[ln - 1] if 1 <= ln <= n_lines else ""
                        pending_static_universes.append((ln, str_count, snip))

        elif ntype is BinOp:
            op_type = type(node.op)
            if op_type is Sub or op_type is Div:
                left_n = node.left
                right_n = node.right
                if type(left_n) is Call or type(right_n) is Call:
                    ln = node.lineno
                    snip = raw_lines[ln - 1] if 1 <= ln <= n_lines else ""
                    for sub in (left_n, right_n):
                        if type(sub) is Call:
                            sfn = sub.func
                            shead = sfn.attr if type(sfn) is Attribute else (sfn.id if type(sfn) is Name else "")
                            if shead in GLOBAL_STAT_FUNCS:
                                ch = _call_chain_names(sfn)
                                if _WINDOW_SCOPES.isdisjoint(ch):
                                    if not _SUMMARY_METRIC_RE.search(snip) and _FEATURE_NORM_RE.search(snip):
                                        add_finding(
                                            "GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT",
                                            ln,
                                            f"Unwindowed full-series .{shead}() used in feature/signal normalization (use .rolling() or .expanding() instead).",
                                            snip,
                                        )
            elif op_type is Mult:
                left_n = node.left
                right_n = node.right
                l_ln = left_n.lineno
                l_end = left_n.end_lineno or l_ln
                r_ln = right_n.lineno
                r_end = right_n.end_lineno or r_ln
                if l_ln == l_end == r_ln == r_end:
                    # Both operands on the same line: run regexes ONCE instead of 4x
                    same_txt = raw_lines[l_ln - 1].strip()
                    if SIGNAL_TOKEN_RE.search(same_txt) and RET_TOKEN_RE.search(same_txt):
                        if not (file_has_shift and SHIFT_LAG_RE.search(same_txt)):
                            ln = node.lineno
                            snip = raw_lines[ln - 1] if 1 <= ln <= n_lines else ""
                            pending_mult_ops.append((ln, same_txt, snip, filename))
                else:
                    left_txt = _node_text(raw_lines, left_n)
                    right_txt = _node_text(raw_lines, right_n)
                    has_sig_l = bool(SIGNAL_TOKEN_RE.search(left_txt))
                    has_ret_r = bool(RET_TOKEN_RE.search(right_txt))
                    has_sig_r = bool(SIGNAL_TOKEN_RE.search(right_txt))
                    has_ret_l = bool(RET_TOKEN_RE.search(left_txt))
                    if (has_sig_l and has_ret_r) or (has_sig_r and has_ret_l):
                        sig_expr = left_txt if has_sig_l else right_txt
                        if not (file_has_shift and SHIFT_LAG_RE.search(sig_expr)):
                            ln = node.lineno
                            snip = raw_lines[ln - 1] if 1 <= ln <= n_lines else ""
                            pending_mult_ops.append((ln, sig_expr, snip, filename))

        # Push only non-leaf AST children directly from __dict__.values()
        for val in node.__dict__.values():
            vt = type(val)
            if vt is list_type:
                for item in val:
                    it = type(item)
                    if it not in non_compound and isinstance(item, AST):
                        stack_append(item)
            elif vt not in non_compound and isinstance(val, AST):
                stack_append(val)

    # Resolve deferred variable-dependent checks after single AST pass
    if pending_scaler_calls and scaler_vars:
        for ln, method, chain, arg_txt, snip in pending_scaler_calls:
            if not scaler_vars.isdisjoint(chain) and not _TRAIN_ONLY_RE.search(arg_txt):
                add_finding(
                    "GLOBAL_SCALER_OR_STATS_BEFORE_SPLIT",
                    ln,
                    f"Scaler .{method}() called on unsplit dataset ({arg_txt or 'full series'}) instead of train-only fold.",
                    snip,
                )

    if pending_mult_ops:
        for ln, sig_expr, snip, _ in pending_mult_ops:
            if not shifted_vars or shifted_vars.isdisjoint(_IDENT_RE.findall(sig_expr)):
                add_finding(
                    "SAME_BAR_CLOSE_EXECUTION_LEAK",
                    ln,
                    "Signal/position multiplied directly by current-bar returns without .shift(1) execution lag.",
                    snip,
                )

    # File-level comment-stripped code computed ONCE per file
    stripped_code = _code_without_comments_and_strings(source)

    if pending_static_universes and not PIT_KEYWORDS_RE.search(stripped_code):
        for ln, str_count, snip in pending_static_universes:
            add_finding(
                "SURVIVORSHIP_BIAS_STATIC_UNIVERSE",
                ln,
                f"Static hardcoded universe ({str_count} tickers) with no delisted or point-in-time constituent handling.",
                snip,
            )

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
            "## 3. Remediation Checklist",
            "- Shift signal and execution series by at least 1 bar (`shift(1)`) so decisions only use prior-close information.",
            "- Fit scalers, imputers, and normalizers strictly inside each training fold or causal rolling window.",
            "- Replace backward-fill (`bfill`) and centered rolling windows (`center=True`) with forward-fill and trailing windows.",
            "- Model brokerage, exchange fees, and realistic slippage in out-of-sample walk-forward evaluation (`paper_only: true`).",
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
