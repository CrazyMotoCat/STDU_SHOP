# Explicit owned controlled DB test image. Never genuine scanner or parser.
ARG M46_PDF_POSITIVE_CONTROL_IMAGE
FROM ${M46_PDF_POSITIVE_CONTROL_IMAGE}
COPY services/m46-pdf-profile/extract_db/__init__.py services/m46-pdf-profile/extract_db/contract_probe.py /opt/m46/services/m46-pdf-profile/extract_db/
ENTRYPOINT ["python","-B","-m","extract_db.contract_probe"]
CMD []
