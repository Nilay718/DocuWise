"""Isolated Python regression tests for Batch 3 expanded file formats & active processing stage tracking."""

import csv
import io
import os
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from openpyxl import Workbook
from pptx import Presentation

from services.chunking_service import ChunkingService
from services.text_extractor import TextExtractor
from utils.file_validation import validate_file_signature


class Batch3FormatsTests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.extractor = TextExtractor()
        self.chunker = ChunkingService(max_chunk_size=600, chunk_overlap=80)

    def tearDown(self):
        self.tmpdir.cleanup()

    def _path(self, name: str) -> str:
        return os.path.join(self.tmpdir.name, name)

    def test_markdown_extraction_sections_and_code(self):
        p = self._path("guide.md")
        content = (
            "# Deployment Guide\n\nIntro paragraph.\n\n"
            "- Item one\n- Item two\n\n"
            "## Health Checks\n\n"
            "```bash\ncurl http://localhost:5000/api/health\n```\n"
        )
        with open(p, "w", encoding="utf-8") as f:
            f.write(content)

        ok, err = validate_file_signature(p, "md")
        self.assertTrue(ok, err)

        res = self.extractor.extract(p, "md")
        self.assertEqual(res["page_count"], 2)
        self.assertIn("Deployment Guide", res["metadata"]["headings"])
        self.assertIn("Health Checks", res["metadata"]["headings"])
        self.assertIn("curl http://localhost:5000/api/health", res["text"])
        chunks = self.chunker.chunk_document(res["text"], res["pages"])
        self.assertTrue(any(c["page_number"] == 2 for c in chunks))

    def test_csv_extraction_delimiter_encoding_and_batching(self):
        p = self._path("report.csv")
        rows = ["Region;Revenue;Quarter"]
        for i in range(1, 55):
            rows.append(f"Region_{i};{1000 + i};Q4")
        with open(p, "w", encoding="utf-8-sig") as f:
            f.write("\n".join(rows))

        ok, err = validate_file_signature(p, "csv")
        self.assertTrue(ok, err)

        res = self.extractor.extract(p, "csv")
        self.assertEqual(res["metadata"]["delimiter"], ";")
        self.assertEqual(res["metadata"]["row_count"], 54)
        # 54 rows batched at 40 rows per page -> 2 logical pages
        self.assertEqual(res["page_count"], 2)
        self.assertIn("Region: Region_50 | Revenue: 1050 | Quarter: Q4", res["text"])

    def test_xlsx_extraction_multiple_sheets_and_formula_as_data(self):
        p = self._path("financials.xlsx")
        wb = Workbook()
        ws1 = wb.active
        ws1.title = "Budget"
        ws1.append(["Category", "Amount", "FormulaNote"])
        ws1.append(["Cloud", 4200, "=SUM(B2:B2)"])
        ws1.append([None, None, None])  # Empty row skipped

        ws2 = wb.create_sheet("Hiring")
        ws2.append(["Role", "Headcount"])
        ws2.append(["Engineer", 5])
        wb.save(p)

        ok, err = validate_file_signature(p, "xlsx")
        self.assertTrue(ok, err)

        res = self.extractor.extract(p, "xlsx")
        self.assertEqual(res["metadata"]["sheet_names"], ["Budget", "Hiring"])
        self.assertEqual(res["metadata"]["sheet_count"], 2)
        self.assertIn("[Worksheet: Budget", res["text"])
        self.assertIn("Amount: 4200", res["text"])
        self.assertIn("[Worksheet: Hiring", res["text"])
        self.assertIn("Headcount: 5", res["text"])

    def test_pptx_extraction_slides_tables_and_speaker_notes(self):
        p = self._path("roadmap.pptx")
        prs = Presentation()
        slide1 = prs.slides.add_slide(prs.slide_layouts[1])
        slide1.shapes.title.text = "Q1 Strategy"
        slide1.placeholders[1].text = "Launch Workspace Intelligence"

        slide2 = prs.slides.add_slide(prs.slide_layouts[1])
        slide2.shapes.title.text = "Budget Allocation"
        slide2.placeholders[1].text = "Infra target is 18000 USD"
        table = slide2.shapes.add_table(2, 2, 100, 100, 4000000, 1000000).table
        table.cell(0, 0).text = "Team"
        table.cell(0, 1).text = "Budget"
        table.cell(1, 0).text = "AI"
        table.cell(1, 1).text = "18000 USD"
        slide2.notes_slide.notes_text_frame.text = "Confirm final budget in steering review."
        prs.save(p)

        ok, err = validate_file_signature(p, "pptx")
        self.assertTrue(ok, err)

        res = self.extractor.extract(p, "pptx")
        self.assertEqual(res["page_count"], 2)
        self.assertEqual(res["metadata"]["slide_count"], 2)
        self.assertTrue(res["metadata"]["has_notes"])
        self.assertEqual(res["pages"][0]["page_number"], 1)
        self.assertEqual(res["pages"][1]["page_number"], 2)
        self.assertIn("[Slide 2: Budget Allocation]", res["pages"][1]["text"])
        self.assertIn("Speaker Notes (Slide 2): Confirm final budget", res["pages"][1]["text"])

        chunks = self.chunker.chunk_document(res["text"], res["pages"])
        slide2_chunks = [c for c in chunks if c["page_number"] == 2]
        self.assertTrue(len(slide2_chunks) >= 1)
        self.assertTrue(any("18000 USD" in c["text"] for c in slide2_chunks))

    def test_security_legacy_ppt_macros_traversal_and_malformed_rejected(self):
        # Legacy .ppt blocked cleanly
        ppt_p = self._path("old.ppt")
        with open(ppt_p, "wb") as f:
            f.write(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1legacy")
        ok, err = validate_file_signature(ppt_p, "ppt")
        self.assertFalse(ok)
        self.assertIn(".pptx", err)
        with self.assertRaises(ValueError):
            self.extractor.extract(ppt_p, "ppt")

        # Spoofed xlsx carrying vbaProject.bin macro rejected
        macro_p = self._path("macro.xlsx")
        with zipfile.ZipFile(macro_p, "w") as zf:
            zf.writestr("[Content_Types].xml", "<Types/>")
            zf.writestr("xl/workbook.xml", "<workbook/>")
            zf.writestr("xl/vbaProject.bin", "macro-payload")
        with self.assertRaises(ValueError):
            validate_file_signature(macro_p, "xlsx")

        # Traversal entry inside pptx rejected
        trav_p = self._path("traversal.pptx")
        with zipfile.ZipFile(trav_p, "w") as zf:
            zf.writestr("[Content_Types].xml", "<Types/>")
            zf.writestr("../../evil.txt", "escape")
        with self.assertRaises(ValueError):
            validate_file_signature(trav_p, "pptx")

        # Binary NUL bytes in CSV rejected
        bad_csv = self._path("bad.csv")
        with open(bad_csv, "wb") as f:
            f.write(b"a,b\n1,\x002\n")
        ok_csv, _ = validate_file_signature(bad_csv, "csv")
        self.assertFalse(ok_csv)


if __name__ == "__main__":
    unittest.main(verbosity=2)
