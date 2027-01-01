"""One exact-owned disposable XLSX dry characterization. No customer files or admission."""

from __future__ import annotations

import importlib.util
import io
import os
import re
import shutil
import signal
import sys
import tarfile
import tempfile
import time
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
PACKAGE = HERE.parent
ROOT = PACKAGE.parents[1]
PDF = ROOT / "services" / "m46-pdf-profile"


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError("missing reviewed support")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# Only exact Docker ownership, UID/env/resource checks, genuine ClamD bootstrap
# and cleanup primitives are reused. The XLSX recipe, ledger, validators, container
# images and task run namespaces are distinct and never use a PDF positive proof.
host = load("m46_pdf_host_ownership", PDF / "hosted" / "run.py")
check = load("m46_xlsx_ledger_verifier", ROOT / "scripts" / "m46-xlsx-dry-ledger-check.py")
SCOPE = [
    "infra/isolated-clam",
    "services/m46-xlsx-evaluation",
    "scripts/m46-xlsx-dry-ledger-check.py",
    "services/m46-pdf-profile/hosted/run.py",
    *[
        "services/m46-pdf-profile/pdf_text_one/" + n + ".py"
        for n in ("__init__", "frame", "inventory", "observation")
    ],
    *[
        "services/catalog-document-scanner/catalog_document_scanner/" + n + ".py"
        for n in ("__init__", "common", "sandbox")
    ],
]
ENV = {
    "NODE_ENV": "test",
    "APP_ENV": "development",
    "M46_XLSX_EVALUATION": "XLSX-TEXT-1",
    "TZ": "UTC",
}


class Trial(host.Trial):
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
        self.prefix = "stdu-m46-xlsx-" + self.id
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
            "scope": "GENERATED_ONLY_XLSX_NO_DB_OR_AUTHORITY",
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

    def own(self, record, obj):
        if getattr(self, "_cleaning", False):
            host.require(
                record.get("request_returned") is True and "id" in record,
                "unconfirmed creation identity; do not remove",
            )
        return super().own(record, obj)

    def cleanup(self):
        # Never adopt a matching name/label after an interrupted create.
        self._cleaning = True
        try:
            super().cleanup()
        finally:
            self._cleaning = False

    def source(self):
        host.require(
            not host.call(["git", "status", "--porcelain", "--", *SCOPE]).strip(),
            "scoped source must be clean",
        )
        commit = host.call(["git", "rev-parse", "HEAD"]).decode().strip()
        host.require(re.fullmatch("[a-f0-9]{40}", commit), "invalid source commit")
        self.ledger["source_commit"] = commit
        self.save()
        with tarfile.open(
            fileobj=io.BytesIO(host.call(["git", "archive", commit, *SCOPE], timeout=45))
        ) as archive:
            archive.extractall(self.context, filter="data")

    def test(self):
        self.source()
        scanner_image = self.build("clam", "infra/isolated-clam/Dockerfile")
        evaluator = self.build("evaluator", "services/m46-xlsx-evaluation/hosted/Dockerfile")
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
        neg = host.decode_output(host.docker("container", "logs", negative["id"]))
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
        pos = host.decode_output(host.docker("container", "logs", positive["id"]))
        result = {
            "VERIFIED_FAIL_CLOSED_XLSX_COVERAGE_GAP": "VERIFIED_FAIL_CLOSED_XLSX_COVERAGE_GAP",
            "REAL_ISOLATED_XLSX_DRY_COMPONENT_ONLY": "PASS_REAL_ISOLATED_XLSX_DRY_COMPONENT_ONLY",
        }.get(pos["result"])
        host.require(result is not None, "uncertified outcome")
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
            "XLSX dry trial refused:",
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
        # A verified coverage gap is not qualification. Neither outcome authorizes access.
        print(trial.ledger["result"] + "; CLEANUP CONFIRMED; AUTHORITY NONE")
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
