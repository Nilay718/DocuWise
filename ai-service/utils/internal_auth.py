import hmac
from typing import Optional
from fastapi import Header, HTTPException, status
from config import get_settings
from utils.logger import get_logger

logger = get_logger(__name__)


async def verify_internal_api_key(
    x_internal_api_key: Optional[str] = Header(default=None, alias="X-Internal-API-Key")
):
    """Verify internal shared secret header; fail closed if AI_SERVICE_API_KEY is missing or blank."""
    expected_key = (get_settings().AI_SERVICE_API_KEY or "").strip()
    if not expected_key:
        logger.error("AI_SERVICE_API_KEY is missing or blank; rejecting internal request (fail-closed).")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized internal service request"
        )

    if not x_internal_api_key or not hmac.compare_digest(x_internal_api_key.strip(), expected_key):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized internal service request"
        )
