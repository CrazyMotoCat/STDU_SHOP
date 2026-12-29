# PDF-TEXT-1: private synthetic development trial

The owner approved this narrow profile's numeric limits for development and
isolated synthetic testing on **2026-12-29**. This package has **no production
or admission effect**. No API, queue, storage, DB, upload, download, route,
principal or CI imports it. No positive file status, grants, SQL, external scan,
real documents or user-provided paths are supported here. Existing L0, CSV,
M2/CAT-03 and FROZEN deny rules remain in force.

## What is actually checked

1. The caller must supply immutable bytes, exact SHA-256 (32 bytes), byte
   count, exact declaration `application/pdf` and canonical extension `.pdf`.
   Neither the declared pair nor hash alone demonstrates source provenance.
   One active job per evaluator process; the parent must set a monotonic
   deadline **before** its trusted lease expires. All work shares that deadline,
   additionally capped at 180 s. Cancellation and a partial result are refusals.
2. An isolated CPython child loads the pinned M2 OS sandbox, not its PDF
   policy or any M2 authority. Before reading source bytes: hard 512 MiB address
   space and 20 CPU seconds, no files/sockets/process creation, zero file writes.
   Parent enforces a 30 s wall limit and bounded pipes. Worker scratch must be
   capped at 64 MiB by its isolated runner; the child uses zero. Missing Linux
   seccomp, parser versions, a signal or missing/truncated output never passes.
3. A positive physical grammar owns **every** byte from the exact PDF 1.4
   header to the terminal LF. A single classic contiguous xref, conventional
   free entry, explicit matching object headers/ends and offsets, one trailer
   and complete rooted object graph are mandatory. No repair, hidden objects,
   gaps, trailing data, duplicate keys, orphan/shared streams, metadata,
   annotations, fonts with custom encoding, images, forms, attachments or
   actions. Only flat pages, inline font resources and Helvetica/Courier/
   Times-Roman Type1 refs. Each page owns one or two distinct content streams.
4. Up to 1 MiB raw, 16 pages, 256 indirect objects, depth 16, 64 keys/items
   per container, eight fonts per page, 32 streams. Each stream has at most
   256 KiB raw and 256 KiB decoded; total decoded at most 2 MiB. Direct raw or
   single fully consumed zlib Flate only; ratio bounded at 20:1 **before**
   decoding/allocation; no tail, concatenation, dictionary or alternate filter.
5. The entire decoded stream must be balanced text with only
   `BT ET Tf Td Tj TL Tm T*`; font must exist and be selected before showing
   text. Literal nonempty printable ASCII excludes backslash and both
   parentheses; no escapes, hex strings, comments, other operand kinds or
   operators. At most six operands, 1,024 bytes/literal, 2,048 text shows,
   2 MiB total text; 16,384 lexemes and 4,096 operators/stream, 100,000
   lexemes and 32,768 operators/file, a global 100,000 visit budget. Bounded
   numeric tokens, scales and coordinates. This is intentionally **not**
   general PDF support, OCR or post-admission row/column extraction.
6. Non-recovering **pikepdf 10.19.0 / libqpdf 12.4.4** independently interprets
   the same bytes. Root, physical xref offsets, direct dictionary/array
   values, object refs/IDs, pages and every stream's raw and decoded bytes
   must agree; any warning refuses the profile. Both parsers run in the same
   confined child: this is independent interpretation, **not an independent
   database principal**. The parent checks framing, original digest,
   monotonically ordered object/offsets, inventory cardinality/page coverage,
   exact raw slices, hashes of decoded bytes and all quantitative limits.
   This validates transport integrity; it does not authenticate a manifest
   against a compromised child.
7. The private observer sends the **exact original, then every exact decoded
   stream** (never just extracted text) via separate INSTREAM requests on one
   numbered ClamD IDSESSION. No ClamD reply is synthesized. Exact sent length
   and digest per request, ordering, bounded replies, fresh ClamAV 1.4.7 VERSION
   before/after, identical epoch, orderly END and clean EOF are required.
   Alerts, heuristic limits, wrong version, stale/future signature timestamp
   (>24 h), missed cancellation, missing reply or error refuse the observation.
   Timestamps are UTC; the trusted daemon must be started with `TZ=UTC`.
