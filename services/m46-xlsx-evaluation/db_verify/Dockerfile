# Derived from exact owned XLSX literal component image ID, verified by host.
ARG XLSX_LITERAL_BASE
FROM ${XLSX_LITERAL_BASE}
USER 0:0
COPY services/m46-xlsx-evaluation/db_verify/requirements-linux-py312-x86_64.txt /opt/m46/db-wheels.txt
RUN python -m pip --disable-pip-version-check install --no-cache-dir --only-binary=:all: --require-hashes -r /opt/m46/db-wheels.txt \
 && python -c "import psycopg2,platform,pyexpat,zlib; assert psycopg2.__version__.split()[0]=='2.9.11'; assert (platform.python_version(),platform.machine(),pyexpat.EXPAT_VERSION,zlib.ZLIB_RUNTIME_VERSION)==('3.12.16','x86_64','expat_2.9.0','1.2.13')"
COPY services/m46-xlsx-evaluation/db_verify/ /opt/m46/services/m46-xlsx-evaluation/db_verify/
WORKDIR /opt/m46/services/m46-xlsx-evaluation
USER 65532:65532
ENTRYPOINT ["python","-B","-m","db_verify.parent"]
CMD []
