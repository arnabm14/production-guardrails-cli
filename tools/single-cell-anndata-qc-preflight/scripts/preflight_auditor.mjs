#!/usr/bin/env node
// Deterministic zero-dependency Node.js parity auditor for single-cell/RNA-seq CSV/TSV cohort tables.
// Strictly Research Use Only (RUO) preclinical bioinformatics software. Not medical advice.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DATE_CORRUPT_PATTERNS = [
  /^\d{1,2}-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/i,
  /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{1,2}$/i
];

const LEGACY_EXCEL_RISK_SYMBOLS = {
  MARCH1: "MARCHF1",
  MARCH2: "MARCHF2",
  SEPT1: "SEPTIN1",
  SEPT2: "SEPTIN2",
  DEC1: "DELEC1 / BHLHE40",
  OCT4: "POU5F1"
};

const AFFIX_RE = /(?:^|[_\.\-\s]+)(?:rep\d*|tech\d*|r\d+|tum|tumor|norm|normal|adj|adjacent|holdout|validation|val|discovery|disc|ext|primary|cohort|ctrl|control|benign|nat|pdac|panc|sample)(?=$|[_\.\-\s]+)/gi;

const DONOR_CANDIDATES = ["donor_id", "patient_id", "subject_id", "donor", "patient", "sample_donor"];
const SPLIT_CANDIDATES = ["split", "fold", "partition", "cohort", "dataset_split"];
const BATCH_CANDIDATES = ["batch", "batch_id", "library", "lane", "run_id", "plate"];
const MT_CANDIDATES = ["pct_counts_mt", "percent.mt", "percent_mt", "mito_pct", "mt_frac"];
const GENE_COUNT_CANDIDATES = ["n_genes_by_counts", "nFeature_RNA", "n_genes", "genes_detected"];

export function normalizeDonorToken(raw) {
  let tok = String(raw || "").trim().toLowerCase().replace(/gsm\d+/g, "");
  let prev = null;
  while (tok !== prev) {
    prev = tok;
    tok = tok.replace(AFFIX_RE, "");
  }
  return tok.replace(/[^a-z0-9]+/g, "");
}

function pickCol(headers, candidates) {
  const map = new Map(headers.map((h) => [h.trim().toLowerCase(), h]));
  for (const c of candidates) {
    if (map.has(c.toLowerCase())) return map.get(c.toLowerCase());
  }
  return null;
}

export function parseDelimited(text, sep = ",") {
  const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (!lines.length) return { headers: [], rows: [] };
  const headers = lines[0].split(sep).map((h) => h.trim().replace(/^"|"$/g, ""));
  const rows = lines.slice(1).map((line) => {
    const parts = line.split(sep).map((v) => v.trim().replace(/^"|"$/g, ""));
    const obj = {};
    headers.forEach((h, i) => { obj[h] = parts[i] ?? ""; });
    return obj;
  });
  return { headers, rows };
}

export function makeDemoData() {
  return {
    headers: ["cell_id", "donor_id", "split", "batch", "pct_counts_mt", "n_genes_by_counts", "histologic_grade"],
    rows: [
      { cell_id: "C01", donor_id: "PT1_norm", split: "train", batch: "B1", pct_counts_mt: "4.2", n_genes_by_counts: "1820", histologic_grade: "2" },
      { cell_id: "C02", donor_id: "PT2_tum", split: "train", batch: "B1", pct_counts_mt: "18.6", n_genes_by_counts: "1450", histologic_grade: "3-Feb" },
      { cell_id: "C03", donor_id: "PT3_tum", split: "train", batch: "B1", pct_counts_mt: "6.1", n_genes_by_counts: "150", histologic_grade: "3" },
      { cell_id: "C04", donor_id: "PT4_tum", split: "train", batch: "B1", pct_counts_mt: "5.5", n_genes_by_counts: "1950", histologic_grade: "2" },
      { cell_id: "C05", donor_id: "PT5_tum", split: "train", batch: "B1", pct_counts_mt: "3.8", n_genes_by_counts: "2100", histologic_grade: "1" },
      { cell_id: "C06", donor_id: "PT6_tum", split: "train", batch: "B1", pct_counts_mt: "7.2", n_genes_by_counts: "1600", histologic_grade: "2" },
      { cell_id: "C07", donor_id: "PT2_holdout", split: "val", batch: "B2", pct_counts_mt: "21.4", n_genes_by_counts: "1320", histologic_grade: "2" },
      { cell_id: "C08", donor_id: "PT20_tum", split: "val", batch: "B1", pct_counts_mt: "4.9", n_genes_by_counts: "2040", histologic_grade: "2" }
    ],
    genes: ["KRAS", "TP53", "MARCH1", "SEPT1", "DEC1", "1-Mar", "2-Sep", "MUC1"]
  };
}

