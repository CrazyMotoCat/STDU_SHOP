# The parent ID is independently checked by the exact-owned host; pinned runtime
# and build recipes are unchanged. Only the separate literal evaluator runs here.
ARG PDF_BASE
FROM ${PDF_BASE}
COPY services/m46-xlsx-evaluation/xlsx_literal.py /opt/m46/services/m46-xlsx-evaluation/
ENTRYPOINT ["python","-I","-B","/opt/m46/services/m46-xlsx-evaluation/hosted/literal_trial.py"]
CMD ["negative"]
