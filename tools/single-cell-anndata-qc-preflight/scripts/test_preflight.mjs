import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { makeDemoData, normalizeDonorToken, runPreflight } from "./preflight_auditor.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("demo flags all four QC and leakage categories", () => {
  const { headers, rows, genes } = makeDemoData();
  const rep = runPreflight(headers, rows, genes, { mode: "demo" });
  assert.equal(rep.status, "FLAGS_FOUND");
  assert.equal(rep.has_blocker, true);
  assert.equal(rep.donor_and_leakage.normalized_overlap_count, 1);
  assert.deepEqual(rep.donor_and_leakage.normalized_leak_pairs[0].tokens, ["pt2"]);
  assert.equal(rep.excel_and_symbols.corrupted_date_count, 3);
  assert.equal(rep.excel_and_symbols.legacy_risk_symbol_count, 3);
  assert.equal(rep.batch_and_mito_qc.batch_imbalance_flag, true);
  assert.equal(rep.batch_and_mito_qc.high_mito_count, 2);
  assert.equal(rep.batch_and_mito_qc.low_gene_count, 1);
});

test("missing donor_id triggers stratification blocker", () => {
  const rep = runPreflight(
    ["cell_id", "split", "batch", "pct_counts_mt", "n_genes_by_counts"],
    [{ cell_id: "C1", split: "train", batch: "B1", pct_counts_mt: "4.0", n_genes_by_counts: "1200" }],
    []
  );
  assert.equal(rep.donor_and_leakage.missing_donor_stratification, true);
  assert.equal(rep.has_blocker, true);
});

test("affix normalization catches PT2_tum vs PT2_holdout without PT20 false positive", () => {
  assert.equal(normalizeDonorToken("PT2_tum"), "pt2");
  assert.equal(normalizeDonorToken("PT2_holdout"), "pt2");
  assert.notEqual(normalizeDonorToken("PT20_tum"), normalizeDonorToken("PT2_holdout"));

  const rep = runPreflight(
    ["cell_id", "donor_id", "split", "batch", "pct_counts_mt", "n_genes_by_counts"],
    [
      { cell_id: "C1", donor_id: "PT20_tum", split: "train", batch: "B1", pct_counts_mt: "4.0", n_genes_by_counts: "1000" },
      { cell_id: "C2", donor_id: "PT100_norm", split: "train", batch: "B2", pct_counts_mt: "5.0", n_genes_by_counts: "1100" },
      { cell_id: "C3", donor_id: "PT2_holdout", split: "val", batch: "B1", pct_counts_mt: "4.5", n_genes_by_counts: "900" },
      { cell_id: "C4", donor_id: "PT10_val", split: "val", batch: "B2", pct_counts_mt: "6.0", n_genes_by_counts: "950" }
    ],
    ["KRAS", "TP53"]
  );
  assert.equal(rep.status, "PASS");
  assert.equal(rep.donor_and_leakage.normalized_overlap_count, 0);
});

test("CLI writes clean JSON and Markdown funnel report without em/en dashes", () => {
  const td = fs.mkdtempSync(path.join(os.tmpdir(), "cg-preflight-"));
  const outJson = path.join(td, "qc.json");
  const outMd = path.join(td, "qc.md");
  try {
    execFileSync(process.execPath, [path.join(__dirname, "preflight_auditor.mjs"), "--demo", "--out-json", outJson, "--out-md", outMd]);
    const parsed = JSON.parse(fs.readFileSync(outJson, "utf8"));
    const md = fs.readFileSync(outMd, "utf8");
    assert.equal(parsed.status, "FLAGS_FOUND");
    assert.ok(md.includes("https://cellgemma-lab.pages.dev/#leak-checker"));
    assert.ok(md.includes("zerostack-production-guardrails-suite-4-skills"));
    assert.ok(!/[\u2013\u2014]/.test(md));
  } finally {
    fs.rmSync(td, { recursive: true, force: true });
  }
});
