"""Generated-only container proof. No source path, payload, database or grant."""

import dataclasses
import json
import platform
import sys
import time
import unittest
from pathlib import Path

from fixture import file, objects
from live_trial import harmless_control
from pdf_text_one.frame import Refused, digest, must
from pdf_text_one.inventory import inspect_exact
from pdf_text_one.observation import _resource, observe_isolated

META = {"declared_type": "application/pdf", "declared_extension": ".pdf"}


def sample(page, idx):
    return (
        f"BT /F1 12 Tf 32 700 Td (SKU | QUANTITY | UNIT) Tj 0 -18 Td "
        f"(MX{page + 17}-{idx} | {page + idx + 1}.125 | pcs) Tj ET\n"
    ).encode("ascii")


def generated(pages=2, streams=1):
    objs, wanted = objects(pages=pages, streams=streams, text=sample)
    return file(objs), wanted


def positive():
    # The independent fixture inventory is established before the evaluator
    # sees the source. One case has the exact 16-page / 32-stream maxima.
    results = []
    before = _resource(time.monotonic() + 3, None)
    for pages, streams in ((2, 1), (16, 2)):
        data, wanted = generated(pages, streams)
        obs = observe_isolated(
            data, digest(data), len(data), time.monotonic() + 180, **META
        )
        must(obs.environment == "ISOLATED_SIDECAR" and obs.instance == before[0])
        must(obs.profile == "PDF-TEXT-1" and obs.original_reply == "NO_DETECTION")
        must(
            obs.original_size == len(data) and obs.original_sha256 == digest(data).hex()
        )
        must(obs.pages == pages and len(obs.streams) == pages * streams)
        must(before[1] <= obs.probe_before_ms < obs.probe_after_ms)
        for actual, (obj, page, raw, decoded) in zip(obs.streams, wanted, strict=True):
            must(
                (
                    actual.object_id,
                    actual.page,
                    actual.raw_size,
                    actual.raw_sha256,
                    actual.decoded_size,
                    actual.decoded_sha256,
                    actual.scanner_reply,
                )
                == (
                    obj,
                    page,
                    len(raw),
                    digest(raw).hex(),
                    len(decoded),
                    digest(decoded).hex(),
                    "NO_DETECTION",
                )
            )
            must(data[actual.raw_offset : actual.raw_offset + actual.raw_size] == raw)
        if results:
            must(obs.fingerprint == results[0]["fingerprint"])
            must(obs.probe_before_ms >= results[-1]["probe_after_ms"])
        results.append(dataclasses.asdict(obs))
    source, _ = generated()
    denied = (
        (source + b"\n", META, "STRUCTURE_REFUSED"),
        (generated(pages=17)[0], META, "STRUCTURE_REFUSED"),
        (
            source,
            {"declared_type": "text/plain", "declared_extension": ".pdf"},
            "SOURCE_MISMATCH",
        ),
    )
    for data, meta, reason in denied:
        try:
            observe_isolated(
                data, digest(data), len(data), time.monotonic() + 30, **meta
            )
        except Refused as failure:
            must(str(failure) == reason)
        else:
            raise Refused("PROFILE_NEGATIVE_ACCEPTED")
    # A scanner-only standard control outside the permitted PDF grammar.
    # Neither the control nor the decompressed bytes constitute a valid PDF.
    harmless_control(3310, results[0]["fingerprint"], time.monotonic() + 30)
    after = _resource(time.monotonic() + 3, None)
    must(after[0] == before[0] and after[1] >= results[-1]["probe_after_ms"])
    return {
        "authority": "NONE",
        "result": "REAL_ISOLATED_COMPONENT_ONLY",
        "before": {"instance": before[0], "ms": before[1]},
        "after": {"instance": after[0], "ms": after[1]},
        "documents": results,
        "separate_av_component_control": "DETECTION",
        "profile_refusals": len(denied),
    }


def pinned_negative_tests():
    # The reviewed digest-pinned evaluator image, not a separately downloaded
    # interpreter on the GitHub host, runs all three test groups with no network.
    import pikepdf

    versions = {
        "python_version": platform.python_version(),
        "pikepdf_version": pikepdf.__version__,
        "libqpdf_version": pikepdf.__libqpdf_version__,
    }
    must(
        versions
        == {
            "python_version": "3.12.16",
            "pikepdf_version": "10.19.0",
            "libqpdf_version": "12.4.4",
        }
        and platform.machine() == "x86_64",
        "PINNED_RUNTIME_REQUIRED",
    )
    package = Path(__file__).resolve().parents[1]
    groups = (
        (
            "functional_tests",
            22,
            unittest.TestLoader().discover(str(package / "tests"), pattern="test_*.py"),
        ),
        (
            "verifier_tests",
            10,
            unittest.TestLoader().loadTestsFromName("verifier.test_evidence"),
        ),
        (
            "host_policy_tests",
            9,
            unittest.TestLoader().discover(
                str(package / "hosted"), pattern="test_runner.py"
            ),
        ),
    )
    counts = {}
    for key, minimum, suite in groups:
        result = unittest.TextTestRunner(stream=sys.stderr, verbosity=1).run(suite)
        must(
            result.wasSuccessful()
            and result.testsRun >= minimum
            and not result.skipped,
            "REQUIRED_TEST_GROUP_FAILED",
        )
        counts[key] = result.testsRun
    return {**versions, **counts}


def negative():
    # Run without any network. These are deterministic parser, metadata and
    # refusal tests, not mock scanner success and not actual engine evidence.
    tested = pinned_negative_tests()
    source, _ = generated()
    for data, reason in (
        (source + b"\n", "STRUCTURE_REFUSED"),
        (generated(pages=17)[0], "STRUCTURE_REFUSED"),
    ):
        try:
            inspect_exact(data, digest(data), len(data), time.monotonic() + 30)
        except Refused as e:
            must(str(e) == reason)
        else:
            raise Refused("NEGATIVE_ACCEPTED")
    try:
        observe_isolated(
            source, digest(source), len(source), time.monotonic() + 10, **META
        )
    except Refused as e:
        must(str(e) in ("RESOURCE_UNAVAILABLE", "SCANNER_UNAVAILABLE"))
    else:
        raise Refused("NETWORK_NEGATIVE_ACCEPTED")
    return {
        "authority": "NONE",
        "result": "NETWORKLESS_NEGATIVE_ONLY",
        **tested,
        "networkless_refusal": True,
        "structural_refusals": 2,
    }


def main():
    must(len(sys.argv) == 2 and sys.argv[1] in ("positive", "negative"), "INVALID_MODE")
    result = positive() if sys.argv[1] == "positive" else negative()
    print(json.dumps(result, sort_keys=True, separators=(",", ":")))


if __name__ == "__main__":
    try:
        main()
    except Refused as failure:
        raise SystemExit(str(failure)) from None
    except OSError:
        raise SystemExit("SCANNER_UNAVAILABLE") from None
