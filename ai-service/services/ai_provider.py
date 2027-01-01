import random
import re
import time
from typing import Any, Optional

from google import genai
from google.genai import types
from groq import Groq
import httpx
from config import get_settings
from utils.logger import get_logger

logger = get_logger(__name__)


class AIProviderError(RuntimeError):
    """Structured AI provider failure with safe HTTP taxonomy."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int = 503,
        error_code: str = "AI_PROVIDER_UNAVAILABLE",
        retryable: bool = True,
        retry_after: Optional[int] = None,
    ):
        super().__init__(message)
        self.status_code = status_code
        self.error_code = error_code
        self.retryable = retryable
        self.retry_after = retry_after


class AIEmptyResponseError(AIProviderError):
    """Raised when an upstream LLM returns an empty, None, or blocked response."""

    def __init__(self, message: str = "AI provider returned an empty response"):
        super().__init__(
            message,
            status_code=502,
            error_code="AI_EMPTY_RESPONSE",
            retryable=True,
        )


def extract_provider_error_details(exc: Exception) -> tuple[str, int, bool, Optional[int], str]:
    """Classify provider exceptions into (error_code, status_code, retryable, retry_after_sec, safe_message)."""
    if isinstance(exc, AIProviderError):
        return (
            exc.error_code,
            exc.status_code,
            exc.retryable,
            exc.retry_after,
            str(exc) or "The AI service encountered an error. Please try again.",
        )

    msg = str(exc) or ""
    msg_lower = msg.lower()
    exc_name = type(exc).__name__.lower()

    retry_after: Optional[int] = None
    retry_match = re.search(
        r"(?:retry[_\s-]*(?:after|in|delay)\D{0,10})(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)?",
        msg_lower,
    )
    if retry_match:
        try:
            retry_after = max(1, min(60, int(round(float(retry_match.group(1))))))
        except (TypeError, ValueError):
            retry_after = None

    # Check HTTP response / headers if exposed by SDK exceptions
    resp = getattr(exc, "response", None)
    status_hint = getattr(exc, "status_code", None) or getattr(exc, "code", None)
    if status_hint is None and resp is not None:
        status_hint = getattr(resp, "status_code", None)
    if retry_after is None and resp is not None:
        headers = getattr(resp, "headers", None)
        if headers and hasattr(headers, "get"):
            ra_raw = headers.get("retry-after") or headers.get("Retry-After")
            if ra_raw and str(ra_raw).strip().isdigit():
                retry_after = max(1, min(60, int(str(ra_raw).strip())))

    if (
        isinstance(exc, TimeoutError)
        or "timeout" in exc_name
        or status_hint == 504
        or any(tok in msg_lower for tok in ("timeout", "timed out", "deadline", "504"))
    ):
        return (
            "AI_PROVIDER_TIMEOUT",
            504,
            True,
            retry_after,
            "The AI service timed out while generating a response. Please try again.",
        )

    if (
        status_hint == 429
        or "ratelimit" in exc_name
        or any(tok in msg_lower for tok in ("429", "resource_exhausted", "rate limit", "too many requests", "quota"))
    ):
        return (
            "AI_RATE_LIMITED",
            429,
            True,
            retry_after or 5,
            "The AI service is receiving too many requests right now. Please wait a moment and try again.",
        )

    if (
        status_hint in (500, 502, 503)
        or "servererror" in exc_name
        or "apierror" in exc_name
        or "connecterror" in exc_name
        or any(tok in msg_lower for tok in ("503", "502", "500", "unavailable", "high demand", "api_key", "connection"))
    ):
        return (
            "AI_PROVIDER_UNAVAILABLE",
            503,
            True,
            retry_after,
            "The AI service is temporarily unavailable. Please try again in a moment.",
        )

    return (
        "AI_PROCESSING_ERROR",
        500,
        True,
        None,
        "Unable to process your AI request right now. Please try again.",
    )


def _compute_backoff_delay(attempt: int, retry_after: Optional[int] = None, base_delay: float = 0.6, max_delay: float = 8.0) -> float:
    if retry_after is not None and retry_after > 0:
        return min(float(retry_after), max_delay)
    exp = base_delay * (2 ** max(0, attempt))
    jitter = random.uniform(0.0, 0.35)
    return min(max_delay, exp + jitter)


def _extract_usage_tokens(response: Any) -> Optional[dict[str, int]]:
    usage = getattr(response, "usage_metadata", None) or getattr(response, "usage", None)
    if not usage:
        return None
    prompt_t = getattr(usage, "prompt_token_count", None)
    if prompt_t is None:
        prompt_t = getattr(usage, "prompt_tokens", None)
    cand_t = getattr(usage, "candidates_token_count", None)
    if cand_t is None:
        cand_t = getattr(usage, "completion_tokens", None)
    total_t = getattr(usage, "total_token_count", None)
    if total_t is None:
        total_t = getattr(usage, "total_tokens", None)
    if prompt_t is None and cand_t is None and total_t is None:
        return None
    out: dict[str, int] = {}
    if isinstance(prompt_t, int):
        out["prompt_tokens"] = prompt_t
    if isinstance(cand_t, int):
        out["candidates_tokens"] = cand_t
    if isinstance(total_t, int):
        out["total_tokens"] = total_t
    elif "prompt_tokens" in out or "candidates_tokens" in out:
        out["total_tokens"] = out.get("prompt_tokens", 0) + out.get("candidates_tokens", 0)
    return out


class AIProvider:
    """Base class for AI Providers."""

    def __init__(self):
        self.last_usage_meta: Optional[dict[str, Any]] = None

    def generate(self, prompt: str, max_tokens: int = 1000, temperature: float = 0.1) -> str:
        raise NotImplementedError

    def generate_with_meta(self, prompt: str, max_tokens: int = 1000, temperature: float = 0.1) -> dict[str, Any]:
        started = time.time()
        text = self.generate(prompt, max_tokens=max_tokens, temperature=temperature)
        if not isinstance(text, str) or not text.strip():
            raise AIEmptyResponseError()
        meta = dict(self.last_usage_meta) if isinstance(self.last_usage_meta, dict) else {}
        return {
            "text": text,
            "token_usage": meta.get("token_usage"),
            "retry_count": int(meta.get("retry_count", 0)),
            "latency_ms": int(meta.get("latency_ms", round((time.time() - started) * 1000))),
        }


class GeminiProvider(AIProvider):
    # Healthy 12.5-24.1s RAG responses need >20s headroom; 2 bounded attempts cap worst case ~73s.
    HTTP_TIMEOUT_MS = 35000
    MAX_RETRY_ATTEMPTS = 2

    def __init__(
        self,
        api_key: str,
        model: str,
        http_timeout_ms: int = None,
        max_retry_attempts: int = None,
    ):
        super().__init__()
        timeout_ms = int(http_timeout_ms) if http_timeout_ms is not None else self.HTTP_TIMEOUT_MS
        retry_attempts = int(max_retry_attempts) if max_retry_attempts is not None else self.MAX_RETRY_ATTEMPTS
        self.max_attempts = max(1, min(3, retry_attempts))
        self.http_options = types.HttpOptions(
            timeout=timeout_ms,
            retry_options=types.HttpRetryOptions(
                attempts=retry_attempts,
                initial_delay=1.0,
                max_delay=3.0,
            ),
        )
        self.client = genai.Client(api_key=api_key, http_options=self.http_options)
        self.model = model

    def generate_with_meta(self, prompt: str, max_tokens: int = 1000, temperature: float = 0.1) -> dict[str, Any]:
        started = time.time()
        last_exc: Optional[Exception] = None
        for attempt in range(self.max_attempts):
            try:
                response = self.client.models.generate_content(
                    model=self.model,
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        max_output_tokens=max_tokens,
                        temperature=temperature,
                    ),
                )
                text = getattr(response, "text", None)
                if not isinstance(text, str) or not text.strip():
                    raise AIEmptyResponseError("Gemini returned an empty or filtered response")
                token_usage = _extract_usage_tokens(response)
                meta = {
                    "text": text,
                    "token_usage": token_usage,
                    "retry_count": attempt,
                    "latency_ms": int((time.time() - started) * 1000),
                }
                self.last_usage_meta = {k: v for k, v in meta.items() if k != "text"}
                return meta
            except Exception as e:
                last_exc = e
                error_code, status_code, retryable, retry_after, _ = extract_provider_error_details(e)
                is_last = attempt >= (self.max_attempts - 1)
                # Let Google SDK HttpRetryOptions handle 503/504 without nested outer retry loops;
                # apply outer jittered backoff for 429 rate-limits and empty/filtered candidate spikes.
                should_outer_retry = isinstance(e, AIEmptyResponseError) or status_code == 429
                if not retryable or is_last or not should_outer_retry:
                    logger.error(f"Gemini API error ({error_code}, attempt {attempt + 1}/{self.max_attempts}): {e}")
                    raise
                delay = _compute_backoff_delay(attempt, retry_after=retry_after)
                logger.warning(
                    f"Transient Gemini error ({error_code}, attempt {attempt + 1}/{self.max_attempts}); retrying in {delay:.2f}s"
                )
                time.sleep(delay)
        raise last_exc

    def generate(self, prompt: str, max_tokens: int = 1000, temperature: float = 0.1) -> str:
        return self.generate_with_meta(prompt, max_tokens=max_tokens, temperature=temperature)["text"]


class GroqProvider(AIProvider):
    MAX_RETRY_ATTEMPTS = 2

    def __init__(self, api_key: str, model: str):
        super().__init__()
        self.client = Groq(api_key=api_key)
        self.model = model

    def generate_with_meta(self, prompt: str, max_tokens: int = 1000, temperature: float = 0.1) -> dict[str, Any]:
        started = time.time()
        last_exc: Optional[Exception] = None
        for attempt in range(self.MAX_RETRY_ATTEMPTS):
            try:
                response = self.client.chat.completions.create(
                    messages=[{"role": "user", "content": prompt}],
                    model=self.model,
                    temperature=temperature,
                    max_tokens=max_tokens,
                )
                choices = getattr(response, "choices", None) or []
                content = getattr(getattr(choices[0], "message", None), "content", None) if choices else None
                if not isinstance(content, str) or not content.strip():
                    raise AIEmptyResponseError("Groq returned an empty response")
                token_usage = _extract_usage_tokens(response)
                meta = {
                    "text": content,
                    "token_usage": token_usage,
                    "retry_count": attempt,
                    "latency_ms": int((time.time() - started) * 1000),
                }
                self.last_usage_meta = {k: v for k, v in meta.items() if k != "text"}
                return meta
            except Exception as e:
                last_exc = e
                error_code, status_code, retryable, retry_after, _ = extract_provider_error_details(e)
                is_last = attempt >= (self.MAX_RETRY_ATTEMPTS - 1)
                if not retryable or is_last or status_code not in (429, 502, 503, 504):
                    logger.error(f"Groq API error ({error_code}): {e}")
                    raise
                delay = _compute_backoff_delay(attempt, retry_after=retry_after)
                logger.warning(f"Transient Groq error ({error_code}); retrying in {delay:.2f}s")
                time.sleep(delay)
        raise last_exc

    def generate(self, prompt: str, max_tokens: int = 1000, temperature: float = 0.1) -> str:
        return self.generate_with_meta(prompt, max_tokens=max_tokens, temperature=temperature)["text"]


class OllamaProvider(AIProvider):
    def __init__(self, base_url: str, model: str):
        super().__init__()
        self.base_url = base_url
        self.model = model

    def generate_with_meta(self, prompt: str, max_tokens: int = 1000, temperature: float = 0.1) -> dict[str, Any]:
        started = time.time()
        try:
            response = httpx.post(
                f"{self.base_url}/api/generate",
                json={
                    "model": self.model,
                    "prompt": prompt,
                    "stream": False,
                    "options": {
                        "temperature": temperature,
                        "num_predict": max_tokens,
                    },
                },
                timeout=120.0,
            )
            response.raise_for_status()
            data = response.json() or {}
            text = data.get("response", "")
            if not isinstance(text, str) or not text.strip():
                raise AIEmptyResponseError("Ollama returned an empty response")
            prompt_t = data.get("prompt_eval_count")
            cand_t = data.get("eval_count")
            token_usage = None
            if isinstance(prompt_t, int) or isinstance(cand_t, int):
                token_usage = {
                    "prompt_tokens": int(prompt_t or 0),
                    "candidates_tokens": int(cand_t or 0),
                    "total_tokens": int(prompt_t or 0) + int(cand_t or 0),
                }
            meta = {
                "text": text,
                "token_usage": token_usage,
                "retry_count": 0,
                "latency_ms": int((time.time() - started) * 1000),
            }
            self.last_usage_meta = {k: v for k, v in meta.items() if k != "text"}
            return meta
        except Exception as e:
            logger.error(f"Ollama API error: {e}")
            raise

    def generate(self, prompt: str, max_tokens: int = 1000, temperature: float = 0.1) -> str:
        return self.generate_with_meta(prompt, max_tokens=max_tokens, temperature=temperature)["text"]

def get_ai_provider() -> AIProvider:
    """Factory function to get the configured AI provider."""
    settings = get_settings()
    provider_name = settings.AI_PROVIDER.lower()

    if provider_name == "gemini":
        if not settings.GEMINI_API_KEY:
            raise ValueError("GEMINI_API_KEY is not set")
        return GeminiProvider(
            settings.GEMINI_API_KEY,
            settings.GEMINI_MODEL,
            http_timeout_ms=getattr(settings, "GEMINI_HTTP_TIMEOUT_MS", GeminiProvider.HTTP_TIMEOUT_MS),
            max_retry_attempts=getattr(settings, "GEMINI_MAX_RETRY_ATTEMPTS", GeminiProvider.MAX_RETRY_ATTEMPTS),
        )
    
    elif provider_name == "groq":
        if not settings.GROQ_API_KEY:
            raise ValueError("GROQ_API_KEY is not set")
        return GroqProvider(settings.GROQ_API_KEY, settings.GROQ_MODEL)
    
    elif provider_name == "ollama":
        return OllamaProvider(settings.OLLAMA_BASE_URL, settings.OLLAMA_MODEL)
    
    else:
        raise ValueError(f"Unknown AI provider: {provider_name}")
