# Immutable test-only linux/amd64 CPython/debian-bookworm platform. No untrusted source mount.
FROM python:3.12.16-slim-bookworm@sha256:139b4d7d7a59d354cc889099e972f4b3e1652b71ee03209024e74c76660d8ac7
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 TZ=UTC
WORKDIR /opt/m46
# Pin the separately implemented libdeflate decoder to the reviewed Debian package and exact SO.
RUN python -c "import urllib.request; urllib.request.urlretrieve('https://deb.debian.org/debian/pool/main/libd/libdeflate/libdeflate0_1.23-2_amd64.deb', '/tmp/libdeflate.deb')" \
 && echo '5fe37fb79d53f5c91da6ba3ac4c1a8453e1f2b1ff0e0ea45189c5338bbfdbf82  /tmp/libdeflate.deb' | sha256sum -c - \
 && dpkg-deb -x /tmp/libdeflate.deb /tmp/decoder \
 && install -m 0555 /tmp/decoder/usr/lib/x86_64-linux-gnu/libdeflate.so.0 /usr/lib/x86_64-linux-gnu/libdeflate.so.0 \
 && install -D -m 0444 /tmp/decoder/usr/share/doc/libdeflate0/copyright /usr/share/doc/m46-libdeflate/copyright \
 && echo '1f21f19cb8406b030cdf01b598ff399e084618e53164b56c813d8c2cd6e88aca  /usr/lib/x86_64-linux-gnu/libdeflate.so.0' | sha256sum -c - \
 && rm -rf /tmp/decoder /tmp/libdeflate.deb
COPY services/m46-xlsx-evaluation/hosted/requirements-office.txt /opt/m46/wheels.txt
RUN python -m pip --disable-pip-version-check install --no-cache-dir --only-binary=:all: --require-hashes -r /opt/m46/wheels.txt \
 && python -c "import ctypes, pyexpat, platform, zlib, openpyxl; assert (platform.python_version(), platform.machine(), pyexpat.EXPAT_VERSION, zlib.ZLIB_RUNTIME_VERSION, openpyxl.__version__) == ('3.12.16', 'x86_64', 'expat_2.9.0', '1.2.13', '3.1.5'); ctypes.CDLL('libseccomp.so.2')"
COPY services/catalog-document-scanner/catalog_document_scanner/__init__.py services/catalog-document-scanner/catalog_document_scanner/common.py services/catalog-document-scanner/catalog_document_scanner/sandbox.py /opt/m46/services/catalog-document-scanner/catalog_document_scanner/
COPY services/m46-pdf-profile/pdf_text_one/__init__.py services/m46-pdf-profile/pdf_text_one/frame.py services/m46-pdf-profile/pdf_text_one/inventory.py services/m46-pdf-profile/pdf_text_one/observation.py /opt/m46/services/m46-pdf-profile/pdf_text_one/
COPY services/m46-xlsx-evaluation/xlsx_fixtures.py services/m46-xlsx-evaluation/xlsx_fixture_boundaries.py services/m46-xlsx-evaluation/test_xlsx_fixtures.py services/m46-xlsx-evaluation/xlsx_physical.py services/m46-xlsx-evaluation/xlsx_grammar.py services/m46-xlsx-evaluation/test_xlsx_physical.py /opt/m46/services/m46-xlsx-evaluation/
COPY services/m46-xlsx-evaluation/independent/ /opt/m46/services/m46-xlsx-evaluation/independent/
COPY services/m46-xlsx-evaluation/hosted/*.py /opt/m46/services/m46-xlsx-evaluation/hosted/
USER 65532:65532
ENTRYPOINT ["python","-I","-B","/opt/m46/services/m46-xlsx-evaluation/hosted/dry_trial.py"]
CMD ["negative"]
