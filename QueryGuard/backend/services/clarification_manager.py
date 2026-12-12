"""Clarification session manager linking user clarifications to original questions."""

import time
from typing import Dict, Optional
import uuid

from backend.config import get_settings
from backend.models.schemas import (
    AmbiguityResult,
    ClarificationSession,
    ClarifyRequest,
    IntentAnalysis,
)


class ClarificationError(Exception):
    """Raised when a clarification session is missing, expired, or invalid."""


class ClarificationManager:
    """In-memory TTL store preserving clarification context across HTTP turns."""

    def __init__(self) -> None:
        self._sessions: Dict[str, ClarificationSession] = {}

    def _purge_expired(self) -> None:
        ttl = get_settings().clarification_ttl_seconds
        now = time.time()
        expired_ids = [
            sid for sid, sess in self._sessions.items() if (now - sess.created_at_ts) > ttl
        ]
        for sid in expired_ids:
            self._sessions.pop(sid, None)

    def create_session(
        self,
        original_question: str,
        intent: IntentAnalysis,
        ambiguity: AmbiguityResult,
        session_id: Optional[str] = None,
        db_mode: str = "sample",
    ) -> ClarificationSession:
        self._purge_expired()
        sid = session_id or str(uuid.uuid4())
        cid = f"clr_{uuid.uuid4().hex[:12]}"
        normalized_mode = "custom" if db_mode == "custom" else "sample"
        session = ClarificationSession(
            session_id=sid,
            clarification_id=cid,
            original_question=original_question,
            intent=intent,
            ambiguity=ambiguity,
            created_at_ts=time.time(),
            db_mode=normalized_mode,
        )
        self._sessions[sid] = session
        return session

    def get_session(self, session_id: str) -> Optional[ClarificationSession]:
        self._purge_expired()
        return self._sessions.get(session_id)

    def resolve_clarification(self, request: ClarifyRequest) -> tuple[ClarificationSession, str]:
        """Validate session + clarification ID and build a merged clarified question."""
        session = self.get_session(request.session_id)
        if session is None:
            raise ClarificationError(
                "Clarification session was not found or has expired. Please submit your question again."
            )
        if session.clarification_id != request.clarification_id:
            raise ClarificationError(
                "Clarification ID does not match the active question. Please re-submit your question."
            )

        chosen_text: Optional[str] = None
        if request.custom_clarification:
            chosen_text = request.custom_clarification.strip()
        elif request.selected_option_id:
            for opt in session.ambiguity.options:
                if opt.id == request.selected_option_id:
                    chosen_text = f"{opt.label} ({opt.description})" if opt.description else opt.label
                    break
        if not chosen_text and request.selected_option_label:
            chosen_text = request.selected_option_label.strip()

        if not chosen_text:
            raise ClarificationError("Please select one of the clarification options or enter custom text.")

        session.resolved = True
        session.selected_clarification = chosen_text

        merged_question = (
            f'Original question: "{session.original_question}". '
            f"User clarification: {chosen_text}."
        )
        return session, merged_question


clarification_manager = ClarificationManager()
