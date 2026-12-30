"""Bounded frame, declaration, OS and controlled refusal tests; not genuine AV evidence."""

import copy
import struct
import threading
import time
import unittest
from unittest.mock import patch

import bounded
import dry_trial
import observe
from xlsx_fixtures import RECIPES, SEALED_DIGESTS, build_fixture, expected_manifest, expected_parts


def block(b):
    return struct.pack("!I", len(b)) + b


def frame(man, parts):
    return block(bounded.canonical(man)) + b"".join(block(b) for b in parts)


class Runtime(unittest.TestCase):
    def test_exact_framing_and_all_seals_under_two_actual_os_sandboxes(self):
        for k in RECIPES:
            src = build_fixture(k)
            digest, size = SEALED_DIGESTS[k]
            m, parts = observe.inspect_seal(
                k, src, size, digest, observe.MIME, ".xlsx", time.monotonic() + 30
            )
            self.assertEqual(bounded.canonical(m), bounded.canonical(expected_manifest(k)))
            self.assertEqual(parts, tuple(b for _, b in expected_parts(k)))

    def test_complete_bounded_frame_eof_and_no_omissions(self):
        src = build_fixture(RECIPES[1])
        man = expected_manifest(RECIPES[1])
        parts = tuple(b for _, b in expected_parts(RECIPES[1]))
        good = frame(man, parts)
        self.assertEqual(bounded.decode(src, good), (man, parts))
        for bad in (
            b"",
            good[:-1],
            good + b"\0",
            good + good,
            struct.pack("!I", bounded.MAX_MANIFEST + 1) + b"{}",
            frame(man, parts[:-1]),
            frame(man, parts + (parts[-1],)),
            frame(man, parts[::-1]),
            frame(man, (*parts[:-1], parts[-1] + b" ")),
        ):
            with self.assertRaises(bounded.Refused):
                bounded.decode(src, bad)

    def test_type_confusion_unknown_fields_crc_offsets_size_and_raw_bytes(self):
        k = "e2e07-store"
        src = build_fixture(k)
        orig = expected_manifest(k)
        parts = tuple(b for _, b in expected_parts(k))
        for field, value in (
            ("index", False),
            ("method", True),
            ("localOffset", 1),
            ("dataOffset", 0),
            ("centralOffset", 0),
            ("packedSize", 1),
            ("packedSha256", "0" * 64),
            ("decodedSize", True),
            ("decodedSha256", "0" * 64),
            ("crc32", "ffffffff"),
            ("path", "xl/unlisted.xml"),
            ("mime", "text/plain"),
            ("role", "worksheet"),
            ("extra", 1),
        ):
            man = copy.deepcopy(orig)
            man["members"][0][field] = value
            with self.assertRaises(bounded.Refused):
                bounded.decode(src, frame(man, parts))
        pos = src.index(parts[0])
        altered = src[:pos] + bytes([src[pos] ^ 1]) + src[pos + 1 :]
        man = copy.deepcopy(orig)
        man["originalSha256"] = bounded.sha(altered)
        with self.assertRaises(bounded.Refused):
            bounded.decode(altered, frame(man, parts))

    def test_real_models_fail_closed_on_unaccounted_source(self):
        src = build_fixture("e2e07-store") + b"!"
        for model in ("primary", "independent"):
            with self.assertRaisesRegex(bounded.Refused, "^STRUCTURE_REFUSED$"):
                bounded.run_child(model, src, time.monotonic() + 30, None, 20)

    def test_wrong_declaration_source_or_job_deadline(self):
        k = "e2e07-store"
        src = build_fixture(k)
        sha, size = SEALED_DIGESTS[k]
        stop = time.monotonic() + 30
        for m, e, s, h, r in (
            (observe.MIME, ".xls", size, sha, k),
            ("text/plain", ".xlsx", size, sha, k),
            (observe.MIME, ".xlsx", size + 1, sha, k),
            (observe.MIME, ".xlsx", size, "0" * 64, k),
            (observe.MIME, ".xlsx", size, sha, "unknown"),
        ):
            with self.assertRaisesRegex(bounded.Refused, "^SOURCE_MISMATCH$"):
                observe.inspect_seal(r, src, s, h, m, e, stop)
        stopped = threading.Event()
        stopped.set()
        for end, can, reason in (
            (stop, stopped, "CANCELLED"),
            (0, None, "DEADLINE_EXPIRED"),
            (float("nan"), None, "DEADLINE_EXPIRED"),
        ):
            with self.assertRaisesRegex(bounded.Refused, "^" + reason + "$"):
                bounded.inspect_both(src, size, sha, end, can)
        with self.assertRaisesRegex(bounded.Refused, "^SOURCE_MISMATCH$"):
            bounded.inspect_both(src[:-1], size, sha, stop)
        with self.assertRaisesRegex(bounded.Refused, "^SOURCE_MISMATCH$"):
            bounded.inspect_both(b"0" * (bounded.MIB + 1), bounded.MIB + 1, "0" * 64, stop)

    def test_default_deny_syscall_barrier(self):
        self.assertEqual(dry_trial.guard_signals(), {"file": "SIGSYS", "socket": "SIGSYS"})

    def test_unknown_detection_never_counts_as_harmless_control(self):
        # Controlled protocol fault only: never a substitute for the genuine scanner job.
        sess = observe.Session(None, time.monotonic() + 1, None)

        def unrecognized(*args):
            sess.last_reply = b"stream: Unrecognized.Synthetic.Label FOUND"
            raise observe.ProtocolRefusal("DETECTION")

        with (
            patch.object(sess, "scan", side_effect=unrecognized),
            self.assertRaisesRegex(bounded.Refused, "^UNEXPECTED_DETECTION$"),
        ):
            sess.observe_stream(b"test", bounded.sha(b"test"), allow_standard=True)


if __name__ == "__main__":
    unittest.main()
