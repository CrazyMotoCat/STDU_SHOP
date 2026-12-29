"""Only the private evaluator launches this child with isolated Python (-I -B)."""

import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE.parent.parent / "catalog-document-scanner"))

# Finish extension/module imports BEFORE denying all file/network opens.
from catalog_document_scanner.sandbox import enter_parser_sandbox

from pdf_text_one.frame import encode
from pdf_text_one.structure import MIB, Rejected, inspect


def main():
    try:
        # M2's independently reviewed default-deny seccomp and hard RLIMITs
        # are exactly 512 MiB AS, 20s CPU, no files/sockets/process creation.
        # We reuse only OS confinement, never M2's positives or permissions.
        enter_parser_sandbox()
        data = sys.stdin.buffer.read(MIB + 1)
        if not 0 < len(data) <= MIB:
            return 2
        pages, members = inspect(data)
        frame = encode(data, pages, members)
        sys.stdout.buffer.write(frame)
        sys.stdout.buffer.flush()
        return 0
    except (Rejected, ValueError, OverflowError, TypeError, KeyError, IndexError):
        return 2
    except Exception:  # noqa: BLE001 -- never send arbitrary parser/library diagnostics to the parent.
        return 3


if __name__ == "__main__":
    sys.exit(main())
