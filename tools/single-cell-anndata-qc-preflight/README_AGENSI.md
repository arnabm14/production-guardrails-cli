# Single-Cell AnnData & RNA-seq QC Preflight - Agensi.io Free Listing Guide

Free (`$0`) organic lead-magnet skill package ready for **https://www.agensi.io/sell**.

## 1. Copy-Paste Marketplace Listing Fields (`agensi.io/sell`)

- **Skill Name:** `Single-Cell AnnData & RNA-seq QC Preflight`
- **Slug:** `single-cell-anndata-qc-preflight`
- **Category:** `Bioinformatics / Data Quality / Life Sciences`
- **Price:** `$0` (Free)
- **One-Line Tagline (<= 90 chars):**
  `Catch h5ad/CSV donor leakage, Excel gene bugs, and MT/batch QC flags before modeling.`
- **Tags:** `bioinformatics, single-cell, anndata, h5ad, rna-seq, qc, data-leakage, genomics, ruo`

## 2. Marketplace Description (Copy-Paste)

**Single-Cell AnnData & RNA-seq QC Preflight** gives researchers and computational biology teams a fast, deterministic Python and Node.js intake audit before running differential expression, survival, clustering, or predictive modeling.

Zero third-party installs are required for CSV/TSV audits (pure Python 3.10+ stdlib and Node.js 18+ stdlib), with optional `anndata` / `h5py` reading for `.h5ad` files.

### Four Deterministic Checks Included
1. **Missing `donor_id` stratification:** Warns when cell-level metadata splits data (`train`/`val`/`test`) without a donor/patient column, preventing silent cell-level pseudo-replication.
2. **Patient train/val/test leakage:** Flags exact donor ID collisions and affix-normalized overlaps (such as `PT2_tum` vs `PT2_holdout` matching `pt2`) while keeping distinct numeric IDs (`PT20` vs `PT2`) clean.
3. **Excel-mangled gene symbols & date corruption:** Catches auto-formatted date strings (`1-Mar`, `2-Sep`, `3-Feb`, `1-Dec`, `4-Oct`) and flags spreadsheet-risky legacy HGNC symbols (`MARCH1`, `MARCH2`, `SEPT1`, `SEPT2`, `DEC1`, `OCT4`) with modern HGNC rename guidance (`MARCHF1`, `SEPTIN1`, `POU5F1`, etc.).
4. **Batch & mitochondrial QC flags:** Checks `pct_counts_mt` / `percent.mt` (default `<= 15%`), low `n_genes_by_counts` (default `>= 200`), missing `batch` keys, and batch cell-count imbalance ratios (`> 5.0x`).

### Go Further With CellGemma & ZeroStack
- **Free zero-upload browser checker (instant `.md` / `.json` report):** https://cellgemma-lab.pages.dev/#leak-checker
- **Side-by-side audit comparison & Sample PDF:** https://cellgemma-lab.pages.dev/compare
- **BioShield (Live PubChem & openFDA RUO drug safety screener, $15 list price on Agensi.io):** https://www.agensi.io/skills/bioshield-live-pubchem-openfda-drug-safety-screener
- **ZeroStack Production Guardrails Suite (4-skill bundle, $39 on Agensi.io):** https://www.agensi.io/bundles/zerostack-production-guardrails-suite-4-skills
- **1:1 Pipeline Review (Rs 199 / 30 min on TopMate):** https://topmate.io/arnab14/2478561

Strictly Research Use Only (RUO) preclinical bioinformatics software. Not medical or clinical advice.

## 3. Five Demo Prompts

1. `Run python scripts/preflight_auditor.py --demo and summarize every blocker before I train a classifier.`
2. `Audit cohort_obs.csv with preflight_auditor.mjs to verify there is zero donor leakage between train and val splits.`
3. `Scan gene_symbols.txt for Excel-corrupted dates like 1-Mar or legacy symbols like MARCH1, SEPT1, and DEC1.`
4. `Check dataset.h5ad with --mt-max 15 and --min-genes 200 for high mitochondrial cells and batch imbalance.`
5. `Export both qc_report.json and qc_report.md so I can attach the preflight receipt to my experiment log.`

## 4. Package Contents & Verification Checklist

- `SKILL.md` - Main skill contract & deterministic 5-step execution order
- `README_AGENSI.md` - This free listing copy & upload guide
- `scripts/preflight_auditor.py` - Python 3.10+ stdlib CSV/TSV auditor + optional `.h5ad` reader + `--demo`
- `scripts/preflight_auditor.mjs` - Zero-dependency Node.js 18+ CSV/TSV parity auditor + `--demo`
- `scripts/test_preflight.py` - Python `unittest` suite
- `scripts/test_preflight.mjs` - Node `node --test` suite

Pre-upload hygiene:
- [x] Zero `__pycache__` or `.pyc` files in zip
- [x] Zero API keys, tokens, or private patient data
- [x] Zero em/en dashes
- [x] Zero buzzword filler
- [x] 100% passing Python and Node unit tests
- [x] Explicit RUO disclaimer and funnel links
