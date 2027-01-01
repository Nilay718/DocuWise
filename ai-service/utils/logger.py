import logging
from config import get_settings

_VALID_LOG_LEVELS = {"CRITICAL", "ERROR", "WARNING", "WARN", "INFO", "DEBUG", "NOTSET"}


def normalize_log_level(raw_level: str | int | None, default: str = "INFO") -> str | int:
    if isinstance(raw_level, int):
        return raw_level
    candidate = str(raw_level or "").strip().upper()
    if candidate in _VALID_LOG_LEVELS:
        return "WARNING" if candidate == "WARN" else candidate
    return default


def setup_logger(name: str):
    settings = get_settings()
    logger = logging.getLogger(name)
    logger.setLevel(normalize_log_level(getattr(settings, "LOG_LEVEL", None)))
    if not logger.handlers:
        ch = logging.StreamHandler()
        formatter = logging.Formatter('%(asctime)s - %(name)s - %(levelname)s - %(message)s')
        ch.setFormatter(formatter)
        logger.addHandler(ch)
    return logger

def get_logger(name: str):
    """Alias for setup_logger for convenience."""
    return setup_logger(name)