export function runPreflight(headers, rows, genes = [], opts = {}) {
  const mtMax = opts.mtMax ?? 15.0;
  const minGenes = opts.minGenes ?? 200;
  const maxBatchRatio = opts.maxBatchRatio ?? 5.0;
  const mode = opts.mode ?? "audit";

  const dCol = opts.donorCol || pickCol(headers, DONOR_CANDIDATES);
  const sCol = opts.splitCol || pickCol(headers, SPLIT_CANDIDATES);
  const bCol = opts.batchCol || pickCol(headers, BATCH_CANDIDATES);
  const mCol = pickCol(headers, MT_CANDIDATES);
  const gCol = pickCol(headers, GENE_COUNT_CANDIDATES);

  let missingDonorStrat = false;
  let missingDonorVals = 0;
  const exactLeakPairs = [];
  const normLeakPairs = [];
  const exactUnion = new Set();
  const normUnion = new Set();

  if (!dCol) {
    missingDonorStrat = true;
    missingDonorVals = rows.length;
  } else {
    missingDonorVals = rows.filter((r) => !String(r[dCol] || "").trim()).length;
    missingDonorStrat = missingDonorVals > 0;
    if (sCol) {
      const byExact = new Map();
      const byNorm = new Map();
      for (const r of rows) {
        const sp = String(r[sCol] || "").trim().toLowerCase();
        const dv = String(r[dCol] || "").trim();
        if (!sp || !dv) continue;
        if (!byExact.has(sp)) byExact.set(sp, new Set());
        if (!byNorm.has(sp)) byNorm.set(sp, new Set());
        byExact.get(sp).add(dv);
        const nt = normalizeDonorToken(dv);
        if (nt) byNorm.get(sp).add(nt);
      }
      const splits = Array.from(byExact.keys()).sort();
      for (let i = 0; i < splits.length; i += 1) {
        for (let j = i + 1; j < splits.length; j += 1) {
          const a = splits[i];
          const b = splits[j];
          const ovE = Array.from(byExact.get(a)).filter((x) => byExact.get(b).has(x)).sort();
          if (ovE.length) {
            ovE.forEach((x) => exactUnion.add(x));
            exactLeakPairs.push({ split_a: a, split_b: b, donors: ovE.slice(0, 25), count: ovE.length });
          }
          const ovN = Array.from(byNorm.get(a)).filter((x) => byNorm.get(b).has(x)).sort();
          if (ovN.length) {
            ovN.forEach((x) => normUnion.add(x));
            normLeakPairs.push({ split_a: a, split_b: b, tokens: ovN.slice(0, 25), count: ovN.length });
          }
        }
      }
    }
  }

  const corruptedDates = [];
  const legacyMap = new Map();
  const seenDate = new Set();
  rows.forEach((r, idx) => {
    for (const [col, val] of Object.entries(r)) {
      const s = String(val || "").trim();
      if (!s) continue;
      const up = s.toUpperCase();
      if (LEGACY_EXCEL_RISK_SYMBOLS[up]) {
        legacyMap.set(up, LEGACY_EXCEL_RISK_SYMBOLS[up]);
        continue;
      }
      if (DATE_CORRUPT_PATTERNS.some((p) => p.test(s))) {
        const key = `${col}:${s}`;
        if (!seenDate.has(key)) {
          seenDate.add(key);
          corruptedDates.push({ source: `obs.${col}[row ${idx}]`, value: s });
        }
      }
    }
  });
  genes.forEach((g) => {
    const s = String(g || "").trim();
    if (!s) return;
    const up = s.toUpperCase();
    if (LEGACY_EXCEL_RISK_SYMBOLS[up]) {
      legacyMap.set(up, LEGACY_EXCEL_RISK_SYMBOLS[up]);
      return;
    }
    if (DATE_CORRUPT_PATTERNS.some((p) => p.test(s))) {
      const key = `gene:${s}`;
      if (!seenDate.has(key)) {
        seenDate.add(key);
        corruptedDates.push({ source: "genes", value: s });
      }
    }
  });

  const batchCounts = {};
  let batchRatio = 0;
  let batchImbalanceFlag = false;
  if (bCol) {
    for (const r of rows) {
      const k = String(r[bCol] || "").trim() || "MISSING";
      batchCounts[k] = (batchCounts[k] || 0) + 1;
    }
    const vals = Object.entries(batchCounts).filter(([k, v]) => k !== "MISSING" && v > 0).map(([, v]) => v);
    if (vals.length >= 2) {
      batchRatio = Number((Math.max(...vals) / Math.min(...vals)).toFixed(3));
      batchImbalanceFlag = batchRatio > maxBatchRatio;
    }
  }

  let mitoChecked = 0;
  let highMitoCount = 0;
  let maxMitoPct = 0;
  if (mCol) {
    for (const r of rows) {
      const raw = String(r[mCol] || "").trim();
      if (!raw) continue;
      const v = Number(raw);
      if (!Number.isFinite(v)) continue;
      mitoChecked += 1;
      if (v > maxMitoPct) maxMitoPct = v;
      if (v > mtMax) highMitoCount += 1;
    }
  }

  let geneChecked = 0;
  let lowGeneCount = 0;
  if (gCol) {
    for (const r of rows) {
      const raw = String(r[gCol] || "").trim();
      if (!raw) continue;
      const v = Number(raw);
      if (!Number.isFinite(v)) continue;
      geneChecked += 1;
      if (v < minGenes) lowGeneCount += 1;
    }
  }

  const actions = [];
  if (missingDonorStrat) actions.push("Add or populate donor_id/patient_id on every cell row and stratify splits by donor before modeling.");
  if (exactUnion.size > 0 || normUnion.size > 0) actions.push("Remove overlapping donors across train/val/test splits to enforce zero-leakage holdout evaluation.");
  if (corruptedDates.length > 0) actions.push("Restore Excel date-corrupted tokens (e.g., 1-Mar, 2-Sep, 3-Feb) from raw source files before modeling.");
  if (legacyMap.size > 0) actions.push("Standardize spreadsheet-risky legacy HGNC symbols (MARCH1->MARCHF1, SEPT1->SEPTIN1, DEC1->DELEC1/BHLHE40).");
  if (!bCol) actions.push("Add a batch/library identifier column to inspect technical batch structure before integration.");
  if (batchImbalanceFlag) actions.push(`Review batch size imbalance (ratio ${batchRatio}x > ${maxBatchRatio}x) before integration.`);
  if (highMitoCount > 0) actions.push(`Filter or inspect ${highMitoCount} cell(s) exceeding mitochondrial limit ${mtMax}%.`);
  if (lowGeneCount > 0) actions.push(`Filter or inspect ${lowGeneCount} cell(s) below ${minGenes} detected genes.`);
  if (!actions.length) actions.push("All preflight checks passed cleanly; proceed with downstream QC and modeling.");

  const hasBlocker = Boolean(missingDonorStrat || exactUnion.size > 0 || normUnion.size > 0 || corruptedDates.length > 0 || highMitoCount > 0);
  return {
    tool: "single-cell-anndata-qc-preflight",
    version: "1.0.0",
    mode,
    checked_at_utc: new Date().toISOString(),
    disclaimer: "Research Use Only (RUO) preclinical bioinformatics preflight software. Not medical advice.",
    n_rows: rows.length,
    n_genes: genes.length,
    status: actions.length > 1 || hasBlocker || !actions[0].includes("passed cleanly") ? "FLAGS_FOUND" : "PASS",
    has_blocker: hasBlocker,
    donor_and_leakage: {
      donor_col: dCol,
      split_col: sCol,
      missing_donor_stratification: missingDonorStrat,
      missing_donor_values: missingDonorVals,
      exact_leak_pairs: exactLeakPairs,
      normalized_leak_pairs: normLeakPairs,
      exact_overlap_count: exactUnion.size,
      normalized_overlap_count: normUnion.size
    },
    excel_and_symbols: {
      corrupted_date_count: corruptedDates.length,
      corrupted_dates: corruptedDates.slice(0, 30),
      legacy_risk_symbol_count: legacyMap.size,
      legacy_risk_symbols: Array.from(legacyMap.entries()).sort().map(([symbol, recommended_hgnc]) => ({ symbol, recommended_hgnc }))
    },
    batch_and_mito_qc: {
      batch_col: bCol,
      missing_batch_key: !bCol,
      batch_counts: batchCounts,
      batch_imbalance_ratio: batchRatio,
      batch_imbalance_flag: batchImbalanceFlag,
      mito_col: mCol,
      mito_threshold: mtMax,
      mito_checked: mitoChecked,
      high_mito_count: highMitoCount,
      max_mito_pct: Number(maxMitoPct.toFixed(3)),
      gene_count_col: gCol,
      min_genes_threshold: minGenes,
      gene_checked: geneChecked,
      low_gene_count: lowGeneCount
    },
    remediation_actions: actions
  };
}

