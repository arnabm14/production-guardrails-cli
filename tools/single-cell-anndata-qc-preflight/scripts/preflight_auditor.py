#!/usr/bin/env python3
"""Deterministic single-cell AnnData (.h5ad) and RNA-seq CSV/TSV QC preflight auditor.

Strictly Research Use Only (RUO) preclinical computational bioinformatics software.
Zero third-party packages required for CSV/TSV cohort tables and --demo mode.
Optional `anndata` (or `h5py`) support is used automatically for `.h5ad` inputs.

Checks:
1. Missing donor_id stratification across split columns.
2. Exact and affix-normalized donor/patient leakage across train/val/test/holdout splits.
3. Excel-mangled date strings (e.g., 1-Mar, 2-Sep, 3-Feb) and legacy HGNC risk symbols
   (MARCH1, MARCH2, SEPT1, SEPT2, DEC1, OCT4) with modern HGNC rename guidance.
4. Mitochondrial fraction, low gene-count complexity, missing batch key, and batch imbalance.
"""

from __future__ import annotations

import argparse
import csv
import itertools
import json
import re
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DATE_CORRUPT_PATTERNS = [
    re.compile(r"^\d{1,2}-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$", re.I),
    re.compile(r"^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{1,2}$", re.I),
]

LEGACY_EXCEL_RISK_SYMBOLS = {
    "MARCH1": "MARCHF1",
    "MARCH2": "MARCHF2",
    "SEPT1": "SEPTIN1",
    "SEPT2": "SEPTIN2",
    "DEC1": "DELEC1 / BHLHE40",
    "OCT4": "POU5F1",
}

AFFIX_RE = re.compile(
    r"(?:^|[_\.\-\s]+)(?:rep\d*|tech\d*|r\d+|tum|tumor|norm|normal|adj|adjacent|holdout|validation|val|discovery|disc|ext|primary|cohort|ctrl|control|benign|nat|pdac|panc|sample)(?=$|[_\.\-\s]+)",
    re.I,
)

DONOR_CANDIDATES = ["donor_id", "patient_id", "subject_id", "donor", "patient", "sample_donor"]
SPLIT_CANDIDATES = ["split", "fold", "partition", "cohort", "dataset_split"]
BATCH_CANDIDATES = ["batch", "batch_id", "library", "lane", "run_id", "plate"]
MT_CANDIDATES = ["pct_counts_mt", "percent.mt", "percent_mt", "mito_pct", "mt_frac"]
GENE_COUNT_CANDIDATES = ["n_genes_by_counts", "nFeature_RNA", "n_genes", "genes_detected"]


def pick_col(headers: list[str], candidates: list[str]) -> str | None:
    lower_map = {h.strip().lower(): h for h in headers}
    for cand in candidates:
        if cand.lower() in lower_map:
            return lower_map[cand.lower()]
    return None


def normalize_donor_token(raw: str) -> str:
    tok = str(raw or "").strip().lower()
    tok = re.sub(r"gsm\d+", "", tok)
    prev = None
    while tok != prev:
        prev = tok
        tok = AFFIX_RE.sub("", tok)
    return re.sub(r"[^a-z0-9]+", "", tok)


