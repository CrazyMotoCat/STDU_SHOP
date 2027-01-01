"""10 controlled native technical workflow only (separate fresh isolated DB).

Reuses the controlled retention probe's guarded fresh seed callback; never
executes normal retained matrix and never mixes with a genuine scanner trial.
The seed's observations, catalogue and engineer identities are synthetic
control facts. Actual runtime-role database functions and exact compiled pure
TypeScript adapters are under test, not a human approval or runtime scanner
attestation, quote grant or production deployment.

Run only after building the exact candidate API with pinned Node 24.19.0.
From a fresh isolated controlled-DB launcher in the candidate checkout root,
set M46_PDF_TECHNICAL_WORKFLOW_CONTROL=controlled-workflow-only and invoke this
file using the same profile/roles as the separate controlled retention probe.
Do not run against a retained, genuine or production database.
"""

from __future__ import annotations

import copy
import json
import os
import shutil
import subprocess
from pathlib import Path

from technical_db.contract_probe import main as controlled_main
from technical_db.contract_probe import require_controlled


def workflow(seed):
    require_controlled(workflow)
    assert (
        os.environ.get("M46_PDF_TECHNICAL_WORKFLOW_CONTROL")
        == "controlled-workflow-only"
    )
    # The shared callback provides only this freshly seeded separate DB scope;
    # check before catalog or technical mutation. Its finally closes logins.
    owner, runtime, mon = seed["owner"], seed["runtime"], seed["mon"]
    small, maximum, large = seed["small"], seed["maximum"], seed["large"]
    staff, session = seed["staff"], seed["session"]
    q, val, uid = seed["q"], seed["val"], seed["uid"]
    begin, version_of, projection = (
        seed["begin"],
        seed["version_of"],
        seed["projection"],
    )
    assert small["fixture"] == "pdf-text-1-two-pages-v1" and small["rows"] == 4
    assert maximum["fixture"] == "pdf-text-1-sixteen-pages-v1" and maximum["rows"] == 64
    assert val(owner, "SELECT count(*) FROM m46.extraction_run") == 2
    assert val(owner, "SELECT count(*) FROM m46.processing_grant") == 2
    assert val(owner, "SELECT count(*) FROM m46.pdf_positive_receipt") == 2
    for table in (
        "match_plan",
        "match_decision",
        "duplicate_group",
        "technical_revision",
        "technical_event",
        "pdf_technical_handoff",
    ):
        assert val(owner, "SELECT count(*) FROM m46." + table) == 0, table
    # All catalogue, observation and engineer facts are controlled synthetic
    # test data; no real scanner or human approval.
    root = Path.cwd().resolve()
    node_path = shutil.which("node")
    assert node_path is not None, "Pinned Node 24.19.0 required"
    node = Path(node_path).resolve()
    assert (
        subprocess.check_output([str(node), "--version"], text=True).strip()
        == "v24.19.0"
    )
    for module in (
        "live-match.js",
        "live-engineering.js",
        "pdf-technical-handoff.dto.js",
    ):
        assert (root / "apps/api/dist/specifications" / module).is_file(), (
            "Compile exact candidate API before native workflow"
        )
    print(
        "CONTROLLED: both exact seeded 08/09 receipts and retained projections",
        flush=True,
    )
    for x in (small, maximum):
        assert (
            val(
                owner,
                "SELECT m46.pdf_retained_extraction_ok(%s,%s)",
                (x["rid"], x["iq"]),
            )
            is True
        )
    # Stop real DB readiness in this synthetic control. Technical review
    # works on retained immutable provenance, not on renewing the scanner.
    q(
        mon,
        "SELECT * FROM m46.pdf_positive_note_health(false,NULL,NULL,NULL,NULL,NULL,NULL,NULL)",
    )
    assert val(owner, "SELECT count(*) FROM m46.pdf_positive_qualified_source") == 0
    for x in (small, maximum):
        assert (
            val(
                owner,
                "SELECT m46.pdf_retained_extraction_ok(%s,%s)",
                (x["rid"], x["iq"]),
            )
            is True
        )
        assert begin(x["iq"], x["doc"]) == {"error": "NOT_FOUND"}
    # Seed actual catalog products in this controlled DB using real guarded
    # DRAFT->PENDING_REVIEW->PUBLISHED transitions and audit records. No
    # trigger weakening or direct fake technical approval records.
    brand_id, category_id = uid(), uid()
    brand_name = "Controlled test manufacturer"
    brand_slug = "controlled-pdf-brand"
    category_name = "Controlled test category"
    category_slug = "controlled-pdf-category"
    q(
        owner,
        "INSERT INTO brand(id,slug,name,state) VALUES(%s,%s,%s,'ACTIVE')",
        (brand_id, brand_slug, brand_name),
    )
    q(
        owner,
        "INSERT INTO category(id,slug,name,state) VALUES(%s,%s,%s,'ACTIVE')",
        (category_id, category_slug, category_name),
    )
    skus = sorted(
        {
            c["parsed_fields"]["sku"]
            for c in projection(large)["candidates"]
            if c["row_kind"] == "DATA"
        }
    )
    products = {}
    owner.autocommit = False
    try:
        for sku in skus:
            pid, rev = uid(), uid()
            products[sku] = (pid, rev)
            q(
                owner,
                "INSERT INTO catalog_product(id,brand_id,manufacturer_name,original_part_number,slug,publication_state) VALUES(%s,%s,%s,%s,%s,'DRAFT')",
                (pid, brand_id, brand_name, sku, "controlled-" + sku.lower()),
            )
            q(
                owner,
                "INSERT INTO catalog_product_revision(id,product_id,revision_no,brand_id,category_id,state,display_name,brand_name_snapshot,brand_slug_snapshot,category_name_snapshot,category_slug_snapshot,manufacturer_name_snapshot,original_part_number_snapshot,created_by_user_id) VALUES(%s,%s,1,%s,%s,'DRAFT',%s,%s,%s,%s,%s,%s,%s,%s)",
                (
                    rev,
                    pid,
                    brand_id,
                    category_id,
                    sku,
                    brand_name,
                    brand_slug,
                    category_name,
                    category_slug,
                    brand_name,
                    sku,
                    staff,
                ),
            )
            q(
                owner,
                "UPDATE catalog_product SET current_draft_revision_id=%s,version=version+1 WHERE id=%s",
                (rev, pid),
            )
            q(
                owner,
                "UPDATE catalog_product_revision SET state='PENDING_REVIEW',submitted_by_user_id=%s,submitted_at=transaction_timestamp() WHERE id=%s",
                (staff, rev),
            )
            q(
                owner,
                "UPDATE catalog_product SET pending_revision_id=current_draft_revision_id,current_draft_revision_id=NULL,publication_state='PENDING_REVIEW',version=version+1 WHERE id=%s",
                (pid,),
            )
            q(
                owner,
                "UPDATE catalog_product_revision SET state='PUBLISHED',decided_by_user_id=%s,decided_at=transaction_timestamp(),decision='PUBLISH',published_at=transaction_timestamp() WHERE id=%s",
                (staff, rev),
            )
            q(
                owner,
                "UPDATE catalog_product SET published_revision_id=pending_revision_id,pending_revision_id=NULL,publication_state='PUBLISHED',version=version+1 WHERE id=%s",
                (pid,),
            )
            version = val(
                owner, "SELECT version FROM catalog_product WHERE id=%s", (pid,)
            )
            changes = {
                "revisionId": rev,
                "decision": "PUBLISH",
                "version": version,
                "publishedRevisionId": rev,
            }
            q(
                owner,
                "INSERT INTO audit_event(id,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,request_id,changes) VALUES(%s,'STAFF',%s,'catalog.product.reviewed','CatalogProductRevision',%s,'SUCCESS','PUBLISHED',%s,%s::jsonb)",
                (uid(), staff, rev, uid(), json.dumps(changes)),
            )
        owner.commit()
    except BaseException:
        owner.rollback()
        raise
    finally:
        owner.autocommit = True
    assert len(products) == 32
    print(
        "CONTROLLED: 32 exact canonical synthetic catalog products via guarded publication transitions",
        flush=True,
    )
    # This process receives only the scoped DB context and command; never
    # DB/user credentials or source bytes. Actual compiled pure adapters.
    js = r"""
    import {readFileSync} from 'node:fs';
    import {buildMatchProjection} from './apps/api/dist/specifications/live-match.js';
    import {buildLiveEngineeringLines} from './apps/api/dist/specifications/live-engineering.js';
    import {checkedPdfHandoff} from './apps/api/dist/specifications/pdf-technical-handoff.dto.js';
    const x=JSON.parse(readFileSync(0,'utf8'));
    const result=x.mode==='match'?buildMatchProjection(x.run,x.key,x.actor,x.context,x.command):x.mode==='eng'?buildLiveEngineeringLines(x.context,x.command,x.actor,x.key):checkedPdfHandoff(x.context);
    process.stdout.write(JSON.stringify(result));
    """

    def adapter(mode, x, key, ctx, command):
        p = subprocess.run(
            [str(node), "--input-type=module", "-e", js],
            cwd=root,
            check=False,
            input=json.dumps(
                {
                    "mode": mode,
                    "run": x["rid"],
                    "key": key,
                    "actor": staff,
                    "context": ctx,
                    "command": command,
                }
            ),
            text=True,
            capture_output=True,
            timeout=12,
            env={"PATH": str(node.parent) + ":/usr/bin:/bin", "LANG": "C.UTF-8"},
        )
        assert p.returncode == 0, ("compiled adapter refused", mode, p.stderr[-500:])
        return json.loads(p.stdout)

    def scope(x):
        return (staff, session, 1, x["iq"], x["rid"])

    match_ctx = "SELECT m46.pdf_match_context(%s,%s,%s,%s,%s,%s,%s::jsonb)"
    match_append = "SELECT m46.pdf_append_match_plan(%s,%s,%s,%s,%s,%s,%s::jsonb,%s::jsonb,%s::jsonb)"
    eng_ctx = "SELECT m46.pdf_engineering_context(%s,%s,%s,%s,%s,%s,%s,%s::jsonb)"
    eng_append = "SELECT m46.pdf_append_technical_command(%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s::jsonb)"

    def match(x, head, kind="REFRESH", body=None, forge=False, key=None):
        key = key or uid()
        cmd = {
            "kind": kind,
            "expectedVersion": 0 if head is None else head["version"],
            "expectedPlanId": None if kind == "REFRESH" else head["planId"],
            "body": body or {},
        }
        runtime.autocommit = False
        try:
            ctx = val(runtime, match_ctx, (*scope(x), key, json.dumps(cmd)))
            if "error" in ctx or "replay" in ctx:
                out = ctx
            else:
                built = adapter("match", x, key, ctx, cmd)
                if forge:
                    # Make the trimmed unit consistent across the caller's
                    # forged command, decision, evidence and row projection;
                    # SQL itself must independently deny exact raw mismatch.
                    cmd["body"]["confirmedUnitLiteral"] = "pcs"
                    d = built["decision"]
                    d["evidence"]["confirmedUnitLiteral"] = "pcs"
                    for e in built["projection"]["plan"]["header"]["evidence"]:
                        if e["row"]["ordinal"] == body["ordinal"]:
                            e["confirmedUnitLiteral"] = "pcs"
                    for u in built["projection"]["plan"]["untouched"]:
                        if u["row"]["ref"]["ordinal"] == body["ordinal"]:
                            u["row"]["confirmedUnitLiteral"] = "pcs"
                out = val(
                    runtime,
                    match_append,
                    (
                        *scope(x),
                        key,
                        json.dumps(cmd),
                        json.dumps(built["projection"]),
                        json.dumps(built["decision"])
                        if built["decision"] is not None
                        else None,
                    ),
                )
            runtime.commit()
            return out
        except BaseException:
            runtime.rollback()
            raise
        finally:
            runtime.autocommit = True

    def read_match(x, head):
        rows = val(
            runtime,
            "SELECT m46.pdf_read_match_plan(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
            (*scope(x), head["planId"], "ROWS", 0, None, 50),
        )
        assert "error" not in rows, rows
        out = rows["data"]
        after = rows["nextCursor"]
        while after is not None:
            rows = val(
                runtime,
                "SELECT m46.pdf_read_match_plan(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                (*scope(x), head["planId"], "ROWS", after, None, 50),
            )
            out += rows["data"]
            after = rows["nextCursor"]
        return out

    def engineering(x, head, cmd, key=None):
        key = key or uid()
        expected = 0 if head is None else head["version"]
        runtime.autocommit = False
        try:
            ctx = val(runtime, eng_ctx, (*scope(x), key, expected, json.dumps(cmd)))
            if "error" in ctx or "replay" in ctx:
                out = ctx
            else:
                proposed = adapter("eng", x, key, ctx, cmd)
                out = val(
                    runtime,
                    eng_append,
                    (
                        *scope(x),
                        key,
                        expected,
                        json.dumps(cmd),
                        json.dumps(proposed) if proposed is not None else None,
                    ),
                )
            runtime.commit()
            return out
        except BaseException:
            runtime.rollback()
            raise
        finally:
            runtime.autocommit = True

    def do_handoff(x, h, key=None):
        body = {
            "revisionId": h["revisionId"],
            "revisionDigest": h["revisionDigest"],
            "planId": h["planId"],
            "eventHeadDigest": h["eventHeadDigest"],
            "inquiryVersion": version_of(x["iq"]),
        }
        return val(
            runtime,
            "SELECT m46.pdf_issue_handoff(%s,%s,%s,%s,%s,%s,%s,%s::jsonb)",
            (*scope(x), key or uid(), h["version"], json.dumps(body)),
        )

    handoff = None
    heads = {}
    plans = {}
    for x in (small, maximum):
        initial = match(x, None)
        assert "data" in initial, initial
        p = initial["data"]
        cnt = x["rows"] // 2
        assert (
            p["rowCount"] == x["rows"]
            and p["unresolvedCount"] == cnt
            and p["groupCount"] == 0
        ), p
        rr = read_match(x, p)
        assert len(rr) == x["rows"] and [r["ref"]["ordinal"] for r in rr] == list(
            range(1, x["rows"] + 1)
        )
        data = [r for r in rr if r["candidate"]["row_kind"] == "DATA"]
        assert all(
            r["status"] == "NEEDS_MANUAL_REVIEW" and r["catalog"] is None for r in data
        )
        assert all(
            r["status"] == "NOT_DATA"
            for r in rr
            if r["candidate"]["row_kind"] == "HEADER"
        )
        for r in data:
            sku = r["candidate"]["parsed_fields"]["sku"]
            pid, rev = products[sku]
            assert (
                r["candidate"]["original_cells"][0]["value"] == sku + " "
                and r["candidate"]["original_cells"][2]["value"] == " pcs"
            )
            body = {
                "ordinal": r["ref"]["ordinal"],
                "rowDigest": r["ref"]["candidateDigest"],
                "kind": "MANUAL_IDENTIFICATION",
                "productId": pid,
                "revisionId": rev,
                "modificationEvidence": "CONFIRMED_NONE",
                "confirmedUnitLiteral": " pcs",
                "reason": "Controlled synthetic exact raw identity",
            }
            if r["ref"]["ordinal"] == 2:
                denied = match(
                    x, p, "MANUAL_IDENTIFICATION", copy.deepcopy(body), forge=True
                )
                assert denied == {"error": "INVALID_STATE_TRANSITION"}, denied
                assert (
                    val(
                        owner,
                        "SELECT count(*) FROM m46.match_plan WHERE run_id=%s",
                        (x["rid"],),
                    )
                    == 1
                )
                print(
                    "CONTROLLED SQL: direct forged trimmed-unit command/evidence/projection denied",
                    x["rows"],
                    flush=True,
                )
            matched = match(x, p, "MANUAL_IDENTIFICATION", body)
            assert "data" in matched, (x["rows"], r["ref"]["ordinal"], matched)
            p = matched["data"]
        assert (
            p["unresolvedCount"] == 0
            and p["groupCount"] == 0
            and p["selectedGroupIds"] == []
        ), p
        assert p["version"] == cnt + 1
        plans[x["rid"]] = p
        rr = read_match(x, p)
        assert all(
            r["status"] == "EXACT_CONFIRMED"
            and r["confirmedUnitLiteral"] == " pcs"
            and r["catalog"]["productId"]
            == products[r["candidate"]["parsed_fields"]["sku"]][0]
            for r in rr
            if r["candidate"]["row_kind"] == "DATA"
        )
        assert (
            val(
                owner,
                "SELECT count(*) FROM m46.duplicate_group WHERE run_id=%s",
                (x["rid"],),
            )
            == 0
        )
        # Repeated headers and exact all-source coordinates remain in plan;
        # engineering current baseline includes only exact DATA rows.
        created = engineering(
            x,
            None,
            {
                "kind": "CREATE",
                "planId": p["planId"],
                "revisionDigest": None,
                "reason": "Controlled synthetic engineering draft",
            },
        )
        assert "data" in created, created
        h = created["data"]
        assert h["status"] == "DRAFT" and h["unresolvedCount"] == 0, h
        expected_warnings = ["PDF_OVERLAPPING_STREAMS"] if x["rows"] == 64 else []
        assert h["blockingWarningCodes"] == expected_warnings, h
        lines = val(
            runtime,
            "SELECT m46.pdf_read_engineering(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
            (*scope(x), "LINES", h["revisionId"], None, 0, 50, None, None),
        )
        assert len(lines["data"]) == cnt and lines["nextCursor"] is None
        assert all(
            l["catalog"] is not None
            and l["unitLiteral"] == " pcs"
            and l["quantityDecimal"] is not None
            and not l["unresolved"]
            for l in lines["data"]
        )
        submitted = engineering(
            x,
            h,
            {
                "kind": "SUBMIT",
                "planId": p["planId"],
                "revisionDigest": h["revisionDigest"],
                "reason": "Controlled synthetic submit",
            },
        )
        assert "data" in submitted, submitted
        h = submitted["data"]
        assert h["status"] == "IN_REVIEW" and h["unresolvedCount"] == 0
        approved = engineering(
            x,
            h,
            {
                "kind": "APPROVE",
                "planId": p["planId"],
                "revisionDigest": h["revisionDigest"],
                "reason": "Controlled synthetic approval attempt (not human approval)",
            },
        )
        if x["rows"] == 64:
            assert approved == {"error": "INVALID_STATE_TRANSITION"}, approved
            assert h["blockingWarningCodes"] == ["PDF_OVERLAPPING_STREAMS"]
            assert (
                val(
                    owner,
                    "SELECT count(*) FROM m46.technical_event WHERE run_id=%s AND action='APPROVE'",
                    (x["rid"],),
                )
                == 0
            )
            assert "error" in do_handoff(x, h)
            assert (
                val(
                    owner,
                    "SELECT count(*) FROM m46.pdf_technical_handoff WHERE run_id=%s",
                    (x["rid"],),
                )
                == 0
            )
            print(
                "CONTROLLED SQL: 16p all 32 exact manual identities/lines resolved; overlap blocks approval and handoff",
                flush=True,
            )
        else:
            assert "data" in approved, approved
            h = approved["data"]
            assert h["status"] == "APPROVED" and h["approval"]["actorId"] == staff
            k = uid()
            issued = do_handoff(x, h, k)
            assert "data" in issued, issued
            handoff = issued["data"]
            assert adapter("handoff", x, k, handoff, None) == handoff
            assert do_handoff(x, h, k) == issued
            assert (
                handoff["scope"] == "SINGLE_EXTRACTION_RUN"
                and handoff["wholeInquiryCoverage"] == "NOT_ESTABLISHED"
                and handoff["eligibleForQuote"] is False
            )
            assert (
                handoff["source"]["manifestSha256"]
                == x["summary"]["manifestSha256"]
                == "3414798631d9a1a5e0e790c2de494c5fe2a503dce2d160893d1ec1eeb860b5fd"
            )
            assert (
                handoff["source"]["scanReceiptSha256"]
                == x["summary"]["scanReceiptSha256"]
            )
            assert (
                handoff["source"]["rowOriginDigest"]
                == "19fab048cb89f8a59df38943f84d329d7b550187a0e64846e65c323e3cae2fff"
            )
            assert (
                handoff["source"]["candidateCount"] == 4 and len(handoff["lines"]) == 2
            )
            material = val(
                owner,
                "SELECT m46.pdf_retained_extraction_material(%s,%s)",
                (x["rid"], x["iq"]),
            )
            for i, l in enumerate(handoff["lines"]):
                ord_ = 2 * (i + 1)
                sku = f"MX{i + 17}-0"
                origin = material["origins"][ord_ - 1]
                assert (
                    l["ordinal"] == ord_
                    and l["productId"] == products[sku][0]
                    and l["productRevisionId"] == products[sku][1]
                )
                assert (
                    l["quantityDecimal"] == f"{i + 1}.125"
                    and l["unitLiteral"] == " pcs"
                    and l["originGroupId"] is None
                )
                assert l["origin"] == {
                    k: v for k, v in origin.items() if k != "ordinal"
                }
            persisted = val(
                runtime, "SELECT m46.pdf_read_handoff(%s,%s,%s,%s,%s)", scope(x)
            )
            assert persisted == issued
            original_receipt = handoff
            comment = engineering(
                x,
                h,
                {
                    "kind": "ADD_DISCUSSION",
                    "planId": p["planId"],
                    "revisionDigest": h["revisionDigest"],
                    "discussionKind": "COMMENT",
                    "blocking": False,
                    "ordinal": None,
                    "rowDigest": None,
                    "text": "Controlled synthetic nonblocking comment after review",
                },
            )
            assert "data" in comment, comment
            h = comment["data"]
            assert h["status"] == "APPROVED" and h["approval"]["actorId"] == staff
            assert (
                h["revisionDigest"] == original_receipt["revisionDigest"]
                and h["eventHeadDigest"] != original_receipt["eventHeadDigest"]
            )
            second_receipt = do_handoff(x, h)
            assert "data" in second_receipt, second_receipt
            handoff = second_receipt["data"]
            # Actual compiled Nest receipt validator must allow a legitimate
            # distinct historical approval and current event head.
            assert adapter("handoff", x, uid(), handoff, None) == handoff
            assert (
                handoff["approvalEventDigest"]
                == original_receipt["approvalEventDigest"]
            )
            assert (
                handoff["eventHeadDigest"]
                == h["eventHeadDigest"]
                != handoff["approvalEventDigest"]
            )
            assert (
                handoff["revisionId"] == original_receipt["revisionId"]
                and handoff["source"] == original_receipt["source"]
                and handoff["lines"] == original_receipt["lines"]
            )
            assert handoff["eligibleForQuote"] is False
            assert (
                val(runtime, "SELECT m46.pdf_read_handoff(%s,%s,%s,%s,%s)", scope(x))
                == second_receipt
            )
            print(
                "CONTROLLED SQL: 2p exact manual matches, draft/submit/approve + exact per-run handoff, distinct approval/head after nonblocking comment; scanner stopped, quote false",
                flush=True,
            )
        heads[x["rid"]] = h
    # Revoking/re-enabling exact sealed corpus must invalidate future
    # technical mutation/handoff without erasing immutable stored history.
    q(
        owner,
        "UPDATE m46.pdf_positive_corpus SET enabled=false WHERE fixture_id=%s",
        (small["fixture"],),
    )
    assert (
        val(
            owner,
            "SELECT m46.pdf_retained_extraction_ok(%s,%s)",
            (small["rid"], small["iq"]),
        )
        is False
    )
    assert match(small, plans[small["rid"]]) == {"error": "VERSION_CONFLICT"}
    assert "error" in do_handoff(small, heads[small["rid"]])
    assert (
        val(
            owner,
            "SELECT count(*) FROM m46.pdf_technical_handoff WHERE run_id=%s",
            (small["rid"],),
        )
        == 2
    )
    q(
        owner,
        "UPDATE m46.pdf_positive_corpus SET enabled=true WHERE fixture_id=%s",
        (small["fixture"],),
    )
    assert (
        val(
            owner,
            "SELECT m46.pdf_retained_extraction_ok(%s,%s)",
            (small["rid"], small["iq"]),
        )
        is False
    )
    assert "error" in do_handoff(small, heads[small["rid"]])
    assert val(owner, "SELECT count(*) FROM m46.pdf_technical_handoff") == 2
    assert val(owner, "SELECT to_regclass('m46.technical_handoff') IS NULL")
    print(
        "CONTROLLED SQL: corpus revocation/re-enable denies current new activity; exact historical receipt retained, no generic handoff",
        flush=True,
    )
    print("CONTROLLED PDF TECHNICAL NATIVE WORKFLOW ONLY PASS", flush=True)


def main():
    require_controlled(workflow)
    if (
        os.environ.get("M46_PDF_TECHNICAL_WORKFLOW_CONTROL")
        != "controlled-workflow-only"
    ):
        raise RuntimeError("CONTROLLED_PDF_TECHNICAL_WORKFLOW_ONLY_REQUIRED")
    controlled_main(workflow_only=workflow)


if __name__ == "__main__":
    main()
