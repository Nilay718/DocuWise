from google import genai
from google.genai import types
from groq import Groq
import httpx
from config import get_settings
from utils.logger import get_logger

logger = get_logger(__name__)

class AIProvider:
    """Base class for AI Providers."""
    def generate(self, prompt: str, max_tokens: int = 1000, temperature: float = 0.1) -> str:
        raise NotImplementedError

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
        timeout_ms = int(http_timeout_ms) if http_timeout_ms is not None else self.HTTP_TIMEOUT_MS
        retry_attempts = int(max_retry_attempts) if max_retry_attempts is not None else self.MAX_RETRY_ATTEMPTS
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

    def generate(self, prompt: str, max_tokens: int = 1000, temperature: float = 0.1) -> str:
        try:
            response = self.client.models.generate_content(
                model=self.model,
                contents=prompt,
                config=types.GenerateContentConfig(
                    max_output_tokens=max_tokens,
                    temperature=temperature,
                ),
            )
            return response.text
        except Exception as e:
            logger.error(f"Gemini API error: {e}")
            raise

class GroqProvider(AIProvider):
    def __init__(self, api_key: str, model: str):
        self.client = Groq(api_key=api_key)
        self.model = model

    def generate(self, prompt: str, max_tokens: int = 1000, temperature: float = 0.1) -> str:
        try:
            response = self.client.chat.completions.create(
                messages=[{"role": "user", "content": prompt}],
                model=self.model,
                temperature=temperature,
                max_tokens=max_tokens
            )
            return response.choices[0].message.content
        except Exception as e:
            logger.error(f"Groq API error: {e}")
            raise

class OllamaProvider(AIProvider):
    def __init__(self, base_url: str, model: str):
        self.base_url = base_url
        self.model = model

    def generate(self, prompt: str, max_tokens: int = 1000, temperature: float = 0.1) -> str:
        try:
            response = httpx.post(
                f"{self.base_url}/api/generate",
                json={
                    "model": self.model,
                    "prompt": prompt,
                    "stream": False,
                    "options": {
                        "temperature": temperature,
                        "num_predict": max_tokens
                    }
                },
                timeout=120.0
            )
            response.raise_for_status()
            return response.json().get("response", "")
        except Exception as e:
            logger.error(f"Ollama API error: {e}")
            raise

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
