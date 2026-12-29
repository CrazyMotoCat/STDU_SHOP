# Genuine disposable PDF-TEXT-1 component run

This is development-only evidence. It does not import, migrate, grant or
modify the database, create a scan job, emit CLEAN, release originals, or
enable a profile. No caller-supplied PDF, credentials, scanner endpoint, path,
or arbitrary Docker project arguments are accepted. It is not a replacement
for separately approved evidence issuance, scan finalization or processing
admission.

On a **GitHub-hosted Linux x86_64 cgroup-v2 Docker runner**, from a committed
clean checkout, use:

```sh
python3 services/m46-pdf-profile/hosted/run.py
```

On an expressly selected disposable VM only, set
`M46_DISPOSABLE_VM=isolated-synthetic-only` for the same command. Never use a
retained/developer production Docker context or another agent's project.
The runner accepts only a local Unix daemon and records its identity. It
uses a fresh empty Docker client configuration and HOME pinned to the same
Unix daemon (no inherited Docker registry auth, proxy env or context). It
uses host Python 3.12+ as standard-library Docker orchestration only (not the
profile/adapter test interpreter). It archives only the committed scoped files into new private build scratch,
builds the existing pinned official scanner and verified CPython images,
uses the existing frozen Go resource probe/ClamD configuration, then adds
the generated-only dry trial. It does not consume other CI credentials.

- Exact unique task labels, project names, image IDs, network and container
  IDs, creation intent and cleanup results are persisted in the printed
  ledger under the runner's temporary directory. No Compose project or
  shared workflow is changed.
- One-shot official FreshClam updater alone has a disposable egress
  network. It uses a fresh empty signature-only bind; ClamD mounts only
  those signatures read-only, on a dedicated internal network. It has no
  database, app, original or credential mount. No ports are published.
- The positive evaluator joins only the **exact scanner container's private
  network namespace**, not the egress network; it talks solely to fixed
  loopback ClamD/probe endpoints. The separate negative container has
  `--network none`. Both evaluator containers are non-root, readonly,
  no-new-privileges, all caps dropped, 512 MiB memory, one CPU, at most
  16 PIDs, swap disabled, private IPC disabled (no additional writable
  /dev/shm), and at most 64 MiB capped noexec/nosuid/nodev scratch. The
  evaluator config is compared to the exact built image environment plus
  explicit flags; injected/duplicate/credential/proxy fields are refused.
  ClamD keeps its
  existing 6 GiB / 1 CPU / 512 MiB scanner scratch settings; the Go probe
  checks actual cgroup/resource state.
- Actual generated two-page source and separate 16-page / 32-stream maximum
  case are completely validated and sent to genuine ClamD: separate raw
  original and every exact decoded raw/Flate member. Each document's
  actual per-object/page/offset/digest/size/reply is checked against an
  independently generated inventory; host verifies the entire evidence
  record again. The same fresh fingerprint and measured scanner instance
  span both document observations and the separate harmless standard AV
  control. The latter is not valid PDF-TEXT-1 and supplies no accepted PDF
  detection or authority.
- All profile (at least 22), private verifier (at least 10), and host-policy
  (at least 9) tests run in the same **digest-pinned CPython 3.12.16 /
  pikepdf 10.19.0 / libqpdf 12.4.4** negative evaluator with no network.
  Exact runtime versions and all three passing counts are required in
  the negative ledger; no separate hosted uv-managed interpreter or
  fallback/skip. Unit/boundary tests and explicit negative demands run offline; a
  structurally valid synthetic original fails closed without the resource
  probe. Unsupported/trailing/one-over page and mismatched MIME controls
  also refuse on the isolated sidecar. A failed, stale, absent, partial,
  mismatched, or non-real result fails the whole dry trial. No mock OK,
  fresh-time override or arbitrary fixture allowlist is used.
- Cleanup only the exact created labeled container/network/image resources
  after rechecking daemon identity, and verify deletion by successful
  inventory calls; no global pruning, no retained resources touched, no
  named volume allocated. Unexpected implicit volumes are recorded and
  not deleted. Scratch signature bind, shared pinned base layers/build
  cache and ledger are intentionally retained in the disposable VM. A
  forced kill can skip finally: preserve the ledger for separate verified
  reconciliation; don't sweep by name or prefix.

Successful output consists of `PASS_REAL_ISOLATED_COMPONENT_ONLY`,
`CLEANUP CONFIRMED`, `AUTHORITY NONE`. The ledger contains sanitized proof
observations only; publish the exact commit's ledger as a restricted CI
artifact if/when integrated. Without genuine Docker/probe/FreshClam/
ClamD, the command refuses; native trial results do not fulfill it.

Pure host-side verification tests (no scanner or Docker):

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover \
  -s services/m46-pdf-profile/hosted -p 'test_*.py'
```

The declaration above is not a claim that hosted CI has already executed.
