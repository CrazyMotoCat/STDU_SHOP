"""Separate exact-owned, fixture-only literal observation; no database or grants."""

from __future__ import annotations

import importlib.util
import os
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("xlsx_dry_host", HERE / "run.py")
if not spec or not spec.loader:
    raise RuntimeError("host ownership support missing")
dry = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dry)
host = dry.host
check = dry.load("literal_host_policy", dry.ROOT / "scripts/m46-xlsx-literal-ledger-check.py")
ENV = {**dry.ENV, "M46_XLSX_LITERAL_EVALUATION": check.PROFILE}


def _read_stream(stream, deadline):
    """Bound allocation, wall time and raw stdout (including whitespace) before decoding."""
    out = bytearray()
    fd = stream.fileno()
    while True:
        remain = deadline - time.monotonic()
        host.require(remain > 0 and select.select([fd], [], [], remain)[0], "evidence timed out")
        chunk = os.read(fd, min(16384, check.OBSERVATION_LIMIT + 1 - len(out)))
        if not chunk:
            return bytes(out)
        host.require(len(chunk) <= check.OBSERVATION_LIMIT - len(out), "evidence exceeds cap")
        out.extend(chunk)


def evidence(container_id):
    host.require(check.matches(container_id, check.HEX64), "unconfirmed evaluator ID")
    # Never call the generic capture_output/strip helper on evaluator output.
    # stderr from the container's test runner isn't evidence or published.
    deadline = time.monotonic() + 15
    with subprocess.Popen(
        [host._DOCKER_BIN, "container", "logs", container_id],
        cwd=dry.ROOT,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        env=host._CLIENT_ENV,
        close_fds=True,
    ) as proc:
        try:
            raw = _read_stream(proc.stdout, deadline)
            remain = deadline - time.monotonic()
            host.require(remain > 0 and proc.wait(timeout=remain) == 0, "evidence unavailable")
            return check.decode(raw)
        finally:
            if proc.poll() is None:
                proc.kill()