def parse_delimited(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    sep = "\t" if path.suffix.lower() in {".tsv", ".txt"} else ","
    with path.open("r", encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh, delimiter=sep)
        headers = list(reader.fieldnames or [])
        rows = [{k: (v.strip() if isinstance(v, str) else "") for k, v in r.items() if k is not None} for r in reader]
    return headers, rows


def parse_gene_list(path: Path) -> list[str]:
    text = path.read_text(encoding="utf-8-sig")
    if path.suffix.lower() in {".csv", ".tsv"}:
        sep = "\t" if path.suffix.lower() == ".tsv" else ","
        tokens: list[str] = []
        for line in text.splitlines():
            line = line.strip()
            if not line:
                continue
            parts = [p.strip() for p in line.split(sep) if p.strip()]
            tokens.append(parts[0])
        return tokens
    return [tok.strip() for tok in re.split(r"[\s,;|]+", text) if tok.strip()]


def load_h5ad_tables(path: Path) -> tuple[list[str], list[dict[str, str]], list[str]]:
    """Read obs table and var_names from an .h5ad file using optional anndata/h5py."""
    try:
        import anndata as ad  # type: ignore

        adata = ad.read_h5ad(path, backed="r")
        try:
            obs = adata.obs.reset_index()
            headers = [str(c) for c in obs.columns]
            rows = [{str(c): "" if obs.iloc[i][c] is None else str(obs.iloc[i][c]).strip() for c in obs.columns} for i in range(len(obs))]
            genes = [str(g).strip() for g in adata.var_names.tolist()]
        finally:
            if getattr(adata, "file", None) is not None:
                adata.file.close()
        return headers, rows, genes
    except ImportError as exc:
        raise RuntimeError(
            "Reading binary .h5ad files requires optional `anndata` (`pip install anndata`). "
            "Alternatively export adata.obs and adata.var_names to CSV/TSV and pass --obs and --genes."
        ) from exc


def audit_donor_stratification_and_leakage(
    headers: list[str],
    rows: list[dict[str, str]],
    donor_col: str | None = None,
    split_col: str | None = None,
) -> dict[str, Any]:
    d_col = donor_col or pick_col(headers, DONOR_CANDIDATES)
    s_col = split_col or pick_col(headers, SPLIT_CANDIDATES)
    n_rows = len(rows)
    if d_col is None:
        return {
            "donor_col": None,
            "split_col": s_col,
            "missing_donor_stratification": True,
            "missing_donor_values": n_rows,
            "exact_leak_pairs": [],
            "normalized_leak_pairs": [],
            "exact_overlap_count": 0,
            "normalized_overlap_count": 0,
            "warning": "No donor_id/patient_id column detected; random cell-level splits risk patient leakage.",
        }

    missing_donor_vals = sum(1 for r in rows if not str(r.get(d_col, "")).strip())
    if s_col is None:
        unique_donors = len({str(r.get(d_col, "")).strip() for r in rows if str(r.get(d_col, "")).strip()})
        return {
            "donor_col": d_col,
            "split_col": None,
            "missing_donor_stratification": missing_donor_vals > 0,
            "missing_donor_values": missing_donor_vals,
            "unique_donors": unique_donors,
            "exact_leak_pairs": [],
            "normalized_leak_pairs": [],
            "exact_overlap_count": 0,
            "normalized_overlap_count": 0,
            "warning": "No split/fold column detected; group splits by donor_id before modeling." if n_rows > unique_donors else "",
        }

    by_split_exact: dict[str, set[str]] = defaultdict(set)
    by_split_norm: dict[str, set[str]] = defaultdict(set)
    for r in rows:
        split_name = str(r.get(s_col, "")).strip().lower()
        donor_val = str(r.get(d_col, "")).strip()
        if not split_name or not donor_val:
            continue
        by_split_exact[split_name].add(donor_val)
        norm_tok = normalize_donor_token(donor_val)
        if norm_tok:
            by_split_norm[split_name].add(norm_tok)

    exact_pairs = []
    norm_pairs = []
    exact_union: set[str] = set()
    norm_union: set[str] = set()
    for a, b in itertools.combinations(sorted(by_split_exact.keys()), 2):
        ov_exact = sorted(by_split_exact[a].intersection(by_split_exact[b]))
        if ov_exact:
            exact_union.update(ov_exact)
            exact_pairs.append({"split_a": a, "split_b": b, "donors": ov_exact[:25], "count": len(ov_exact)})
        ov_norm = sorted(by_split_norm[a].intersection(by_split_norm[b]))
        if ov_norm:
            norm_union.update(ov_norm)
            norm_pairs.append({"split_a": a, "split_b": b, "tokens": ov_norm[:25], "count": len(ov_norm)})

    return {
        "donor_col": d_col,
        "split_col": s_col,
        "missing_donor_stratification": missing_donor_vals > 0,
        "missing_donor_values": missing_donor_vals,
        "splits_seen": sorted(by_split_exact.keys()),
        "exact_leak_pairs": exact_pairs,
        "normalized_leak_pairs": norm_pairs,
        "exact_overlap_count": len(exact_union),
        "normalized_overlap_count": len(norm_union),
        "warning": "Missing donor_id values found in stratified rows." if missing_donor_vals > 0 else "",
    }


def scan_excel_dates_and_symbols(rows: list[dict[str, str]], genes: list[str]) -> dict[str, Any]:
    date_hits: list[dict[str, str]] = []
    legacy_hits: dict[str, str] = {}
    seen_date: set[tuple[str, str]] = set()

    for idx, r in enumerate(rows):
        for col, val in r.items():
            s = str(val or "").strip()
            if not s:
                continue
            up = s.upper()
            if up in LEGACY_EXCEL_RISK_SYMBOLS:
                legacy_hits[up] = LEGACY_EXCEL_RISK_SYMBOLS[up]
                continue
            if any(p.match(s) for p in DATE_CORRUPT_PATTERNS):
                key = (col, s)
                if key not in seen_date:
                    seen_date.add(key)
                    date_hits.append({"source": f"obs.{col}[row {idx}]", "value": s})

    for g in genes:
        s = str(g or "").strip()
        if not s:
            continue
        up = s.upper()
        if up in LEGACY_EXCEL_RISK_SYMBOLS:
            legacy_hits[up] = LEGACY_EXCEL_RISK_SYMBOLS[up]
            continue
        if any(p.match(s) for p in DATE_CORRUPT_PATTERNS):
            key = ("gene", s)
            if key not in seen_date:
                seen_date.add(key)
                date_hits.append({"source": "genes", "value": s})

    return {
        "corrupted_date_count": len(date_hits),
        "corrupted_dates": date_hits[:30],
        "legacy_risk_symbol_count": len(legacy_hits),
        "legacy_risk_symbols": [
            {"symbol": sym, "recommended_hgnc": rec} for sym, rec in sorted(legacy_hits.items())
        ],
    }


def audit_batch_and_mito(
    headers: list[str],
    rows: list[dict[str, str]],
    mt_max: float = 15.0,
    min_genes: int = 200,
    max_batch_ratio: float = 5.0,
    batch_col: str | None = None,
) -> dict[str, Any]:
    b_col = batch_col or pick_col(headers, BATCH_CANDIDATES)
    m_col = pick_col(headers, MT_CANDIDATES)
    g_col = pick_col(headers, GENE_COUNT_CANDIDATES)

    batch_counts: dict[str, int] = {}
    batch_ratio = 0.0
    batch_imbalance_flag = False
    if b_col is not None:
        ctr = Counter(str(r.get(b_col, "")).strip() or "MISSING" for r in rows)
        batch_counts = dict(sorted(ctr.items()))
        vals = [v for k, v in batch_counts.items() if k != "MISSING" and v > 0]
        if len(vals) >= 2:
            batch_ratio = round(max(vals) / float(min(vals)), 3)
            batch_imbalance_flag = batch_ratio > max_batch_ratio

    high_mt = 0
    mt_checked = 0
    max_mt = 0.0
    if m_col is not None:
        for r in rows:
            raw = str(r.get(m_col, "")).strip()
            if not raw:
                continue
            try:
                val = float(raw)
            except ValueError:
                continue
            mt_checked += 1
            if val > max_mt:
                max_mt = val
            if val > mt_max:
                high_mt += 1

    low_gene_rows = 0
    gene_checked = 0
    if g_col is not None:
        for r in rows:
            raw = str(r.get(g_col, "")).strip()
            if not raw:
                continue
            try:
                val = float(raw)
            except ValueError:
                continue
            gene_checked += 1
            if val < min_genes:
                low_gene_rows += 1

    return {
        "batch_col": b_col,
        "missing_batch_key": b_col is None,
        "batch_counts": batch_counts,
        "batch_imbalance_ratio": batch_ratio,
        "batch_imbalance_flag": batch_imbalance_flag,
        "mito_col": m_col,
        "mito_threshold": mt_max,
        "mito_checked": mt_checked,
        "high_mito_count": high_mt,
        "max_mito_pct": round(max_mt, 3),
        "gene_count_col": g_col,
        "min_genes_threshold": min_genes,
        "gene_checked": gene_checked,
        "low_gene_count": low_gene_rows,
    }


def make_demo_data() -> tuple[list[str], list[dict[str, str]], list[str]]:
    headers = ["cell_id", "donor_id", "split", "batch", "pct_counts_mt", "n_genes_by_counts", "histologic_grade"]
    rows = [
        {"cell_id": "C01", "donor_id": "PT1_norm", "split": "train", "batch": "B1", "pct_counts_mt": "4.2", "n_genes_by_counts": "1820", "histologic_grade": "2"},
        {"cell_id": "C02", "donor_id": "PT2_tum", "split": "train", "batch": "B1", "pct_counts_mt": "18.6", "n_genes_by_counts": "1450", "histologic_grade": "3-Feb"},
        {"cell_id": "C03", "donor_id": "PT3_tum", "split": "train", "batch": "B1", "pct_counts_mt": "6.1", "n_genes_by_counts": "150", "histologic_grade": "3"},
        {"cell_id": "C04", "donor_id": "PT4_tum", "split": "train", "batch": "B1", "pct_counts_mt": "5.5", "n_genes_by_counts": "1950", "histologic_grade": "2"},
        {"cell_id": "C05", "donor_id": "PT5_tum", "split": "train", "batch": "B1", "pct_counts_mt": "3.8", "n_genes_by_counts": "2100", "histologic_grade": "1"},
        {"cell_id": "C06", "donor_id": "PT6_tum", "split": "train", "batch": "B1", "pct_counts_mt": "7.2", "n_genes_by_counts": "1600", "histologic_grade": "2"},
        {"cell_id": "C07", "donor_id": "PT2_holdout", "split": "val", "batch": "B2", "pct_counts_mt": "21.4", "n_genes_by_counts": "1320", "histologic_grade": "2"},
        {"cell_id": "C08", "donor_id": "PT20_tum", "split": "val", "batch": "B1", "pct_counts_mt": "4.9", "n_genes_by_counts": "2040", "histologic_grade": "2"},
    ]
    genes = ["KRAS", "TP53", "MARCH1", "SEPT1", "DEC1", "1-Mar", "2-Sep", "MUC1"]
    return headers, rows, genes


def run_preflight(
    headers: list[str],
    rows: list[dict[str, str]],
    genes: list[str],
    mode: str = "audit",
    mt_max: float = 15.0,
    min_genes: int = 200,
    max_batch_ratio: float = 5.0,
    donor_col: str | None = None,
    split_col: str | None = None,
    batch_col: str | None = None,
) -> dict[str, Any]:
    leak = audit_donor_stratification_and_leakage(headers, rows, donor_col=donor_col, split_col=split_col)
    excel = scan_excel_dates_and_symbols(rows, genes)
    qc = audit_batch_and_mito(headers, rows, mt_max=mt_max, min_genes=min_genes, max_batch_ratio=max_batch_ratio, batch_col=batch_col)

    actions: list[str] = []
    if leak["missing_donor_stratification"]:
        actions.append("Add or populate donor_id/patient_id on every cell row and stratify splits by donor before modeling.")
    if leak["exact_overlap_count"] > 0 or leak["normalized_overlap_count"] > 0:
        actions.append("Remove overlapping donors across train/val/test splits to enforce zero-leakage holdout evaluation.")
    if excel["corrupted_date_count"] > 0:
        actions.append("Restore Excel date-corrupted tokens (e.g., 1-Mar, 2-Sep, 3-Feb) from raw source files before modeling.")
    if excel["legacy_risk_symbol_count"] > 0:
        actions.append("Standardize spreadsheet-risky legacy HGNC symbols (MARCH1->MARCHF1, SEPT1->SEPTIN1, DEC1->DELEC1/BHLHE40).")
    if qc["missing_batch_key"]:
        actions.append("Add a batch/library identifier column to inspect technical batch structure before integration.")
    if qc["batch_imbalance_flag"]:
        actions.append(f"Review batch size imbalance (ratio {qc['batch_imbalance_ratio']}x > {max_batch_ratio}x) before harmony/integration.")
    if qc["high_mito_count"] > 0:
        actions.append(f"Filter or inspect {qc['high_mito_count']} cell(s) exceeding mitochondrial limit {mt_max}%.")
    if qc["low_gene_count"] > 0:
        actions.append(f"Filter or inspect {qc['low_gene_count']} cell(s) below {min_genes} detected genes.")
    if not actions:
        actions.append("All preflight checks passed cleanly; proceed with downstream QC and modeling.")

    has_blocker = bool(
        leak["missing_donor_stratification"]
        or leak["exact_overlap_count"] > 0
        or leak["normalized_overlap_count"] > 0
        or excel["corrupted_date_count"] > 0
        or qc["high_mito_count"] > 0
    )

    return {
        "tool": "single-cell-anndata-qc-preflight",
        "version": "1.0.0",
        "mode": mode,
        "checked_at_utc": datetime.now(timezone.utc).isoformat(),
        "disclaimer": "Research Use Only (RUO) preclinical bioinformatics preflight software. Not medical advice.",
        "n_rows": len(rows),
        "n_genes": len(genes),
        "status": "FLAGS_FOUND" if len(actions) > 1 or has_blocker or "passed cleanly" not in actions[0] else "PASS",
        "has_blocker": has_blocker,
        "donor_and_leakage": leak,
        "excel_and_symbols": excel,
        "batch_and_mito_qc": qc,
        "remediation_actions": actions,
    }


def render_markdown(report: dict[str, Any]) -> str:
    leak = report["donor_and_leakage"]
    excel = report["excel_and_symbols"]
    qc = report["batch_and_mito_qc"]
    lines = [
        "# Single-Cell AnnData & RNA-seq QC Preflight Report",
        "",
        "> **Research Use Only (RUO):** Automated dataset hygiene report. Not medical or clinical advice.",
        "",
        f"- **Mode:** `{report['mode']}` | **Status:** `{report['status']}` | **Rows:** `{report['n_rows']}` | **Genes:** `{report['n_genes']}`",
        f"- **Timestamp (UTC):** `{report['checked_at_utc']}`",
        "",
        "## 1. Donor Stratification & Split Leakage",
        f"- Donor column: `{leak['donor_col']}` | Split column: `{leak['split_col']}`",
        f"- Missing donor stratification: `{leak['missing_donor_stratification']}` (missing values: `{leak['missing_donor_values']}`)",
        f"- Exact donor overlaps across splits: `{leak['exact_overlap_count']}`",
        f"- Affix-normalized donor overlaps across splits: `{leak['normalized_overlap_count']}`",
        "",
        "## 2. Excel Date Corruption & Legacy HGNC Symbols",
        f"- Corrupted date tokens: `{excel['corrupted_date_count']}`",
        f"- Legacy risk symbols flagged: `{excel['legacy_risk_symbol_count']}`",
    ]
    for sym in excel["legacy_risk_symbols"]:
        lines.append(f"  - `{sym['symbol']}` -> `{sym['recommended_hgnc']}`")
    lines += [
        "",
        "## 3. Batch & Mitochondrial QC",
        f"- Batch column: `{qc['batch_col']}` | Imbalance ratio: `{qc['batch_imbalance_ratio']}x` (flagged: `{qc['batch_imbalance_flag']}`)",
        f"- High mitochondrial rows (> {qc['mito_threshold']}%): `{qc['high_mito_count']}` / `{qc['mito_checked']}` (max `{qc['max_mito_pct']}%`)",
        f"- Low gene-count rows (< {qc['min_genes_threshold']}): `{qc['low_gene_count']}` / `{qc['gene_checked']}`",
        "",
        "## 4. Remediation Actions",
    ]
    for act in report["remediation_actions"]:
        lines.append(f"- {act}")
    lines += [
        "",
        "## Next-Step RUO Resources",
        "- Free zero-upload browser checker: https://cellgemma-lab.pages.dev/#leak-checker",
        "- Compare & sample PDF: https://cellgemma-lab.pages.dev/compare",
        "- BioShield PubChem/openFDA RUO screener ($15 list price): https://www.agensi.io/skills/bioshield-live-pubchem-openfda-drug-safety-screener",
        "- ZeroStack Production Guardrails Suite (4 skills, $39): https://www.agensi.io/bundles/zerostack-production-guardrails-suite-4-skills",
        "- 1:1 Pipeline Review (Rs 199 / 30 min, TopMate): https://topmate.io/arnab14/2478561",
    ]
    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description="Single-cell .h5ad / CSV cohort QC preflight auditor.")
    parser.add_argument("--demo", action="store_true", help="Run built-in synthetic demo catching all 4 flag classes")
    parser.add_argument("--h5ad", type=Path, help="Path to .h5ad file (requires optional anndata package)")
    parser.add_argument("--obs", type=Path, help="Path to cell/sample metadata CSV or TSV")
    parser.add_argument("--genes", type=Path, help="Optional path to gene symbol list (txt/csv/tsv)")
    parser.add_argument("--donor-col", type=str, default=None)
    parser.add_argument("--split-col", type=str, default=None)
    parser.add_argument("--batch-col", type=str, default=None)
    parser.add_argument("--mt-max", type=float, default=15.0)
    parser.add_argument("--min-genes", type=int, default=200)
    parser.add_argument("--max-batch-ratio", type=float, default=5.0)
    parser.add_argument("--out-json", type=Path, default=None)
    parser.add_argument("--out-md", type=Path, default=None)
    args = parser.parse_args()

    if args.demo:
        headers, rows, genes = make_demo_data()
        mode = "demo"
    elif args.h5ad:
        headers, rows, genes = load_h5ad_tables(args.h5ad)
        mode = f"h5ad:{args.h5ad.name}"
    elif args.obs:
        headers, rows = parse_delimited(args.obs)
        genes = parse_gene_list(args.genes) if args.genes else []
        mode = f"obs:{args.obs.name}"
    else:
        parser.error("Provide --demo, --h5ad <file>, or --obs <csv/tsv>.")

    report = run_preflight(
        headers,
        rows,
        genes,
        mode=mode,
        mt_max=args.mt_max,
        min_genes=args.min_genes,
        max_batch_ratio=args.max_batch_ratio,
        donor_col=args.donor_col,
        split_col=args.split_col,
        batch_col=args.batch_col,
    )
    if args.out_json:
        args.out_json.parent.mkdir(parents=True, exist_ok=True)
        args.out_json.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    if args.out_md:
        args.out_md.parent.mkdir(parents=True, exist_ok=True)
        args.out_md.write_text(render_markdown(report), encoding="utf-8")

    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
