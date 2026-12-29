"""Private FastAPI transport and real sandboxed extraction tests, synthetic bytes only."""

import asyncio
import base64
import hashlib
import json
import signal
import socket
import subprocess
import sys
import time
from collections.abc import Awaitable, Callable, Iterator
from dataclasses import asdict

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.types import Message, Scope

from ingestion import m46_worker
from ingestion.m46_worker_contract import MAX_BODY, MAX_CELLS, MAX_ROWS, supported_csv
from ingestion.specification_extraction import extract_specification

pytestmark = pytest.mark.skipif(sys.platform != "linux", reason="isolated Linux parser only")

_PATH = "/internal/v1/m46/extract"
_SOURCE = b"sku,quantity,unit\nMX17,1.125,pcs\nMX17,2.25,pcs\n"
_TOKEN = base64.urlsafe_b64encode(bytes(range(32))).rstrip(b"=").decode()
_FLAGS = {
    "M46_ISOLATED_SCAN": "v1",
    "APP_ENV": "development",
    "NODE_ENV": "test",
    "M46_PARSER_TOKEN": _TOKEN,
}


def _headers(source: bytes) -> dict[str, str]:
    return {
        "Authorization": "Bearer " + _TOKEN,
        "Content-Type": "application/octet-stream",
        "Content-Length": str(len(source)),
        "X-Source-Sha256": hashlib.sha256(source).hexdigest(),
        "X-Source-Policy": "spec-processing-v1",
    }


@pytest.fixture
def isolated(monkeypatch: pytest.MonkeyPatch) -> None:
    for key, value in _FLAGS.items():
        monkeypatch.setenv(key, value)


@pytest.fixture
def client(isolated: None) -> Iterator[TestClient]:
    with TestClient(m46_worker.create_app(), base_url="http://m46-parser:8000") as client:
        yield client


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("M46_ISOLATED_SCAN", ""),
        ("APP_ENV", "production"),
        ("NODE_ENV", "production"),
        ("M46_PARSER_TOKEN", ""),
        ("M46_PARSER_TOKEN", "A" * 42 + "B"),  # non-canonical trailing bits
        ("M46_PARSER_TOKEN", "never-an-auth-secret"),
    ],
)
def test_startup_is_disabled_except_exact_isolated_configuration(
    isolated: None, monkeypatch: pytest.MonkeyPatch, key: str, value: str
) -> None:
    monkeypatch.setenv(key, value)
    with (
        pytest.raises(RuntimeError, match="M46 parser (is disabled|configuration rejected)"),
        TestClient(m46_worker.create_app()),
    ):
        pytest.fail("disabled app started")


def test_actual_subprocess_returns_exact_staged_candidates_only(client: TestClient) -> None:
    response = client.post(_PATH, content=_SOURCE, headers=_headers(_SOURCE))
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    expected = json.loads(json.dumps(asdict(extract_specification(_SOURCE, "CSV"))))
    assert response.json() == expected
    assert response.json()["original"] == {
        "sha256": hashlib.sha256(_SOURCE).hexdigest(),
        "size_bytes": len(_SOURCE),
        "format": "CSV",
    }
    assert [c["parsed_fields"]["quantity_decimal"] for c in response.json()["candidates"]] == [
        None,
        "1.125",
        "2.25",
    ]
    assert _TOKEN not in response.text