class Trial(dry.Trial):
    def __init__(self):
        host.require(
            (
                os.getenv("GITHUB_ACTIONS") == "true"
                and os.getenv("RUNNER_ENVIRONMENT") == "github-hosted"
            )
            or os.getenv("M46_DISPOSABLE_VM") == "isolated-synthetic-only",
            "requires explicitly disposable Linux Docker host",
        )
        binary = shutil.which("docker")
        host.require(binary is not None, "Docker executable unavailable")
        host._DOCKER_BIN = str(Path(binary).resolve())
        # endpoint() is called before resetting inherited client context information.
        self.target = host.endpoint()
        self.id = uuid.uuid4().hex
        self.prefix = check.PREFIX + self.id
        self.scratch = Path(
            tempfile.mkdtemp(prefix=self.prefix + "-", dir=os.getenv("RUNNER_TEMP"))
        )
        self.sig = self.scratch / "signatures"
        self.sig.mkdir(mode=0o755)
        self.context = self.scratch / "build"
        self.context.mkdir()
        self.path = self.scratch / "ledger.json"
        self.records = []
        self.ledger = {
            "run": self.id,
            "task": host.TASK,
            "context": self.target[0],
            "endpoint": self.target[1],
            "daemon": self.target[2],
            "scope": check.SCOPE,
            "resources": self.records,
            "cleanup": "NOT_VERIFIED",
            "retained": "shared base images, build cache, owned signature-only bind and ledger",
        }
        self.save()
        host._CLIENT_ENV = host.clean_client(self.scratch, self.target)
        self.client_target = host.endpoint()
        host.require(self.client_target[1:] == self.target[1:], "clean client daemon mismatch")
        self.ledger["clean_client_context"] = self.client_target[0]
        self.save()

    def source(self):
        extra = [
            "scripts/m46-xlsx-literal-ledger-check.py",
            "scripts/ci/test_m46_xlsx_literal_ledger.py",
            ".github/workflows/ci-full.yml",
            "scripts/ci/coverage.node.mjs",
        ]
        host.require(
            not host.call(["git", "status", "--porcelain", "--", *extra]).strip(),
            "hosted gate source must be clean",
        )
        super().source()
        if os.getenv("GITHUB_ACTIONS") == "true":
            host.require(os.getenv("GITHUB_SHA") == self.ledger["source_commit"], "wrong candidate")

    def test(self):
        self.source()
        scanner_image = self.build("clam", "infra/isolated-clam/Dockerfile")
        profile = self.build("profile", "services/m46-xlsx-evaluation/hosted/Dockerfile")
        evaluator = self.build(
            "evaluator", "services/m46-xlsx-evaluation/hosted/literal.Dockerfile", profile
        )
        negative = self.container(
            "negative", evaluator, "none", 512, 1, 16, 64, environment=ENV, command=("negative",)
        )
        self.start(negative)
        self.finish(negative, 180)
        obj = host.inspect("container", negative["id"])
        self.own(negative, obj)
        host.require(
            obj["HostConfig"]["NetworkMode"] == "none"
            and set(obj["NetworkSettings"]["Networks"]) <= {"none"},
            "negative container had a network",
        )
        neg = evidence(negative["id"])
        check.check_negative(neg)
        self.ledger["negative"] = neg
        self.save()
        network = self.network("scan", True)
        egress = self.network("signatures", False)
        host.require(not any(self.sig.iterdir()), "signature directory not empty")
        sig = self.container(
            "signatures",
            scanner_image,
            egress["name"],
            4096,
            1,
            64,
            128,
            priv=True,
            mount="rw",
            environment={"M46_RUN_ID": self.id},
            entry="/bin/sh",
            command=("-ec", host.UPDATE),
        )
        scanner = self.container(
            "scanner",
            scanner_image,
            network["name"],
            6144,
            1,
            128,
            512,
            mount="ro",
            environment={"TZ": "UTC"},
            reserve=4096,
        )
        self.start(sig)
        self.finish(sig, 300)
        marker = self.sig / ".m46-update-ok"
        host.require(
            marker.is_file()
            and not marker.is_symlink()
            and 0 <= time.time() - int(marker.read_text().strip()) < 3600,
            "official signature marker absent/stale",
        )
        self.start(scanner)
        self.scan_network(network, scanner)
        self.ready(scanner)
        positive = self.container(
            "positive",
            evaluator,
            "container:" + scanner["id"],
            512,
            1,
            16,
            64,
            environment=ENV,
            command=("positive",),
        )
        self.start(positive)
        self.scan_network(network, scanner)
        self.finish(positive, 560)
        pos = evidence(positive["id"])
        result = pos["result"]
        host.require(result in (check.OBSERVED, check.GAP), "uncertified literal outcome")
        check.check_documents(pos, int(time.time() * 1000), result)
        self.ledger["positive"] = pos
        self.save()
        self.ready(scanner)
        self.scan_network(network, scanner)
        self.ledger["result"] = result
        self.save()


def main():
    trial = None
    ok = False

    def interrupt(*_):
        raise host.Refusal("interrupted")

    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, interrupt)
    try:
        host.require(len(sys.argv) == 1, "no caller-supplied input is supported")
        trial = Trial()
        print("LEDGER", trial.path, flush=True)
        trial.test()
        ok = True
    except Exception as exc:  # noqa: BLE001 -- bounded diagnostic only, never raw logs/paths from documents
        print(
            "XLSX literal trial refused:",
            str(exc) if isinstance(exc, host.Refusal) else type(exc).__name__,
            file=sys.stderr,
        )
    finally:
        if trial:
            for sig in (signal.SIGINT, signal.SIGTERM):
                signal.signal(sig, signal.SIG_IGN)
            try:
                trial.cleanup()
            except Exception:  # noqa: BLE001 -- incomplete cleanup means this trial cannot pass
                ok = False
                print("CLEANUP BLOCKED; see exact ledger", file=sys.stderr)
    if ok:
        # Even a measured miss is left in the ledger. The independent gate MUST fail on a miss.
        print(trial.ledger["result"] + "; CLEANUP CONFIRMED; AUTHORITY NONE")
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
