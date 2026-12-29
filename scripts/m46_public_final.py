"""Owner-side real public browser acceptance coordination; synthetic fixture only."""

import json
import re
import subprocess
import sys
from pathlib import Path

from m46_restore import HEX, UUID, check, cli, compact, query_json, text

ROOT = Path(__file__).resolve().parents[1]
CSV = "sku,quantity,unit\nMX17,1.125,pcs\nMX17,2.25,pcs\n"


def run_public_acceptance(source):
    source.assert_target()
    check(
        source.get("container", source.service("m46-browser"))["State"]["Running"],
        "public browser container not owned/running",
    )
    counts = source.sql(
        "SELECT (SELECT count(*) FROM public.inquiry)||':'||(SELECT count(*) FROM public.staff_user);"
    )
    # Only bounded safe stage/error categories. Synthetic cookie proof is written
    # to the isolated browser tmpfs, consumed via exact ID, never in log output.
    log = source.scratch / "public-browser.log"
    with log.open("w", encoding="utf-8") as output:
        process = subprocess.Popen(
            [
                "docker",
                "exec",
                source.service("m46-browser"),
                "node",
                "/repo/scripts/m46-public-final-check.mjs",
            ],
            stdin=subprocess.DEVNULL,
            stdout=output,
            stderr=subprocess.STDOUT,
            cwd=ROOT,
            text=True,
        )
        try:
            upload = json.loads(source.browser_marker(process, "public-uploaded", 270))
            check(
                set(upload) == {"ref", "hint", "csvSha", "pdfSha", "pdfSize"}
                and re.fullmatch(r"inq-[a-f0-9]{24}", upload["ref"])
                and re.fullmatch(
                    r"MX17 — Synthetic MX17 [A-Za-z0-9 -]{1,90}", upload["hint"]
                )
                and HEX.fullmatch(upload["csvSha"])
                and HEX.fullmatch(upload["pdfSha"])
                and type(upload["pdfSize"]) is int
                and 100 <= upload["pdfSize"] <= 4096,
                "invalid public upload marker",
            )
            ref = upload["ref"]
            before_iq, before_users = map(int, counts.split(":"))
            check(
                source.sql(
                    "SELECT (SELECT count(*) FROM public.inquiry)||':'||(SELECT count(*) FROM public.staff_user);"
                )
                == f"{before_iq + 1}:{before_users}",
                "public guest must create one inquiry and no account",
            )
            # Product and its exact published revision come from actual database,
            # never from a browser-invented product id or fixture catalogue.
            product = query_json(
                source.sql,
                """
SELECT jsonb_build_object('productId',p.id,'productRevisionId',r.id,'hint','MX17 — '||r.display_name)
FROM public.catalog_product p JOIN public.catalog_product_revision r ON r.id=p.published_revision_id
WHERE p.slug='m46-match-product-a' AND p.publication_state='PUBLISHED' AND p.original_part_number='MX17';
""",
            )
            check(
                product["hint"] == upload["hint"]
                and all(
                    UUID.fullmatch(product[x])
                    for x in ("productId", "productRevisionId")
                ),
                "public displayed item is not actual published catalog revision",
            )
            inquiry = query_json(
                source.sql,
                f"""
SELECT jsonb_build_object('id',i.id,'hint',i.catalog_product_context,'channel',i.channel,
'kind',i.kind,'status',i.status,'contact',i.contact_snapshot->>'email',
'line',jsonb_build_object('title',l.raw_title,'quantity',l.quantity_text,'catalogContext',l.catalog_product_slug_context))
FROM public.inquiry i JOIN public.inquiry_line l ON l.inquiry_id=i.id
WHERE i.public_reference='{ref}';
""",
            )
            check(
                UUID.fullmatch(inquiry["id"])
                and inquiry["hint"] == upload["hint"]
                and inquiry["channel"] == "PUBLIC_WEB"
                and inquiry["kind"] == "EQUIPMENT"
                and inquiry["status"] == "NEW"
                and inquiry["contact"] == "m46-final-guest@example.invalid"
                and inquiry["line"]["title"] == upload["hint"]
                and inquiry["line"]["quantity"].replace(",", ".") == "2.125"
                and inquiry["line"]["catalogContext"] is None,
                "guest RFQ provenance lost or fabricated confirmed product",
            )
            iid = inquiry["id"]
            docs = query_json(
                source.sql,
                f"""
SELECT jsonb_agg(jsonb_build_object('id',id,'name',original_filename,'sha',encode(sha256,'hex'),
'size',size_bytes,'mime',detected_mime_type,'state',safety_state,'uploader',uploader_kind) ORDER BY created_at,id)
FROM public.inquiry_source_document WHERE inquiry_id='{iid}';
""",
            )
            check(
                len(docs) == 2
                and {x["name"] for x in docs}
                == {"m46-final.csv", "m46-final-image.pdf"},
                "invalid input persisted or missing positive source",
            )
            by_name = {d["name"]: d for d in docs}
            csv, pdf = by_name["m46-final.csv"], by_name["m46-final-image.pdf"]
            for doc, mime, sha, size in [
                (csv, "text/csv", upload["csvSha"], len(CSV)),
                (pdf, "application/pdf", upload["pdfSha"], upload["pdfSize"]),
            ]:
                check(
                    UUID.fullmatch(doc["id"])
                    and doc["mime"] == mime
                    and doc["sha"] == sha
                    and doc["size"] == size
                    and doc["state"] == "QUARANTINED"
                    and doc["uploader"] == "ANONYMOUS",
                    "actual guest upload receipt/DB mismatch",
                )
            check(
                source.sql(
                    f"SELECT count(*) FROM public.inquiry_upload_intent WHERE inquiry_id='{iid}';"
                )
                == "4",
                "missing actual invalid upload intents",
            )
            # Honor actual DB claim order; no timing dependency if the two HTTP
            # uploads complete in a different order. No unrelated pending job.
            pending = query_json(
                source.sql,
                """SELECT jsonb_agg(source_document_id ORDER BY available_at,created_at,id) FROM public.inquiry_source_document_scan_job WHERE status='PENDING';""",
            )
            check(
                len(pending) == 2 and set(pending) == {csv["id"], pdf["id"]},
                "unexpected pending final scanner jobs",
            )
            for doc_id in pending:
                if doc_id == csv["id"]:
                    source.verify_scan(doc_id, CSV, timeout=120)
                else:
                    source.scan("SCAN_ERROR", timeout=120)
            check(
                source.sql(
                    f"""SELECT count(*) FROM public.inquiry_source_document d JOIN public.inquiry_source_document_scan_job j ON j.source_document_id=d.id WHERE d.id='{pdf["id"]}' AND d.safety_state='SCAN_ERROR' AND j.status='STOPPED' AND j.failure_code='ENCRYPTED_OR_UNSCANNABLE' AND j.engine_version='ClamAV 1.4.7' AND j.signature_database_date BETWEEN clock_timestamp()-interval '24 hours' AND clock_timestamp() AND j.source_sha256=d.sha256 AND j.source_size_bytes=d.size_bytes AND j.completed_job_version IS NOT NULL AND j.finalize_fingerprint IS NOT NULL AND NOT EXISTS(SELECT 1 FROM m46.profile_proof e WHERE e.document_id=d.id);"""
                )
                == "1",
                "image-only PDF negative state absent",
            )
            check(
                source.sql(
                    f"SELECT count(*) FROM m46.qualified_source WHERE document_id='{pdf['id']}';"
                )
                == "0",
                "PDF gained processing qualification",
            )
            marker = {
                "inquiryId": iid,
                "csvDocumentId": csv["id"],
                "pdfDocumentId": pdf["id"],
                "productId": product["productId"],
                "productRevisionId": product["productRevisionId"],
            }
            cli(
                [
                    "docker",
                    "exec",
                    "-i",
                    source.service("m46-browser"),
                    "node",
                    "-e",
                    "const fs=require('node:fs');const p='/tmp/m46-browser-public-scanned';fs.writeFileSync(p+'.new',fs.readFileSync(0),{flag:'wx',mode:0o600});fs.renameSync(p+'.new',p)",
                ],
                data=compact(marker),
            )
            process.wait(timeout=180)
            check(process.returncode == 0, "actual final public browser failed")
        except BaseException:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
            safe = [
                x
                for x in log.read_text(encoding="utf-8").splitlines()
                if re.fullmatch(
                    r"M46_PUBLIC_(?:STAGE|FAILURE):[A-Za-z0-9 ,:_-]{1,180}", x
                )
            ]
            print(
                "final public browser stage: " + (safe[-1] if safe else "none"),
                file=sys.stderr,
            )
            raise
    check(
        "M46_PUBLIC_PASS" in log.read_text(encoding="utf-8").splitlines(),
        "actual final public marker absent",
    )
    proof = json.loads(
        text(
            [
                "docker",
                "exec",
                source.service("m46-browser"),
                "cat",
                "/tmp/m46-browser-public-complete",
            ]
        )
    )
    check(
        set(proof)
        == {
            "inquiryId",
            "documentId",
            "runId",
            "receiptDigest",
            "sourceSha",
            "revokedCookie",
        }
        and proof["inquiryId"] == iid
        and proof["documentId"] == csv["id"]
        and proof["sourceSha"] == csv["sha"]
        and UUID.fullmatch(proof["runId"])
        and HEX.fullmatch(proof["receiptDigest"])
        and re.fullmatch(r"[A-Za-z0-9_-]{43}", proof["revokedCookie"]),
        "invalid actual final evidence",
    )
    run = proof["runId"]
    check(
        source.sql(
            f"SELECT count(*) FROM m46.extraction_run WHERE inquiry_id='{iid}' AND document_id='{pdf['id']}';"
        )
        == "0",
        "unsupported PDF fabricated extraction",
    )
    check(
        source.sql(
            f"SELECT count(*) FROM m46.processing_grant WHERE inquiry_id='{iid}' AND document_id='{pdf['id']}';"
        )
        == "0",
        "unsupported PDF gained grant",
    )
    check(
        source.sql(f"""
SELECT count(*) FROM m46.technical_handoff h JOIN m46.extraction_run r ON r.id=h.run_id
JOIN m46.extraction_result e ON e.run_id=r.id JOIN public.inquiry_source_document d ON d.id=r.document_id
JOIN public.inquiry i ON i.id=r.inquiry_id JOIN m46.technical_event t ON t.run_id=h.run_id AND t.event_digest=h.approval_event_digest
WHERE r.id='{run}' AND i.id='{iid}' AND d.id='{csv["id"]}' AND e.status='CANDIDATES_ONLY' AND e.candidate_count=3
AND h.receipt_digest=decode('{proof["receiptDigest"]}','hex') AND d.sha256=r.sha AND d.size_bytes=r.size_bytes
AND t.action='APPROVE' AND h.inquiry_version=i.version AND i.status='TRIAGE'
AND h.receipt->>'wholeInquiryCoverage'='NOT_ESTABLISHED' AND h.receipt->'eligibleForQuote'='false'::jsonb;
""")
        == "1",
        "complete single actual RFQ-to-approved handoff provenance not durable",
    )
    source.observed(
        "real mobile public catalog search/product→guest RFQ→CSV/ClamD/parser→manual exact groups/approval/handoff; invalid XLSX/encoding rejected, image-only PDF grant and extraction denied; no account or quote"
    )
    source.ledger["public_final"] = {
        "result": "PASS_REAL_PUBLIC_TO_TECHNICAL_ONLY",
        "documents": 2,
        "rejected_uploads": 2,
        "pdf_processing": "DENIED",
        "pdf_scan_state": "SCAN_ERROR",
        "pdf_failure_code": "ENCRYPTED_OR_UNSCANNABLE",
        "account_created": False,
        "eligibleForQuote": False,
    }
    source.save()
    return proof
