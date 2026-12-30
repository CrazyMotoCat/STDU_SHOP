"""Entrypoint in the private evaluator container: sealed synthetic recipes only."""

# ruff: noqa: E402 -- isolated Python imports only from these fixed package paths.

import json
import platform
import pyexpat
import signal
import subprocess
import sys
import time
import unittest
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
PACKAGE = HERE.parent
sys.path[:0] = [str(HERE), str(PACKAGE), str(PACKAGE / "independent")]
from bounded import CHILD, Refused, _limits, need
from observe import _document, require_scope, three_documents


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


def group(names, expected):
    suite = unittest.TestLoader().loadTestsFromNames(names)
    result = unittest.TextTestRunner(stream=sys.stderr, verbosity=1).run(suite)
    need(
        result.wasSuccessful()
        and not (result.skipped or result.expectedFailures or result.unexpectedSuccesses)
        and result.testsRun == expected,
        "REQUIRED_TEST_GROUP_FAILED",
    )
    return result.testsRun


def boundary_matrix():
    # This networkless characterization runs each known synthetic independently
    # under both real OS barriers; no malformed source ever goes to ClamD.
    import math

    from bounded import _cpu, canonical, run_child
    from xlsx_fixture_boundaries import boundary_cases

    seen = set()
    accepted = refused = attempts = 0
    for case in boundary_cases():
        need(case.name not in seen and type(case.valid) is bool, "INVALID_BOUNDARY_CORPUS")
        seen.add(case.name)
        findings = []
        end = time.monotonic() + 30
        cpu_start = _cpu()
        for model in ("primary", "independent"):
            # Both models share one 20-CPU-second / 30-wall-second envelope.
            cpu = 20 if model == "primary" else math.floor(20 - (_cpu() - cpu_start))
            need(cpu >= 1, "PARSER_RESOURCE_LIMIT")
            attempts += 1
            try:
                findings.append(run_child(model, case.source, end, None, cpu))
            except Refused as e:
                need(
                    not case.valid and str(e) == "STRUCTURE_REFUSED", "UNEXPECTED_BOUNDARY_REFUSAL"
                )
            else:
                need(case.valid, "INVALID_BOUNDARY_ACCEPTED")
        if case.valid:
            need(
                len(findings) == 2
                and canonical(findings[0][0]) == canonical(findings[1][0])
                and findings[0][1] == findings[1][1],
                "BOUNDARY_DISAGREEMENT",
            )
            accepted += 1
        else:
            need(not findings, "INVALID_BOUNDARY_ACCEPTED")
            refused += 1
        need(time.monotonic() < end and _cpu() - cpu_start <= 20, "PARSER_RESOURCE_LIMIT")
    need((len(seen), accepted, refused, attempts) == (48, 17, 31, 96), "INCOMPLETE_BOUNDARY_CORPUS")
    return {"boundaryAccepted": accepted, "boundaryRefused": refused, "boundaryAttempts": attempts}


def negative():
    require_scope()
    import openpyxl
    import xlsx_second

    xlsx_second.preload_decoder()
    versions = {
        "pythonVersion": platform.python_version(),
        "expatVersion": pyexpat.EXPAT_VERSION,
        "zlibVersion": zlib.ZLIB_RUNTIME_VERSION,
        "decoderVersion": "libdeflate 1.23",
        "decoderSha256": xlsx_second.LIB_SHA,
        "openpyxlVersion": openpyxl.__version__,
    }
    need(
        versions["pythonVersion"] == "3.12.16"
        and versions["expatVersion"] == "expat_2.9.0"
        and versions["zlibVersion"] == "1.2.13"
        and versions["openpyxlVersion"] == "3.1.5",
        "PINNED_RUNTIME_REQUIRED",
    )
    counts = {
        "physicalTests": group(["test_xlsx_physical"], 14),
        "verifierTests": group(["test_second_model"], 7),
        "fixtureTests": group(
            ["test_xlsx_fixtures.FixtureSeals", "test_xlsx_fixtures.IndependentOffice"], 4
        ),
        "sandboxAndFrameTests": group(["test_runtime"], 7),
    }
    boundaries = boundary_matrix()
    guards = guard_signals()
    try:
        _document("e2e07-store", time.monotonic() + 181)
    except Refused as e:
        need(
            str(e) == "RESOURCE_UNAVAILABLE",
            "NETWORKLESS_REFUSAL_REQUIRED",
        )
    else:
        raise Refused("NETWORKLESS_REFUSAL_REQUIRED")
    return {
        "authority": "NONE",
        "result": "NETWORKLESS_XLSX_NEGATIVE_ONLY",
        **versions,
        **counts,
        **boundaries,
        "guardSignals": guards,
        "networklessRefusal": True,
    }


def main():
    need(len(sys.argv) == 2 and sys.argv[1] in ("positive", "negative"), "NO_INPUT_ALLOWED")
    obj = three_documents() if sys.argv[1] == "positive" else negative()
    print(json.dumps(obj, sort_keys=True, separators=(",", ":"), allow_nan=False))


if __name__ == "__main__":
    try:
        main()
    except Refused as failure:
        raise SystemExit(str(failure)) from None
    except Exception:  # noqa: BLE001 -- never log untrusted parser/AV output
        raise SystemExit("COMPONENT_UNAVAILABLE") from None
