# CAT-03 private PDF-PASSIVE-1 worker

Frozen scope: M2-CAT-DOCUMENTS v2, owner-approved contract #75.
No database, generic file volume, HTTP endpoint, public publication or rights.
This worker receives only one exact immutable bounded byte payload on stdin.
The private trusted driver provisions the pinned sidecar, controls concurrency
one, supplies a lease-specific exact digest/size, and validates the finite result.

## Linux worker boundary

Python 3.12, x86-64, libseccomp2. Install the digest-verified wheels from the
worker-specific requirements file into an isolated environment, without
network access at runtime. Exact pikepdf10.19.0/libqpdf12.4.4 and Pillow13.0.0.
The parser child locks address space (512 MiB), CPU (20 s), parent wall (30 s),
file writes and a default-deny seccomp syscall allowlist. It has only stdio,
no inherited storage or DB descriptors, no network/exec/open/fork, and
receives a sanitized environment. The outer worker has a single 180 s deadline.

```sh
python -m catalog_document_scanner scan --size <decimal> --sha256 <hex> --clamd-port <trusted-loopback-port> < original.pdf
```

For actual daemon epoch readiness, the trusted private driver calls
`python -m catalog_document_scanner readiness --clamd-port <trusted-loopback-port>`.
It verifies an actual fresh VERSION with strict IDSESSION/END framing and a
clean close, returning exactly `{signatureSetFingerprint,signatureDbDate}` on
stdout (both null and nonzero exit on failure). This does not activate policy
or authenticate the sidecar/configuration; the driver must verify those facts.

All inputs are private and caller-controlled; no path/hostname/URL accepted.
One bounded JSON record on stdout; no raw signatures, paths or diagnostics.
Finite verdicts ELIGIBLE / REJECTED / ERROR and frozen reason codes.
A failed/nonzero process or malformed result must be treated as ERROR.

The private sidecar is a separate pinned ClamAV clamd 1.4.7 service with
all three official verified main/daily/bytecode databases and the frozen caps
(24 MiB stream/file/PCRE; 128 MiB scan; recursion 10; max files10000;
AlertExceedsMax/AlertEncrypted). These configuration/provisioning/readiness
facts must be verified by the trusted driver; VERSION alone cannot authenticate
an arbitrary peer or prove the individual CVD files. The worker accepts only
IPv4 loopback, trusted port, exactly one IDSESSION sequence with identical
fresh UTC signature metadata, exact framed original bytes and clean close.
The signature fingerprint is SHA-256 ASCII
`ClamAV 1.4.7/<canonical db version>/<YYYY-MM-DDTHH:MM:SSZ>`.

This is a finite **conservative** passive subset, not a universal PDF validator.
No repair, rendering, rewrite or arbitrary object/stream skipping. Unknown
features fail closed. For complex embedded streams, the initial validated subset
is static single TrueType sfnt without executable hinting/complex shaping,
and bounded RGB/gray matrix/TRC ICC. Raw Type1/CFF, TTC, font programs,
variable/SVG/COLR, LUT/CMYK ICC, unusual predictors/metadata/compound features
are noneligible until separately tested. Preserve originals; never strip or
rewrite signatures or attachments to force admission. Static PDF eligibility
does not approve business rights or authorize publication.

Tests are synthetic only. Actual positive eligibility at runtime depends on
independent full physical/context/protocol/resource tests and the backend's
current policy, readiness, lease, exact bytes and atomic fencing. Never treat
STRUCTURE_OK or internal AV_OK as combined eligibility.

## Local test entry point

From this directory with the exact installed dependency set on an **absolute**
trusted Python path (the subprocess deliberately uses a sanitized environment):

```sh
PYTHONPATH="$PWD:<absolute-pinned-deps>" python3 -m unittest discover -s tests -v
```

The structural tests exercise the actual isolated child, never a combined
positive. Two sidecar tests are skipped unless the operator supplies
`STDU_TEST_OWNED_CLAMD_PORT` for their own independently provisioned disposable
loopback clamd with the frozen actual versions, configuration and databases.
No daemon is started/stopped implicitly by the tests. Do not point them at a
production or unverified service.
