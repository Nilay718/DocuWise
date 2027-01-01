"""Focused Batch 1 regression tests for /chat/summarize metadata and failure handling."""

import os
import sys
from unittest.mock import AsyncMock, patch

os.environ.setdefault("APP_ENV", "development")
os.environ.setdefault("AI_SERVICE_API_KEY", "test_batch1_internal_key")
os.environ.setdefault("GEMINI_API_KEY", "test_batch1_gemini_key")
os.environ.setdefault("QDRANT_MODE", "local")

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from fastapi.testclient import TestClient  # noqa: E402
from main import app  # noqa: E402

HEADERS = {"X-Internal-API-Key": os.environ["AI_SERVICE_API_KEY"]}


def run():
    client = TestClient(app)

    # 1. Successful summarize includes active provider & model metadata
    with patch(
        "routers.chat.summarization_service.summarize",
        new=AsyncMock(return_value={"summary": "Concise executive summary.", "success": True}),
    ), patch(
        "routers.chat.summarization_service.extract_key_points",
        new=AsyncMock(return_value=["First point", "Second point"]),
    ):
        resp = client.post(
            "/chat/summarize",
            headers=HEADERS,
            json={
                "document_id": "6b351378685bb7269fc20942",
                "text": "Sample agreement covering SLA uptime of 99.9%.",
                "title": "Agreement",
                "max_length": 400,
            },
        )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["success"] is True
    assert body["summary"] == "Concise executive summary."
    assert body["key_points"] == ["First point", "Second point"]
    assert body["provider"] == "gemini"
    assert isinstance(body["model"], str) and len(body["model"]) > 0
    print("  PASSED: 1. /chat/summarize returns summary, key_points, model, and provider metadata")

    # 2. Failed upstream summarize returns 503 with success=False (never caches blank summary)
    with patch(
        "routers.chat.summarization_service.summarize",
        new=AsyncMock(return_value={"summary": "", "success": False, "error": "raw upstream error"}),
    ):
        fail_resp = client.post(
            "/chat/summarize",
            headers=HEADERS,
            json={
                "document_id": "6b351378685bb7269fc20942",
                "text": "Sample text.",
            },
        )
    assert fail_resp.status_code == 503, fail_resp.text
    fail_body = fail_resp.json()
    assert fail_body["success"] is False
    assert fail_body["summary"] == ""
    assert "raw upstream error" not in fail_body["error"]
    print("  PASSED: 2. /chat/summarize fails closed with 503 when summarization_service fails")


if __name__ == "__main__":
    run()
    print("ALL BATCH 1 PYTHON SUMMARIZE TESTS PASSED (2/2)")
