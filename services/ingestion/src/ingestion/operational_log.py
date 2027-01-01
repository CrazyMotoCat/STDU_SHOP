"""Closed application diagnostics: never format a framework record or an exception."""

import json
import logging
import re
import sys
import uuid
from typing import Literal

ReadinessCode = Literal["READINESS_UP", "READINESS_DOWN", "READINESS_UNREACHABLE"]
_UUID4 = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")


def _emit(row: dict[str, str]) -> None:
    try:
        sys.stderr.write(json.dumps(row, separators=(",", ":")) + "\n")
    except OSError, ValueError:
        # A closed diagnostic pipe must not change service behavior. Do not retry
        # through logging.handleError(), which can print an unsafe original record.
        pass


class ReadinessLog:
    def __init__(self) -> None:
        self.previous: ReadinessCode | None = None

    def observe(self, code: ReadinessCode, peer: str | None = None) -> None:
        if code not in ("READINESS_UP", "READINESS_DOWN", "READINESS_UNREACHABLE"):
            code = "READINESS_UNREACHABLE"
        if code == self.previous:
            return
        self.previous = code
        # Only the direct configured API response header is eligible, never an
        # inbound header. If no canonical Nest UUID exists, generate a local ID.
        request_id = (
            peer
            if type(peer) is str and len(peer) == 36 and _UUID4.fullmatch(peer)
            else str(uuid.uuid4())
        )
        _emit({"code": code, "requestId": request_id})


class FrameworkHandler(logging.Handler):
    def emit(self, record: logging.LogRecord) -> None:
        # Arguments, exc_info and stack_info can contain source filenames, raw
        # query strings, IPs, credentials or body data. Never stringify any of them.
        if record.levelno >= logging.ERROR:
            _emit({"code": "INGESTION_RUNTIME_ERROR"})
        elif record.levelno >= logging.WARNING:
            _emit({"code": "INGESTION_RUNTIME_WARNING"})
        elif record.name == "uvicorn.error" and type(record.msg) is str:
            if record.msg == "Application startup complete.":
                _emit({"code": "INGESTION_STARTED"})
            elif record.msg == "Application shutdown complete.":
                _emit({"code": "INGESTION_STOPPED"})
