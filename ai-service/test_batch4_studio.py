"""
Batch 4 Regression Suite: Document Creation, Format-Specific Studio Editing,
XLSX/DOCX Preservation, PDF Annotation Export & AI Writing Assistant.
"""

import base64
import io
import os
import sys
import unittest
from unittest.mock import patch

import docx
import fitz
import openpyxl
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from config import get_settings  # noqa: E402
from main import app  # noqa: E402
from services.studio_service import (  # noqa: E402
    build_annotated_pdf_bytes,
    build_csv_bytes,
    build_docx_bytes,
    build_pdf_from_html_bytes,
    build_xlsx_bytes,
    inspect_csv_bytes,
    inspect_docx_bytes,
    inspect_pdf_bytes,
    inspect_xlsx_bytes,
)


class _DummyProvider:
    def generate(self, prompt: str, max_tokens: int = 1000, temperature: float = 0.1) -> str:
        return "Improved clear passage preserving factual accuracy."


class Batch4StudioTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        settings = get_settings()
        cls.api_key = settings.AI_SERVICE_API_KEY or "batch4_test_internal_key"
        settings.AI_SERVICE_API_KEY = cls.api_key
        cls.client = TestClient(app)
        cls.headers = {"X-Internal-API-Key": cls.api_key}

    def test_docx_build_inspect_and_unsupported_warnings(self):
        html_in = (
            "<h1>Quarterly Summary</h1>"
            "<p>Revenue grew <strong>18%</strong> with <em>stable</em> costs and <u>verified</u> controls.</p>"
            "<ul><li><p>Item One</p></li><li><p>Item Two</p></li></ul>"
            "<table><tbody><tr><th>Region</th><th>Total</th></tr><tr><td>North</td><td>120</td></tr></tbody></table>"
        )
        raw_docx, plain = build_docx_bytes(html_in, title="Quarterly Summary")
        self.assertTrue(len(raw_docx) > 1000)
        self.assertIn("Quarterly Summary", plain)

        inspected = inspect_docx_bytes(raw_docx)
        self.assertEqual(inspected["editorType"], "richtext")
        self.assertIn("<h1>Quarterly Summary</h1>", inspected["html"])
        self.assertIn("<strong>18%</strong>", inspected["html"])
        self.assertIn("<em>stable</em>", inspected["html"])
        self.assertIn("<table>", inspected["html"])
        self.assertFalse(inspected["hasUnsupportedElements"])

        # Add header text to simulate an unsupported Word header element
        doc_obj = docx.Document(io.BytesIO(raw_docx))
        doc_obj.sections[0].header.paragraphs[0].text = "Confidential Header"
        buf = io.BytesIO()
        doc_obj.save(buf)
        flagged = inspect_docx_bytes(buf.getvalue())
        self.assertTrue(flagged["hasUnsupportedElements"])
        self.assertTrue(any("headers or footers" in w.lower() for w in flagged["warnings"]))

    def test_csv_delimiter_and_bounded_truncation(self):
        csv_raw = "Name;Role;Score\nAlice;Engineer;95\nBob;Analyst;88\nCara;Lead;92\nDan;PM;85\n".encode("utf-8")
        res = inspect_csv_bytes(csv_raw, max_rows=3, max_cols=10)
        self.assertEqual(res["delimiter"], ";")
        self.assertTrue(res["truncated"])
        self.assertEqual(len(res["rows"]), 3)
        self.assertEqual(res["totalRows"], 5)

        out_bytes, out_txt = build_csv_bytes(res["rows"], delimiter=",")
        self.assertIn("Name,Role,Score", out_txt)
        self.assertGreater(len(out_bytes), 10)

    def test_xlsx_multi_sheet_formula_preservation(self):
        wb = openpyxl.Workbook()
        ws1 = wb.active
        ws1.title = "Budget"
        ws1["A1"] = "Item"
        ws1["B1"] = "Amount"
        ws1["A2"] = "Compute"
        ws1["B2"] = 100
        ws1["A3"] = "Storage"
        ws1["B3"] = 50
        ws1["A4"] = "Total"
        ws1["B4"] = "=SUM(B2:B3)"
        ws2 = wb.create_sheet("Notes")
        ws2["A1"] = "Author"
        ws2["B1"] = "Nilay"
        buf = io.BytesIO()
        wb.save(buf)
        wb.close()
        original_bytes = buf.getvalue()

        inspected = inspect_xlsx_bytes(original_bytes)
        self.assertEqual(len(inspected["sheets"]), 2)
        self.assertEqual(inspected["sheets"][0]["formulaCount"], 1)
        self.assertEqual(inspected["sheets"][0]["rows"][3][1], "=SUM(B2:B3)")

        # Edit Compute value from 100 -> 200 while keeping Notes sheet and formula untouched
        edited_sheets = inspected["sheets"]
        edited_sheets[0]["rows"][1][1] = "200"
        updated_bytes, plain_text = build_xlsx_bytes(edited_sheets, preserve_source_bytes=original_bytes)
        self.assertIn("[Notes]", plain_text)

        re_inspected = inspect_xlsx_bytes(updated_bytes)
        self.assertEqual(re_inspected["sheets"][0]["rows"][1][1], "200")
        self.assertEqual(re_inspected["sheets"][0]["rows"][3][1], "=SUM(B2:B3)")
        self.assertEqual(re_inspected["sheets"][1]["rows"][0][1], "Nilay")

    def test_pdf_generation_and_non_destructive_annotations(self):
        pdf_bytes, pages, plain = build_pdf_from_html_bytes("<h1>Audit Report</h1><p>Verified findings page one.</p>", title="Audit")
        self.assertGreaterEqual(pages, 1)
        self.assertIn("Audit Report", plain)
        meta = inspect_pdf_bytes(pdf_bytes)
        self.assertEqual(meta["editorType"], "pdf")
        self.assertGreaterEqual(meta["pageCount"], 1)

        original_copy = bytes(pdf_bytes)
        annotated_bytes = build_annotated_pdf_bytes(
            pdf_bytes,
            [
                {
                    "pageNumber": 1,
                    "type": "highlight",
                    "color": "#FEF08A",
                    "coordinates": {"x": 0.1, "y": 0.1, "width": 0.35, "height": 0.04},
                    "comment": "Important metric",
                    "authorName": "QA Reviewer",
                },
                {
                    "pageNumber": 1,
                    "type": "area",
                    "color": "#BFDBFE",
                    "coordinates": {"x": 0.1, "y": 0.2, "width": 0.5, "height": 0.1},
                    "comment": "Section box",
                },
                {
                    "pageNumber": 1,
                    "type": "text",
                    "color": "#BBF7D0",
                    "coordinates": {"x": 0.6, "y": 0.2, "width": 0.04, "height": 0.03},
                    "comment": "Follow up note",
                },
            ],
        )
        # Original input remains completely untouched; exported copy carries all 3 PDF annotations
        self.assertEqual(pdf_bytes, original_copy)
        check_doc = fitz.open(stream=annotated_bytes, filetype="pdf")
        try:
            annots = list(check_doc[0].annots() or [])
            self.assertEqual(len(annots), 3)
        finally:
            check_doc.close()

    def test_studio_api_endpoints_and_writing_assist(self):
        unauth = self.client.post("/studio/writing-assist", json={"action": "improve", "text": "hello world"})
        self.assertIn(unauth.status_code, (401, 403))

        with patch("services.studio_service.get_ai_provider", return_value=_DummyProvider()):
            resp = self.client.post(
                "/studio/writing-assist",
                headers=self.headers,
                json={"action": "improve", "text": "This draft has rough wording."},
            )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertTrue(body["success"])
        self.assertEqual(body["suggested_text"], "Improved clear passage preserving factual accuracy.")

        build_resp = self.client.post(
            "/studio/build-document",
            headers=self.headers,
            json={
                "target_format": "docx",
                "title": "API Built Doc",
                "html_content": "<h2>Agenda</h2><p>Confirm rollout timeline.</p>",
            },
        )
        self.assertEqual(build_resp.status_code, 200)
        bdata = build_resp.json()
        self.assertTrue(bdata["success"])
        raw = base64.b64decode(bdata["content_base64"])
        insp = inspect_docx_bytes(raw)
        self.assertIn("Agenda", insp["plainText"])


if __name__ == "__main__":
    unittest.main()
