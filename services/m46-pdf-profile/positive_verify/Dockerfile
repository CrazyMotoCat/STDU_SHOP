# Own digest-pinned reviewed PDF profile image. No old DB parent or credentials.
ARG PDF_BASE
FROM ${PDF_BASE} AS runtime
USER 0:0
COPY services/m46-pdf-profile/db_verify/requirements-linux-py312-x86_64.txt /opt/m46/db-wheels.txt
RUN python -m pip --disable-pip-version-check install --no-cache-dir --only-binary=:all: --require-hashes -r /opt/m46/db-wheels.txt \
    && python -c "import psycopg2; assert psycopg2.__version__.split()[0] == '2.9.11'"
COPY services/m46-pdf-profile/verifier/__init__.py services/m46-pdf-profile/verifier/evidence.py services/m46-pdf-profile/verifier/fixtures.py services/m46-pdf-profile/verifier/__main__.py /opt/m46/services/m46-pdf-profile/verifier/
COPY services/m46-pdf-profile/db_verify/__init__.py services/m46-pdf-profile/db_verify/transport.py /opt/m46/services/m46-pdf-profile/db_verify/
COPY services/m46-pdf-profile/positive_verify/__init__.py services/m46-pdf-profile/positive_verify/evidence.py services/m46-pdf-profile/positive_verify/observer_child.py services/m46-pdf-profile/positive_verify/parent.py /opt/m46/services/m46-pdf-profile/positive_verify/
USER 65532:65532
ENTRYPOINT ["python","-B","-m","positive_verify.parent"]

# Distinct required networkless test image; artificial observations never ship
# in the credentialed default runtime. Build only by the owned hosted runner.
FROM runtime AS unit-tests
COPY services/m46-pdf-profile/verifier/test_evidence.py /opt/m46/services/m46-pdf-profile/verifier/
COPY services/m46-pdf-profile/positive_verify/test_positive.py /opt/m46/services/m46-pdf-profile/positive_verify/
ENTRYPOINT ["python","-B","-m","unittest","positive_verify.test_positive","verifier.test_evidence"]
CMD []

# Explicit separate disposable database control image, once the coordinated
# SQL-owner's contract_probe.py is integrated. Never the genuine image.
FROM runtime AS controlled
COPY services/m46-pdf-profile/positive_verify/contract_probe.py /opt/m46/services/m46-pdf-profile/positive_verify/
ENTRYPOINT ["python","-B","-m","positive_verify.contract_probe"]
CMD []

FROM runtime AS final
