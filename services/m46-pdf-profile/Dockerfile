# Only for the disposable, generated-only PDF-TEXT-1 trial.
# Official CPython 3.12.16; verified linux/amd64 platform manifest.
FROM python:3.12.16-slim-bookworm@sha256:139b4d7d7a59d354cc889099e972f4b3e1652b71ee03209024e74c76660d8ac7
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 TZ=UTC \
    PYTHONPATH=/opt/m46/services/m46-pdf-profile
WORKDIR /opt/m46
COPY services/catalog-document-scanner/requirements-linux-py312-x86_64.txt /opt/m46/wheels.txt
RUN python -m pip --disable-pip-version-check install --no-cache-dir --only-binary=:all: --require-hashes -r /opt/m46/wheels.txt \
    && python -c "import ctypes, platform, pikepdf; assert platform.machine() == 'x86_64' and platform.python_version() == '3.12.16' and (pikepdf.__version__,pikepdf.__libqpdf_version__) == ('10.19.0','12.4.4'); ctypes.CDLL('libseccomp.so.2')"
COPY services/catalog-document-scanner/catalog_document_scanner/__init__.py \
     services/catalog-document-scanner/catalog_document_scanner/common.py \
     services/catalog-document-scanner/catalog_document_scanner/sandbox.py \
     /opt/m46/services/catalog-document-scanner/catalog_document_scanner/
COPY services/m46-pdf-profile/pdf_text_one/ /opt/m46/services/m46-pdf-profile/pdf_text_one/
COPY services/m46-pdf-profile/tests/fixture.py \
     services/m46-pdf-profile/tests/live_trial.py /opt/m46/services/m46-pdf-profile/tests/
USER 65532:65532
ENTRYPOINT ["python","-B","/opt/m46/services/m46-pdf-profile/tests/live_trial.py"]
CMD ["--isolated"]
