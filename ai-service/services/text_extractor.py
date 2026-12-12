import pymupdf as fitz  # PyMuPDF
from docx import Document as DocxDocument
from pathlib import Path
from typing import Optional
from utils.logger import get_logger

logger = get_logger(__name__)

class TextExtractor:
    """Extracts text from PDF, DOCX, TXT, and image files.
    Uses page-by-page extraction for PDFs to preserve page numbers for citations."""
    
    SCANNED_TEXT_THRESHOLD = 50  # chars per page below which = scanned
    
    def extract(self, file_path: str, file_type: str) -> dict:
        """Main entry point. Routes to appropriate extractor based on file type."""
        try:
            if file_type.lower() == 'pdf':
                return self.extract_from_pdf(file_path)
            elif file_type.lower() == 'docx':
                return self.extract_from_docx(file_path)
            elif file_type.lower() == 'txt':
                return self.extract_from_txt(file_path)
            elif file_type.lower() in ['png', 'jpg', 'jpeg']:
                return self.extract_from_image(file_path)
            else:
                raise ValueError(f"Unsupported file type: {file_type}")
        except Exception as e:
            logger.error(f"Error extracting text from {file_path}: {e}")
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
                    'page_number': page_num + 1,
                    'text': text,
                    'needs_ocr': False,
                    'has_images': len(page.get_images(full=True)) > 0
                }
                
                if len(text) < self.SCANNED_TEXT_THRESHOLD and page_data['has_images']:
                    page_data['needs_ocr'] = True
                    needs_ocr_pages.append(page_num + 1)
                
                if text:
                    all_text.append(text)
                pages.append(page_data)
            
            if doc.metadata:
                metadata = {
                    'title': doc.metadata.get('title', ''),
                    'author': doc.metadata.get('author', ''),
                    'subject': doc.metadata.get('subject', ''),
                    'creator': doc.metadata.get('creator', ''),
                    'producer': doc.metadata.get('producer', ''),
                    'creation_date': doc.metadata.get('creationDate', ''),
                    'modification_date': doc.metadata.get('modDate', ''),
                }
        finally:
            doc.close()
        
        return {
            'text': '\n\n'.join(all_text),
            'pages': pages,
            'page_count': len(pages),
            'metadata': metadata,
            'is_scanned': len(needs_ocr_pages) > len(pages) * 0.5 if pages else False,
            'needs_ocr_pages': needs_ocr_pages
        }
    
    def extract_from_docx(self, file_path: str) -> dict:
        """Extract text from DOCX using python-docx."""
        doc = DocxDocument(file_path)
        
        # We don't have natural pages in DOCX easily, so we treat it as 1 page or chunk by paragraphs
        all_text = []
        for p in doc.paragraphs:
            if p.text.strip():
                all_text.append(p.text.strip())
                
        # Also extract text from tables
        for table in doc.tables:
            for row in table.rows:
                row_text = []
                for cell in row.cells:
                    if cell.text.strip():
                        row_text.append(cell.text.strip())
                if row_text:
                    all_text.append(" | ".join(row_text))

        text = '\n\n'.join(all_text)
        
        metadata = {
            'title': doc.core_properties.title or '',
            'author': doc.core_properties.author or '',
            'created': str(doc.core_properties.created) if doc.core_properties.created else '',
            'modified': str(doc.core_properties.modified) if doc.core_properties.modified else ''
        }
        
        return {
            'text': text,
            'pages': [{'page_number': 1, 'text': text, 'needs_ocr': False, 'has_images': False}],
            'page_count': 1,
            'metadata': metadata,
            'is_scanned': False,
            'needs_ocr_pages': []
        }
    
    def extract_from_txt(self, file_path: str) -> dict:
        """Read text file content."""
        text = ""
        try:
            with open(file_path, 'r', encoding='utf-8') as f:
                text = f.read()
        except UnicodeDecodeError:
            with open(file_path, 'r', encoding='latin-1') as f:
                text = f.read()
                
        return {
            'text': text,
            'pages': [{'page_number': 1, 'text': text, 'needs_ocr': False, 'has_images': False}],
            'page_count': 1,
            'metadata': {},
            'is_scanned': False,
            'needs_ocr_pages': []
        }
    
    def extract_from_image(self, file_path: str) -> dict:
        """Extract text from image file (routes to OCR)."""
        return {
            'text': '',
            'pages': [{'page_number': 1, 'text': '', 'needs_ocr': True, 'has_images': True}],
            'page_count': 1,
            'metadata': {},
            'is_scanned': True,
            'needs_ocr_pages': [1]
        }
    
    def get_pdf_page_as_image(self, file_path: str, page_number: int, dpi: int = 300) -> bytes:
        """Render a PDF page as PNG image bytes for OCR processing."""
        doc = fitz.open(file_path)
        try:
            page = doc[page_number - 1]  # 0-indexed
            mat = fitz.Matrix(dpi/72, dpi/72)
            pix = page.get_pixmap(matrix=mat)
            return pix.tobytes("png")
        finally:
            doc.close()
