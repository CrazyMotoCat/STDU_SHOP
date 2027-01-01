"""Run and verify the four native Windows ingestion boundary cases only."""

import os
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

EXPECTED = frozenset(
    {
        "test_windows_junction_cannot_escape_staging[ancestor]",
        "test_windows_junction_cannot_escape_staging[workspace]",
        "test_windows_junction_cannot_escape_staging[job]",
        "test_windows_raw_reparse_attribute_rejected_before_stat",
    }
)


def verify_report(path: Path) -> None:
    root = ET.parse(path).getroot()
    cases = list(root.iter("testcase"))
    names = [case.get("name") for case in cases]
    if (
        len(names) != len(EXPECTED)
        or set(names) != EXPECTED
        or any(
            list(case.iter(tag))
            for case in cases
            for tag in ("failure", "error", "skipped")
        )
    ):
        raise ValueError("Incomplete or skipped native Windows ingestion scenarios.")


def main() -> None:
    if sys.platform != "win32":
        raise RuntimeError("Native Windows is required; no emulated proof is accepted.")
    root = Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory(prefix="stdu-m1-windows-") as directory:
        report = Path(directory) / "junit.xml"
        subprocess.run(
            [
                sys.executable,
                "-B",
                "-m",
                "pytest",
                "-q",
                "services/ingestion/tests/test_supplier_ingestion.py",
                "-k",
                "windows_junction or windows_raw_reparse",
                "--junitxml=" + os.fspath(report),
            ],
            cwd=root,
            check=True,
        )
        verify_report(report)
    print("M1_WINDOWS_INGESTION_VERIFIED 4/4")


if __name__ == "__main__":
    main()
