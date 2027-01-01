import json
import logging
import sys
from pathlib import Path
from unittest.mock import patch
from uuid import UUID

import httpx
import pytest
from fastapi.testclient import TestClient

from ingestion import operational_log
from ingestion.main import create_app
from ingestion.operational_log import FrameworkHandler, ReadinessLog


def is_uuid4(value: str) -> bool:
    parsed = UUID(value)
    return parsed.version == 4 and str(parsed) == value


def test_only_direct_response_uuid_correlates_without_changing_http(
    capsys: pytest.CaptureFixture[str],
) -> None:
    peer = "aa2f298b-8af4-458a-afaf-de8a0f4ceb59"
    spoof = "005bbffe-51da-46c1-8c37-1d3acc89ad9b"
    status = 200

    def upstream(request: httpx.Request) -> httpx.Response:
        assert "x-request-id" not in request.headers and "cookie" not in request.headers
        if status == 0:
            raise httpx.ConnectError("PRIVATE_DRIVER", request=request)
        return httpx.Response(status, headers={"x-request-id": peer}, content=b"PRIVATE_RESPONSE")

    with TestClient(
        create_app(
            "http://api:3001", lambda: httpx.AsyncClient(transport=httpx.MockTransport(upstream))
        )
    ) as client:
        for status in (200, 200, 503, 503, 0, 0):
            response = client.get(
                "/health/ready?PRIVATE_QUERY",
                headers={"x-request-id": spoof, "cookie": "session=PRIVATE_SESSION"},
            )
            assert response.status_code == (200 if status == 200 else 503)
            assert response.json() == {"status": "ready" if status == 200 else "not_ready"}
            assert "x-request-id" not in response.headers
    lines = capsys.readouterr().err.splitlines()
    assert len(lines) == 3
    rows = [json.loads(line) for line in lines]
    assert rows[0] == {"code": "READINESS_UP", "requestId": peer}
    assert rows[1] == {"code": "READINESS_DOWN", "requestId": peer}
    assert set(rows[2]) == {"code", "requestId"} and rows[2]["code"] == "READINESS_UNREACHABLE"
    assert is_uuid4(rows[2]["requestId"]) and rows[2]["requestId"] != peer
    assert all("PRIVATE" not in line and spoof not in line for line in lines)


@pytest.mark.parametrize(
    "peer",
    [
        None,
        "BAD",
        "6f3a3b97-3956-4ba2-85a9-c5af8e8f1240\n",
        "601d1de3-4f66-1d65-96ca-e6fc3bdb71a3",
        "x" * 2048,
    ],
)
def test_bad_peer_is_replaced(peer: str | None, capsys: pytest.CaptureFixture[str]) -> None:
    ReadinessLog().observe("READINESS_DOWN", peer)
    row = json.loads(capsys.readouterr().err)
    assert row == {"code": "READINESS_DOWN", "requestId": row["requestId"]}
    assert is_uuid4(row["requestId"]) and row["requestId"] != peer


def test_framework_formatter_never_reads_message_args_stack_or_exception(
    capsys: pytest.CaptureFixture[str],
) -> None:
    record = logging.LogRecord(
        "uvicorn.error",
        logging.ERROR,
        "PRIVATE_PATH",
        1,
        "%s",
        ("PRIVATE_ARG",),
        (ValueError, ValueError("PRIVATE_EXCEPTION"), None),
        sinfo="PRIVATE_STACK",
    )
    handler = FrameworkHandler()
    handler.emit(record)
    assert capsys.readouterr().err == '{"code":"INGESTION_RUNTIME_ERROR"}\n'
    with patch.object(sys.stderr, "write", side_effect=BrokenPipeError):
        handler.emit(record)
    config_path = Path(operational_log.__file__).with_name("uvicorn-logging.json")
    config = json.loads(config_path.read_text())
    assert config["loggers"]["uvicorn.access"] == {"handlers": [], "propagate": False}


def test_invalid_configured_url_is_sanitized_without_promoting_a_500(
    capsys: pytest.CaptureFixture[str],
) -> None:
    with TestClient(create_app("http://127.0.0.1:PRIVATE_INVALID_PORT")) as client:
        response = client.get("/health/ready")
    assert response.status_code == 503 and response.json() == {"status": "not_ready"}
    row = json.loads(capsys.readouterr().err)
    assert row == {"code": "READINESS_UNREACHABLE", "requestId": row["requestId"]}
    assert is_uuid4(row["requestId"])
