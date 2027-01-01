import csv
import io
import re
from pathlib import Path
from typing import Optional

import openpyxl
import pymupdf as fitz  # PyMuPDF
from docx import Document as DocxDocument
from pptx import Presentation

from utils.logger import get_logger

logger = get_logger(__name__)

_MD_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
_MAX_CSV_ROWS = 50000
_CSV_ROWS_PER_PAGE = 40
_MAX_XLSX_ROWS_PER_SHEET = 20000
_XLSX_ROWS_PER_PAGE = 50


def _decode_text_bytes(file_path: str) -> tuple[str, str]:
    """Decode text file safely using UTF-8-SIG, UTF-8, CP1252, or Latin-1 fallback."""
    with open(file_path, "rb") as f:
        raw = f.read()

    for encoding in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
        try:
            return raw.decode(encoding), encoding
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace"), "utf-8-replace"


def _format_cell_value(value) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    text = str(value).strip()
    # Treat formula strings or values strictly as literal data; normalize embedded newlines
    return re.sub(r"\s+", " ", text)


class TextExtractor:
    """Extracts structured text and source references from PDF, DOCX, TXT, MD, CSV, XLSX, PPTX, and images."""

    SCANNED_TEXT_THRESHOLD = 50  # chars per page below which = scanned

    def extract(self, file_path: str, file_type: str) -> dict:
        """Main entry point. Routes to appropriate extractor based on file type."""
        ftype = (file_type or "").strip().lower()
        try:
            if ftype == "pdf":
                return self.extract_from_pdf(file_path)
            if ftype == "docx":
                return self.extract_from_docx(file_path)
            if ftype == "txt":
                return self.extract_from_txt(file_path)
            if ftype == "md":
                return self.extract_from_markdown(file_path)
            if ftype == "csv":
                return self.extract_from_csv(file_path)
            if ftype == "xlsx":
                return self.extract_from_xlsx(file_path)
            if ftype == "pptx":
                return self.extract_from_pptx(file_path)
            if ftype == "ppt":
                raise ValueError(
                    "Legacy binary .ppt format is not safely supported. Convert to .pptx or .pdf before uploading."
                )
            if ftype in ("png", "jpg", "jpeg"):
                return self.extract_from_image(file_path)
            raise ValueError(f"Unsupported file type: {file_type}")
        except Exception as e:
            logger.error(f"Error extracting text from {file_path} ({ftype}): {e}")
            raise

    def extract_from_pdf(self, file_path: str) -> dict:
        """Extract text from PDF using PyMuPDF."""
        doc = fitz.open(file_path)
        pages = []
        needs_ocr_pages = []
        all_text = []
        metadata = {}

        try:
            for page_num in range(len(doc)):
                page = doc[page_num]
                text = page.get_text("text").strip()

                page_data = {
                    "page_number": page_num + 1,
                    "text": text,
                    "needs_ocr": False,
                    "has_images": len(page.get_images(full=True)) > 0,
                }

                if len(text) < self.SCANNED_TEXT_THRESHOLD and page_data["has_images"]:
                    page_data["needs_ocr"] = True
                    needs_ocr_pages.append(page_num + 1)

                if text:
                    all_text.append(text)
                pages.append(page_data)

            if doc.metadata:
                metadata = {
                    "title": doc.metadata.get("title", ""),
                    "author": doc.metadata.get("author", ""),
                    "subject": doc.metadata.get("subject", ""),
                    "creator": doc.metadata.get("creator", ""),
                    "producer": doc.metadata.get("producer", ""),
                    "creation_date": doc.metadata.get("creationDate", ""),
                    "modification_date": doc.metadata.get("modDate", ""),
                }
        finally:
            doc.close()

        return {
            "text": "\n\n".join(all_text),
            "pages": pages,
            "page_count": len(pages),
            "metadata": metadata,
            "is_scanned": len(needs_ocr_pages) > len(pages) * 0.5 if pages else False,
            "needs_ocr_pages": needs_ocr_pages,
        }

    def extract_from_docx(self, file_path: str) -> dict:
        """Extract text from DOCX using python-docx."""
        doc = DocxDocument(file_path)

        all_text = []
        for p in doc.paragraphs:
            if p.text.strip():
                all_text.append(p.text.strip())

        for table in doc.tables:
            for row in table.rows:
                row_text = [cell.text.strip() for cell in row.cells if cell.text.strip()]
                if row_text:
                    all_text.append(" | ".join(row_text))

        text = "\n\n".join(all_text)

        metadata = {
            "title": doc.core_properties.title or "",
            "author": doc.core_properties.author or "",
            "created": str(doc.core_properties.created) if doc.core_properties.created else "",
            "modified": str(doc.core_properties.modified) if doc.core_properties.modified else "",
        }

        return {
            "text": text,
            "pages": [{"page_number": 1, "text": text, "needs_ocr": False, "has_images": False}],
            "page_count": 1,
            "metadata": metadata,
            "is_scanned": False,
            "needs_ocr_pages": [],
        }

    def extract_from_txt(self, file_path: str) -> dict:
        """Read plain text file content."""
        text, encoding = _decode_text_bytes(file_path)
        return {
            "text": text,
            "pages": [{"page_number": 1, "text": text, "needs_ocr": False, "has_images": False}],
            "page_count": 1,
            "metadata": {"encoding": encoding},
            "is_scanned": False,
            "needs_ocr_pages": [],
        }

    def extract_from_markdown(self, file_path: str) -> dict:
        """Extract Markdown preserving headings, paragraphs, lists, code blocks, and logical sections."""
        raw_text, encoding = _decode_text_bytes(file_path)
        normalized = raw_text.replace("\r\n", "\n").replace("\r", "\n")

        headings = []
        sections = []
        current_title = ""
        current_lines = []
        in_code_fence = False

        for line in normalized.split("\n"):
            stripped = line.strip()
            if stripped.startswith("```") or stripped.startswith("~~~"):
                in_code_fence = not in_code_fence
                current_lines.append(line)
                continue

            if not in_code_fence:
                match = _MD_HEADING_RE.match(stripped)
                if match:
                    heading_level = len(match.group(1))
                    heading_text = match.group(2).strip()
                    if heading_text:
                        headings.append({"level": heading_level, "text": heading_text})
                        if current_lines and any(l.strip() for l in current_lines):
                            sections.append({
                                "title": current_title,
                                "text": "\n".join(current_lines).strip(),
                            })
                            current_lines = []
                        current_title = heading_text
                        current_lines.append(f"[Section: {heading_text}]")
                        continue

            current_lines.append(line)

        if current_lines and any(l.strip() for l in current_lines):
            sections.append({
                "title": current_title,
                "text": "\n".join(current_lines).strip(),
            })

        if not sections:
            sections = [{"title": "", "text": normalized.strip()}]

        pages = []
        for idx, sec in enumerate(sections, start=1):
            sec_text = sec["text"]
            if sec_text:
                pages.append({
                    "page_number": idx,
                    "text": sec_text,
                    "needs_ocr": False,
                    "has_images": False,
                    "section_title": sec["title"] or f"Section {idx}",
                })

        if not pages:
            pages = [{"page_number": 1, "text": normalized.strip(), "needs_ocr": False, "has_images": False}]

        full_text = "\n\n".join(p["text"] for p in pages if p.get("text"))
        first_h1 = next((h["text"] for h in headings if h["level"] == 1), None)
        first_heading = first_h1 or (headings[0]["text"] if headings else "")

        return {
            "text": full_text,
            "pages": pages,
            "page_count": len(pages),
            "metadata": {
                "title": first_heading,
                "headings": [h["text"] for h in headings[:50]],
                "heading_count": len(headings),
                "section_count": len(pages),
                "encoding": encoding,
            },
            "is_scanned": False,
            "needs_ocr_pages": [],
        }

    def extract_from_csv(self, file_path: str) -> dict:
        """Extract structured CSV rows in bounded logical pages with dialect and encoding detection."""
        raw_text, encoding = _decode_text_bytes(file_path)
        stripped = raw_text.strip()
        if not stripped:
            return {
                "text": "",
                "pages": [{"page_number": 1, "text": "", "needs_ocr": False, "has_images": False}],
                "page_count": 1,
                "metadata": {"columns": [], "column_count": 0, "row_count": 0, "encoding": encoding},
                "is_scanned": False,
                "needs_ocr_pages": [],
            }

        sample = raw_text[:8192]
        delimiter = ","
        try:
            dialect = csv.Sniffer().sniff(sample, delimiters=[",", ";", "\t", "|"])
            delimiter = dialect.delimiter
        except csv.Error:
            first_line = raw_text.splitlines()[0] if raw_text.splitlines() else ""
            for cand in (",", ";", "\t", "|"):
                if cand in first_line:
                    delimiter = cand
                    break

        reader = csv.reader(io.StringIO(raw_text), delimiter=delimiter)
        rows = []
        truncated = False
        try:
            for row in reader:
                if any(cell.strip() for cell in row):
                    rows.append([cell.strip() for cell in row])
                if len(rows) > _MAX_CSV_ROWS:
                    truncated = True
                    break
        except csv.Error as exc:
            raise ValueError(f"Malformed CSV content: {exc}") from exc

        if not rows:
            return {
                "text": "",
                "pages": [{"page_number": 1, "text": "", "needs_ocr": False, "has_images": False}],
                "page_count": 1,
                "metadata": {"columns": [], "column_count": 0, "row_count": 0, "delimiter": delimiter, "encoding": encoding},
                "is_scanned": False,
                "needs_ocr_pages": [],
            }

        headers = [h if h else f"Column_{i + 1}" for i, h in enumerate(rows[0])]
        data_rows = rows[1:] if len(rows) > 1 else []
        formatted_rows = []
        for row_num, row in enumerate(data_rows, start=1):
            pairs = []
            for col_idx, val in enumerate(row):
                if not val:
                    continue
                col_name = headers[col_idx] if col_idx < len(headers) else f"Column_{col_idx + 1}"
                pairs.append(f"{col_name}: {val}")
            if pairs:
                formatted_rows.append(f"Row {row_num}: " + " | ".join(pairs))

        header_banner = f"[CSV Columns ({len(headers)}): {', '.join(headers)}]"
        pages = []
        if not formatted_rows:
            pages.append({
                "page_number": 1,
                "text": header_banner,
                "needs_ocr": False,
                "has_images": False,
            })
        else:
            for page_idx, offset in enumerate(range(0, len(formatted_rows), _CSV_ROWS_PER_PAGE), start=1):
                batch = formatted_rows[offset:offset + _CSV_ROWS_PER_PAGE]
                row_start = offset + 1
                row_end = offset + len(batch)
                page_text = f"{header_banner}\n[Rows {row_start}-{row_end}]\n" + "\n".join(batch)
                pages.append({
                    "page_number": page_idx,
                    "text": page_text,
                    "needs_ocr": False,
                    "has_images": False,
                })

        return {
            "text": "\n\n".join(p["text"] for p in pages),
            "pages": pages,
            "page_count": len(pages),
            "metadata": {
                "columns": headers[:100],
                "column_count": len(headers),
                "row_count": len(data_rows),
                "delimiter": delimiter,
                "encoding": encoding,
                "csv_truncated": truncated,
            },
            "is_scanned": False,
            "needs_ocr_pages": [],
        }

    def extract_from_xlsx(self, file_path: str) -> dict:
        """Extract worksheets and cell values safely as data (never evaluating formulas or macros)."""
        wb = openpyxl.load_workbook(file_path, read_only=True, data_only=True)
        pages = []
        sheet_names = list(wb.sheetnames)
        total_rows = 0
        truncated = False
        logical_page = 1

        try:
            for sheet_name in sheet_names:
                ws = wb[sheet_name]
                raw_rows = []
                row_count = 0
                for row in ws.iter_rows(values_only=True):
                    cleaned = [_format_cell_value(cell) for cell in row]
                    # Trim trailing empty cells
                    while cleaned and cleaned[-1] == "":
                        cleaned.pop()
                    if any(cleaned):
                        raw_rows.append(cleaned)
                        row_count += 1
                    if row_count >= _MAX_XLSX_ROWS_PER_SHEET:
                        truncated = True
                        break

                if not raw_rows:
                    continue

                total_rows += len(raw_rows)
                headers = [h if h else f"Col_{i + 1}" for i, h in enumerate(raw_rows[0])]
                body_rows = raw_rows[1:]
                row_lines = []

                if body_rows:
                    for r_idx, row in enumerate(body_rows, start=2):
                        pairs = []
                        for c_idx, val in enumerate(row):
                            if not val:
                                continue
                            col_label = headers[c_idx] if c_idx < len(headers) else f"Col_{c_idx + 1}"
                            pairs.append(f"{col_label}: {val}")
                        if pairs:
                            row_lines.append(f"Row {r_idx}: " + " | ".join(pairs))

                sheet_header = f"[Worksheet: {sheet_name} | Columns: {', '.join(headers)}]"
                if not row_lines:
                    pages.append({
                        "page_number": logical_page,
                        "text": sheet_header,
                        "needs_ocr": False,
                        "has_images": False,
                        "sheet_name": sheet_name,
                    })
                    logical_page += 1
                else:
                    for offset in range(0, len(row_lines), _XLSX_ROWS_PER_PAGE):
                        batch = row_lines[offset:offset + _XLSX_ROWS_PER_PAGE]
                        block_text = f"{sheet_header}\n" + "\n".join(batch)
                        pages.append({
                            "page_number": logical_page,
                            "text": block_text,
                            "needs_ocr": False,
                            "has_images": False,
                            "sheet_name": sheet_name,
                        })
                        logical_page += 1

            if not pages:
                pages.append({
                    "page_number": 1,
                    "text": f"[Workbook sheets: {', '.join(sheet_names)}] (No populated cells)",
                    "needs_ocr": False,
                    "has_images": False,
                })
        finally:
            wb.close()

        return {
            "text": "\n\n".join(p["text"] for p in pages),
            "pages": pages,
            "page_count": len(pages),
            "metadata": {
                "sheet_names": sheet_names,
                "sheet_count": len(sheet_names),
                "total_rows": total_rows,
                "xlsx_truncated": truncated,
            },
            "is_scanned": False,
            "needs_ocr_pages": [],
        }

    def extract_from_pptx(self, file_path: str) -> dict:
        """Extract slides, titles, bullets, tables, and speaker notes preserving exact slide numbers."""
        prs = Presentation(file_path)
        pages = []
        slide_titles = []
        has_notes = False

        for slide_idx, slide in enumerate(prs.slides, start=1):
            parts = []
            title_text = ""
            if slide.shapes.title and getattr(slide.shapes.title, "text", None):
                title_text = slide.shapes.title.text.strip()
            if title_text:
                slide_titles.append(title_text)
                parts.append(f"[Slide {slide_idx}: {title_text}]")
            else:
                parts.append(f"[Slide {slide_idx}]")

            for shape in slide.shapes:
                if shape == slide.shapes.title:
                    continue
                if getattr(shape, "has_text_frame", False) and shape.text_frame:
                    for para in shape.text_frame.paragraphs:
                        txt = (para.text or "").strip()
                        if txt:
                            level = getattr(para, "level", 0) or 0
                            prefix = ("  " * min(level, 4)) + "- " if level > 0 else ""
                            parts.append(f"{prefix}{txt}")
                elif getattr(shape, "has_table", False) and shape.table:
                    for row in shape.table.rows:
                        row_cells = [re.sub(r"\s+", " ", c.text.strip()) for c in row.cells if c.text and c.text.strip()]
                        if row_cells:
                            parts.append(" | ".join(row_cells))

            if getattr(slide, "has_notes_slide", False) and slide.notes_slide:
                notes_tf = getattr(slide.notes_slide, "notes_text_frame", None)
                notes_text = (notes_tf.text or "").strip() if notes_tf else ""
                if notes_text:
                    has_notes = True
                    parts.append(f"Speaker Notes (Slide {slide_idx}): {notes_text}")

            slide_text = "\n".join(parts).strip()
            pages.append({
                "page_number": slide_idx,
                "text": slide_text,
                "needs_ocr": False,
                "has_images": False,
                "slide_number": slide_idx,
                "slide_title": title_text,
            })

        if not pages:
            pages.append({
                "page_number": 1,
                "text": "[Empty presentation]",
                "needs_ocr": False,
                "has_images": False,
            })

        core = getattr(prs, "core_properties", None)
        metadata = {
            "title": (core.title or "") if core else "",
            "author": (core.author or "") if core else "",
            "slide_count": len(prs.slides),
            "slide_titles": slide_titles[:50],
            "has_notes": has_notes,
        }

        return {
            "text": "\n\n".join(p["text"] for p in pages if p.get("text")),
            "pages": pages,
            "page_count": len(pages),
            "metadata": metadata,
            "is_scanned": False,
            "needs_ocr_pages": [],
        }

    def extract_from_image(self, file_path: str) -> dict:
        """Extract text from image file (routes to OCR)."""
        return {
            "text": "",
            "pages": [{"page_number": 1, "text": "", "needs_ocr": True, "has_images": True}],
            "page_count": 1,
            "metadata": {},
            "is_scanned": True,
            "needs_ocr_pages": [1],
        }

    def get_pdf_page_as_image(self, file_path: str, page_number: int, dpi: int = 300) -> bytes:
        """Render a PDF page as PNG image bytes for OCR processing."""
        doc = fitz.open(file_path)
        try:
            page = doc[page_number - 1]
            mat = fitz.Matrix(dpi / 72, dpi / 72)
            pix = page.get_pixmap(matrix=mat)
            return pix.tobytes("png")
        finally:
            doc.close()
