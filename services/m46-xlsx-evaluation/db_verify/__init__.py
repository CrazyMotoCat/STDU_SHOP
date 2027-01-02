"""Synthetic-only DB-bound literal evidence; never a processing authority."""

import sys
from pathlib import Path

# Fixed installed package paths for the existing immutable component libraries.
PACKAGE = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(PACKAGE / "hosted"), str(PACKAGE), str(PACKAGE.parent / "m46-pdf-profile")]
