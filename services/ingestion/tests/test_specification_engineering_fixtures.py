"""M4.4 structural-warning witnesses use actual generated M4.2 parser bytes."""

import json
from dataclasses import asdict
from pathlib import Path

from ingestion.specification_extraction import extract_specification

STRUCTURAL = {
    "orphan": b"Subsection: Orphan\nname,sku,unit,quantity,notes\nR,00017,pcs,1,x\n",
    "header": b"name,sku,unit,quantity,notes,unknown\nR,00017,pcs,1,x\n",
}


def test_structural_warning_fixtures_equal_actual_synthetic_reader_output() -> None:
    fixture = (
        Path(__file__).resolve().parents[3]
        / "apps/api/test/fixtures/r1-013-synthetic-structural-warnings.json"
    )
    actual = {name: asdict(extract_specification(data, "CSV")) for name, data in STRUCTURAL.items()}
    assert json.loads(fixture.read_text(encoding="utf-8")) == json.loads(json.dumps(actual))
