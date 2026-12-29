# The parent is the uniquely tagged, exact locally built reviewed PDF profile.
ARG PDF_BASE
FROM ${PDF_BASE}
COPY services/m46-pdf-profile/tests/test_*.py /opt/m46/services/m46-pdf-profile/tests/
COPY services/m46-pdf-profile/hosted/dry_trial.py /opt/m46/services/m46-pdf-profile/tests/
COPY services/m46-pdf-profile/verifier/ /opt/m46/services/m46-pdf-profile/verifier/
COPY services/m46-pdf-profile/hosted/run.py services/m46-pdf-profile/hosted/test_runner.py /opt/m46/services/m46-pdf-profile/hosted/
ENTRYPOINT ["python","-B","/opt/m46/services/m46-pdf-profile/tests/dry_trial.py"]
CMD ["positive"]
