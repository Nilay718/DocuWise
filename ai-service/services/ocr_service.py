import pytesseract
from PIL import Image, ImageEnhance, ImageFilter
import io
from typing import Union, Optional
from utils.logger import get_logger

logger = get_logger(__name__)

class OCRService:
    """Handles OCR processing for scanned documents and images.
    Uses pytesseract with Pillow-based image preprocessing for improved accuracy."""
    
    def __init__(self):
        self._available = None
    
    def is_available(self) -> bool:
        """Check if Tesseract OCR is installed and available."""
        if self._available is None:
            try:
                pytesseract.get_tesseract_version()
                self._available = True
            except Exception:
                self._available = False
                logger.warning("Tesseract OCR is not installed or not found in PATH")
        return self._available
    
    def _load_image(self, image_input: Union[str, bytes, Image.Image]) -> Image.Image:
        """Helper to load image from str, bytes, or PIL Image."""
        if isinstance(image_input, str):
            return Image.open(image_input)
        elif isinstance(image_input, bytes):
            return Image.open(io.BytesIO(image_input))
        elif isinstance(image_input, Image.Image):
            return image_input
        else:
            raise ValueError(f"Unsupported image input type: {type(image_input)}")

    def _setup_tessdata(self) -> str:
        """Setup tessdata path and determine available language."""
        import os
        base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        tessdata_dir = os.path.join(base_dir, 'tessdata')
        if os.path.exists(os.path.join(tessdata_dir, 'hin.traineddata')):
            os.environ['TESSDATA_PREFIX'] = tessdata_dir
            return 'hin+eng'
        return 'eng'

    def get_preprocessing_variants(self, image: Image.Image) -> list:
        """Generate candidate preprocessing variants for OCR quality comparison.
        Avoids destructive 1-bit hard thresholding which damages Devanagari ligatures
        and amplifies paper shadow noise in handwritten documents."""
        from PIL import ImageOps
        
        # Ensure grayscale base
        if image.mode != 'L':
            gray = image.convert('L')
        else:
            gray = image.copy()
            
        # Ensure reasonable resolution for OCR
        width, height = gray.size
        if width < 1200:
            scale = 1200 / width
            gray = gray.resize((int(width * scale), int(height * scale)), Image.LANCZOS)

        variants = []
        
        # Variant 1: Autocontrast - standardizes dynamic range without destroying anti-aliasing
        try:
            v_autocontrast = ImageOps.autocontrast(gray, cutoff=0.5)
            variants.append(('autocontrast', v_autocontrast))
        except Exception:
            pass

        # Variant 2: Contrast enhanced + subtle sharpen
        try:
            enhancer = ImageEnhance.Contrast(gray)
            v_contrast = enhancer.enhance(1.4).filter(ImageFilter.SHARPEN)
            variants.append(('contrast_sharpen', v_contrast))
        except Exception:
            pass

        # Variant 3: Raw grayscale - preserves original scan gradients
        variants.append(('grayscale', gray))

        return variants

    def preprocess_image(self, image: Image.Image) -> Image.Image:
        """Default preprocessing: autocontrast grayscale without hard binarization."""
        from PIL import ImageOps
        if image.mode != 'L':
            image = image.convert('L')
        width, height = image.size
        if width < 1200:
            scale = 1200 / width
            image = image.resize((int(width * scale), int(height * scale)), Image.LANCZOS)
        return ImageOps.autocontrast(image, cutoff=0.5)

    def extract_with_quality(self, image_input: Union[str, bytes, Image.Image], lang: Optional[str] = None) -> dict:
        """Extract text and confidence by evaluating preprocessing variants.
        Keeps the best result based on measurable OCR quality (confidence score & high-confidence word count)."""
        if not self.is_available():
            raise RuntimeError("Tesseract OCR is not available")

        image = self._load_image(image_input)
        default_lang = self._setup_tessdata()
        actual_lang = lang if lang else default_lang

        # PSM 3: Fully automatic page segmentation (handles certificates, seals, headers, multi-columns)
        config = r'--oem 3 --psm 3'

        variants = self.get_preprocessing_variants(image)
        best_result = None
        best_score = -1.0

        for name, prep_img in variants:
            try:
                data = pytesseract.image_to_data(prep_img, lang=actual_lang, config=config, output_type=pytesseract.Output.DICT)
                confs = [int(c) for c in data['conf'] if str(c) != '-1']
                avg_conf = (sum(confs) / len(confs)) if confs else 0.0

                # Reconstruct text from data
                words = [w.strip() for w in data['text'] if w and w.strip()]
                text = pytesseract.image_to_string(prep_img, lang=actual_lang, config=config).strip()

                # Measurable quality score: combination of average confidence and word density
                high_conf_words = sum(1 for c in confs if c >= 60)
                score = avg_conf * 0.7 + (high_conf_words * 0.3)

                result = {
                    'variant': name,
                    'text': text,
                    'confidence': round(avg_conf, 2),
                    'word_count': len(words),
                    'score': score
                }

                # If first variant (autocontrast) is already high quality (>80% confidence), accept immediately
                if avg_conf >= 80.0 and len(words) >= 10:
                    logger.info(f"OCR variant '{name}' selected with confidence {avg_conf:.1f}%")
                    return result

                if score > best_score:
                    best_score = score
                    best_result = result
            except Exception as e:
                logger.warning(f"OCR evaluation failed for variant {name}: {e}")

        if best_result:
            logger.info(f"Best OCR variant '{best_result['variant']}' selected with confidence {best_result['confidence']}%")
            return best_result

        # Fallback to standard preprocess
        prep = self.preprocess_image(image)
        text = pytesseract.image_to_string(prep, lang=actual_lang, config=config)
        return {'variant': 'fallback', 'text': text.strip(), 'confidence': 0.0, 'word_count': len(text.split()), 'score': 0.0}

    def process_image(self, image_input: Union[str, bytes, Image.Image], lang: Optional[str] = None) -> str:
        """Process an image and extract text using OCR."""
        result = self.extract_with_quality(image_input, lang)
        return result['text']

    def process_pdf_page(self, page_image_bytes: bytes, lang: Optional[str] = None) -> str:
        """Process a PDF page image for OCR."""
        return self.process_image(page_image_bytes, lang)

    def get_ocr_confidence(self, image_input: Union[str, bytes, Image.Image], lang: Optional[str] = None) -> float:
        """Get OCR confidence score for an image."""
        if not self.is_available():
            return 0.0
        result = self.extract_with_quality(image_input, lang)
        return result['confidence']
