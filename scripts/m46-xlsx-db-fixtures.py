"""Generate only sealed XLSX source bytes, inside the credentialless networkless image."""

import base64
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

PACKAGE = Path("/opt/m46/services/m46-xlsx-evaluation")
sys.path.insert(0, str(PACKAGE))
from xlsx_fixtures import RECIPES, SEALED_DIGESTS, build_fixture  # noqa: E402


def main():
    if len(sys.argv) != 1 or any(k.startswith(("M46_", "PG")) for k in os.environ):
        raise ValueError("FIXTURE_SCOPE")
    # Independent source-position oracle supplies only bounded identities, not raw strings.
    r = subprocess.run(
        [sys.executable, "-I", "-B", str(PACKAGE / "db_verify/oracle.py")],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        timeout=10,
        env={"LANG": "C.UTF-8", "TZ": "UTC"},
        cwd="/",
    )
    if not 0 < len(r.stdout) <= 96 * 1024:
        raise ValueError("ORACLE_SIZE")
    expected = json.loads(r.stdout.decode("ascii"))
    if not isinstance(expected, list) or [f.get("fixtureId") for f in expected] != list(RECIPES):
        raise ValueError("ORACLE_IDENTITY")
    result = []
    for f, recipe in zip(expected, RECIPES, strict=True):
        src = build_fixture(recipe)
        sha, size = SEALED_DIGESTS[recipe]
        if (hashlib.sha256(src).hexdigest(), len(src)) != (sha, size) or (
            f.get("originalSha256"),
            f.get("originalSize"),
        ) != (sha, size):
            raise ValueError("FIXTURE_SEAL")
        result.append({**f, "source_b64": base64.b64encode(src).decode("ascii")})
    data = json.dumps(
        result, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False
    )
    if len(data) > 128 * 1024:
        raise ValueError("FIXTURE_OUTPUT_SIZE")
    print(data)


if __name__ == "__main__":
    try:
        main()
    except Exception:  # noqa: BLE001 -- never publish raw fixture or diagnostic values
        raise SystemExit("FIXTURE_REFUSED") from None