8. `observe_isolated` speaks **only** to fixed loopback ports 3310 (ClamD)
   and 3311 (existing Go readiness probe) in the trusted scanner's private
   network namespace. The actual probe performs immutable configuration,
   one-shot update marker, cgroup, OOM, scratch and scanner identity
   checks. Fresh distinct measurements from the same probe+clamd identity are
   mandatory before and after the entire scan set. Its 512 MiB **scanner**
   scratch is distinct from the **evaluator's** 64 MiB ceiling.
   `observe_native_fixture` returns the permanently separate
   `NATIVE_SYNTHETIC_ONLY` label, no instance or probe measurements. Neither
   mode is an access verdict.

## Reproduce

Linux amd64, CPython 3.12.16 and `libseccomp.so.2` are required. From the
repository root, in a disposable virtual environment:

```sh
python -m pip install --only-binary=:all: --require-hashes \
  -r services/catalog-document-scanner/requirements-linux-py312-x86_64.txt
export PYTHONPATH="$PWD/services/m46-pdf-profile" PYTHONDONTWRITEBYTECODE=1
python -m unittest discover -s services/m46-pdf-profile/tests -v
```

The opt-in CLI **always generates its own synthetic input**: two different
page streams, one raw and one Flate. It never accepts a path, URL, stdin
document, credentials, hash override or scanner reply. For an owned, genuine
pinned ClamD in the private scanner namespace with its healthy resource probe:

```sh
NODE_ENV=test APP_ENV=development M46_PDF_EVALUATION=PDF-TEXT-1 TZ=UTC \
  python services/m46-pdf-profile/tests/live_trial.py --isolated
```

Use the reviewed, uniquely owned disposable M4.6 scanner project, signed
official database updated by its isolated FreshClam job, no exposed ports or
egress from scanner/evaluator. For this component only, a privately started
native instance from the pinned official image with fresh signatures can be
checked using `--native-port <owned-loopback-port>` instead. This does **not**
measure the container, cgroup or readiness probe. Native evidence will never
be returned as isolated evidence.

A standalone `Dockerfile` is provided (build context: repository root). It
pins the official linux/amd64 CPython platform manifest, installs only hashed
wheels during build, copies only the OS sandbox plus this component, and runs
the generated-only CLI as UID/GID 65532. It contains no ClamD, DB keys,
application data, source mounts, writable file requirement or enabled profile
flag. A future uniquely owned isolated test runner must supply the three
opt-ins and attach only the trusted scanner's private network namespace;
declare the evaluator root read-only, `cap_drop: ALL`, no-new-privileges,
512 MiB memory, one CPU, bounded PIDs, at most 64 MiB noexec/nosuid/nodev
scratch, and use the project's exact-resource ledger/cleanup policy. The base
manifest/layers and libseccomp library were verified; this native-only trial
had no Docker daemon and **did not build or run** the image.

The CLI checks every expected object ID, page, location, length, digest and
real reply. Separately, it DEFLATE-decodes the standard harmless EICAR
antivirus control and requires a **real** detection on the same engine epoch.
That marker contains characters excluded by the agreed literal grammar:
it is **not** an accepted PDF or a whole-profile detection test.

## Development evidence and remaining gates

On 2026-12-29 the generated-only CLI ran against actual ClamAV 1.4.7, official
linux/amd64 image manifest `sha256:60b77d347ca2f9d6a828fd18ebf4fdb87b67f2d95c34bc55ac8cdab27315ff4d`,
native process, `TZ=UTC`, official signed daily **28224**
(`2026-12-28T06:25:39.000Z`). Original **963 bytes**,
`d70083862580f44703a15a53d500078acb4aba8e9bad22e3a09fdb7f844ac9c7`:
`NO_DETECTION`; objects **5** (raw 86/decoded 86), **7** (raw 84/decoded 86):
both `NO_DETECTION`, same session and stable epoch. Separate standard control:
`DETECTION`. These values report that historical run only, not current
signature freshness or an approved fixture allowlist.

The current default-off trial **does not** write immutable evidence, enable
PDF parsing of originals, or substitute for runtime/DB review. Before any
separate enablement: real hosted container/resource run, independent security
and DB review, a distinct restricted verifier/proof versus worker principal,
immutable full-manifest identity and exact trusted current source/job/lease/
version/profile/epoch binding, transactional replay/fencing/revocation/
expiry checks at issuance/finalize/admission/open/release, approved
feedback/contract amendment and explicit enablement under OD-010D-07.
