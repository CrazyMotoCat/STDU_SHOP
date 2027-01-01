import importlib.util
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "proof", Path(__file__).with_name("m1_windows_ingestion_proof.py")
)
proof = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proof)


class WindowsProofTest(unittest.TestCase):
    def test_exact_positive_cases_only(self):
        def report(path, names, bad=None):
            suite = ET.Element("testsuite")
            for name in names:
                case = ET.SubElement(suite, "testcase", name=name)
                if bad and name == names[0]:
                    ET.SubElement(case, bad)
            ET.ElementTree(suite).write(path)

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "report.xml"
            names = sorted(proof.EXPECTED)
            report(path, names)
            proof.verify_report(path)
            for replacement, bad in [
                (names[:-1], None),
                (names[:-1] + [names[0]], None),
                (names[:-1] + ["unrelated"], None),
                (names, "skipped"),
                (names, "failure"),
                (names, "error"),
            ]:
                report(path, replacement, bad)
                with self.assertRaises(ValueError):
                    proof.verify_report(path)


if __name__ == "__main__":
    unittest.main()