export function renderMarkdown(report) {
  const lines = [
    "# Single-Cell AnnData & RNA-seq QC Preflight Report",
    "",
    "> **Research Use Only (RUO):** Automated dataset hygiene report. Not medical or clinical advice.",
    "",
    `- **Mode:** \`${report.mode}\` | **Status:** \`${report.status}\` | **Rows:** \`${report.n_rows}\` | **Genes:** \`${report.n_genes}\``,
    `- **Exact donor overlaps:** \`${report.donor_and_leakage.exact_overlap_count}\` | **Normalized overlaps:** \`${report.donor_and_leakage.normalized_overlap_count}\``,
    `- **Corrupted dates:** \`${report.excel_and_symbols.corrupted_date_count}\` | **Legacy risk symbols:** \`${report.excel_and_symbols.legacy_risk_symbol_count}\``,
    `- **Batch ratio:** \`${report.batch_and_mito_qc.batch_imbalance_ratio}x\` | **High MT rows:** \`${report.batch_and_mito_qc.high_mito_count}\` | **Low gene rows:** \`${report.batch_and_mito_qc.low_gene_count}\``,
    "",
    "## Remediation Actions"
  ];
  report.remediation_actions.forEach((a) => lines.push(`- ${a}`));
  lines.push("");
  lines.push("## Next-Step RUO Resources");
  lines.push("- Free zero-upload browser checker: https://cellgemma-lab.pages.dev/#leak-checker");
  lines.push("- BioShield PubChem/openFDA RUO screener ($15 list price): https://www.agensi.io/skills/bioshield-live-pubchem-openfda-drug-safety-screener");
  lines.push("- ZeroStack Production Guardrails Suite (4 skills, $39): https://www.agensi.io/bundles/zerostack-production-guardrails-suite-4-skills");
  lines.push("- 1:1 Pipeline Review (Rs 199 / 30 min, TopMate): https://topmate.io/arnab14/2478561");
  return lines.join("\n") + "\n";
}

