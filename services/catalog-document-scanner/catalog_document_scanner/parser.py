"""Second, pinned strict pikepdf/libqpdf parser and cross-check."""
from __future__ import annotations

import io
from decimal import Decimal
import pikepdf
import PIL

from .common import (
    PARSER_VERSION, QPDF_VERSION, NonEligible, dependency, encrypted, invalid,
    resource_limit, MAX_VISITS,
)
from .syntax import Name, Ref, Stream, parse_physical, decode_stream
from .policy import Validator


class Crosscheck:
    def __init__(self, physical, pdf):
        self.p = physical
        self.pdf = pdf
        self.count = 0

    def compare(self, expected, actual, *, top=False):
        self.count += 1
        if self.count > MAX_VISITS:
            resource_limit()
        if isinstance(expected, Ref):
            if getattr(actual, "is_indirect", False):
                if actual.objgen != expected.key:
                    invalid()
                return
            # pikepdf exposes resolved primitive indirect values as Python
            # primitives (no objgen). The independent inventory still proves
            # the exact physical ref and scalar target.
            target = self.p.lookup(expected)
            if isinstance(target, (dict, list, Stream, Ref)):
                invalid()
            self.compare(target, actual)
            return
        if not top and getattr(actual, "is_indirect", False):
            invalid()
        if isinstance(expected, Stream):
            if getattr(actual, "_type_name", None) != "stream":
                invalid()
            self.compare(expected.attrs, actual.stream_dict, top=True)
            if actual.read_raw_bytes() != expected.raw:
                invalid()
            decoded = decode_stream(expected, self.p.budget)
            if not expected.jpeg:
                if actual.read_bytes() != decoded:
                    invalid()
            return
        if isinstance(expected, dict):
            if getattr(actual, "_type_name", None) != "dictionary":
                invalid()
            if {str(k)[1:] for k in actual.keys()} != set(expected):
                invalid()
            for k, v in expected.items():
                self.compare(v, actual["/" + k])
            return
        if isinstance(expected, list):
            if getattr(actual, "_type_name", None) != "array" or len(actual) != len(expected):
                invalid()
            for e, a in zip(expected, actual, strict=True):
                self.compare(e, a)
            return
        if isinstance(expected, Name):
            if getattr(actual, "_type_name", None) != "name" or str(actual) != "/" + expected:
                invalid()
            return
        if isinstance(expected, bytes):
            if getattr(actual, "_type_name", None) != "string" or bytes(actual) != expected:
                invalid()
            return
        if expected is None:
            if actual is not None:
                invalid()
            return
        if type(expected) is bool:
            if type(actual) is not bool or expected != actual:
                invalid()
            return
        if type(expected) in (int, Decimal):
            if type(actual) not in (int, Decimal) or expected != actual:
                invalid()
            return
        invalid()

    def verify(self):
        actual = self.pdf.get_xref_table()
        wanted = self.p.objects
        if set(actual) != set(wanted):
            invalid()
        for key, entry in actual.items():
            raw = self.p.xref[key[0]]
            if entry.type != raw.kind:
                invalid()
            if raw.kind == 1 and (entry.offset != raw.field2 or key[1] != raw.field3):
                invalid()
            if raw.kind == 2 and (entry.obj_stream_number != raw.field2 or entry.obj_stream_index != raw.field3):
                invalid()
            value = self.pdf.get_object(key)
            self.compare(wanted[key], value, top=True)
        self.compare(self.p.trailer, self.pdf.trailer, top=True)


def inspect_structure(data: bytes):
    """Call only inside the isolated parser child; no positive AV decision."""
    if pikepdf.__version__ != PARSER_VERSION or pikepdf.__libqpdf_version__ != QPDF_VERSION or PIL.__version__!="13.0.0":
        dependency()
    physical = parse_physical(data)
    validator = Validator(physical)
    validator.validate()
    # Predecode and bound every actual stream before qpdf can decompress any.
    # Structural streams have already been decoded and validated by syntax.py.
    for obj in physical.objects.values():
        if isinstance(obj, Stream):
            decode_stream(obj, physical.budget)
    try:
        with pikepdf.Pdf.open(
            io.BytesIO(data),
            attempt_recovery=False,
            suppress_warnings=True,
            inherit_page_attributes=False,
            allow_overwriting_input=False,
        ) as pdf:
            if pdf.is_encrypted:
                encrypted()
            if pdf.is_linearized:
                invalid()
            if pdf.pdf_version != physical.version:
                invalid()
            if pdf.get_warnings():
                invalid()
            Crosscheck(physical, pdf).verify()
            if len(pdf.pages) != validator.page_count:
                invalid()
            if pdf.get_warnings() or pdf.check_pdf_syntax() or pdf.get_warnings():
                invalid()
    except NonEligible:
        raise
    except pikepdf.PasswordError:
        encrypted()
    except (MemoryError, OverflowError):
        resource_limit()
    except pikepdf.PdfError:
        # A known malformed PDF error; no repaired parse is attempted.
        invalid()
    except Exception:
        dependency()
