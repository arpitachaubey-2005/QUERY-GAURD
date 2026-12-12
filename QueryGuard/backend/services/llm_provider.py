"""Modular LLM Provider abstraction and Google Gemini API implementation."""

from abc import ABC, abstractmethod
import json
import re
from typing import Any, Dict, Optional

from google import genai
from google.genai import types

from backend.config import get_settings


class LLMServiceError(Exception):
    """Raised when the configured LLM provider fails or returns invalid output."""


class LLMProvider(ABC):
    """Abstract interface allowing QueryGuard to swap LLM backends cleanly."""

    @abstractmethod
    def generate_json(
        self,
        system_instruction: str,
        user_prompt: str,
        schema_hint: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Send a prompt and return a parsed JSON dictionary."""


class GeminiLLMProvider(LLMProvider):
    """Backend-only Google Gemini API provider using the official google-genai SDK."""

    def __init__(self, api_key: Optional[str] = None, model_name: Optional[str] = None) -> None:
        settings = get_settings()
        self._api_key = api_key if api_key is not None else settings.gemini_api_key
        self._model_name = model_name or settings.gemini_model
        self._client: Optional[genai.Client] = None

    def _get_client(self) -> genai.Client:
        if not self._api_key or self._api_key == "your_gemini_api_key_here":
            raise LLMServiceError(
                "GEMINI_API_KEY is not configured in .env. Please add a valid Gemini API key."
            )
        if self._client is None:
            self._client = genai.Client(api_key=self._api_key)
        return self._client

    @staticmethod
    def _extract_json_dict(raw_text: str) -> Dict[str, Any]:
        cleaned = raw_text.strip()
        # Strip accidental markdown fences if present
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```$", "", cleaned)
        try:
            parsed = json.loads(cleaned)
        except json.JSONDecodeError as exc:
            raise LLMServiceError(f"Gemini returned non-JSON output: {exc}") from exc

        if not isinstance(parsed, dict):
            raise LLMServiceError("Expected a JSON object from Gemini response.")
        return parsed

    def generate_json(
        self,
        system_instruction: str,
        user_prompt: str,
        schema_hint: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        client = self._get_client()
        config_kwargs: Dict[str, Any] = {
            "system_instruction": system_instruction,
            "response_mime_type": "application/json",
            "temperature": 0.1,
        }
        if schema_hint is not None:
            config_kwargs["response_schema"] = schema_hint

        try:
            response = client.models.generate_content(
                model=self._model_name,
                contents=user_prompt,
                config=types.GenerateContentConfig(**config_kwargs),
            )
            text = response.text or ""
            if not text.strip():
                raise LLMServiceError("Gemini returned an empty response.")
            return self._extract_json_dict(text)
        except LLMServiceError:
            raise
        except Exception as exc:
            raise LLMServiceError(f"Gemini API request failed: {exc}") from exc


def get_default_llm_provider() -> LLMProvider:
    """Factory returning the active backend LLM provider."""
    return GeminiLLMProvider()
