# Own reviewed digest-pinned PDF profile; no DB/AV credentials or DB driver.
ARG PDF_BASE
FROM ${PDF_BASE} AS runtime
COPY services/m46-pdf-profile/verifier/__init__.py services/m46-pdf-profile/verifier/fixtures.py /opt/m46/services/m46-pdf-profile/verifier/
COPY services/m46-pdf-profile/extract/__init__.py services/m46-pdf-profile/extract/projection.py services/m46-pdf-profile/extract/server.py /opt/m46/services/m46-pdf-profile/extract/
ENTRYPOINT ["python","-B","-m","extract.server"]
CMD []

FROM runtime AS unit-tests
COPY services/m46-pdf-profile/extract/test_projection.py /opt/m46/services/m46-pdf-profile/extract/
ENTRYPOINT ["python","-B","-m","unittest","extract.test_projection"]
CMD []

FROM runtime AS final
