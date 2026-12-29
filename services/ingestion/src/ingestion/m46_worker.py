"""Private default-off M46 parser app; no public/catalog app routes.

A distinct Nest caller owns business admission and persists staged candidates.
The app independently checks the exact transport identity and approved CSV
subset, but has no database, scanner, storage, policy or staff authority.
"""

import asyncio
import base64
import hashlib
import hmac
import os
import re
import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass

from fastapi import FastAPI, Request
from starlette.exceptions import HTTPException
from starlette.requests import ClientDisconnect
from starlette.responses import JSONResponse, Response

from .m46_worker_contract import MAX_BODY, MAX_OUTPUT, POLICY
from .m46_worker_result import result_matches

_PATH = "/internal/v1/m46/extract"
# 28 seconds for body/parse protocol, at most another 2 for owned-child cleanup.
_OPERATION_SECONDS = 28
_CLEANUP_SECONDS = 2
_CHUNK = 65536
_CONTENT = b"application/octet-stream"
_ALLOWED_HEADERS = {
    b"host",
    b"connection",
    b"accept",
    b"user-agent",
    b"accept-encoding",
    b"content-length",
    b"content-type",
    b"authorization",
    b"x-source-sha256",
    b"x-source-policy",
}
_NO_STORE = {"Cache-Control": "no-store", "Connection": "close"}


@dataclass(slots=True)
class _Runtime:
    token: bytes
    busy: bool = False
    healthy: bool = True


class _Refusal(Exception):
    def __init__(self, status: int, code: str) -> None:
        super().__init__(code)
        self.status = status
        self.code = code


def _configure() -> _Runtime:
    # Production/default startup refuses before any request handling. Canonical
    # 32-byte random base64url secret is shared only with the private Nest caller.
    if (
        os.environ.get("M46_ISOLATED_SCAN") != "v1"
        or os.environ.get("APP_ENV") != "development"
        or os.environ.get("NODE_ENV") != "test"
        or sys.platform != "linux"
    ):
        raise RuntimeError("M46 parser is disabled")
    token = os.environ.get("M46_PARSER_TOKEN", "")
    if re.fullmatch(r"[A-Za-z0-9_-]{43}", token) is None:
        raise RuntimeError("M46 parser configuration rejected")
    decoded = base64.urlsafe_b64decode(token + "=")
    if len(decoded) != 32 or base64.urlsafe_b64encode(decoded).rstrip(b"=").decode() != token:
        raise RuntimeError("M46 parser configuration rejected")
    return _Runtime(token.encode("ascii"))


def _failure(status: int, code: str) -> JSONResponse:
    return JSONResponse({"code": code}, status_code=status, headers=_NO_STORE)


def _identity(request: Request, runtime: _Runtime) -> tuple[int, str]:
    if request.scope.get("query_string") or request.scope.get("raw_path") != _PATH.encode():
        raise _Refusal(400, "PARSER_REQUEST_REJECTED")
    headers: dict[bytes, bytes] = {}
    for key, value in request.scope["headers"]:
        key = key.lower()
        if key in headers or key not in _ALLOWED_HEADERS or len(value) > 512:
            raise _Refusal(400, "PARSER_REQUEST_REJECTED")
        headers[key] = value
    if not hmac.compare_digest(headers.get(b"authorization", b""), b"Bearer " + runtime.token):
        raise _Refusal(401, "PARSER_UNAUTHORIZED")
    host = headers.get(b"host", b"")
    if host != b"m46-parser:8000":
        if (
            re.fullmatch(rb"127\.0\.0\.1:[1-9][0-9]{0,4}", host) is None
            or int(host.rsplit(b":", 1)[1]) > 65535
        ):
            raise _Refusal(400, "PARSER_REQUEST_REJECTED")
    if headers.get(b"content-type") != _CONTENT or headers.get(b"x-source-policy") != POLICY:
        raise _Refusal(415, "PARSER_PROFILE_REJECTED")
    length = headers.get(b"content-length", b"")
    if re.fullmatch(rb"[1-9][0-9]{0,5}", length) is None:
        raise _Refusal(400, "PARSER_LENGTH_REJECTED")
    size = int(length)
    if size > MAX_BODY:
        raise _Refusal(413, "PARSER_LENGTH_REJECTED")
    digest = headers.get(b"x-source-sha256", b"")
    if re.fullmatch(rb"[0-9a-f]{64}", digest) is None:
        raise _Refusal(400, "PARSER_IDENTITY_REJECTED")
    return size, digest.decode("ascii")


async def _read_source(request: Request, size: int, digest: str) -> bytes:
    data = bytearray()
    sha = hashlib.sha256()
    async for chunk in request.stream():
        if len(chunk) > size - len(data):
            raise _Refusal(400, "PARSER_LENGTH_REJECTED")
        data.extend(chunk)
        sha.update(chunk)
    if len(data) != size or not hmac.compare_digest(sha.hexdigest(), digest):
        raise _Refusal(422, "PARSER_IDENTITY_REJECTED")
    return bytes(data)


async def _send(proc: asyncio.subprocess.Process, data: bytes) -> None:
    assert proc.stdin is not None
    for pos in range(0, len(data), _CHUNK):
        proc.stdin.write(data[pos : pos + _CHUNK])
        await proc.stdin.drain()
    proc.stdin.close()
    await proc.stdin.wait_closed()


async def _receive(proc: asyncio.subprocess.Process) -> bytes:
    assert proc.stdout is not None
    output = bytearray()
    while chunk := await proc.stdout.read(_CHUNK):
        if len(chunk) > MAX_OUTPUT - len(output):
            raise _Refusal(502, "PARSER_OUTPUT_REJECTED")
        output.extend(chunk)
    return bytes(output)


