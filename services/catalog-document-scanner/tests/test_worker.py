"""Reproducible synthetic worker-boundary tests; no production files/services."""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
import socket
import subprocess
import sys
import time
import unittest
import zlib

from PIL import Image, ImageCms
import pikepdf

from catalog_document_scanner.av import readiness, scan_av
from catalog_document_scanner.common import NonEligible
from catalog_document_scanner.worker import _parser_result, scan_document


def pdf(objects, version="1.4", comment_before_first=False):
    data=bytearray(f"%PDF-{version}\n%".encode()+b"\xe2\xe3\xcf\xd3\n")
    offsets=[]
    for number, body in enumerate(objects,1):
        if number==1 and comment_before_first:
            data.extend(b"%")
        offsets.append(len(data))
        data.extend(f"{number} 0 obj\n".encode()+body+b"\nendobj\n")
    xref=len(data)
    data.extend(f"xref\n0 {len(objects)+1}\n0000000000 65535 f \n".encode())
    for offset in offsets:
        data.extend(f"{offset:010d} 00000 n \n".encode())
    data.extend(f"trailer\n<< /Size {len(objects)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    return bytes(data)


def stream(content, fields=b"", compress=False):
    if compress:
        content=zlib.compress(content)
        fields+=b" /Filter /FlateDecode"
    return b"<< /Length "+str(len(content)).encode()+fields+b" >>\nstream\n"+content+b"\nendstream"


def simple(content=b"q 0 0 10 10 re S Q\n", *, catalog=b"", resources=b"<< >>",
           extra=(), version="1.4", compress=False, comment_before_first=False):
    return pdf([
        b"<< /Type /Catalog /Pages 2 0 R "+catalog+b" >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources "+resources+b" >>",
        stream(content,compress=compress),*extra,
    ],version,comment_before_first)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def structure(data):
    return _parser_result(data,time.monotonic()+30)


def fresh_closed_port():
    # Keep an owned bound, non-listening loopback socket alive to guarantee
    # a refused connection without contacting any unrelated service.
    sock=socket.socket(socket.AF_INET,socket.SOCK_STREAM)
    sock.bind(("127.0.0.1",0))
    return sock


class StructuralBoundary(unittest.TestCase):
    def assertStructure(self,data,verdict,reason=None):
        result=structure(data)
        self.assertEqual((result["verdict"],result["reason"]),(verdict,reason))
        self.assertEqual(set(result),{"verdict","reason","parserVersion","qpdfVersion"})
        return result

    def test_allowed_versions_and_text(self):
        for version in ("1.3","1.4","1.5","1.6","1.7"):
            with self.subTest(version=version):
                self.assertStructure(simple(version=version),"STRUCTURE_OK")
        self.assertStructure(simple(b"BT /F1 12 Tf (JavaScript OpenAction) Tj ET\n",
            resources=b"<< /Font << /F1 5 0 R >> >>",
            extra=(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",)),"STRUCTURE_OK")

    def test_physical_ambiguity_and_revision(self):
        source=simple()
        candidates=(b"prefix"+source, source+b"x", source[:-8],
            simple(comment_before_first=True),
            source.replace(b"0000000000 65535 f",b"9999999999 00000 f"),
            simple(catalog=b"/Pages 2 0 R"),simple(extra=(b"<< /Unknown 1 >>",)))
        for data in candidates:
            with self.subTest(sha=sha(data)):
                self.assertEqual(structure(data)["verdict"],"REJECTED")

    def test_real_object_stream_and_low_version(self):
        out=io.BytesIO()
        with pikepdf.open(io.BytesIO(simple()),attempt_recovery=False) as doc:
            doc.save(out,object_stream_mode=pikepdf.ObjectStreamMode.generate,min_version="1.5")
        data=out.getvalue()
        self.assertStructure(data,"STRUCTURE_OK")
        low=data.replace(b"%PDF-1.5",b"%PDF-1.3",1)
        self.assertEqual(structure(low)["verdict"],"REJECTED")

    def test_encrypted_even_empty_user_password(self):
        out=io.BytesIO()
        with pikepdf.open(io.BytesIO(simple()),attempt_recovery=False) as doc:
            doc.save(out,encryption=pikepdf.Encryption(owner="synthetic",user="",R=4))
        self.assertStructure(out.getvalue(),"REJECTED","ENCRYPTED")

    def test_context_disallows_actions_and_invalid_ops(self):
        for data in (
            simple(catalog=b"/Open#41ction 5 0 R",extra=(b"<< /S /Named /N /NextPage >>",)),
            simple(catalog=b"/AcroForm << /Fields [] >>"),
            simple(b"q 1 2 ZZ Q\n"),simple(b"0 0 10 re S\n"),simple(b"q /Missing Do Q\n"),
            simple(b"[/DeviceRGB] cs\n"),simple(b"0 0 5 5 re 1 0 0 rg f\n"),
        ):
            with self.subTest(sha=sha(data)):
                self.assertEqual(structure(data)["verdict"],"REJECTED")

    def test_cmap_codespaces_prefix_disjoint(self):
        def with_cmap(body):
            return simple(b"BT /F1 12 Tf (A) Tj ET\n",
              resources=b"<< /Font << /F1 5 0 R >> >>",
              extra=(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 6 0 R >>",stream(body)))
        valid=b"begincmap 1 begincodespacerange <00> <ff> endcodespacerange 1 beginbfchar <01> <0041> endbfchar endcmap"
        overlap=b"begincmap 2 begincodespacerange <00> <ff> <0000> <ffff> endcodespacerange 2 beginbfchar <01> <0041> <0102> <0042> endbfchar endcmap"
        self.assertStructure(with_cmap(valid),"STRUCTURE_OK")
        self.assertStructure(with_cmap(overlap),"REJECTED","STRUCTURE_INVALID")

    def test_static_dct_and_concatenated_image(self):
        out=io.BytesIO(); Image.new("RGB",(1,1),(255,0,0)).save(out,format="JPEG")
        raw=out.getvalue()
        def with_jpeg(data):
            return simple(b"q /I0 Do Q\n",resources=b"<< /XObject << /I0 5 0 R >> >>",
              extra=(stream(data,b" /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode"),))
        self.assertStructure(with_jpeg(raw),"STRUCTURE_OK")
        self.assertStructure(with_jpeg(raw+raw),"REJECTED","STRUCTURE_INVALID")

    def test_static_icc_and_invalid_header(self):
        profile=ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
        def with_profile(data):
            return simple(b"/C1 cs 0.1 0.2 0.3 sc 0 0 5 5 re f\n",
              resources=b"<< /ColorSpace << /C1 [/ICCBased 5 0 R] >> >>",extra=(stream(data,b" /N 3"),))
        self.assertStructure(with_profile(profile),"STRUCTURE_OK")
        self.assertStructure(with_profile(profile[:36]+b"FAIL"+profile[40:]),"REJECTED","STRUCTURE_INVALID")

    def test_decode_bound_actual_child(self):
        data=simple(b"%"+b" "*(32*1024*1024)+b"\n",compress=True)
        self.assertStructure(data,"ERROR","PARSER_RESOURCE_LIMIT")

    def test_closed_peer_and_descriptor_no_success(self):
        data=simple()
        with fresh_closed_port() as bound:
            port=bound.getsockname()[1]
            self.assertEqual(scan_document(data,len(data),"0"*64,port)["reason"],"BYTE_INTEGRITY_MISMATCH")
            self.assertEqual(scan_document(data,len(data),sha(data),port)["reason"],"AV_UNAVAILABLE")
            with self.assertRaises(NonEligible):
                readiness(port)
            proc=subprocess.run([sys.executable,"-m","catalog_document_scanner","readiness","--clamd-port",str(port)],
                stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=10)
            self.assertNotEqual(proc.returncode,0)
            self.assertEqual(json.loads(proc.stdout),{"signatureSetFingerprint":None,"signatureDbDate":None})

    def test_actual_sandbox_forbids_open_socket_exec(self):
        probes=("open('/dev/null','rb')","socket.socket(socket.AF_INET,socket.SOCK_STREAM)",
                "os.execv('/bin/true',['/bin/true'])")
        prefix="import os,socket; from catalog_document_scanner.sandbox import enter_parser_sandbox; enter_parser_sandbox(); "
        for expr in probes:
            with self.subTest(expr=expr):
                proc=subprocess.run([sys.executable,"-c",prefix+expr],stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=10)
                self.assertLess(proc.returncode,0)


@unittest.skipUnless(os.environ.get("STDU_TEST_OWNED_CLAMD_PORT"),"needs independently provisioned pinned disposable clamd")
class RealSidecarBoundary(unittest.TestCase):
    def setUp(self):
        self.port=int(os.environ["STDU_TEST_OWNED_CLAMD_PORT"])
        self.assertTrue(1<=self.port<=65535)

    def test_actual_readiness_and_combined_positive(self):
        epoch=readiness(self.port)
        data=simple()
        result=scan_document(data,len(data),sha(data),self.port)
        self.assertEqual((result["verdict"],result["reason"]),("ELIGIBLE","STRUCTURAL_AND_AV_OK"))
        self.assertEqual(result["signatureSetFingerprint"],epoch.fingerprint)
        self.assertEqual(result["signatureDbDate"],epoch.date_iso)
        self.assertEqual(result["avVersion"],"1.4.7")
        self.assertTrue(re.fullmatch(r"[a-f0-9]{64}",epoch.fingerprint))

    def test_actual_standard_harmless_eicar_av_only(self):
        # Standard non-executable antivirus test string, never a PDF or file.
        data=b"X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"
        result=scan_av(data,self.port,sha(data))
        self.assertEqual((result.verdict,result.reason),("REJECTED","MALWARE_FOUND"))


if __name__=="__main__":
    unittest.main()
