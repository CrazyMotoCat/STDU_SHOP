"""Linux only: verify the R1-002B worker and all its descendants have exited.

A process group alone cannot prove this: Chromium may start another session.
Only this supervisor's direct/adopted children are waitable or eligible for a
pidfd signal. No process-name search, host-wide process list or PID-based kill.
"""

import ctypes
import json
import os
import signal
import subprocess
import sys
import time
import uuid
from pathlib import Path


def enable_subreaper():
    api = ctypes.CDLL(None, use_errno=True)
    enabled = ctypes.c_int()
    if api.prctl(36, 1, 0, 0, 0) or api.prctl(37, ctypes.byref(enabled), 0, 0, 0):
        raise OSError("Linux child subreaper unavailable")
    if (
        not enabled.value
        or not hasattr(os, "pidfd_open")
        or not hasattr(os, "waitid")
        or not hasattr(os, "P_PIDFD")
        or not hasattr(signal, "pidfd_send_signal")
    ):
        raise RuntimeError("Kernel child proof unavailable")


def signal_owned(signum, already, worker_pid):
    # Some kernels omit CONFIG_PROC_CHILDREN. Never enumerate the host: in
    # that case signal only our known root and demand ECHILD within the budget.
    member_file = Path("/proc/thread-self/children")
    ids = (
        [int(raw) for raw in member_file.read_text().split()]
        if member_file.exists()
        else [worker_pid]
    )
    for pid in ids:
        if (pid, signum) in already:
            continue
        try:
            fd = os.pidfd_open(pid)
        except ProcessLookupError:
            continue
        try:
            # ECHILD means a stale/reused PID is NOT ours. The fd pins identity.
            if os.waitid(os.P_PIDFD, fd, os.WNOHANG | os.WNOWAIT | os.WEXITED) is None:
                signal.pidfd_send_signal(fd, signum)
                already.add((pid, signum))
        except (ChildProcessError, ProcessLookupError):
            pass
        finally:
            os.close(fd)


def supervise(root, run, args):
    if str(uuid.UUID(run)) != run or not args:
        raise ValueError("Invalid run")
    base = Path(root) / ".local" / "r1-002b-lab"
    folder = base / run
    if base.resolve() != base or folder.resolve() != folder:
        raise ValueError("Invalid run directory")
    ledger = json.loads((folder / "ledger.json").read_text())
    if (
        (base / "active.lock").read_text() != run
        or ledger.get("run") != run
        or ledger.get("workload") != "RUNNING"
    ):
        raise RuntimeError("No current private run lease")
    receipt = folder / "process-quiescence.json"
    if receipt.exists():
        raise RuntimeError("Unexpected existing receipt")
    parent = os.getppid()
    interrupted = False

    def cancel(*unused):
        nonlocal interrupted
        interrupted = True

    signal.signal(signal.SIGTERM, cancel)
    signal.signal(signal.SIGINT, cancel)
    worker = subprocess.Popen(args, stdin=subprocess.DEVNULL)
    root_exit = None
    deadline = time.monotonic() + 720
    cleanup_start = None
    sent = set()
    adopted = 0
    while True:
        try:
            while True:
                pid, status = os.waitpid(-1, os.WNOHANG)
                if pid == 0:
                    break
                if pid == worker.pid:
                    root_exit = os.waitstatus_to_exitcode(status)
                    worker.returncode = root_exit
                else:
                    adopted += 1
        except ChildProcessError:
            # Kernel ECHILD from an active subreaper is the positive proof.
            if root_exit is None:
                raise RuntimeError("Root worker exit not verified")
            record = {
                "run": run,
                "method": "LINUX_SUBREAPER_ECHILD",
                "quiescent": True,
                "rootExit": root_exit,
                "adoptedReaped": adopted,
                "interrupted": interrupted,
                "signalsSent": len(sent),
            }
            tmp = folder / "process-quiescence.tmp"
            with tmp.open("x", encoding="utf-8") as f:
                json.dump(record, f)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, receipt)
            # Orphans requiring intervention remain a failed workload, never a green test.
            return 0 if root_exit == 0 and not interrupted and not sent else 1
        now = time.monotonic()
        if now >= deadline or os.getppid() != parent:
            interrupted = True
        if interrupted or root_exit is not None:
            if cleanup_start is None:
                cleanup_start = now
            elapsed = now - cleanup_start
            if elapsed >= 4:
                raise RuntimeError(
                    "Owned children still not proven quiescent; no receipt"
                )
            if elapsed >= 1.25:
                signal_owned(signal.SIGKILL, sent, worker.pid)
            elif elapsed >= 0.3:
                signal_owned(signal.SIGTERM, sent, worker.pid)
        time.sleep(0.02)


if __name__ == "__main__":
    enable_subreaper()
    if sys.argv[1:] == ["--check"]:
        print("R1_002B_SUBREAPER_READY", ".".join(map(str, sys.version_info[:3])))
        sys.exit(0)
    sys.exit(supervise(sys.argv[1], sys.argv[2], sys.argv[3:]))
