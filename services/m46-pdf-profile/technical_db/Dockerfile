# Explicit owned controlled DB test image. Never genuine scanner/parser/human approval.
ARG M46_PDF_EXTRACTION_CONTROL_IMAGE
FROM ${M46_PDF_EXTRACTION_CONTROL_IMAGE}
COPY services/m46-pdf-profile/technical_db/__init__.py services/m46-pdf-profile/technical_db/contract_probe.py /opt/m46/services/m46-pdf-profile/technical_db/
ENTRYPOINT ["python","-B","-m","technical_db.contract_probe"]
CMD []