def test_real_child_is_created_without_ambient_credentials_or_paths(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    real_create = asyncio.create_subprocess_exec
    calls: list[asyncio.subprocess.Process] = []

    async def actual(*args: object, **kwargs: object) -> asyncio.subprocess.Process:
        assert args == (sys.executable, "-I", "-B", "-m", "ingestion.m46_worker_child")
        assert kwargs["env"] == {"LANG": "C.UTF-8", "TZ": "UTC"}
        assert kwargs["cwd"] == "/"
        assert kwargs["close_fds"] is True
        proc = await real_create(*args, **kwargs)  # type: ignore[arg-type]
        calls.append(proc)
        return proc

    monkeypatch.setenv("DATABASE_URL", "synthetic-never-forwarded")
    monkeypatch.setenv("PYTHONPATH", "/ignored-synthetic-path")
    monkeypatch.setattr(asyncio, "create_subprocess_exec", actual)
    response = client.post(_PATH, content=_SOURCE, headers=_headers(_SOURCE))
    assert response.status_code == 200
    assert len(calls) == 1
    assert calls[0].returncode == 0


def test_unmapped_but_valid_source_stays_manual_review(client: TestClient) -> None:
    source = b"columnA,columnB\nfoo,bar\n"
    response = client.post(_PATH, content=source, headers=_headers(source))
    assert response.status_code == 200
    assert response.json()["status"] == "NEEDS_MANUAL_REVIEW"
    row = response.json()["candidates"][1]
    assert row["row_kind"] == "UNCLASSIFIED"
    assert row["original_cells"][0]["value"] == "foo"


@pytest.mark.parametrize(
    ("header", "value", "status"),
    [
        ("Authorization", "Bearer other", 401),
        ("Content-Type", "text/csv", 415),
        ("Content-Encoding", "gzip", 400),
        ("X-Source-Policy", "other", 415),
        ("X-Source-Sha256", "0" * 64, 422),
        ("X-Source-Sha256", "A" * 64, 400),
        ("X-Source-Filename", "test.csv", 400),
        ("X-Format", "XLSX", 400),
        ("X-Scan-Lease-Token", "unused", 400),
        ("Cookie", "session=unused", 400),
        ("Transfer-Encoding", "chunked", 400),
        ("Content-Length", str(MAX_BODY + 1), 413),
        ("Content-Length", "0", 400),
        ("Content-Length", "00047", 400),
        ("Content-Length", str(len(_SOURCE) + 1), 422),
        ("Content-Length", str(len(_SOURCE) - 1), 400),
        ("Host", "public.example", 400),
    ],
)
def test_metadata_identity_and_framing_fail_closed(
    client: TestClient, header: str, value: str, status: int
) -> None:
    headers = _headers(_SOURCE)
    headers[header] = value
    response = client.post(_PATH, content=_SOURCE, headers=headers)
    assert response.status_code == status
    assert set(response.json()) == {"code"}
    assert _TOKEN not in response.text
    assert "MX17" not in response.text


def test_no_alternate_endpoint_or_duplicate_metadata(client: TestClient) -> None:
    for path in ("/docs", "/openapi.json", "/internal/v1/catalog-import/parse", _PATH + "/"):
        response = client.post(path, content=_SOURCE, headers=_headers(_SOURCE))
        assert response.status_code == 404
        assert set(response.json()) == {"code"}
    assert (
        client.post(
            _PATH + "?filename=unused", content=_SOURCE, headers=_headers(_SOURCE)
        ).status_code
        == 400
    )
    assert client.get(_PATH).status_code == 405
    duplicate = list(_headers(_SOURCE).items()) + [("x-source-sha256", "0" * 64)]
    assert client.post(_PATH, content=_SOURCE, headers=duplicate).status_code == 400


@pytest.mark.parametrize(
    "source",
    [
        b"%PDF-1.4\n1 0 obj\n",
        b"PK\x03\x04\x00\x00",
        b"sku,qty\nMX17,=A1\n",
        b'sku,qty\nMX17,"1"\n',
        b"sku,qty\r\nMX17,1\n",
        b"sku,qty\nMX17,1\r",
        b"sku,SKU\nMX17,1\n",
        b"sku,qty\nMX17,\n",
        b"sku,qty\n" + b"A" * 1025 + b",1\n",
        b"sku,qty\nMX17,\xff\n",
        b"sku,qty\nMX17,1\n\n",
    ],
)
def test_real_child_declines_non_profile_sources(client: TestClient, source: bytes) -> None:
    response = client.post(_PATH, content=source, headers=_headers(source))
    assert response.status_code == 415
    assert response.json() == {"code": "PARSER_PROFILE_REJECTED"}


def test_exact_maximum_source_is_processed_and_one_over_is_rejected(client: TestClient) -> None:
    header = b"sku,qty\n"
    row = b"A" * 1024 + b",1\n"
    count, remainder = divmod(MAX_BODY - len(header), len(row))
    assert remainder > 3
    source = header + row * count + b"B" * (remainder - 3) + b",1\n"
    assert len(source) == MAX_BODY
    result = client.post(_PATH, content=source, headers=_headers(source))
    assert result.status_code == 200
    assert result.json()["original"] == {
        "sha256": hashlib.sha256(source).hexdigest(),
        "size_bytes": MAX_BODY,
        "format": "CSV",
    }
    over = source + b"X"
    assert client.post(_PATH, content=over, headers=_headers(over)).status_code == 413


def test_catalog_app_does_not_mount_private_parser() -> None:
    from ingestion.main import app as catalog_app

    with TestClient(catalog_app) as public:
        assert public.post(_PATH, content=_SOURCE, headers=_headers(_SOURCE)).status_code == 404


def test_exact_profile_numeric_limits() -> None:
    header = b"sku,qty\n"
    assert supported_csv(header + b"A,1\n" * (MAX_ROWS - 1))
    assert not supported_csv(header + b"A,1\n" * MAX_ROWS)
    headings = b",".join(f"c{i}".encode() for i in range(32)) + b"\n"
    row = b",".join([b"A"] * 32) + b"\n"
    assert supported_csv(headings + row * (MAX_CELLS // 32 - 1))
    assert not supported_csv(headings + row * (MAX_CELLS // 32))
    assert supported_csv(b"sku,qty\r\nMX17,1")
    assert supported_csv(header + b"A" * 1024 + b",1\n")


def test_valid_nested_hierarchy_and_candidate_projection(client: TestClient) -> None:
    source = b"name,sku\r\nSection,Panel 1\r\nRelay,0017\r\nSubsection,Controls\r\nFuse,002"
    response = client.post(_PATH, content=source, headers=_headers(source))
    assert response.status_code == 200
    assert response.json() == json.loads(json.dumps(asdict(extract_specification(source, "CSV"))))
    assert [entry["label"] for entry in response.json()["candidates"][-1]["hierarchy"]] == [
        "Panel 1",
        "Controls",
    ]


@pytest.mark.parametrize(
    ("path", "replacement"),
    [
        (("unknown",), "not a staged member"),
        (("original", "size_bytes"), True),
        (("original", "sha256"), "0" * 64),
        (("candidates", 0, "ordinal"), True),
        (("candidates", 0, "unknown"), "not staged"),
        (("candidates", 0, "coordinate", "row_start"), True),
        (("candidates", 0, "coordinate", "extra"), None),
        (("candidates", 0, "coordinate", "sheet"), "unrelated"),
        (("candidates", 1, "original_text"), "no source"),
        (("candidates", 1, "original_cells", 0, "column"), True),
        (("candidates", 1, "original_cells", 0, "kind"), "FORMULA"),
        (("candidates", 1, "original_cells", 0, "value"), "different"),
        (("candidates", 1, "original_cells", 0, "extra"), "injected"),
        (("candidates", 1, "original_cells", 0), None),
        (("candidates", 1, "parsed_fields", "unexpected"), "not staged"),
        (("candidates", 1, "parsed_fields", "sku"), "not a source cell"),
        (("candidates", 1, "parsed_fields", "quantity_decimal"), 1.125),
        (("candidates", 1, "parsed_fields", "quantity_decimal"), "NaN"),
        (("candidates", 0, "parsed_fields", "sku"), "sku"),
        (("candidates", 1, "hierarchy"), [{"level": "SECTION", "label": "unrelated"}]),
        (("candidates", 1, "mapping_confidence"), "APPROVED"),
        (("candidates", 1, "row_kind"), "APPROVED"),
        (("candidates", 1, "warnings"), [{"unknown": "not staged"}]),
        (("candidates", 1, "warnings"), ["UNKNOWN_WARNING"]),
        (("candidates", 1, "warnings"), ["SKU_MISSING", "SKU_MISSING"]),
        (("warnings",), ["UNKNOWN_WARNING"]),
        (("status",), "APPROVED"),
    ],
)
def test_malformed_nested_child_result_is_never_returned(
    path: tuple[str | int, ...], replacement: object
) -> None:
    # Transport-validation fault injection only, independent of the actual
    # successful Uvicorn/child tests. Never simulate a successful parser.
    digest = hashlib.sha256(_SOURCE).hexdigest()
    result = json.loads(json.dumps(asdict(extract_specification(_SOURCE, "CSV"))))
    target = result
    for element in path[:-1]:
        target = target[element]
    target[path[-1]] = replacement
    with pytest.raises(m46_worker._Refusal, match="PARSER_OUTPUT_REJECTED"):
        m46_worker._validated_output(json.dumps(result).encode("ascii"), _SOURCE, digest)


def test_duplicate_nested_child_keys_are_rejected() -> None:
    digest = hashlib.sha256(_SOURCE).hexdigest()
    actual = json.dumps(asdict(extract_specification(_SOURCE, "CSV"))).encode("ascii")
    assert b'"column": 1' in actual
    duplicate = actual.replace(b'"column": 1', b'"column": 1, "column": 1', 1)
    with pytest.raises(m46_worker._Refusal, match="PARSER_OUTPUT_REJECTED"):
        m46_worker._validated_output(duplicate, _SOURCE, digest)


def test_output_limit_is_failure_not_partial_success(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(m46_worker, "MAX_OUTPUT", 32)
    response = client.post(_PATH, content=_SOURCE, headers=_headers(_SOURCE))
    assert response.status_code == 502
    assert response.json() == {"code": "PARSER_OUTPUT_REJECTED"}


def _scope(source: bytes) -> Scope:
    return {
        "type": "http",
        "http_version": "1.1",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "scheme": "http",
        "method": "POST",
        "root_path": "",
        "path": _PATH,
        "raw_path": _PATH.encode(),
        "query_string": b"",
        "headers": [
            (key.lower().encode(), value.encode())
            for key, value in {"Host": "m46-parser:8000", **_headers(source)}.items()
        ],
        "client": ("127.0.0.1", 12345),
        "server": ("m46-parser", 8000),
    }


async def _asgi_call(
    app: FastAPI, receive: Callable[[], Awaitable[Message]], source: bytes = _SOURCE
) -> list[Message]:
    messages: list[Message] = []

    async def send(message: Message) -> None:
        messages.append(message)

    await app(_scope(source), receive, send)
    return messages


def test_truncated_body_disconnect_never_starts_subprocess(
    isolated: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def never(*args: object, **kwargs: object) -> asyncio.subprocess.Process:
        pytest.fail("partial client source reached the subprocess")

    monkeypatch.setattr(asyncio, "create_subprocess_exec", never)

    async def run() -> None:
        app = m46_worker.create_app()
        events: list[Message] = [
            {"type": "http.request", "body": _SOURCE[:8], "more_body": True},
            {"type": "http.disconnect"},
        ]
        body = iter(events)

        async def receive() -> Message:
            return next(body)

        async with app.router.lifespan_context(app):
            response = await _asgi_call(app, receive)
            assert response[0]["status"] == 408
            assert not app.state.m46.busy

    asyncio.run(run())


@pytest.mark.parametrize("disconnect", [True, False])
def test_cancel_or_deadline_kills_only_owned_real_parser_child(
    isolated: None, monkeypatch: pytest.MonkeyPatch, disconnect: bool
) -> None:
    # Deterministic fault injection: pause the exact child launched by the
    # real handler, not a fake successful parser or any unrelated process.
    real_create = asyncio.create_subprocess_exec
    children: list[asyncio.subprocess.Process] = []
    monkeypatch.setattr(m46_worker, "_OPERATION_SECONDS", 1.0)

    async def run() -> None:
        stopped = asyncio.Event()
        hang = asyncio.Event()

        async def controlled(*args: object, **kwargs: object) -> asyncio.subprocess.Process:
            proc = await real_create(*args, **kwargs)  # type: ignore[arg-type]
            children.append(proc)
            proc.send_signal(signal.SIGSTOP)
            stopped.set()
            return proc

        monkeypatch.setattr(asyncio, "create_subprocess_exec", controlled)
        app = m46_worker.create_app()
        sent = False

        async def receive() -> Message:
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": _SOURCE, "more_body": False}
            await stopped.wait()
            if disconnect:
                return {"type": "http.disconnect"}
            await hang.wait()
            raise AssertionError("unreachable")

        try:
            async with app.router.lifespan_context(app):
                messages = await asyncio.wait_for(_asgi_call(app, receive), 4.0)
                assert messages[0]["status"] == (408 if disconnect else 504)
                assert len(children) == 1
                assert children[0].returncode == -signal.SIGKILL
                assert not app.state.m46.busy
                assert app.state.m46.healthy
        finally:
            # Safety net for an unexpected failure while still in the owning
            # event loop; only exact child PIDs created by this test.
            for child in children:
                if child.returncode is None:
                    child.kill()
                await asyncio.wait_for(child.wait(), 2)

    asyncio.run(run())


def test_concurrent_request_does_not_read_or_queue_body(isolated: None) -> None:
    async def run() -> None:
        app = m46_worker.create_app()
        opened = asyncio.Event()
        disconnect = asyncio.Event()
        sent = False

        async def receive_first() -> Message:
            nonlocal sent
            if not sent:
                sent = True
                opened.set()
                return {"type": "http.request", "body": _SOURCE[:4], "more_body": True}
            await disconnect.wait()
            return {"type": "http.disconnect"}

        async def not_read() -> Message:
            pytest.fail("concurrent request read body")

        async with app.router.lifespan_context(app):
            first = asyncio.create_task(_asgi_call(app, receive_first))
            try:
                await asyncio.wait_for(opened.wait(), 2)
                second = await _asgi_call(app, not_read)
                assert second[0]["status"] == 429
            finally:
                disconnect.set()
                assert (await first)[0]["status"] == 408
            assert not app.state.m46.busy

    asyncio.run(run())


@pytest.mark.parametrize(
    "operation",
    [
        "open('/dev/null', 'rb')",
        "socket.socket(socket.AF_INET, socket.SOCK_STREAM)",
        "os.execv('/bin/true', ['/bin/true'])",
    ],
)
def test_actual_linux_sandbox_forbids_new_file_socket_exec(operation: str) -> None:
    prefix = (
        "import os,socket; from ingestion.m46_worker_sandbox import enter_parser_sandbox; "
        "enter_parser_sandbox(); "
    )
    proc = subprocess.run(
        [sys.executable, "-I", "-B", "-c", prefix + operation],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
        timeout=5,
    )
    assert proc.returncode == -signal.SIGSYS


def test_real_uvicorn_private_http_entrypoint(isolated: None) -> None:
    # Exact owned listener passed to uvicorn; no guessed port, no external peer.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        proc = subprocess.Popen(
            [
                sys.executable,
                "-I",
                "-B",
                "-m",
                "uvicorn",
                "ingestion.m46_worker:app",
                "--fd",
                str(listener.fileno()),
                "--workers",
                "1",
                "--no-access-log",
            ],
            pass_fds=(listener.fileno(),),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            env={**_FLAGS, "LANG": "C.UTF-8", "TZ": "UTC"},
            cwd="/",
        )
        try:
            url = f"http://127.0.0.1:{port}{_PATH}"
            deadline = time.monotonic() + 8
            with httpx.Client(timeout=2, trust_env=False) as http:
                while True:
                    if proc.poll() is not None or time.monotonic() > deadline:
                        pytest.fail("owned uvicorn parser endpoint unavailable")
                    try:
                        response = http.post(url, content=_SOURCE, headers=_headers(_SOURCE))
                    except httpx.ConnectError, httpx.ReadTimeout:
                        continue
                    break
            assert response.status_code == 200
            assert response.json()["original"]["sha256"] == hashlib.sha256(_SOURCE).hexdigest()
            assert response.json()["candidates"][-1]["parsed_fields"]["quantity_decimal"] == "2.25"
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=2)
