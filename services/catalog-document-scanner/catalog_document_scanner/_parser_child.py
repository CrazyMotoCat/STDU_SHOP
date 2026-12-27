"""Internal child only; STRUCTURE_OK never represents eligibility."""
import json
import sys
import hashlib
import codecs
from PIL import Image, ImageCms, ImageFont

# Load extensions, decoders, codecs and seccomp machinery before sandbox.
from .common import MAX_INPUT, PARSER_VERSION, QPDF_VERSION, NonEligible, resource_limit
from .parser import inspect_structure
from .sandbox import enter_parser_sandbox


def main():
    result = {"verdict": "ERROR", "reason": "PARSER_UNAVAILABLE", "parserVersion": None, "qpdfVersion": None}
    try:
        # Warm trusted decoders/codecs before closing all filesystem syscalls.
        # This does not read or parse user bytes.
        codecs.lookup("utf-16-be")
        codecs.lookup("mac_roman")
        Image.init()
        enter_parser_sandbox()
        data = sys.stdin.buffer.read(MAX_INPUT + 1)
        if not 1 <= len(data) <= MAX_INPUT:
            resource_limit()
        before = hashlib.sha256(data).digest()
        inspect_structure(data)
        if before != hashlib.sha256(data).digest():
            raise NonEligible("ERROR", "BYTE_INTEGRITY_MISMATCH")
        result = {"verdict":"STRUCTURE_OK","reason":None,"parserVersion":PARSER_VERSION,"qpdfVersion":QPDF_VERSION}
    except NonEligible as err:
        result["verdict"], result["reason"] = err.verdict, err.reason
        if err.reason not in ("PARSER_UNAVAILABLE",):
            result["parserVersion"], result["qpdfVersion"] = PARSER_VERSION, QPDF_VERSION
    except MemoryError:
        result["reason"]="PARSER_RESOURCE_LIMIT"
    except Exception:
        pass
    sys.stdout.write(json.dumps(result, separators=(",", ":"), ensure_ascii=True) + "\n")
    sys.stdout.flush()


if __name__ == "__main__":
    main()
