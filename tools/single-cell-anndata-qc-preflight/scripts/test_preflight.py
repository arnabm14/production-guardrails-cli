import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import preflight_auditor as pa  # noqa: E402


class TestPreflightAuditor(unittest.TestCase):
    def test_demo_catches_all_four_categories(self) -> None:
        headers, rows, genes = pa.make_demo_data()
        rep = pa.run_preflight(headers, rows, genes, mode="demo")
        self.assertEqual(rep["status"], "FLAGS_FOUND")
        self.assertTrue(rep["has_blocker"])
        self.assertEqual(rep["donor_and_leakage"]["normalized_overlap_count"], 1)
        self.assertEqual(rep["donor_and_leakage"]["normalized_leak_pairs"][0]["tokens"], ["pt2"])
        self.assertEqual(rep["excel_and_symbols"]["corrupted_date_count"], 3)  # 3-Feb, 1-Mar, 2-Sep
        self.assertEqual(rep["excel_and_symbols"]["legacy_risk_symbol_count"], 3)  # MARCH1, SEPT1, DEC1
        self.assertTrue(rep["batch_and_mito_qc"]["batch_imbalance_flag"])  # B1=7 vs B2=1 -> 7.0x
        self.assertEqual(rep["batch_and_mito_qc"]["high_mito_count"], 2)
        self.assertEqual(rep["batch_and_mito_qc"]["low_gene_count"], 1)

    def test_missing_donor_column_flagged(self) -> None:
        headers = ["cell_id", "split", "batch", "pct_counts_mt", "n_genes_by_counts"]
        rows = [{"cell_id": "C1", "split": "train", "batch": "B1", "pct_counts_mt": "3.0", "n_genes_by_counts": "1200"}]
        rep = pa.run_preflight(headers, rows, [])
        self.assertTrue(rep["donor_and_leakage"]["missing_donor_stratification"])
        self.assertTrue(rep["has_blocker"])

    def test_no_substring_false_positive_donor_ids(self) -> None:
        headers = ["cell_id", "donor_id", "split", "batch", "pct_counts_mt", "n_genes_by_counts"]
        rows = [
            {"cell_id": "C1", "donor_id": "PT20_tum", "split": "train", "batch": "B1", "pct_counts_mt": "4.0", "n_genes_by_counts": "1000"},
            {"cell_id": "C2", "donor_id": "PT100_norm", "split": "train", "batch": "B2", "pct_counts_mt": "5.0", "n_genes_by_counts": "1100"},
            {"cell_id": "C3", "donor_id": "PT2_holdout", "split": "val", "batch": "B1", "pct_counts_mt": "4.5", "n_genes_by_counts": "900"},
            {"cell_id": "C4", "donor_id": "PT10_val", "split": "val", "batch": "B2", "pct_counts_mt": "6.0", "n_genes_by_counts": "950"},
        ]
        rep = pa.run_preflight(headers, rows, ["KRAS", "TP53"])
        self.assertEqual(rep["status"], "PASS")
        self.assertFalse(rep["has_blocker"])
        self.assertEqual(rep["donor_and_leakage"]["exact_overlap_count"], 0)
        self.assertEqual(rep["donor_and_leakage"]["normalized_overlap_count"], 0)

    def test_affix_normalized_overlap_catches_pt2(self) -> None:
        self.assertEqual(pa.normalize_donor_token("PT2_tum"), "pt2")
        self.assertEqual(pa.normalize_donor_token("PT2_holdout"), "pt2")
        self.assertEqual(pa.normalize_donor_token("PT2_norm_rep2"), "pt2")
        self.assertNotEqual(pa.normalize_donor_token("PT20_tum"), pa.normalize_donor_token("PT2_holdout"))

    def test_cli_exports_clean_json_and_md_without_dashes(self) -> None:
        script = Path(__file__).resolve().parent / "preflight_auditor.py"
        with tempfile.TemporaryDirectory() as td:
            out_json = Path(td) / "qc.json"
            out_md = Path(td) / "qc.md"
            proc = subprocess.run(
                [sys.executable, str(script), "--demo", "--out-json", str(out_json), "--out-md", str(out_md)],
                capture_output=True,
                text=True,
                check=True,
            )
            payload = json.loads(proc.stdout)
            self.assertEqual(payload["status"], "FLAGS_FOUND")
            md = out_md.read_text(encoding="utf-8")
            self.assertIn("https://cellgemma-lab.pages.dev/#leak-checker", md)
            self.assertIn("bioshield-live-pubchem-openfda-drug-safety-screener", md)
            self.assertIn("zerostack-production-guardrails-suite-4-skills", md)
            self.assertNotIn("\u2013", md)
            self.assertNotIn("\u2014", md)

    def test_clean_tsv_file_passes(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tsv = Path(td) / "obs.tsv"
            tsv.write_text(
                "cell_id\tdonor_id\tsplit\tbatch\tpct_counts_mt\tn_genes_by_counts\n"
                "C1\tD1\ttrain\tB1\t3.2\t1400\n"
                "C2\tD2\tval\tB2\t4.1\t1550\n",
                encoding="utf-8",
            )
            headers, rows = pa.parse_delimited(tsv)
            rep = pa.run_preflight(headers, rows, ["TP53", "BRCA1"])
            self.assertEqual(rep["status"], "PASS")
            self.assertFalse(rep["has_blocker"])


if __name__ == "__main__":
    unittest.main()
