# Parent is the digest-pinned reviewed PDF profile image built from this repo.
ARG PDF_BASE
FROM ${PDF_BASE}
USER 0:0
COPY services/m46-pdf-profile/db_verify/requirements-linux-py312-x86_64.txt /opt/m46/db-wheels.txt
RUN python -m pip --disable-pip-version-check install --no-cache-dir --only-binary=:all: --require-hashes -r /opt/m46/db-wheels.txt \
    && python -c "import psycopg2; assert psycopg2.__version__.split()[0] == '2.9.11'"
COPY services/m46-pdf-profile/verifier/ /opt/m46/services/m46-pdf-profile/verifier/
COPY services/m46-pdf-profile/db_verify/ /opt/m46/services/m46-pdf-profile/db_verify/
USER 65532:65532
ENTRYPOINT ["python","-B","-m","db_verify.parent"]
