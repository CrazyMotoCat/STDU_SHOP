"""Negative integration: two termination signals cannot publish a false diagnostics receipt."""

import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time

root = Path(__file__).resolve().parents[1]
proof = root / "scripts/m1-diagnostics-proof.py"


def descendants(pid):
    # Read only PID/start-time relationships. Never signal these descendants
    # from the observer: the runner's ownership boundary must clean them itself.
    rows = {}
    for entry in Path("/proc").iterdir():
        if entry.name.isdecimal():
            try:
                stat = (entry / "stat").read_bytes().rsplit(b")", 1)[1].split()
                rows[int(entry.name)] = (int(stat[1]), int(stat[19]))
            except (FileNotFoundError, ProcessLookupError, PermissionError):
                continue
    ids, found = {pid}, {}
    while ids:
        found_now = {
            child: start for child, (parent, start) in rows.items() if parent in ids and child not in found
        }
        found.update(found_now)
        ids = set(found_now)
    return found


def release_verified(base, observed_absent):
    # Never recursively remove the child runner's retained directory. rmdir
    # is also atomic against unexpected files appearing after our checks.
    if not observed_absent or any(base.iterdir()):
        raise RuntimeError("interruption cleanup is unverified")
    base.rmdir()


def retention_negative(base):
    control = base / "guard-control"
    control.mkdir()
    residual = control / "retained-lab"
    residual.mkdir()
    try:
        release_verified(control, True)
    except RuntimeError:
        pass
    if not residual.is_dir():
        raise RuntimeError("observer erased retained child lab")
    residual.rmdir()  # only this explicit, newly created empty fixture
    try:
        release_verified(control, False)
    except RuntimeError:
        pass
    if not control.is_dir():
        raise RuntimeError("observer erased unverified lab")
    release_verified(control, True)


def run():
    base = Path(tempfile.mkdtemp(prefix="stdu-diagnostics-interrupt-"))
    try:
        retention_negative(base)
        child = subprocess.Popen(
            [sys.executable, "-B", str(proof)],
            cwd=root,
            env={**os.environ, "TMPDIR": base},
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        try:
            end = time.monotonic() + 35
            while time.monotonic() < end and child.poll() is None:
                if any(
                    b'"code":"READINESS_DOWN"' in f.read_bytes()
                    for f in Path(base).glob("stdu-m1-diag-*/web.log")
                ):
                    break
                time.sleep(0.02)
            else:
                raise RuntimeError("interruption did not reach actual running services")
            owned = descendants(child.pid)
            if len(owned) < 4:
                raise RuntimeError("no actual descendant tree observed")
            child.send_signal(signal.SIGTERM)
            child.send_signal(signal.SIGINT)
            stdout, stderr = child.communicate(timeout=25)
            if child.returncode == 0 or stdout or b"diagnostic trial interrupted" not in stderr:
                raise RuntimeError("interruption result invalid")
            if list(Path(base).iterdir()):
                raise RuntimeError("ordinary interruption did not release its own lab")
            for pid, start in owned.items():
                try:
                    fields = Path(f"/proc/{pid}/stat").read_bytes().rsplit(b")", 1)[1].split()
                except (FileNotFoundError, ProcessLookupError):
                    continue
                if int(fields[19]) == start:
                    raise RuntimeError("owned process identity survived shutdown")
        finally:
            if child.poll() is None:
                child.send_signal(signal.SIGTERM)
                child.wait(25)
        # Reached only after all observed PID/start-time identities are absent
        # and child output proved interruption rather than a false receipt.
        release_verified(base, True)
    except BaseException:
        print("Observer blocked; retained private observer directory: " + str(base), file=sys.stderr)
        raise


if __name__ == "__main__":
    run()
    print("M1_DIAGNOSTICS_INTERRUPT_NEGATIVE_PASS repeated_signal=1 descendants_absent=1 receipt_absent=1")
