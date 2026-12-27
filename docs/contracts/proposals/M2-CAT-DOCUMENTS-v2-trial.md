# PDF admission profile exploratory trial · 27.12.2026

**Synthetic QA only. No documents became ELIGIBLE.** No Git runtime, catalog, database, production, user files, or public URL was touched. No Docker resources used. Trial supports a conservative initial profile, not a proof of universal PDF safety.

## Inputs and exact tools

- `pikepdf 10.19.0`, bundled `libqpdf 12.4.4`, actual runtime reported both versions; Python 3.12.16, Linux x86_64 cp312 wheel SHA256 `255f372991ae82952998fe2cd5ee75d3e23486018fa626bb288bf08145f2d064`. Official upstream [pikepdf release](https://github.com/pikepdf/pikepdf/releases/tag/v10.19.0), [qpdf release](https://github.com/qpdf/qpdf/releases/tag/v12.4.4), [qpdf syntax limitations](https://qpdf.readthedocs.io/en/latest/cli.html#option-check). Test-only PyPI binary install isolated from project packages.
- ClamAV 1.4.7 official [release](https://github.com/Cisco-Talos/clamav/releases/tag/clamav-1.4.7), Debian package SHA-256 `3bbb8ac72e9f9238d51ec6d52d8c34ab78967061ce6d15908fcbe4c4fb2bea3a` matched upstream asset digest. Extracted without installing system package; [official support policy](https://docs.clamav.net/faq/faq-eol.html).
- Actual FreshClam update in task-owned directory: daily 28223, main 63, bytecode 339. DNS query failed then official HTTPS mode succeeded; all three database checks passed. `clamscan --version` before/after `ClamAV 1.4.7/28223/Sun Dec 27 07:25:28 2026` identical. No fake signatures or simulated positive verdict. The local timestamp was within 24 hours of loaded daily database. Actual worker freshness must validate daemon metadata with UTC clock, not this CLI trial.

## Structural trial

`PYTHONPATH=<isolated-wheel-dir> python trial.py` with children CPU 10s, RSS address-space 512 MiB, wall 15s, no render/save; test-only generator created fixtures, parser only opened exact bytes, strict `attempt_recovery=False` and reported warnings cause rejection. Parsed object/nested dictionary scan (including compressed objects), forbidden passive features, page/graph/decoded stream bounds. Count 24/24 expected outcomes. Tests using exact 20 MiB PDF and one-byte-over; exact before/after SHA256 matched every source. Trial source and summarized evidence checksums:

- Script `4bd552279b0d6666431b8943725e93e06df0fc4564b71032007db8666661b528`.
- Structural result JSON `4f45d409bfad36943c1a6f52d146389d11efd030858c80d631b6bb04ada9d1ab`.
- FreshClam output `f93161d2a2d6cb2930e899b38f793123853d7e11bb25246b8efa945c91c8dfc1`.

| Expected accepted structure                                                        | Result |
| ---------------------------------------------------------------------------------- | ------ |
| minimal vector, compressed object-stream PDF, literal text containing action names | PASS   |
| passive text/vector/RGB image from synthetic ReportLab export                      | PASS   |
| exactly 20,971,520 bytes valid static PDF                                          | PASS   |

19 negative fixtures rejected: encryption with empty user password; OpenAction; additional action; JavaScript name tree; external-link annotation; form; ordinary attachment; Associated Files; indirect/compressed non-page action; truncated; trailing marker; prefixed header; over 20 MiB by one byte; bad xref; non-PDF; genuine incremental revision; 251 pages; decoded stream >32 MiB; valid indexed duplicate key/warning. Positive test PDFs were 1.3 and 1.5; other allowed PDF versions, alternate/hybrid xref, linearization, deeper object completeness, strict Python warnings, full closed content operator/feature and parser process bounds still must be proven by DOC-P01. The exploratory parser is not production eligibility code. Conservative static rejection means digitally signed certificates/forms/clickable links require separate approved future profile or a new authorized passive original; no rewriting/stripping of signed bytes.

## Real antivirus CLI trial and unpassed protocol gate

`clamscan --database=<owned-sigdb> --max-filesize=24M --max-scansize=128M --max-recursion=10 --max-files=10000 --pcre-max-filesize=24M --alert-exceeds-max=yes --alert-encrypted=yes --no-summary <three synthetic PDFs> <standard EICAR test marker>`.

Three expected `OK`: static vector, text/vector/image, exact 20 MiB. Standard harmless antivirus test marker `FOUND`; scanner batch exit 1 expected because of marker. A second run checked that the three input digests matched their structural trial and all four input before/after digests remained identical; loaded CLI version metadata matched before/after. No real malware or real customer material; marker not included in repo.

**Clamd INSTREAM not passed.** Installing actual official binary and signatures succeeded, but starting isolated clamd on a unique Unix socket returned `LOCAL: Socket allocation error: Operation not permitted`, also after an approved isolated retry. Both launched processes exited; no public socket/port or daemon retained. Do not retry around restriction or substitute CLI as protocol evidence. Direct clamscan proves tested scanner verdicts only. Production positive eligibility remains disabled until actual pinned private lease worker + clamd INSTREAM/negative/resource-limit and version/freshness checks pass on a disposable approved environment. Not authorized on production.
