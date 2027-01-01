# M4.6 positive-profile verifier (sealed synthetic only)

This component **does not authorize** CLEAN, processing, original release or
staff access. The only output is an inert observation with `authority=NONE`
for the distinct 08 positive-profile database contract, which independently
rechecks all source, claim, corpus, manifest, health and clock fences. It does
not consume a historical 06 dry proof or receipt and cannot call 06 DB
functions or old generic scanner writers. Existing dry and CSV paths are
unchanged.

Build `positive_verify/Dockerfile` from the exact digest-pinned reviewed PDF
profile image. Use only a distinct disposable isolated DB and private scanner
network, no storage/stream network, mounts, published ports, external scanner,
real data or owner/worker credentials. Runtime: nonroot 65532, read-only, cap
drop ALL (no `CAP_SYS_PTRACE`), no-new-privileges, 512 MiB memory/swap, 1 CPU,
bounded PIDs, 64 MiB total scratch, no shared IPC. The inherited strict PDF
inventory child is confined with 512 MiB address space, 20 CPU seconds,
30 wall seconds and seccomp; complete real scanner observation is at most
180 seconds in a single 240-second lease with the 60-second reserve.

Run `python -B -m positive_verify.parent <document-uuid>` under exact
`APP_ENV=development`, `NODE_ENV=test`, `M46_ISOLATED_SCAN=v1`,
`M46_PDF_POSITIVE=sealed-synthetic-v1`, and the one dedicated DSN
`M46_PDF_POS_VERIFIER_DATABASE_URL` for `stdu_m46_pdf_pos_verifier_test`.
No alternate/ambient DB or credential settings. The parent refuses old mode
flags, ambient libpq/proxy settings and other credentials, verifies
PR_SET/GET_DUMPABLE=0, reads the exact DB-minted canonical positive challenge
from `m46.pdf_positive_snapshot(document)`, and verifies its SHA. Child has
sanitized env, closed FDs and no DB access. It independently regenerates only
one of the two sealed fixtures, performs actual fixed scanner original and
complete decoded member observations with the same scanner instance/version
before and after, then returns the closed `m46-pdf-positive-observation-candidate-v1`
shape with exact original `m46-pdf-positive-verifier-lease-input-v1` bytes.
Pure previously reviewed component validation is reused internally, not the old
principal or DB authority. The parent verifies bounded complete output, clean
exit, exact snapshot, schema and body/manifest digests and calls only
`m46.pdf_positive_record_verifier(text)`; `PDF_POSITIVE_VERIFIER_RECORDED`
means only that the inert observation was recorded, not eligibility.

`python -B -m unittest positive_verify.test_positive verifier.test_evidence`
uses native pinned Python/pikepdf/libqpdf and synthetic pure doubles to verify
strict correlation/refusal, exact separate schema, both inventories, bounded
child environment and actual same-UID `/proc` credential isolation. No real
DB/scanner result is claimed by this local suite. The same pinned tests have a distinct `--target unit-tests` Docker image
(with no DB or scanner network); the default runtime excludes the artificial
test helpers. The `--target controlled` image is reserved for the separate
fresh DB-only contract probe; its privileged test credential and artificial
observations must never enter the genuine trial. A genuine separately hosted
08 trial with independent principals and exact private raw scanner, health
monitor, verifier and DB closure remains mandatory.