def _stop(proc: asyncio.subprocess.Process, runtime: _Runtime) -> None:
    if proc.returncode is None:
        try:
            proc.kill()
        except ProcessLookupError:
            pass
        except OSError:
            runtime.healthy = False
    if proc.stdin is not None:
        proc.stdin.close()


async def _reap(proc: asyncio.subprocess.Process, runtime: _Runtime) -> None:
    _stop(proc, runtime)
    try:
        async with asyncio.timeout(_CLEANUP_SECONDS):
            # Drain the already killed child's remaining pipe bytes; otherwise
            # StreamReader backpressure could keep Process.wait() unresolved.
            if proc.stdout is not None:
                while await proc.stdout.read(_CHUNK):
                    pass
            await proc.wait()
    except TimeoutError, OSError, RuntimeError:
        # No new jobs if cleanup could not be established.
        runtime.healthy = False
    except asyncio.CancelledError:
        runtime.healthy = False
        raise


def _validated_output(output: bytes, source: bytes, digest: str) -> bytes:
    if not result_matches(output, source, digest):
        raise _Refusal(502, "PARSER_OUTPUT_REJECTED")
    return output


async def _parse(runtime: _Runtime, source: bytes, digest: str) -> bytes:
    try:
        # Isolated installed Python package, no ambient credential/PYTHONPATH,
        # no cwd/document path argument, no inherited descriptor except stdio.
        proc = await asyncio.create_subprocess_exec(
            sys.executable,
            "-I",
            "-B",
            "-m",
            "ingestion.m46_worker_child",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            cwd="/",
            env={"LANG": "C.UTF-8", "TZ": "UTC"},
            close_fds=True,
            limit=_CHUNK,
        )
    except OSError:
        raise _Refusal(503, "PARSER_UNAVAILABLE") from None
    writer = asyncio.create_task(_send(proc, source))
    reader = asyncio.create_task(_receive(proc))
    try:
        _, output = await asyncio.gather(writer, reader)
        result = await proc.wait()
        if result == 2:
            raise _Refusal(415, "PARSER_PROFILE_REJECTED")
        if result == 3:
            raise _Refusal(422, "PARSER_INPUT_REJECTED")
        if result == 5:
            raise _Refusal(502, "PARSER_OUTPUT_REJECTED")
        if result != 0:
            raise _Refusal(503, "PARSER_UNAVAILABLE")
        return _validated_output(output, source, digest)
    except BrokenPipeError, ConnectionResetError, OSError:
        raise _Refusal(503, "PARSER_UNAVAILABLE") from None
    finally:
        _stop(proc, runtime)
        writer.cancel()
        reader.cancel()
        try:
            await asyncio.gather(writer, reader, return_exceptions=True)
        finally:
            await _reap(proc, runtime)


async def _watch_disconnect(request: Request) -> None:
    # Body stream already finished, so any subsequent ASGI event is not part
    # of the expected payload. A late data event cannot authorize a result.
    await request.receive()


async def _parse_connected(
    request: Request, runtime: _Runtime, source: bytes, digest: str
) -> bytes:
    parser = asyncio.create_task(_parse(runtime, source, digest))
    disconnected = asyncio.create_task(_watch_disconnect(request))
    try:
        done, _ = await asyncio.wait((parser, disconnected), return_when=asyncio.FIRST_COMPLETED)
        if disconnected in done or disconnected.done():
            raise _Refusal(408, "PARSER_CANCELLED")
        return await parser
    finally:
        parser.cancel()
        disconnected.cancel()
        await asyncio.gather(parser, disconnected, return_exceptions=True)


def create_app() -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        runtime = _configure()
        app.state.m46 = runtime
        try:
            yield
        finally:
            runtime.healthy = False

    app = FastAPI(
        title="STDU isolated M46 parser",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        redirect_slashes=False,
        lifespan=lifespan,
    )

    @app.exception_handler(HTTPException)
    async def http_error(_: Request, error: HTTPException) -> Response:
        return _failure(error.status_code, "PARSER_REQUEST_REJECTED")

    @app.post(_PATH)
    async def extract(request: Request) -> Response:
        runtime = getattr(request.app.state, "m46", None)
        if not isinstance(runtime, _Runtime) or not runtime.healthy:
            return _failure(503, "PARSER_DISABLED")
        try:
            size, digest = _identity(request, runtime)
        except _Refusal as error:
            return _failure(error.status, error.code)
        # One operation per dedicated single-process app; no queue of body
        # buffers. No await between testing and claiming the local slot.
        if runtime.busy:
            return _failure(429, "PARSER_BUSY")
        runtime.busy = True
        try:
            deadline = asyncio.get_running_loop().time() + _OPERATION_SECONDS
            async with asyncio.timeout_at(deadline):
                source = await _read_source(request, size, digest)
                output = await _parse_connected(request, runtime, source, digest)
                if asyncio.get_running_loop().time() >= deadline:
                    raise _Refusal(504, "PARSER_TIMEOUT")
                if not runtime.healthy:
                    raise _Refusal(503, "PARSER_UNAVAILABLE")
                return Response(output, media_type="application/json", headers=_NO_STORE)
        except _Refusal as error:
            return _failure(error.status, error.code)
        except ClientDisconnect:
            return _failure(408, "PARSER_CANCELLED")
        except TimeoutError:
            return _failure(504, "PARSER_TIMEOUT")
        except Exception:
            # No exception, source, token, or child stderr in HTTP diagnostics.
            return _failure(503, "PARSER_UNAVAILABLE")
        finally:
            runtime.busy = False

    return app


app = create_app()
