"""Linux-only disposable-test process boundary; no external PID is targeted."""

import ctypes
import os
import signal
import sys
import time
from pathlib import Path

# Reserved boundary-failure code. Never present unverified cleanup as success.
UNCERTAIN = 125
request = None


def interrupt(signum, _frame):
    global request
    if request is None:
        request = signum


def main():
    parent, grace, force = int(sys.argv[1]), float(sys.argv[2]), float(sys.argv[3])
    command = sys.argv[4:]
    if not command or min(grace, force) <= 0 or os.getpid() != os.getsid(0):
        return UNCERTAIN
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, interrupt)
    libc = ctypes.CDLL(None, use_errno=True)
    # Adopt all orphaned descendants, even ones that started a new session.
    # Parent death requests teardown too; check PPID to close the startup race.
    if libc.prctl(36, 1, 0, 0, 0) != 0 or libc.prctl(1, signal.SIGTERM, 0, 0, 0) != 0:
        return UNCERTAIN
    if os.getppid() != parent or request is not None:
        return 143
    children = Path(f"/proc/self/task/{os.getpid()}/children")

    # Only this single-threaded supervisor waits/reaps children. Their kernel
    # PIDs cannot be recycled between this listing and signal delivery.
    def owned_children():
        try:
            return [int(raw) for raw in children.read_text().split()]
        except FileNotFoundError:
            # Some kernels omit CONFIG_CHECKPOINT_RESTORE's children file.
            # Read relationship metadata only. Never signal a PID whose
            # current PPid is not this supervisor; no process-name matching.
            result = []
            with os.scandir("/proc") as entries:
                for entry in entries:
                    if not entry.name.isdecimal():
                        continue
                    try:
                        stat = Path(entry.path, "stat").read_bytes()
                        if int(stat.rsplit(b")", 1)[1].split()[1]) == os.getpid():
                            result.append(int(entry.name))
                    except (FileNotFoundError, ProcessLookupError, PermissionError):
                        continue
            return result

    owned_children()
    leader = os.fork()
    if leader == 0:
        for sig in (signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, signal.SIG_DFL)
        try:
            os.execvp(command[0], command)
        except OSError:
            os._exit(127)
    leader_status = None
    stopped_at = None
    orphaned = False
    term_sent = set()
    while True:
        try:
            while True:
                pid, status = os.waitpid(-1, os.WNOHANG)
                if pid == 0:
                    break
                term_sent.discard(pid)
                if pid == leader:
                    leader_status = os.waitstatus_to_exitcode(status)
        except ChildProcessError:
            if leader_status is None:
                return UNCERTAIN
            if request is not None:
                return 128 + request
            if orphaned and leader_status == 0:
                return 124
            return leader_status if leader_status >= 0 else 128 - leader_status
        if request is not None or leader_status is not None:
            if stopped_at is None:
                stopped_at = time.monotonic()
                orphaned = request is None
            elapsed = time.monotonic() - stopped_at
            if elapsed >= grace + force:
                print("Owned descendant shutdown not confirmed", file=sys.stderr)
                return UNCERTAIN
            # No broad group kill, no process discovery outside this boundary.
            # Killing a direct child adopts its descendants here for the next
            # iteration. A zombie cannot hold a writable file/socket open;
            # waitpid above nevertheless reaps every child before success.
            for pid in owned_children():
                sig = signal.SIGKILL if elapsed >= grace else signal.SIGTERM
                if sig == signal.SIGTERM and pid in term_sent:
                    continue
                try:
                    os.kill(pid, sig)
                    term_sent.add(pid)
                except ProcessLookupError:
                    pass
        time.sleep(0.025)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, IndexError):
        print("Owned process boundary unavailable or uncertain", file=sys.stderr)
        sys.exit(UNCERTAIN)
