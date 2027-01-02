"""Entrypoint in the private evaluator container: sealed synthetic recipes only."""

# ruff: noqa: E402 -- isolated Python imports only from these fixed package paths.

import json
import os
import platform
import pyexpat
import signal
import subprocess
import sys
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
PACKAGE = HERE.parent
sys.path[:0] = [str(HERE), str(PACKAGE), str(PACKAGE / "independent")]
from bounded import Refused, _limits, need
from dry_trial import group
from literal_observe import PROFILE, _document, three_documents
from observe import require_scope

CHILD = HERE / "literal_child.py"


def guard_signals():
    signals = {}
    for key in ("file", "socket"):
        proc = subprocess.run(
            [sys.executable, "-I", "-S", "-B", str(CHILD), "guard-" + key],
            cwd="/",
            input=b"",
            capture_output=True,
            timeout=10,
            check=False,
            close_fds=True,
            start_new_session=True,
            env={"LANG": "C.UTF-8", "TZ": "UTC"},
            preexec_fn=lambda: _limits(5),
        )
        need(
            proc.returncode == -signal.SIGSYS and not proc.stdout and not proc.stderr,
            "OS_GUARD_NOT_ENFORCED",
        )
        signals[key] = "SIGSYS"
    return signals


def negative():
    import openpyxl
    import xlsx_second

    xlsx_second.preload_decoder()
    need(
        platform.python_version() == "3.12.16"
        and platform.machine() == "x86_64"
        and pyexpat.EXPAT_VERSION == "expat_2.9.0"
        and zlib.ZLIB_RUNTIME_VERSION == "1.2.13"
        and openpyxl.__version__ == "3.1.5",
        "PINNED_RUNTIME_REQUIRED",
    )
    counts = {
        "independentTests": group(["test_second_literal"], 6),
        "boundedTests": group(["test_literal_bounded"], 6),
        "observerTests": group(["test_literal_observe"], 8),
    }
    guards = guard_signals()
    try:
        _document("e2e07-store")
    except Refused as e:
        need(str(e) == "RESOURCE_UNAVAILABLE", "NETWORKLESS_REFUSAL_REQUIRED")
    else:
        raise Refused("NETWORKLESS_REFUSAL_REQUIRED")
    return {
        "authority": "NONE",
        "profile": PROFILE,
        "databaseProof": False,
        "positiveAdmission": False,
        "result": "NETWORKLESS_XLSX_LITERAL_TESTS_ONLY",
        **counts,
        "guardSignals": guards,
        "networklessRefusal": True,
    }


def main():
    need(len(sys.argv) == 2 and sys.argv[1] in ("positive", "negative"), "NO_INPUT_ALLOWED")
    require_scope()
    need(os.environ.get("M46_XLSX_LITERAL_EVALUATION") == PROFILE, "ISOLATED_PROFILE_REQUIRED")
    obj = three_documents() if sys.argv[1] == "positive" else negative()
    print(json.dumps(obj, sort_keys=True, separators=(",", ":"), allow_nan=False))


if __name__ == "__main__":
    try:
        main()
    except Refused as failure:
        raise SystemExit(str(failure)) from None
    except Exception:  # noqa: BLE001 -- never log untrusted parser/AV output
        raise SystemExit("COMPONENT_UNAVAILABLE") from None
