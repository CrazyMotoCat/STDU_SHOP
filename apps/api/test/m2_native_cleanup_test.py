"""Actual subprocess lifetime regressions for the Linux-only M2 replay."""

import os
import runpy
import subprocess as sp
import sys
import unittest
from pathlib import Path

MODULE = Path(__file__).resolve().parents[1] / "scripts/m2-catalog-acceptance-native.py"


@unittest.skipUnless(
    sys.platform == "linux", "Linux-only native runner; Docker is separate"
)
class CleanupTests(unittest.TestCase):
    def owned_case(self, detached):
        lab = runpy.run_path(str(MODULE))
        lab["adopt_own_orphans"]()
        code = (
            "import sys,subprocess as s; p=s.Popen([sys.executable,'-c','import time;time.sleep(80)'],"
            f"start_new_session={detached!r},stdout=s.DEVNULL,stderr=s.DEVNULL); print(p.pid)"
        )
        leader = sp.Popen(
            [sys.executable, "-c", code],
            start_new_session=True,
            stdout=sp.PIPE,
            text=True,
        )
        try:
            output, _ = leader.communicate(timeout=5)
            self.assertEqual(leader.returncode, 0)
            follower = int(output.strip())
            os.kill(follower, 0)
            if detached:
                self.assertNotEqual(os.getpgid(follower), leader.pid)
            else:
                self.assertEqual(os.getpgid(follower), leader.pid)
            failures, stopped = lab["cleanup_owned"]([leader])
            self.assertTrue(stopped)
            self.assertEqual(failures, [])
            with self.assertRaises(ProcessLookupError):
                os.kill(follower, 0)
            self.assertFalse(lab["group_exists"](leader.pid))
        finally:
            lab["cleanup_owned"]([leader])

    def test_inherited_group_after_leader_exits(self):
        self.owned_case(False)

    def test_detached_owned_session_reaped_after_leader_exits(self):
        self.owned_case(True)

    def test_first_cleanup_refusal_does_not_abandon_another_owned_group(self):
        # The sentinel really belongs to this supervisor, not to the child
        # runner. A stale historical group ID must not authorize its signal.
        sentinel = sp.Popen(
            [sys.executable, "-c", "import time;time.sleep(60)"], start_new_session=True
        )
        worker = """import os,runpy,subprocess as sp,sys
m=runpy.run_path(sys.argv[1]);m["adopt_own_orphans"]()
owned=sp.Popen([sys.executable,"-c","import time;time.sleep(60)"],start_new_session=True)
class Historical:
    pid=int(sys.argv[2])
    def poll(self):return 0
errors,stopped=m["cleanup_owned"]([owned,Historical()])
assert errors and not stopped and "refusing signal" in ' '.join(errors)
assert not m["group_exists"](owned.pid)
os.kill(Historical.pid,0)
"""
        try:
            completed = sp.run(
                [sys.executable, "-c", worker, str(MODULE), str(sentinel.pid)],
                timeout=20,
                check=False,
            )
            self.assertEqual(completed.returncode, 0)
            self.assertIsNone(sentinel.poll())
        finally:
            sentinel.terminate()
            sentinel.wait(timeout=5)


if __name__ == "__main__":
    unittest.main()
