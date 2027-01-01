# Independent XLSX-TEXT-1 observer

This **synthetic, dry-only** observer returns the complete physical/semantic
observations and exact decoded parts. It does not scan, establish a scanner
epoch, persist anything, issue a receipt/grant, qualify a file, or authorize
a download or production processing. It never uses the first model's
implementation or its ZIP directory, expected member list, or projection.

## Model and resource boundary

- Before allocating decoded data, the verifier bounds the exact input and
  EOCD, including directory byte size, entry count, closed member names,
  per-member size/ratio and aggregate size/ratio. It checks every raw central
  header, DOS metadata, filename and offset. CPython's separate `ZipFile`
  directory interpretation must agree with these headers. Its complete
  reconstructed local headers must match the original byte for byte, in
  the same order with contiguous spans covering all bytes up to the directory.
- `libdeflate_deflate_decompress_ex` in a separately pinned library, **not
  Python zlib**, supplies an independent raw DEFLATE decoder. The bounded
  destination size, returned status, actual bytes consumed, actual bytes
  produced and CRC must all match; even a complete stream with one trailing
  byte is refused. No entry is extracted to a filesystem.
- A separate Expat event state machine validates the exact closed OPC graph
  and V1 sheet/row/cell projection. Raw bytes forbid text transforms (entities,
  alternate markup, CR, BOM, non-ASCII and normalized whitespace in an
  attribute); namespace declarations and expansions are checked explicitly.
  Text and source coordinates remain lexical; shared strings must all be
  referenced. It resolves graph parts in semantic order but emits original and
  member observations in physical order. The shared numeric envelope includes
  a deterministic visit charge: two per member, three per element, one each
  per cell, shared reference and relationship.
- Dependencies are loaded during trusted bootstrap before reading input.
  The caller must launch a **separate** one-shot child with immutable trusted
  code/libraries, a sanitized environment, no inherited application or
  storage descriptors, hard AS ≤512 MiB / CPU ≤20 s, a default-deny Linux
  syscall filter and a ≤30 s wall deadline. The parent enforces bounded
  framing and exact EOF, compares both models and every decoded byte before
  supplying them to the genuine scanner. A standalone unit test is not a
  substitute for the actual confined admission workflow.

## Exact dependencies and entry point

The existing isolated Linux/amd64 CPython 3.12.16 image uses platform manifest
`sha256:139b4d7d7a59d354cc889099e972f4b3e1652b71ee03209024e74c76660d8ac7`.
The verified Expat version in that image is **2.9.0**. At startup the observer
checks the SHA-256 of its `pyexpat` module, the stdlib `zipfile` module and
the separately installed native `libdeflate.so.0` against the pins in
`xlsx_second.py`. Another interpreter or module with the same version
string is not assumed equivalent. Do not mount writable code or libraries.
The independently pinned Debian library is
[`libdeflate0_1.23-2_amd64.deb`](https://deb.debian.org/debian/pool/main/libd/libdeflate/libdeflate0_1.23-2_amd64.deb)
(SHA-256 `5fe37fb79d53f5c91da6ba3ac4c1a8453e1f2b1ff0e0ea45189c5338bbfdbf82`).
It requires only glibc (≥2.14). Retain the package's copyright notice in the
isolated image.

Expose only this directory on the trusted module search path. Call
`xlsx_second.preload_decoder()` before confinement, then enter the OS
sandbox **before** reading the original. `evaluate_with_members(original)`
returns `(manifest, tuple_of_decoded_bytes)` or raises a fixed refusal, never
a partial inventory or a source-derived diagnostic. `evaluate(original)`
returns only the same manifest. These in-process functions are not public
file-processing routes.

With those exact dependencies installed, run `python -B test_second_model.py -v`
in this directory. The tests generate benign data in memory: sparse coordinates,
signed lexical decimals, a shared SKU with leading zeros, raw ZIP corruption
and DEFLATE suffix/truncation, namespace/relationship inconsistencies and
cell shape/limit refusals. They do not contact a scanner, process a real
workbook, or claim a positive verdict.
