# M4.6 sealed PDF-TEXT-1 candidate extraction

This is the narrowly authorized **isolated synthetic fixture** parser. It is
not a scanner, DB principal, admission decision, CLEAN producer, download
route, product match, technical approval, general PDF parser or production
feature. It does not use or upgrade any historical 06 dry proof. The separate
08 positive scanner proof and the 09 DB-bound fenced processing grant must be
current and independently enforced by Nest/DB before the broker dispatches
verified bytes and atomically persists any result. No new technical handoff.

## Exact private boundary

Build `extract/Dockerfile` from the exact digest-pinned reviewed PDF profile
image. Default final image has no test doubles, DB driver, DB/scanner/worker
credentials, source-storage mount or generic PDF parser. Start
`python -B -m extract.server` on the single private API↔parser internal
network, alias `m46-pdf-parser:8000`, no published port, no DB/scan/storage
network or real data. Use nonroot 65532, read-only, cap-drop ALL (including
`CAP_SYS_PTRACE`), no-new-privileges, 512 MiB memory/swap, 1 CPU, bounded PIDs,
no shared writable IPC, aggregate scratch ≤64 MiB. The prior reviewed inventory
sandbox imposes 512 MiB AS, 20 CPU seconds, 30 wall seconds and seccomp; request
wall is at most 10 seconds, broker wait at most 6 seconds. No persistent files.

Parser process environment: `APP_ENV=development`, `NODE_ENV=test`,
`M46_ISOLATED_SCAN=v1`, `M46_PDF_POSITIVE=sealed-synthetic-v1`, one private
`M46_PDF_PARSER_TOKEN` (43 base64url chars). No alternate mode, PG/proxy/DB or
other credential settings; parent seals its token from same-UID `/proc` reads.
`PDF_SEALED_PARSER_READY` indicates only the fixed listener is available.
The Nest caller has the same parser token and fixed
`M46_PDF_PARSER_URL=http://m46-pdf-parser:8000` (or exact localhost only for
isolated tests). Its TS adapter checks `PdfVerifiedSource.profile=PDF-TEXT-1`,
MIME, policy, actual exact SHA/size and strict isolated mode before transport.

The only request is `POST /internal/v1/m46/pdf-extract HTTP/1.1`, fixed Host,
Bearer token, exact Content-Type octet-stream, Content-Length, source SHA256,
policy `spec-processing-v1`, Accept JSON and Connection close. Unknown or
duplicate headers, redirects, chunked/encoded input, paths, alternate sources,
extra bytes, malformed or partial body and cancellations refuse. The source
raw ceiling is 1 MiB, but only the two exact sealed SHA/size identities are
admitted to this parser: 967 or 8351 bytes. Actual parser child receives those
exact broker bytes after whole-byte equality with independent generated
sealed fixture. Every actual physical stream in the sandbox inventory is
checked for object ID, page, raw offset, raw size/hash/bytes and decoded
size/hash/bytes against the independent sealed member inventory; missing,
reordered or changed members fail. No regeneration substituted for parsing.

Response is one canonical compact ASCII JSON `SourceExtraction`, ≤64 KiB,
with exact Content-Length and closed HTTP connection. TS reads bounded raw
TCP through actual EOF: it rejects a second response, trailing junk even in a
later block, duplicate/unknown headers, missing EOF or truncated body. The
request remains write-open until response; disconnect cancels the parser's
owned subprocess. TS independently derives the complete sealed expected
projection and compares canonical bytes/digest plus full structural candidate
validator, returning only actual verified parser output. DB must independently
enforce full expected inventory and the current processing fence before
committing any result; no source key, bearer secret or parser permission is
returned to staff.

## Literal projection and provenance

Only the two validated static, unescaped ASCII `Tj` literal shows in each
physical stream are recognized. No OCR, images, forms, annotations, font
substitution, guessed tables, visual layout or generic text-extraction fallback.
Pipe alone separates cells; preserve all source whitespace, raw literal text,
page-local logical row order and `P<page>:L<line>:C<column>` cells. The immutable
positive verifier manifest binds each physical stream ID/offset to original
hash. In the exact sealed recipe, page-local lines 1/2 correspond to its first
physical stream and lines 3/4, when present, to its second. This is deterministic
logical stream order, **not visual table rows**. Fields are derived from the
actual literal cell text, with exact trimmed SKU/unit and decimal lexeme, not
binary float. Repeated headers are preserved, not silently merged.

- 967-byte two-page fixture, two streams, four rows: `CANDIDATES_ONLY`.
- 8351-byte sixteen-page fixture, 32 streams, 64 rows: `NEEDS_MANUAL_REVIEW`,
  mandatory `PDF_OVERLAPPING_STREAMS` global warning. Both streams overlap
  visually on each page; preserve both in source order; never infer or approve
  a combined table. This warning is not an implicit technical approval.

Exact independently calculated compact canonical staged JSON digests:

- 2454 bytes: `5cee58d06a8bb7fa9e26936ee08d40d75389ba7a6dcb5ff401e5f01a762008d2`.
- 33777 bytes: `e588d8b1161d3abed331a536234f6ce2a3294acbb37f5c74a7b69b2272b406eb`.

The expected digests are acceptance validation, not output producers or
cryptographic authorization. Both Python actual confined extraction and
independent TS expected projection reproduce these exact values.

## Verification

`PYTHONPATH=services/m46-pdf-profile python -B -m unittest extract.test_projection`
uses native pinned CPython 3.12.16/pikepdf 10.19/libqpdf 12.4.4. Tests cover both
actual sealed inventories/results, changed structurally valid but unsealed
source, missing/forged member inventory, actual child cancellation and reap,
exact private socketpair request/response, malformed input, default-off scope
and actual `/proc` token isolation. The separate Docker `--target unit-tests`
contains only pinned pure/synthetic tests and may run without network; the
default credentialed listener excludes them. New TS pure and actual ephemeral
TCP loopback tests verify both exact expected digests, altered raw/parsed/order
and overlap refusal, strict frame through EOF and conflicting mode refusal.
These are native tests, not hosted scanner/DB evidence. Required separate hosted
09 guest→qualified positive scan→fenced broker→real parser→atomic result and
revocation/replay/actor/original denial tests remain mandatory. Existing 06 dry,
08 positive and CSV/engineering/handoff acceptance gates stay independent.