function getArg(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : null;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  let headers = [];
  let rows = [];
  let genes = [];
  let mode = "audit";
  if (args.includes("--demo")) {
    ({ headers, rows, genes } = makeDemoData());
    mode = "demo";
  } else {
    const obsPath = getArg(args, "--obs");
    if (!obsPath) {
      console.error("Usage: node preflight_auditor.mjs --demo | --obs <csv/tsv> [--genes <file>] [--out-json <file>] [--out-md <file>]");
      process.exit(2);
    }
    const sep = obsPath.toLowerCase().endsWith(".tsv") || obsPath.toLowerCase().endsWith(".txt") ? "\t" : ",";
    ({ headers, rows } = parseDelimited(fs.readFileSync(obsPath, "utf8"), sep));
    mode = `obs:${path.basename(obsPath)}`;
    const genesPath = getArg(args, "--genes");
    if (genesPath) {
      genes = fs.readFileSync(genesPath, "utf8").split(/[\s,;|]+/).map((s) => s.trim()).filter(Boolean);
    }
  }
  const report = runPreflight(headers, rows, genes, {
    mode,
    mtMax: Number(getArg(args, "--mt-max") || 15.0),
    minGenes: Number(getArg(args, "--min-genes") || 200),
    maxBatchRatio: Number(getArg(args, "--max-batch-ratio") || 5.0)
  });
  const outJson = getArg(args, "--out-json");
  if (outJson) fs.writeFileSync(outJson, JSON.stringify(report, null, 2) + "\n", "utf8");
  const outMd = getArg(args, "--out-md");
  if (outMd) fs.writeFileSync(outMd, renderMarkdown(report), "utf8");
  console.log(JSON.stringify(report, null, 2));
}
