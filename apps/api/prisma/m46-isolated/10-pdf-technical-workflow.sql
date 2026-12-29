-- M4.6 PDF retained technical workflow; sealed synthetic only.
-- Independent additive installation 01--05 +08+09+10; never installs 06/07.
BEGIN;
DO $$ BEGIN
 IF current_database()<>'stdu_m46_isolated' OR session_user<>'postgres' OR current_user<>'postgres'
  OR current_setting('stdu.m46_isolated',true) IS DISTINCT FROM 'reviewed-synthetic'
  OR current_setting('stdu.m46_pdf_positive',true) IS DISTINCT FROM 'sealed-synthetic-v1'
  OR current_setting('stdu.m46_pdf_extraction',true) IS DISTINCT FROM 'sealed-synthetic-v1'
  OR current_setting('stdu.m46_pdf_technical',true) IS DISTINCT FROM 'sealed-synthetic-v1'
  OR to_regclass('m46.pdf_extraction_binding') IS NULL OR to_regclass('m46.pdf_dry_corpus') IS NOT NULL
  OR to_regclass('m46.technical_handoff') IS NOT NULL OR to_regclass('m46.pdf_technical_handoff') IS NOT NULL
  OR EXISTS(SELECT 1 FROM public.inquiry_source_document) OR EXISTS(SELECT 1 FROM m46.extraction_run)
  OR EXISTS(SELECT 1 FROM m46.match_plan) OR EXISTS(SELECT 1 FROM m46.technical_revision)
 THEN RAISE EXCEPTION 'M46_PDF_TECHNICAL_INSTALLATION_REFUSED'; END IF;
END $$;

-- Historical source qualification locks current source and policy generation,
-- never reads current scanner heartbeat or reopens bytes. No direct login may
-- invoke this definer. Evidence is verified against the exact sealed manifest.
CREATE FUNCTION m46.pdf_retained_source(doc uuid,iq uuid,wanted_job uuid,wanted_version int)
RETURNS TABLE(document_id uuid,inquiry_id uuid,job_id uuid,job_version int,sha bytea,size_bytes bigint,source_key_sha bytea,
 mime text,profile text,policy text,corpus_generation bigint,health_epoch bigint,scanner_instance text,
 scan_fingerprint bytea,receipt_sha bytea,manifest_sha bytea,fixture_id text,closed_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j public.inquiry_source_document_scan_job%ROWTYPE; src public.inquiry_source_document%ROWTYPE;
 i public.inquiry_upload_intent%ROWTYPE; c m46.pdf_positive_corpus%ROWTYPE; b m46.pdf_positive_claim_binding%ROWTYPE;
 q m46.pdf_positive_receipt%ROWTYPE; r m46.pdf_positive_raw_evidence%ROWTYPE; v m46.pdf_positive_verifier_evidence%ROWTYPE;
 ch m46.pdf_positive_challenge%ROWTYPE; access_time timestamptz; manifest jsonb; members jsonb; snap jsonb; raw jsonb;
BEGIN
 IF doc IS NULL OR iq IS NULL OR wanted_job IS NULL OR wanted_version IS NULL THEN RETURN; END IF;
 SELECT x.* INTO j FROM public.inquiry_source_document_scan_job x WHERE x.id=wanted_job AND x.source_document_id=doc FOR SHARE;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT x.* INTO src FROM public.inquiry_source_document x WHERE x.id=doc AND x.inquiry_id=iq FOR SHARE;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT x.* INTO i FROM public.inquiry_upload_intent x WHERE x.id=src.upload_intent_id AND x.inquiry_id=iq FOR SHARE;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT x.* INTO c FROM m46.pdf_positive_corpus x WHERE x.sha=src.sha256 AND x.size_bytes=src.size_bytes FOR SHARE;
 IF NOT FOUND OR NOT c.enabled THEN RETURN; END IF;
 SELECT x.* INTO b FROM m46.pdf_positive_claim_binding x WHERE x.job_id=wanted_job AND x.job_version=wanted_version;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT x.* INTO q FROM m46.pdf_positive_receipt x WHERE x.job_id=wanted_job AND x.job_version=wanted_version;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT x.* INTO r FROM m46.pdf_positive_raw_evidence x WHERE x.job_id=wanted_job AND x.job_version=wanted_version;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT x.* INTO v FROM m46.pdf_positive_verifier_evidence x WHERE x.job_id=wanted_job AND x.job_version=wanted_version;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT x.* INTO ch FROM m46.pdf_positive_challenge x WHERE x.job_id=wanted_job AND x.job_version=wanted_version;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT x.authorized_at INTO access_time FROM m46.pdf_positive_stream_access x WHERE x.job_id=wanted_job AND x.job_version=wanted_version;
 IF NOT FOUND THEN RETURN; END IF;
 IF NOT COALESCE(src.safety_state='CLEAN' AND src.detected_mime_type='application/pdf' AND right(src.original_filename,4)='.pdf'
  AND i.state='CONSUMED' AND i.declared_mime_type='application/pdf' AND i.declared_size_bytes=src.size_bytes
  AND (i.expected_sha256 IS NULL OR i.expected_sha256=src.sha256)
  AND b.document_id=doc AND b.inquiry_id=iq AND b.sha=src.sha256 AND b.size_bytes=src.size_bytes
  AND b.fixture_id=c.fixture_id AND b.corpus_generation=c.generation
  AND src.storage_key=j.source_storage_key AND j.source_sha256=b.sha AND j.source_size_bytes=b.size_bytes
  AND j.status='COMPLETE' AND j.failure_code IS NULL AND j.lease_token_hash IS NULL AND j.lease_expires_at IS NULL
  AND j.completed_job_version=b.job_version AND j.version=b.job_version+1 AND j.completed_lease_token_hash=b.lease_hash
  AND j.engine_version=b.engine AND j.signature_database_version=b.db_version AND j.signature_database_date=b.db_date AND j.signature_set_fingerprint=b.fingerprint
  AND j.finalize_fingerprint=m46.pdf_positive_finalize_digest(b,r,v,q.closed_at)
  AND j.completed_at=q.closed_at AND b.claimed_at<=q.closed_at AND q.closed_at<b.claimed_at+interval '180 seconds'
  AND q.closed_at<b.lease_expires_at-interval '60 seconds' AND q.closed_at<=clock_timestamp()
  AND b.db_date<=b.claimed_at AND q.closed_at<b.db_date+interval '24 hours'
  AND q.receipt=m46.pdf_positive_receipt_body(b,r,v,q.closed_at)||jsonb_build_object('receipt_sha256',encode(q.receipt_sha,'hex'))
  AND q.receipt_sha=sha256(convert_to(m46.pdf_positive_canonical(q.receipt-'receipt_sha256'),'UTF8'))
  AND NOT EXISTS(SELECT 1 FROM m46.fixture_corpus x WHERE x.sha=c.sha AND x.size_bytes=c.size_bytes),false) THEN RETURN; END IF;
 raw:=r.observation; snap:=v.candidate->'lease_snapshot';
 SELECT jsonb_agg(jsonb_build_object('object_id',x.object_id,'page',x.page,'raw_offset',x.raw_offset,'raw_size',x.raw_size,
  'raw_sha256',encode(x.raw_sha,'hex'),'decoded_size',x.decoded_size,'decoded_sha256',encode(x.decoded_sha,'hex'),'scanner_reply','NO_DETECTION') ORDER BY x.ordinal)
 INTO members FROM m46.pdf_positive_expected_stream x WHERE x.fixture_id=b.fixture_id;
 manifest:=jsonb_build_object('profile','PDF-TEXT-1','original_sha256',encode(b.sha,'hex'),'original_size',b.size_bytes,
  'pages',c.pages,'original_reply','NO_DETECTION','streams',members);
 IF NOT COALESCE(jsonb_array_length(members)=c.streams AND v.candidate->'manifest'=manifest
  AND v.manifest_sha=sha256(convert_to(m46.pdf_positive_canonical(manifest),'UTF8'))
  AND v.candidate->>'manifest_sha256'=encode(v.manifest_sha,'hex')
  AND raw->>'schema'='m46-pdf-positive-raw-observation-v1' AND raw->>'authority'='NONE'
  AND raw->>'profile'='PDF-TEXT-1' AND raw->>'policy'='spec-processing-v1'
  AND raw->>'fixture_id'=b.fixture_id AND raw->>'job_id'=b.job_id::text AND raw->'job_version'=to_jsonb(b.job_version)
  AND raw->>'inquiry_id'=iq::text AND raw->>'document_id'=doc::text AND raw->>'lease_hash'=encode(b.lease_hash,'hex')
  AND raw->'lease_expires_ms'=to_jsonb(m46.pdf_positive_ms(b.lease_expires_at))
  AND raw->>'source_sha256'=encode(b.sha,'hex') AND raw->'source_size'=to_jsonb(b.size_bytes)
  AND raw->'corpus_generation'=to_jsonb(b.corpus_generation) AND raw->'health_epoch'=to_jsonb(b.health_epoch)
  AND raw->>'scanner_instance'=b.scanner_instance AND raw->'complete_trailer'='true'::jsonb AND raw->>'raw_reply'='NO_DETECTION'
  AND raw->>'body_sha256'=encode(r.body_sha,'hex') AND r.body_sha=sha256(convert_to(m46.pdf_positive_canonical(raw-'body_sha256'),'UTF8'))
  AND r.producer='stdu_m46_pdf_pos_scan_test' AND v.producer='stdu_m46_pdf_pos_verifier_test' AND ch.producer=v.producer
  AND v.candidate->>'schema'='m46-pdf-positive-observation-candidate-v1' AND v.candidate->>'authority'='NONE'
  AND v.candidate->'requires_db_reread'='true'::jsonb AND v.candidate->>'observed_environment'='ISOLATED_SIDECAR'
  AND v.candidate->>'body_sha256'=encode(v.body_sha,'hex') AND v.body_sha=sha256(convert_to(m46.pdf_positive_canonical(v.candidate-'body_sha256'),'UTF8'))
  AND ch.snapshot_sha=sha256(convert_to(ch.snapshot_text,'UTF8')) AND ch.snapshot_text=m46.pdf_positive_canonical(snap)
  AND snap->>'schema'='m46-pdf-positive-verifier-lease-input-v1' AND snap->>'status'='LEASED'
  AND snap->>'fixture_id'=b.fixture_id AND snap->>'profile'='PDF-TEXT-1' AND snap->>'policy'='spec-processing-v1'
  AND snap->>'job_id'=b.job_id::text AND snap->'job_version'=to_jsonb(b.job_version) AND snap->>'inquiry_id'=iq::text AND snap->>'document_id'=doc::text
  AND snap->>'lease_hash'=encode(b.lease_hash,'hex') AND snap->'lease_expires_ms'=to_jsonb(m46.pdf_positive_ms(b.lease_expires_at))
  AND snap->'snapshot_ms'=to_jsonb(ch.snapshot_ms) AND snap->>'source_sha256'=encode(b.sha,'hex') AND snap->'source_size'=to_jsonb(b.size_bytes)
  AND snap->>'declared_mime'='application/pdf' AND snap->>'detected_mime'='application/pdf' AND snap->>'extension'='.pdf'
  AND snap->'corpus_generation'=to_jsonb(b.corpus_generation) AND snap->'health_epoch'=to_jsonb(b.health_epoch)
  AND snap->>'scanner_instance'=b.scanner_instance AND snap->>'scanner_engine'=b.engine AND snap->>'scanner_db_version'=b.db_version
  AND snap->>'scanner_db_date'=m46.pdf_positive_date(b.db_date) AND snap->>'scanner_fingerprint'=encode(b.fingerprint,'hex')
  AND ((v.candidate->'scanner')-ARRAY['probe_before_ms','probe_after_ms'])=jsonb_build_object('instance',b.scanner_instance,'engine',b.engine,
   'db_version',b.db_version,'db_date',m46.pdf_positive_date(b.db_date),'fingerprint',encode(b.fingerprint,'hex'))
  AND m46.pdf_positive_times(b,(raw->>'started_ms')::bigint,(raw->>'finished_ms')::bigint,(raw->>'probe_before_ms')::bigint,r.probe_after_ms,r.recorded_at)
  AND raw->'probe_after_ms'=to_jsonb(r.probe_after_ms) AND m46.pdf_positive_ms(access_time) BETWEEN (raw->>'started_ms')::bigint AND (raw->>'finished_ms')::bigint
  AND m46.pdf_positive_attestation(raw->'start',b,(raw->>'started_ms')::bigint,(raw->>'finished_ms')::bigint)
  AND m46.pdf_positive_attestation(raw->'end',b,(raw->>'started_ms')::bigint,(raw->>'finished_ms')::bigint)
  AND m46.pdf_positive_times(b,(v.candidate->>'started_ms')::bigint,(v.candidate->>'finished_ms')::bigint,
   (v.candidate->'scanner'->>'probe_before_ms')::bigint,v.probe_after_ms,v.recorded_at)
  AND v.candidate->'scanner'->'probe_after_ms'=to_jsonb(v.probe_after_ms)
  AND (v.candidate->>'started_ms')::bigint BETWEEN ch.snapshot_ms AND ch.snapshot_ms+5000
  AND (v.candidate->>'started_ms')::bigint-(snap->>'health_observed_ms')::bigint BETWEEN 0 AND 10000
  AND r.recorded_at<=q.closed_at AND v.recorded_at<=q.closed_at,false) THEN RETURN; END IF;
 RETURN QUERY SELECT doc,iq,wanted_job,wanted_version,b.sha,b.size_bytes,sha256(convert_to(src.storage_key,'UTF8')),
  'application/pdf'::text,'PDF-TEXT-1'::text,'spec-processing-v1'::text,b.corpus_generation,b.health_epoch,b.scanner_instance,
  j.finalize_fingerprint,q.receipt_sha,v.manifest_sha,b.fixture_id,q.closed_at;
END $$;
ALTER FUNCTION m46.pdf_retained_source(uuid,uuid,uuid,int) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_retained_source(uuid,uuid,uuid,int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION m46.pdf_retained_source(uuid,uuid,uuid,int) TO stdu_m46_pdf_processing_owner;

-- Read-only historical audit facts. The 09 owner already writes them; this
-- bounded column grant permits independent verification, never replay.
GRANT SELECT(happened_at,grant_id,actor_id,request_id,operation,outcome) ON m46.access_event TO stdu_m46_pdf_processing_owner;
GRANT SELECT(happened_at,actor_id,request_id,run_id,operation,outcome) ON m46.extraction_access_event TO stdu_m46_pdf_processing_owner;
-- Only the 09 owner may bind the retained source to the completed extraction.
-- No live grant, parser, scanner, original actor/session or storage operation.
CREATE FUNCTION m46.pdf_retained_extraction_material(rid uuid,iq uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE er m46.extraction_run%ROWTYPE; g m46.processing_grant%ROWTYPE; b m46.pdf_extraction_binding%ROWTYPE;
 z m46.extraction_result%ROWTYPE; q record; n int; payload jsonb; valid boolean; origins jsonb;
BEGIN
 SELECT * INTO er FROM m46.extraction_run WHERE id=rid AND inquiry_id=iq AND profile='PDF-TEXT-1';
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO q FROM m46.pdf_retained_source(er.document_id,iq,er.job_id,er.job_version);
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO g FROM m46.processing_grant WHERE id=er.grant_id FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO b FROM m46.pdf_extraction_binding WHERE run_id=rid AND grant_id=g.id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO z FROM m46.extraction_result WHERE run_id=rid;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF NOT COALESCE(er.mime=q.mime AND er.policy=q.policy AND er.profile=q.profile AND er.sha=q.sha AND er.size_bytes=q.size_bytes
  AND er.scan_fingerprint=q.scan_fingerprint AND g.state='COMPLETE' AND g.purpose='EXTRACT_SPECIFICATION'
  AND g.profile=q.profile AND g.policy=q.policy AND g.inquiry_id=iq AND g.document_id=er.document_id
  AND g.job_id=er.job_id AND g.job_version=er.job_version AND g.scan_fingerprint=q.scan_fingerprint AND g.health_epoch=q.health_epoch
  AND sha256(convert_to(g.source_key,'UTF8'))=q.source_key_sha AND g.sha=q.sha AND g.size_bytes=q.size_bytes AND g.mime=q.mime
  AND g.actor_id=er.actor_id AND octet_length(g.token_hash)=32
  AND b.job_id=q.job_id AND b.job_version=q.job_version AND b.receipt_sha=q.receipt_sha AND b.manifest_sha=q.manifest_sha
  AND b.corpus_generation=q.corpus_generation AND b.health_epoch=q.health_epoch AND b.scanner_instance=q.scanner_instance
  AND b.fixture_id=q.fixture_id AND b.source_sha=q.sha AND b.size_bytes=q.size_bytes
  AND q.closed_at<=g.issued_at AND g.issued_at<=er.created_at AND er.created_at<=b.created_at AND b.created_at<=z.stored_at AND z.stored_at<g.expires_at
  AND z.status=z.header->>'status'
  AND EXISTS(SELECT 1 FROM m46.access_event x WHERE x.grant_id=g.id AND x.actor_id=er.actor_id AND x.request_id=er.request_id
    AND x.operation='ISSUE' AND x.outcome='OK' AND x.happened_at BETWEEN g.issued_at AND z.stored_at)
  AND EXISTS(SELECT 1 FROM m46.extraction_access_event x WHERE x.run_id=rid AND x.actor_id=er.actor_id AND x.request_id=er.request_id
    AND x.operation='START' AND x.outcome='OK' AND x.happened_at BETWEEN g.issued_at AND z.stored_at)
  AND EXISTS(SELECT 1 FROM m46.access_event x WHERE x.grant_id=g.id AND x.actor_id=er.actor_id AND x.operation='FINISH' AND x.outcome='OK'
    AND x.happened_at>=z.stored_at AND x.happened_at<g.expires_at),false) THEN RETURN NULL; END IF;
 SELECT count(*)::int,bool_and(c.digest=sha256(convert_to(c.candidate::text,'UTF8')) AND c.candidate->'ordinal'=to_jsonb(c.ordinal)
  AND c.sheet IS NULL AND c.candidate->'coordinate'->'page'=to_jsonb(c.page) AND c.candidate->'coordinate'->'row_start'=to_jsonb(c.row_start)
  AND c.candidate->'coordinate'->'row_end'=to_jsonb(c.row_end)),z.header||jsonb_build_object('candidates',jsonb_agg(c.candidate ORDER BY c.ordinal))
 INTO n,valid,payload FROM m46.extraction_candidate c WHERE c.run_id=rid;
 IF n IS DISTINCT FROM z.candidate_count OR n NOT IN (4,64) OR valid IS DISTINCT FROM true
  OR z.digest IS DISTINCT FROM sha256(convert_to(payload::text,'UTF8')) OR NOT m46.pdf_extraction_projection_ok(payload,b) THEN RETURN NULL; END IF;
 SELECT count(*)::int,jsonb_agg(jsonb_build_object('ordinal',o.ordinal,'page',o.page,'rowStart',o.row_start,'rowEnd',o.row_end,
  'streamOrdinal',o.stream_ordinal,'objectId',o.object_id,'rawOffset',o.raw_offset,'rawSize',o.raw_size,'rawSha256',encode(o.raw_sha,'hex'),
  'decodedSize',o.decoded_size,'decodedSha256',encode(o.decoded_sha,'hex')) ORDER BY o.ordinal)
 INTO n,origins FROM m46.pdf_extraction_row_origin o JOIN m46.pdf_positive_expected_stream x ON x.fixture_id=o.fixture_id AND x.ordinal=o.stream_ordinal
 JOIN m46.extraction_candidate c ON c.run_id=o.run_id AND c.ordinal=o.ordinal
 WHERE o.run_id=rid AND o.fixture_id=b.fixture_id AND o.stream_ordinal=(o.ordinal-1)/2+1 AND o.object_id=x.object_id AND o.page=x.page AND c.page=o.page
  AND o.row_start=c.row_start AND o.row_end=c.row_end AND o.raw_offset=x.raw_offset AND o.raw_size=x.raw_size AND o.raw_sha=x.raw_sha
  AND o.decoded_size=x.decoded_size AND o.decoded_sha=x.decoded_sha;
 IF n IS DISTINCT FROM z.candidate_count THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('scanReceiptSha256',encode(b.receipt_sha,'hex'),'manifestSha256',encode(b.manifest_sha,'hex'),'origins',origins);
END $$;
ALTER FUNCTION m46.pdf_retained_extraction_material(uuid,uuid) OWNER TO stdu_m46_pdf_processing_owner;
REVOKE ALL ON FUNCTION m46.pdf_retained_extraction_material(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION m46.pdf_retained_extraction_material(uuid,uuid) TO stdu_m46_persistence_owner;
CREATE FUNCTION m46.pdf_retained_extraction_ok(rid uuid,iq uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT m46.pdf_retained_extraction_material(rid,iq) IS NOT NULL
$$;
ALTER FUNCTION m46.pdf_retained_extraction_ok(uuid,uuid) OWNER TO stdu_m46_pdf_processing_owner;
REVOKE ALL ON FUNCTION m46.pdf_retained_extraction_ok(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION m46.pdf_retained_extraction_ok(uuid,uuid) TO stdu_m46_persistence_owner;

CREATE TABLE m46.pdf_technical_handoff(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), run_id uuid NOT NULL REFERENCES m46.extraction_result(run_id),
 FOREIGN KEY(run_id) REFERENCES m46.pdf_extraction_binding(run_id),
 inquiry_id uuid NOT NULL REFERENCES public.inquiry(id), document_id uuid NOT NULL REFERENCES public.inquiry_source_document(id),
 plan_id uuid NOT NULL, revision_id uuid NOT NULL, revision_digest bytea NOT NULL CHECK(octet_length(revision_digest)=32),
 approval_event_digest bytea NOT NULL CHECK(octet_length(approval_event_digest)=32),
 event_head_digest bytea NOT NULL CHECK(octet_length(event_head_digest)=32), event_sequence int NOT NULL CHECK(event_sequence BETWEEN 1 AND 128),
 inquiry_version int NOT NULL CHECK(inquiry_version>0), actor_id uuid NOT NULL REFERENCES public.staff_user(id),
 session_id uuid NOT NULL REFERENCES public.staff_session(id), auth_version int NOT NULL CHECK(auth_version>0),
 request_id uuid NOT NULL, request_digest bytea NOT NULL CHECK(octet_length(request_digest)=32),
 issued_at timestamptz NOT NULL, receipt jsonb NOT NULL CHECK(jsonb_typeof(receipt)='object' AND octet_length(receipt::text)<=2097152),
 receipt_digest bytea NOT NULL CHECK(octet_length(receipt_digest)=32),
 UNIQUE(actor_id,request_id), UNIQUE(run_id,event_head_digest),
 FOREIGN KEY(run_id,inquiry_id) REFERENCES m46.extraction_run(id,inquiry_id),
 FOREIGN KEY(run_id,plan_id) REFERENCES m46.match_plan(run_id,id),
 FOREIGN KEY(run_id,revision_id,revision_digest) REFERENCES m46.technical_revision(run_id,id,digest),
 FOREIGN KEY(run_id,approval_event_digest) REFERENCES m46.technical_event(run_id,event_digest),
 FOREIGN KEY(run_id,event_head_digest) REFERENCES m46.technical_event(run_id,event_digest),
 CHECK(COALESCE(receipt->>'schema'='R1-013-pdf-technical-handoff-isolated-v1' AND receipt->>'scope'='SINGLE_EXTRACTION_RUN'
   AND receipt->>'wholeInquiryCoverage'='NOT_ESTABLISHED' AND receipt->'eligibleForQuote'='false'::jsonb
   AND receipt->>'handoffId'=id::text AND receipt->>'runId'=run_id::text AND receipt->>'inquiryId'=inquiry_id::text
   AND receipt->>'documentId'=document_id::text AND receipt->>'planId'=plan_id::text AND receipt->>'revisionId'=revision_id::text
   AND receipt->>'revisionDigest'=encode(revision_digest,'hex') AND receipt->>'approvalEventDigest'=encode(approval_event_digest,'hex')
   AND receipt->>'eventHeadDigest'=encode(event_head_digest,'hex') AND receipt->'eventSequence'=to_jsonb(event_sequence)
   AND receipt->'inquiryVersion'=to_jsonb(inquiry_version) AND receipt->>'handoffDigest'=encode(receipt_digest,'hex'),false))
);
CREATE TRIGGER pdf_technical_handoff_immutable BEFORE UPDATE OR DELETE ON m46.pdf_technical_handoff FOR EACH ROW EXECUTE FUNCTION public.reject_immutable_history();
CREATE TRIGGER pdf_technical_handoff_no_truncate BEFORE TRUNCATE ON m46.pdf_technical_handoff FOR EACH STATEMENT EXECUTE FUNCTION public.reject_immutable_truncate();
REVOKE ALL ON TABLE m46.pdf_technical_handoff FROM PUBLIC,stdu_runtime,stdu_m46_processor,stdu_scan_worker,stdu_m46_verifier;
GRANT SELECT,INSERT ON m46.pdf_technical_handoff TO stdu_m46_persistence_owner;
ALTER TABLE m46.spec_workflow_event DROP CONSTRAINT spec_workflow_event_operation_check,
 ADD CONSTRAINT spec_workflow_event_operation_check CHECK(operation IN ('LIST','READ','START','CANCEL','PLAN','DECISION','GROUP','ENGINEERING_READ','ENGINEERING_COMMAND','ENGINEERING_APPROVE','HANDOFF_ISSUE','HANDOFF_READ'));
CREATE FUNCTION m46.pdf_handoff_catalog_fence() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1700ms' AS $$
BEGIN
 IF current_database()<>'stdu_m46_isolated' OR session_user<>'stdu_runtime'
 THEN RAISE EXCEPTION 'M46_HANDOFF_FENCE_REFUSED' USING ERRCODE='42501'; END IF;
 LOCK TABLE public.brand,public.catalog_product,public.catalog_product_revision,public.audit_event IN SHARE MODE;
END $$;


REVOKE ALL ON FUNCTION m46.pdf_handoff_catalog_fence() FROM PUBLIC,stdu_runtime,stdu_m46_processor,stdu_scan_worker,stdu_m46_verifier;
GRANT EXECUTE ON FUNCTION m46.pdf_handoff_catalog_fence() TO stdu_m46_persistence_owner;
CREATE FUNCTION m46.pdf_handoff_canonical(j jsonb,d int DEFAULT 0) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
DECLARE result text; n int; t text;
BEGIN
 IF d>24 OR (d=0 AND octet_length(j::text)>16777216) THEN RAISE EXCEPTION 'M46_HANDOFF_CANONICAL_LIMIT'; END IF;
 CASE jsonb_typeof(j)
 WHEN 'null' THEN RETURN 'null';
 WHEN 'boolean' THEN RETURN j::text;
 WHEN 'number' THEN
  t:=j::text;
  IF t !~ '^-?(0|[1-9][0-9]{0,15})$' OR abs(t::numeric)>9007199254740991 THEN RAISE EXCEPTION 'M46_HANDOFF_CANONICAL_NUMBER'; END IF;
  RETURN t;
 WHEN 'string' THEN
  IF octet_length(j::text)>2097152 THEN RAISE EXCEPTION 'M46_HANDOFF_CANONICAL_LIMIT'; END IF;
  RETURN j::text;
 WHEN 'array' THEN
  IF jsonb_array_length(j)>32768 THEN RAISE EXCEPTION 'M46_HANDOFF_CANONICAL_LIMIT'; END IF;
  SELECT '['||COALESCE(string_agg(m46.pdf_handoff_canonical(v,d+1),',' ORDER BY o),'')||']' INTO result
   FROM jsonb_array_elements(j) WITH ORDINALITY AS x(v,o);
 WHEN 'object' THEN
  SELECT count(*) INTO n FROM jsonb_each(j);
  IF n>64 OR EXISTS(SELECT 1 FROM jsonb_each(j) x(k,v) WHERE k COLLATE "C" !~ '^[A-Za-z0-9_]{1,128}$')
   THEN RAISE EXCEPTION 'M46_HANDOFF_CANONICAL_KEYS'; END IF;
  SELECT '{'||COALESCE(string_agg(to_jsonb(k)::text||':'||m46.pdf_handoff_canonical(v,d+1),',' ORDER BY k COLLATE "C"),'')||'}' INTO result
   FROM jsonb_each(j) x(k,v);
 ELSE RAISE EXCEPTION 'M46_HANDOFF_CANONICAL_SHAPE';
 END CASE;
 RETURN result;
END $$;

CREATE FUNCTION m46.pdf_handoff_hash(j jsonb) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(m46.pdf_handoff_canonical(j),'UTF8')),'hex')
$$;


-- Independently bind every match row/evidence to its exact full retained
-- inventory and raw logical cells. The sealed data contains no duplicate SKU.
CREATE FUNCTION m46.pdf_match_projection_ok(rid uuid,p jsonb) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE inventory jsonb; source_ref jsonb; source_digest text; n int;
BEGIN
 IF p IS NULL OR p->'plan'->'groups' IS DISTINCT FROM '[]'::jsonb OR p->'selectedGroupIds' IS DISTINCT FROM '[]'::jsonb THEN RETURN false; END IF;
 SELECT count(*)::int,jsonb_agg(m46.pdf_handoff_hash(c.candidate) ORDER BY ordinal) INTO n,inventory FROM m46.extraction_candidate c WHERE c.run_id=rid;
 IF n NOT IN (4,64) THEN RETURN false; END IF;
 source_ref:=jsonb_build_object('fixtureId',rid,'extraction',(SELECT header FROM m46.extraction_result WHERE run_id=rid),
  'candidateCount',n,'candidateInventoryDigest',m46.pdf_handoff_hash(inventory));
 source_digest:=m46.pdf_handoff_hash(source_ref);
 RETURN p->'plan'->'header'->'source' IS NOT DISTINCT FROM source_ref
  AND p->'plan'->'header'->>'sourceDigest' IS NOT DISTINCT FROM source_digest
  AND (SELECT count(*) FROM m46.match_rows(p))=n
  AND (SELECT count(DISTINCT j->'ref'->'ordinal') FROM m46.match_rows(p) x(j))=n
  AND (SELECT count(*) FROM jsonb_array_elements(p->'plan'->'header'->'evidence'))=
      (SELECT count(*) FROM m46.match_rows(p) x(j) WHERE j->>'status'='EXACT_CONFIRMED')
  AND (SELECT count(DISTINCT j->'row'->'ordinal') FROM jsonb_array_elements(p->'plan'->'header'->'evidence') x(j))=
      (SELECT count(*) FROM m46.match_rows(p) x(j) WHERE j->>'status'='EXACT_CONFIRMED')
  AND NOT EXISTS(SELECT 1 FROM m46.match_rows(p) x(j) WHERE
    (j->>'status'='EXACT_CONFIRMED') IS DISTINCT FROM EXISTS(SELECT 1 FROM jsonb_array_elements(p->'plan'->'header'->'evidence') y(ev)
      WHERE ev->'row'=j->'ref' AND ev->>'confirmationRef'=j->>'rowConfirmationRef'
       AND ev->'identity'=j->'catalog'->'identity' AND ev->'confirmedUnitLiteral'=j->'confirmedUnitLiteral'
       AND ev->'skuCellCoordinate'=j->'skuCellCoordinate' AND ev->'confirmed'='true'::jsonb)
    OR (j->>'status'<>'EXACT_CONFIRMED' AND j->'catalog' IS DISTINCT FROM 'null'::jsonb))
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p->'plan'->'header'->'evidence') x(j) WHERE NOT EXISTS(
   SELECT 1 FROM m46.extraction_candidate c WHERE c.run_id=rid AND c.candidate->>'row_kind'='DATA'
    AND j->'row'=jsonb_build_object('sourceDigest',source_digest,'candidateDigest',inventory->(c.ordinal-1),'ordinal',c.ordinal,'coordinate',c.candidate->'coordinate')
    AND j->>'skuCellCoordinate'=c.candidate->'original_cells'->0->>'coordinate'
    AND normalize(btrim(c.candidate->'original_cells'->0->>'value',' '),NFC)=j->'identity'->>'originalPartNumber'
    AND (j->'confirmedUnitLiteral'='null'::jsonb OR j->'confirmedUnitLiteral'=c.candidate->'original_cells'->2->'value')))
  AND NOT EXISTS(SELECT 1 FROM m46.match_rows(p) x(j) WHERE NOT EXISTS(
   SELECT 1 FROM m46.extraction_candidate c WHERE c.run_id=rid AND c.candidate=j->'candidate'
    AND j->'ref'=jsonb_build_object('sourceDigest',source_digest,'candidateDigest',inventory->(c.ordinal-1),'ordinal',c.ordinal,'coordinate',c.candidate->'coordinate')
    AND (CASE WHEN c.candidate->>'row_kind'='HEADER' THEN j->>'status'='NOT_DATA'
      ELSE j->>'status' IN ('EXACT_CONFIRMED','NEEDS_MANUAL_REVIEW') END)
    AND (j->>'status'<>'EXACT_CONFIRMED' OR (
      j->>'skuCellCoordinate'=c.candidate->'original_cells'->0->>'coordinate'
      AND c.candidate->'original_cells'->0->>'kind'='TEXT'
      AND normalize(btrim(c.candidate->'original_cells'->0->>'value',' '),NFC)=j->'catalog'->'identity'->>'originalPartNumber'
      AND j->>'unitCellCoordinate'=c.candidate->'original_cells'->2->>'coordinate'
      AND c.candidate->'original_cells'->2->>'kind'='TEXT'
      AND (j->'confirmedUnitLiteral'='null'::jsonb OR j->'confirmedUnitLiteral'=c.candidate->'original_cells'->2->'value')))));
END $$;
CREATE FUNCTION m46.pdf_match_context(a uuid,s uuid,av int,iq uuid,rid uuid,req uuid,cmd jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v int; prev m46.match_plan%ROWTYPE; existing m46.match_plan%ROWTYPE; catalog jsonb; choices jsonb; op text; action text; digest bytea;
BEGIN
 action:=cmd->>'kind'; op:=CASE WHEN action IN ('GROUP','UNGROUP') THEN 'GROUP' WHEN action IN ('MANUAL_IDENTIFICATION','MARK_UNRESOLVED') THEN 'DECISION' ELSE 'PLAN' END;
 v:=m46.plan_scope(a,s,av,iq);
 IF v IS NULL OR req IS NULL OR NOT EXISTS(SELECT 1 FROM m46.extraction_run r JOIN m46.extraction_result z ON z.run_id=r.id
   JOIN m46.processing_grant g ON g.id=r.grant_id AND g.state='COMPLETE' WHERE r.id=rid AND r.inquiry_id=iq AND r.profile='PDF-TEXT-1')
 THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 IF cmd IS NULL OR jsonb_typeof(cmd)<>'object' OR octet_length(cmd::text)>8192 OR NOT COALESCE(action IN ('REFRESH','MANUAL_IDENTIFICATION','MARK_UNRESOLVED','GROUP','UNGROUP'),false)
   OR NOT COALESCE(cmd->>'expectedVersion' ~ '^(0|[1-9][0-9]{0,8})$',false)
   OR NOT cmd ?& ARRAY['kind','expectedVersion','expectedPlanId','body'] OR (SELECT count(*) FROM jsonb_object_keys(cmd))<>4 OR jsonb_typeof(cmd->'body') IS DISTINCT FROM 'object'
 THEN RETURN m46.spec_denial(a,req,rid,op,'VALIDATION_ERROR'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text||req::text,50));
 PERFORM pg_advisory_xact_lock(hashtextextended(rid::text,51));
 v:=m46.plan_scope(a,s,av,iq);
 IF v IS NULL THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 IF NOT m46.pdf_retained_extraction_ok(rid,iq) THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
 PERFORM m46.pdf_handoff_catalog_fence();
 SELECT * INTO prev FROM m46.match_plan WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 digest:=sha256(convert_to(cmd::text,'UTF8'));
 SELECT * INTO existing FROM m46.match_plan WHERE actor_id=a AND request_id=req;
 IF FOUND THEN
  IF existing.run_id<>rid OR existing.request_digest<>digest OR existing.session_id<>s OR existing.auth_version<>av THEN
   RETURN m46.spec_denial(a,req,rid,op,'IDEMPOTENCY_KEY_REUSED'); END IF;
  IF existing.id IS DISTINCT FROM prev.id OR existing.inquiry_version<>v THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
  catalog:=m46.match_catalog(rid);
  IF m46.plan_scope(a,s,av,iq) IS DISTINCT FROM v THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
  IF existing.catalog_snapshot IS DISTINCT FROM catalog THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
  INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,req,rid,op,'OK');
  IF m46.plan_scope(a,s,av,iq) IS DISTINCT FROM v OR NOT m46.pdf_retained_extraction_ok(rid,iq) THEN RAISE EXCEPTION 'M46_PDF_PLAN_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('replay',m46.plan_summary(existing.id));
 END IF;
 IF action IN ('GROUP','UNGROUP') THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 IF COALESCE(prev.number,0)<>(cmd->>'expectedVersion')::int
  OR (action='REFRESH' AND cmd->'expectedPlanId' IS DISTINCT FROM 'null'::jsonb)
  OR (action<>'REFRESH' AND COALESCE(to_jsonb(prev.id),'null'::jsonb) IS DISTINCT FROM cmd->'expectedPlanId')
  OR (prev.id IS NULL AND action<>'REFRESH')
 THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
 catalog:=m46.match_catalog(rid);
 IF catalog IS NULL THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 IF m46.plan_scope(a,s,av,iq) IS DISTINCT FROM v THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 IF action<>'REFRESH' AND (prev.catalog_snapshot IS DISTINCT FROM catalog OR prev.inquiry_version IS DISTINCT FROM v) THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
 -- Only evidence still active in the actual preceding immutable projection.
 -- Stale/revoked/explicitly removed evidence cannot revive from history later.
 SELECT COALESCE(jsonb_agg(d.payload ORDER BY d.ordinal),'[]'::jsonb) INTO choices
 FROM jsonb_array_elements(CASE WHEN prev.inquiry_version=v THEN prev.projection->'plan'->'header'->'evidence' ELSE '[]'::jsonb END) e(j)
 JOIN m46.match_decision d ON d.run_id=rid AND d.kind='MANUAL_IDENTIFICATION' AND d.actor_id::text||':'||d.request_id::text=e.j->>'confirmationRef'
  AND d.ordinal=(e.j->'row'->>'ordinal')::int AND d.payload->'evidence'=e.j;
 RETURN jsonb_build_object('inquiryVersion',v,'catalog',catalog,'choices',choices,
  'previous',CASE WHEN prev.id IS NOT NULL THEN jsonb_build_object('planId',prev.id,'version',prev.number,'projection',prev.projection) END,
  'extraction',m46.extraction_receipt(rid)->'result');
END $$;

CREATE FUNCTION m46.pdf_append_match_plan(a uuid,s uuid,av int,iq uuid,rid uuid,req uuid,cmd jsonb,p jsonb,decision jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ctx jsonb; prev m46.match_plan%ROWTYPE; cat jsonb; v int; pid uuid; action text; op text; selected_ordinal int; body jsonb;
 candidate jsonb; chosen jsonb; allowed jsonb; new_evidence jsonb; expected_selections jsonb; n int; g jsonb; row_json jsonb;
BEGIN
 ctx:=m46.pdf_match_context(a,s,av,iq,rid,req,cmd);
 IF ctx ? 'error' OR ctx ? 'replay' THEN RETURN ctx; END IF;
 v:=(ctx->>'inquiryVersion')::int; cat:=ctx->'catalog'; action:=cmd->>'kind'; body:=cmd->'body';
 IF (action='REFRESH' AND body<>'{}'::jsonb)
 OR (action IN ('GROUP','UNGROUP') AND ((SELECT count(*) FROM jsonb_object_keys(body))<>1 OR NOT COALESCE(body->>'groupId' ~ '^[a-f0-9]{64}$',false)))
 OR (action IN ('MANUAL_IDENTIFICATION','MARK_UNRESOLVED') AND ((SELECT count(*) FROM jsonb_object_keys(body))<>8
  OR NOT body ?& ARRAY['ordinal','rowDigest','kind','productId','revisionId','modificationEvidence','confirmedUnitLiteral','reason']
  OR body->>'kind' IS DISTINCT FROM action))
 THEN RETURN m46.spec_denial(a,req,rid,'PLAN','VALIDATION_ERROR'); END IF;

 op:=CASE WHEN action IN ('GROUP','UNGROUP') THEN 'GROUP' WHEN action IN ('MANUAL_IDENTIFICATION','MARK_UNRESOLVED') THEN 'DECISION' ELSE 'PLAN' END;
 SELECT * INTO prev FROM m46.match_plan WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 IF p IS NULL OR jsonb_typeof(p)<>'object' OR octet_length(p::text)>16777216 OR jsonb_typeof(p->'plan'->'groups')<>'array'
  OR jsonb_typeof(p->'plan'->'untouched')<>'array' OR jsonb_typeof(p->'selectedGroupIds')<>'array'
  OR p->'plan'->>'status' IS DISTINCT FROM 'PROPOSALS_ONLY'
  OR p->'plan'->'header'->'snapshot' IS DISTINCT FROM cat->'snapshot'
  OR p->'plan'->'header'->'source'->>'fixtureId' IS DISTINCT FROM rid::text
  OR p->'plan'->'header'->'source'->'extraction' IS DISTINCT FROM (SELECT header FROM m46.extraction_result WHERE run_id=rid)
 THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 IF action IN ('MANUAL_IDENTIFICATION','MARK_UNRESOLVED') THEN
  IF NOT COALESCE(body->>'ordinal' ~ '^[1-9][0-9]{0,3}$',false) THEN RETURN m46.spec_denial(a,req,rid,op,'VALIDATION_ERROR'); END IF;
  selected_ordinal:=(body->>'ordinal')::int;
  SELECT c.candidate INTO candidate FROM m46.extraction_candidate c WHERE c.run_id=rid AND c.ordinal=selected_ordinal;
  IF candidate IS NULL OR candidate->>'row_kind' IS DISTINCT FROM 'DATA'
   OR NOT COALESCE(body->>'rowDigest' ~ '^[a-f0-9]{64}$',false)
   OR NOT COALESCE(length(btrim(body->>'reason')) BETWEEN 1 AND 2048,false)
   OR decision->>'kind' IS DISTINCT FROM action OR decision->'ordinal' IS DISTINCT FROM to_jsonb(selected_ordinal)
  THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
  IF action='MANUAL_IDENTIFICATION' THEN
   SELECT j INTO chosen FROM jsonb_array_elements(cat->'snapshot'->'records') x(j)
    WHERE j->>'productId'=body->>'productId' AND j->>'publishedRevisionId'=body->>'revisionId';
   new_evidence:=decision->'evidence';
   IF chosen IS NULL OR new_evidence IS NULL OR chosen->'rootIdentity'->>'originalPartNumber' IS DISTINCT FROM normalize(btrim(candidate->'parsed_fields'->>'sku',' '),NFC)
    OR decision->>'productId' IS DISTINCT FROM body->>'productId' OR decision->>'revisionId' IS DISTINCT FROM body->>'revisionId'
    OR new_evidence->'identity' IS DISTINCT FROM chosen->'rootIdentity' OR new_evidence->'confirmed' IS DISTINCT FROM 'true'::jsonb
    OR new_evidence->>'confirmationRef' IS DISTINCT FROM a::text||':'||req::text
    OR new_evidence->'row'->'coordinate' IS DISTINCT FROM candidate->'coordinate'
    OR new_evidence->'row'->'ordinal' IS DISTINCT FROM to_jsonb(selected_ordinal)
    OR new_evidence->'row'->>'candidateDigest' IS DISTINCT FROM body->>'rowDigest'
    OR new_evidence->>'modificationEvidence' IS DISTINCT FROM (CASE WHEN chosen->'rootIdentity'->>'modification' IS NULL THEN 'CONFIRMED_NONE' ELSE 'SPECIFIED' END)
    OR new_evidence->>'modificationEvidence' IS DISTINCT FROM body->>'modificationEvidence'
    OR new_evidence->'confirmedUnitLiteral' IS DISTINCT FROM body->'confirmedUnitLiteral'
    OR (body->>'confirmedUnitLiteral' IS NOT NULL AND btrim(body->>'confirmedUnitLiteral') IS DISTINCT FROM candidate->'parsed_fields'->>'unit')
    OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(candidate->'original_cells') x(j)
        WHERE j->>'coordinate'=new_evidence->>'skuCellCoordinate' AND j->>'kind'='TEXT' AND normalize(btrim(j->>'value',' '),NFC)=chosen->'rootIdentity'->>'originalPartNumber')
   THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
  ELSE
   IF decision->'evidence' IS DISTINCT FROM 'null'::jsonb OR decision->'productId' IS DISTINCT FROM 'null'::jsonb OR decision->'revisionId' IS DISTINCT FROM 'null'::jsonb
   THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
  END IF;
 ELSIF decision IS NOT NULL THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 -- Current latest manual decisions only; previously stale selections do not
 -- silently follow a new product revision. Explicit current identity is added
 -- exactly once, and unresolved removes that row's prior evidence.
 SELECT COALESCE(jsonb_agg(e ORDER BY (e->'row'->>'ordinal')::int),'[]'::jsonb) INTO allowed FROM (
  SELECT x.j->'evidence' e FROM jsonb_array_elements(ctx->'choices') x(j)
  WHERE x.j->>'kind'='MANUAL_IDENTIFICATION' AND (selected_ordinal IS NULL OR (x.j->>'ordinal')::int<>selected_ordinal)
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(cat->'snapshot'->'records') c(j)
    WHERE c.j->>'productId'=x.j->>'productId' AND c.j->>'publishedRevisionId'=x.j->>'revisionId'
    AND c.j->'rootIdentity'=x.j->'evidence'->'identity')
  UNION ALL SELECT new_evidence WHERE new_evidence IS NOT NULL
 ) proofs;
 IF p->'plan'->'header'->'evidence' IS DISTINCT FROM allowed THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 SELECT count(*) INTO n FROM m46.extraction_candidate WHERE run_id=rid;
 IF p->'plan'->'rowCount' IS DISTINCT FROM to_jsonb(n) OR p->'plan'->'header'->'source'->'candidateCount' IS DISTINCT FROM to_jsonb(n)
  OR (SELECT count(*) FROM m46.match_rows(p))<>n
  OR (SELECT count(DISTINCT j->'ref'->>'ordinal') FROM m46.match_rows(p) x(j))<>n
  OR EXISTS(SELECT 1 FROM m46.match_rows(p) x(j) WHERE NOT EXISTS(
    SELECT 1 FROM m46.extraction_candidate c WHERE c.run_id=rid AND to_jsonb(c.ordinal)=x.j->'ref'->'ordinal' AND c.candidate=x.j->'candidate'
     AND c.candidate->'coordinate'=x.j->'ref'->'coordinate' AND x.j->'ref'->>'sourceDigest'=p->'plan'->'header'->>'sourceDigest'))
  OR EXISTS(SELECT 1 FROM m46.match_rows(p) x(j) WHERE NOT COALESCE(x.j->>'status' IN ('NOT_DATA','EXACT_CONFIRMED','NEEDS_MANUAL_REVIEW'),false)
     OR (x.j->>'status'<>'EXACT_CONFIRMED' AND x.j->'catalog' IS DISTINCT FROM 'null'::jsonb))
  OR EXISTS(SELECT 1 FROM m46.match_rows(p) x(j) WHERE
    (x.j->>'status'='EXACT_CONFIRMED') IS DISTINCT FROM EXISTS(SELECT 1 FROM jsonb_array_elements(allowed) e(j)
      WHERE e.j->'row'=x.j->'ref' AND e.j->>'confirmationRef'=x.j->>'rowConfirmationRef'
      AND e.j->'skuCellCoordinate'=x.j->'skuCellCoordinate' AND e.j->'confirmedUnitLiteral'=x.j->'confirmedUnitLiteral'
      AND e.j->'identity'=x.j->'catalog'->'identity'
      AND EXISTS(SELECT 1 FROM jsonb_array_elements(cat->'snapshot'->'records') c(j)
       WHERE c.j->>'productId'=x.j->'catalog'->>'productId' AND c.j->>'publishedRevisionId'=x.j->'catalog'->>'revisionId'
       AND c.j->'rootIdentity'=e.j->'identity' AND c.j->>'confirmationRef'=x.j->'catalog'->>'confirmationRef')))
 THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 -- Group selection is a reversible proposal command, never an approved
 -- aggregate. New matching/evidence invalidates previous selection.
 IF action IN ('GROUP','UNGROUP') THEN
  IF (action='GROUP')=(prev.projection->'selectedGroupIds' ? (body->>'groupId')) OR p->'plan' IS DISTINCT FROM prev.projection->'plan' OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p->'plan'->'groups') x(j) WHERE j->>'id'=body->>'groupId')
  THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
  SELECT COALESCE(jsonb_agg(id ORDER BY id),'[]'::jsonb) INTO expected_selections FROM (
   SELECT value id FROM jsonb_array_elements_text(prev.projection->'selectedGroupIds') WHERE value<>body->>'groupId'
   UNION SELECT body->>'groupId' WHERE action='GROUP'
  ) ids;
 ELSE expected_selections:='[]'::jsonb; END IF;
 IF p->'selectedGroupIds' IS DISTINCT FROM expected_selections THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 IF NOT m46.pdf_match_projection_ok(rid,p) OR NOT m46.match_group_inventory(p) THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 IF m46.plan_scope(a,s,av,iq) IS DISTINCT FROM v THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 INSERT INTO m46.match_plan(run_id,number,predecessor_id,actor_id,request_id,catalog_snapshot,projection,digest,request_digest,inquiry_version,session_id,auth_version,command_kind)
 VALUES(rid,COALESCE(prev.number,0)+1,prev.id,a,req,cat,p,sha256(convert_to(p::text,'UTF8')),sha256(convert_to(cmd::text,'UTF8')),v,s,av,action)
 RETURNING id INTO pid;
 IF selected_ordinal IS NOT NULL THEN
  INSERT INTO m46.match_decision(run_id,plan_id,ordinal,kind,actor_id,request_id,product_id,product_revision_id,reason,payload)
  VALUES(rid,pid,selected_ordinal,action,a,req,(decision->>'productId')::uuid,(decision->>'revisionId')::uuid,body->>'reason',decision);
 END IF;
 FOR g IN SELECT j FROM jsonb_array_elements(p->'plan'->'groups') x(j) LOOP
  INSERT INTO m46.duplicate_group(run_id,plan_id,id,product_id,product_revision_id,unit,quantity_decimal,projection)
  VALUES(rid,pid,g->>'id',(g->'catalog'->>'productId')::uuid,(g->'catalog'->>'revisionId')::uuid,g->>'rawUnit',g->>'quantityDecimal',g);
  FOR row_json IN SELECT j FROM jsonb_array_elements(g->'members') x(j) LOOP
   INSERT INTO m46.duplicate_member(run_id,plan_id,group_id,ordinal,quantity_decimal,origin)
   VALUES(rid,pid,g->>'id',(row_json->'ref'->>'ordinal')::int,row_json->'candidate'->'parsed_fields'->>'quantity_decimal',
    jsonb_build_object('coordinate',row_json->'candidate'->'coordinate','hierarchy',row_json->'candidate'->'hierarchy','ref',row_json->'ref'));
  END LOOP;
 END LOOP;
 IF m46.plan_scope(a,s,av,iq) IS DISTINCT FROM v THEN RAISE EXCEPTION 'M46_PLAN_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,req,rid,op,'OK');
 IF m46.plan_scope(a,s,av,iq) IS DISTINCT FROM v OR NOT m46.pdf_retained_extraction_ok(rid,iq) THEN RAISE EXCEPTION 'M46_PDF_PLAN_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('data',m46.plan_summary(pid));
END $$;

CREATE FUNCTION m46.pdf_read_match_plan(a uuid,s uuid,av int,iq uuid,rid uuid,pid uuid,kind text,after_ord int,after_group text,take int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p m46.match_plan%ROWTYPE; out jsonb; next jsonb;
BEGIN
 IF NOT m46.extraction_read_scope(a,s,av,iq) OR take IS NULL OR take NOT BETWEEN 1 AND 50 OR NOT COALESCE(kind IN ('HEAD','ROWS','GROUPS'),false)
  OR NOT EXISTS(SELECT 1 FROM m46.extraction_run WHERE id=rid AND inquiry_id=iq AND profile='PDF-TEXT-1')
 THEN RETURN m46.spec_denial(a,NULL,rid,'READ','NOT_FOUND'); END IF;
 SELECT * INTO p FROM m46.match_plan WHERE run_id=rid AND (pid IS NULL OR id=pid) ORDER BY number DESC LIMIT 1;
 IF NOT FOUND THEN RETURN m46.spec_denial(a,NULL,rid,'READ','NOT_FOUND'); END IF;
 IF kind='HEAD' THEN out:=m46.plan_summary(p.id)||jsonb_build_object('needsRefresh',NOT m46.pdf_retained_extraction_ok(rid,iq) OR p.catalog_snapshot IS DISTINCT FROM m46.match_catalog(rid) OR p.inquiry_version IS DISTINCT FROM (SELECT version FROM public.inquiry WHERE id=iq));
 ELSIF kind='ROWS' THEN
  WITH page AS (
   SELECT j,(j->'ref'->>'ordinal')::int ordinal,row_number() OVER(ORDER BY (j->'ref'->>'ordinal')::int) n FROM m46.match_rows(p.projection) x(j)
   WHERE (j->'ref'->>'ordinal')::int>COALESCE(after_ord,0) ORDER BY ordinal LIMIT take+1
  )
  SELECT COALESCE(jsonb_agg(j||jsonb_build_object('exactSkuCandidates',COALESCE((
   SELECT jsonb_agg(jsonb_build_object('productId',c->'productId','revisionId',c->'publishedRevisionId','identity',c->'rootIdentity','confirmationRef',c->'confirmationRef') ORDER BY c->>'productId')
   FROM (SELECT c FROM jsonb_array_elements(p.catalog_snapshot->'snapshot'->'records') q(c)
   WHERE c->'rootIdentity'->>'originalPartNumber'=normalize(btrim(j->'candidate'->'parsed_fields'->>'sku',' '),NFC) ORDER BY c->>'productId' LIMIT 12) limited),'[]'::jsonb),
   'exactSkuCandidateCount',(SELECT count(*) FROM jsonb_array_elements(p.catalog_snapshot->'snapshot'->'records') q(c)
    WHERE c->'rootIdentity'->>'originalPartNumber'=normalize(btrim(j->'candidate'->'parsed_fields'->>'sku',' '),NFC)),
   'manualDecision',(SELECT jsonb_build_object('kind',d.kind,'productId',d.product_id,'revisionId',d.product_revision_id,'reason',d.reason,'actorId',d.actor_id,
     'decidedAt',to_char(d.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) FROM m46.match_decision d JOIN m46.match_plan h ON h.id=d.plan_id
     WHERE d.run_id=rid AND d.ordinal=page.ordinal AND h.number<=p.number ORDER BY h.number DESC LIMIT 1)) ORDER BY ordinal) FILTER(WHERE n<=take),'[]'::jsonb),
   CASE WHEN max(n)>take THEN to_jsonb(max(ordinal) FILTER(WHERE n<=take)) END INTO out,next FROM page;
 ELSE
  WITH page AS (SELECT id,projection,row_number() OVER(ORDER BY id) n FROM m46.duplicate_group
   WHERE plan_id=p.id AND (after_group IS NULL OR id>after_group) ORDER BY id LIMIT take+1)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'quantityDecimal',projection->'quantityDecimal','rawUnit',projection->'rawUnit',
   'memberOrdinals',(SELECT jsonb_agg(m->'ref'->'ordinal' ORDER BY (m->'ref'->>'ordinal')::int) FROM jsonb_array_elements(projection->'members') x(m)),
   'contributions',projection->'contributions','selected',p.projection->'selectedGroupIds'?id) ORDER BY id) FILTER(WHERE n<=take),'[]'::jsonb),
   CASE WHEN max(n)>take THEN to_jsonb(max(id) FILTER(WHERE n<=take)) END INTO out,next FROM page;
 END IF;
 IF NOT m46.extraction_read_scope(a,s,av,iq) THEN RETURN m46.spec_denial(a,NULL,rid,'READ','NOT_FOUND'); END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,gen_random_uuid(),rid,'READ','OK');
 IF NOT m46.extraction_read_scope(a,s,av,iq) THEN RAISE EXCEPTION 'M46_PDF_READ_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('data',out,'nextCursor',next,'version',p.number);
END $$;

CREATE FUNCTION m46.pdf_read_match_candidates(a uuid,s uuid,av int,iq uuid,rid uuid,pid uuid,ord int,after_id uuid,take int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p m46.match_plan%ROWTYPE; sku text; out jsonb; next jsonb;
BEGIN
 IF NOT m46.extraction_read_scope(a,s,av,iq) OR take IS NULL OR take NOT BETWEEN 1 AND 50 OR ord NOT BETWEEN 1 AND 2048
  OR NOT EXISTS(SELECT 1 FROM m46.extraction_run WHERE id=rid AND inquiry_id=iq AND profile='PDF-TEXT-1')
 THEN RETURN m46.spec_denial(a,NULL,rid,'READ','NOT_FOUND'); END IF;
 SELECT * INTO p FROM m46.match_plan WHERE run_id=rid AND id=pid;
 IF NOT FOUND THEN RETURN m46.spec_denial(a,NULL,rid,'READ','NOT_FOUND'); END IF;
 SELECT normalize(btrim(candidate->'parsed_fields'->>'sku',' '),NFC) INTO sku FROM m46.extraction_candidate WHERE run_id=rid AND ordinal=ord;
 IF NOT FOUND THEN RETURN m46.spec_denial(a,NULL,rid,'READ','NOT_FOUND'); END IF;
 WITH page AS (
  SELECT j,j->>'productId' id,row_number() OVER(ORDER BY j->>'productId') n
  FROM jsonb_array_elements(p.catalog_snapshot->'snapshot'->'records') x(j)
  WHERE j->'rootIdentity'->>'originalPartNumber'=sku AND (after_id IS NULL OR (j->>'productId')::uuid>after_id)
  ORDER BY id LIMIT take+1
 )
 SELECT COALESCE(jsonb_agg(jsonb_build_object('productId',j->'productId','revisionId',j->'publishedRevisionId','identity',j->'rootIdentity','confirmationRef',j->'confirmationRef') ORDER BY id) FILTER(WHERE n<=take),'[]'::jsonb),
 CASE WHEN max(n)>take THEN to_jsonb(max(id) FILTER(WHERE n<=take)) END INTO out,next FROM page;
 IF NOT m46.extraction_read_scope(a,s,av,iq) THEN RETURN m46.spec_denial(a,NULL,rid,'READ','NOT_FOUND'); END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,gen_random_uuid(),rid,'READ','OK');
 IF NOT m46.extraction_read_scope(a,s,av,iq) THEN RAISE EXCEPTION 'M46_PDF_READ_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('data',out,'nextCursor',next);
END $$;

CREATE FUNCTION m46.pdf_engineering_fresh(rid uuid,rev uuid,v int,engineer uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r m46.technical_revision%ROWTYPE; p m46.match_plan%ROWTYPE; targets jsonb; ids uuid[]; approval m46.technical_event%ROWTYPE; engineer_auth int; rights text[];
BEGIN
 SELECT * INTO r FROM m46.technical_revision WHERE run_id=rid AND id=rev;
 IF NOT FOUND OR NOT m46.pdf_retained_extraction_ok(rid,(SELECT inquiry_id FROM m46.extraction_run WHERE id=rid)) OR r.snapshot->'blockingWarnings' IS DISTINCT FROM m46.engineering_source_warnings(rid) OR r.inquiry_version<>v OR r.responsible_engineer_id IS DISTINCT FROM engineer THEN RETURN false; END IF;
 SELECT auth_version INTO engineer_auth FROM public.staff_user WHERE id=engineer AND state='ACTIVE' AND NOT password_change_required FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT ARRAY(SELECT DISTINCT pm.code FROM public.user_role ur JOIN public.role rl ON rl.id=ur.role_id AND rl.state='ACTIVE'
  JOIN public.role_permission rp ON rp.role_id=rl.id JOIN public.permission pm ON pm.id=rp.permission_id WHERE ur.staff_user_id=engineer) INTO rights;
 IF NOT rights @> ARRAY['specifications.read','specifications.review','inquiries.documents.read'] OR NOT rights && ARRAY['inquiries.read_assigned','inquiries.read_all'] THEN RETURN false; END IF;
 SELECT * INTO approval FROM m46.technical_event WHERE revision_id=rev AND action='APPROVE';
 IF FOUND AND (approval.actor_id IS DISTINCT FROM engineer OR approval.auth_version<>engineer_auth OR NOT rights @> ARRAY['specifications.approve']) THEN RETURN false; END IF;
 SELECT * INTO p FROM m46.match_plan WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 IF p.id IS DISTINCT FROM r.plan_id OR p.inquiry_version<>v OR p.catalog_snapshot IS DISTINCT FROM m46.match_catalog(rid) THEN RETURN false; END IF;
 SELECT ARRAY(SELECT (j->'match'->>'productId')::uuid FROM jsonb_array_elements(r.snapshot->'targets') x(j)) INTO ids;
 targets:=m46.engineering_targets(ids);
 RETURN targets IS NOT NULL AND targets=r.snapshot->'targets';
END $$;

CREATE FUNCTION m46.pdf_engineering_summary(rid uuid,rev uuid,perms jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r m46.technical_revision%ROWTYPE; head m46.technical_event%ROWTYPE; ap m46.technical_event%ROWTYPE; pid uuid; stale boolean; latest boolean; last_seq int;
BEGIN
 SELECT * INTO head FROM m46.technical_event WHERE run_id=rid ORDER BY seq DESC LIMIT 1;
 SELECT id INTO pid FROM m46.match_plan WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 SELECT * INTO r FROM m46.technical_revision WHERE run_id=rid AND (rev IS NULL OR id=rev) ORDER BY number DESC LIMIT 1;
 IF NOT FOUND AND rev IS NOT NULL THEN RETURN NULL; END IF;
 latest:=r.id IS NULL OR head.revision_id=r.id;
 last_seq:=CASE WHEN latest THEN head.seq ELSE (SELECT max(seq) FROM m46.technical_event WHERE revision_id=r.id) END;
 stale:=r.id IS NOT NULL AND (NOT latest OR NOT m46.pdf_engineering_fresh(rid,r.id,(perms->>'inquiryVersion')::int,(perms->>'engineerId')::uuid));
 SELECT * INTO ap FROM m46.technical_event WHERE revision_id=r.id AND action='APPROVE';
 RETURN jsonb_build_object('version',COALESCE(CASE WHEN latest THEN head.seq ELSE (SELECT max(seq) FROM m46.technical_event WHERE revision_id=r.id) END,0),
 'eventHeadDigest',CASE WHEN latest THEN encode(head.event_digest,'hex') ELSE (SELECT encode(event_digest,'hex') FROM m46.technical_event WHERE revision_id=r.id ORDER BY seq DESC LIMIT 1) END,
 'revisionId',r.id,'revisionNumber',r.number,'revisionDigest',encode(r.digest,'hex'),'planId',r.plan_id,'currentPlanId',pid,
 'status',CASE WHEN r.id IS NULL THEN 'NONE' ELSE m46.engineering_status(r.id) END,'needsRefresh',stale,'isHead',latest,
 'blockingWarningCodes',COALESCE(r.snapshot->'blockingWarnings','[]'::jsonb),
 'unresolvedCount',(SELECT count(*) FROM jsonb_array_elements(COALESCE(r.snapshot->'lines','[]'::jsonb)) x(j) WHERE jsonb_array_length(j->'unresolved')>0),
 'blockingDiscussionCount',(SELECT count(*) FROM m46.technical_event e WHERE e.run_id=rid AND e.seq<=last_seq AND e.action='ADD_DISCUSSION' AND e.payload->'blocking'='true'::jsonb AND NOT EXISTS(SELECT 1 FROM m46.technical_event f WHERE f.run_id=rid AND f.seq<=last_seq AND f.action='RESOLVE_DISCUSSION' AND f.payload->>'discussionId'=e.request_id::text)),
 'approval',CASE WHEN ap.id IS NOT NULL THEN jsonb_build_object('actorId',ap.actor_id,'at',m46.engineering_time(ap.happened_at),'revisionDigest',encode(ap.revision_digest,'hex')) END,
 'capabilities',jsonb_build_object('review',perms->'review','approve',perms->'approve'),
 'authoredBy',r.authored_by,'authoredAt',m46.engineering_time(r.authored_at),'reason',r.snapshot->'reason');
END $$;

CREATE FUNCTION m46.pdf_engineering_context(a uuid,s uuid,av int,iq uuid,rid uuid,req uuid,expected int,cmd jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE perms jsonb; prev m46.technical_revision%ROWTYPE; head m46.technical_event%ROWTYPE; existing m46.technical_event%ROWTYPE;
 p m46.match_plan%ROWTYPE; k text; op text; v int; st text; reset boolean; fresh boolean; b jsonb; targets jsonb; ids uuid[]; line jsonb;
 at_ms bigint; source_ref jsonb; d m46.technical_event%ROWTYPE; current_pid uuid;
BEGIN
 k:=cmd->>'kind'; op:=CASE WHEN k='APPROVE' THEN 'ENGINEERING_APPROVE' ELSE 'ENGINEERING_COMMAND' END;
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR req IS NULL OR NOT EXISTS(SELECT 1 FROM m46.extraction_run r JOIN m46.extraction_result z ON z.run_id=r.id
 JOIN m46.processing_grant g ON g.id=r.grant_id AND g.state='COMPLETE' WHERE r.id=rid AND r.inquiry_id=iq AND r.profile='PDF-TEXT-1')
 THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 IF NOT m46.engineering_command_valid(cmd) OR expected IS NULL OR expected NOT BETWEEN 0 AND 128 THEN RETURN m46.spec_denial(a,req,rid,op,'VALIDATION_ERROR'); END IF;
 IF NOT COALESCE((perms->>CASE WHEN k='APPROVE' THEN 'approve' WHEN k IN ('ADD_DISCUSSION','RESPOND') THEN 'discuss' ELSE 'review' END)::boolean,false)
 THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text||req::text,50));
 PERFORM pg_advisory_xact_lock(hashtextextended(rid::text,51));
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR NOT COALESCE((perms->>CASE WHEN k='APPROVE' THEN 'approve' WHEN k IN ('ADD_DISCUSSION','RESPOND') THEN 'discuss' ELSE 'review' END)::boolean,false)
 THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 IF NOT m46.pdf_retained_extraction_ok(rid,iq) THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
 PERFORM m46.pdf_handoff_catalog_fence();
 v:=(perms->>'inquiryVersion')::int;
 SELECT * INTO head FROM m46.technical_event WHERE run_id=rid ORDER BY seq DESC LIMIT 1;
 SELECT * INTO prev FROM m46.technical_revision WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 SELECT id INTO current_pid FROM m46.match_plan WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 SELECT * INTO existing FROM m46.technical_event WHERE actor_id=a AND request_id=req;
 IF FOUND THEN
  IF existing.run_id<>rid OR existing.session_id<>s OR existing.auth_version<>av OR existing.request_digest<>sha256(convert_to(jsonb_build_array(expected,cmd)::text,'UTF8'))
  THEN RETURN m46.spec_denial(a,req,rid,op,'IDEMPOTENCY_KEY_REUSED'); END IF;
  IF existing.id IS DISTINCT FROM head.id OR existing.inquiry_version<>v OR NOT m46.pdf_engineering_fresh(rid,prev.id,v,(perms->>'engineerId')::uuid)
  THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
  b:=m46.pdf_engineering_summary(rid,NULL,perms);
  IF m46.engineering_permissions(a,s,av,iq) IS DISTINCT FROM perms THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
  IF b->'needsRefresh'='true'::jsonb THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
  INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,req,rid,op,'OK');
  IF m46.engineering_permissions(a,s,av,iq) IS DISTINCT FROM perms OR NOT m46.pdf_retained_extraction_ok(rid,iq) THEN RAISE EXCEPTION 'M46_PDF_ENGINEERING_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('replay',b);
 END IF;
 IF expected<>COALESCE(head.seq,0) OR COALESCE(to_jsonb(encode(prev.digest,'hex')),'null'::jsonb) IS DISTINCT FROM cmd->'revisionDigest'
 OR (prev.id IS NULL) IS DISTINCT FROM (k='CREATE') THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
 IF COALESCE(head.seq,0)>=128 THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 reset:=k='CREATE' OR (k='REVISE' AND cmd->'resetSource'='true'::jsonb);
 IF reset THEN
  IF current_pid IS DISTINCT FROM (cmd->>'planId')::uuid THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
 ELSE
  IF prev.plan_id IS DISTINCT FROM (cmd->>'planId')::uuid THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
 END IF;
 SELECT * INTO p FROM m46.match_plan WHERE run_id=rid AND id=(cmd->>'planId')::uuid;
 IF NOT FOUND THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 IF NOT m46.pdf_match_projection_ok(rid,p.projection) THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 fresh:=prev.id IS NOT NULL AND m46.pdf_engineering_fresh(rid,prev.id,v,(perms->>'engineerId')::uuid);
 IF reset THEN
  IF p.inquiry_version<>v OR p.catalog_snapshot IS DISTINCT FROM m46.match_catalog(rid) THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
 ELSIF k IN ('SUBMIT','APPROVE','REVISE') AND NOT fresh THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT');
 END IF;
 st:=m46.engineering_status(prev.id);
 IF (k='SUBMIT' AND st<>'DRAFT') OR (k IN ('RETURN','APPROVE') AND st<>'IN_REVIEW')
 OR (k='REVISE' AND (st='IN_REVIEW' OR prev.number>=32 OR (NOT reset AND st='DRAFT' AND jsonb_array_length(cmd->'changes')=0)))
 OR (k='ADD_DISCUSSION' AND cmd->'blocking'='true'::jsonb AND st='APPROVED')
 THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 IF k='APPROVE' AND (m46.engineering_source_warnings(rid) IS DISTINCT FROM '[]'::jsonb OR jsonb_array_length(prev.snapshot->'blockingWarnings')>0 OR jsonb_array_length(prev.snapshot->'lines')=0
   OR EXISTS(SELECT 1 FROM jsonb_array_elements(prev.snapshot->'lines') x(j) WHERE j->'catalog'='null'::jsonb OR j->'quantityDecimal'='null'::jsonb
      OR j->'unitLiteral'='null'::jsonb OR jsonb_array_length(j->'unresolved')>0)
   OR m46.engineering_blocking(rid)>0)
 THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 IF k='ADD_DISCUSSION' AND EXISTS(SELECT 1 FROM m46.technical_event WHERE run_id=rid AND action='ADD_DISCUSSION' AND request_id=req) THEN RETURN m46.spec_denial(a,req,rid,op,'IDEMPOTENCY_KEY_REUSED'); END IF;
 IF k='ADD_DISCUSSION' AND cmd->'ordinal'<>'null'::jsonb THEN
  SELECT j->'ref' INTO source_ref FROM m46.match_rows(p.projection) x(j)
   WHERE j->'ref'->'ordinal'=cmd->'ordinal' AND j->'ref'->>'candidateDigest'=cmd->>'rowDigest';
  IF NOT FOUND THEN RETURN m46.spec_denial(a,req,rid,op,'VALIDATION_ERROR'); END IF;
 END IF;
 IF k IN ('RESPOND','RESOLVE_DISCUSSION') THEN
  SELECT * INTO d FROM m46.technical_event WHERE run_id=rid AND action='ADD_DISCUSSION' AND request_id=(cmd->>'discussionId')::uuid;
  IF NOT FOUND OR d.payload->>'discussionKind'='COMMENT'
   OR EXISTS(SELECT 1 FROM m46.technical_event WHERE run_id=rid AND action='RESOLVE_DISCUSSION' AND payload->>'discussionId'=cmd->>'discussionId')
   OR (k='RESOLVE_DISCUSSION' AND NOT EXISTS(SELECT 1 FROM m46.technical_event WHERE run_id=rid AND action='RESPOND' AND payload->>'discussionId'=cmd->>'discussionId'))
  THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 END IF;
 b:=CASE WHEN reset THEN m46.engineering_baseline(p.projection) ELSE prev.snapshot->'lines' END;
 IF k='REVISE' AND reset AND fresh AND st='DRAFT' AND jsonb_array_length(cmd->'changes')=0 AND b=prev.snapshot->'lines' THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 IF k IN ('CREATE','REVISE') THEN
  SELECT ARRAY(SELECT DISTINCT x::uuid FROM (
   SELECT j->'catalog'->>'productId' x FROM jsonb_array_elements(b) y(j)
   UNION ALL SELECT j->>'productId' FROM jsonb_array_elements(COALESCE(cmd->'changes','[]'::jsonb)) y(j)) chosen WHERE x IS NOT NULL ORDER BY x::uuid) INTO ids;
  targets:=m46.engineering_targets(ids);
  IF targets IS NULL THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 ELSE targets:='[]'::jsonb;
 END IF;
 IF m46.engineering_permissions(a,s,av,iq) IS DISTINCT FROM perms THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 at_ms:=floor(extract(epoch FROM transaction_timestamp())*1000)::bigint;
 RETURN jsonb_build_object('atMs',at_ms,'plan',p.projection->'plan','baseline',b,'targets',targets,'reset',reset,'sourceRef',source_ref,
 'blockingWarnings',m46.engineering_source_warnings(rid),'engineerId',perms->'engineerId','inquiryVersion',v,'previousRevisionId',prev.id,'previousNumber',prev.number,
 'previousEventDigest',encode(head.event_digest,'hex'));
END $$;

CREATE FUNCTION m46.pdf_append_technical_command(a uuid,s uuid,av int,iq uuid,rid uuid,req uuid,expected int,cmd jsonb,proposed jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ctx jsonb; perms jsonb; snap jsonb; lines jsonb; targets jsonb; rev uuid; digest bytea; ed bytea; k text; op text; v int; event_payload jsonb; at_time timestamptz; prev_digest bytea; result jsonb;
BEGIN
 k:=cmd->>'kind'; op:=CASE WHEN k='APPROVE' THEN 'ENGINEERING_APPROVE' ELSE 'ENGINEERING_COMMAND' END;
 ctx:=m46.pdf_engineering_context(a,s,av,iq,rid,req,expected,cmd);
 IF ctx IS NULL OR ctx?'error' OR ctx?'replay' THEN RETURN ctx; END IF;
 v:=(ctx->>'inquiryVersion')::int;
 IF k IN ('CREATE','REVISE') THEN
  lines:=m46.engineering_candidate(ctx->'baseline',cmd,ctx->'targets',a,req,(ctx->>'atMs')::bigint);
  IF lines IS NULL OR lines IS DISTINCT FROM proposed THEN RETURN m46.spec_denial(a,req,rid,op,'VALIDATION_ERROR'); END IF;
  -- Current targets must be exact current facts. Prior manual witnesses
  -- are immutable historical evidence, not current active targets.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(lines) x(j)
   WHERE j->'catalog'<>'null'::jsonb AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(ctx->'targets') y(q) WHERE q->'match'=j->'catalog'))
  THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
  SELECT COALESCE(jsonb_agg(j ORDER BY j->'match'->>'productId'),'[]'::jsonb) INTO targets FROM jsonb_array_elements(ctx->'targets') x(j)
   WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(lines) y(l) WHERE l->'catalog'=j->'match');
  rev:=gen_random_uuid();
  snap:=jsonb_build_object('contract','R1-013-isolated-v1','revisionId',rev,'runId',rid,'inquiryId',iq,'number',COALESCE((ctx->>'previousNumber')::int,0)+1,'predecessorId',ctx->'previousRevisionId','authoredBy',a,'responsibleEngineerId',ctx->'engineerId','inquiryVersion',v,'authoredAt',to_char(transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'planId',cmd->'planId','sourcePlanDigest',
    encode(sha256(convert_to((ctx->'plan')::text,'UTF8')),'hex'),'lines',lines,'blockingWarnings',ctx->'blockingWarnings',
    'targets',targets,'reason',cmd->'reason');
  IF octet_length(snap::text)>16777216 THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
  digest:=sha256(convert_to(snap::text,'UTF8'));
  INSERT INTO m46.technical_revision(id,run_id,plan_id,number,predecessor_id,authored_by,inquiry_version,snapshot,digest,authored_at,responsible_engineer_id)
   VALUES(rev,rid,(cmd->>'planId')::uuid,COALESCE((ctx->>'previousNumber')::int,0)+1,(ctx->>'previousRevisionId')::uuid,a,v,snap,digest,transaction_timestamp(),(ctx->>'engineerId')::uuid);
 ELSE
  IF proposed IS NOT NULL THEN RETURN m46.spec_denial(a,req,rid,op,'VALIDATION_ERROR'); END IF;
  rev:=(ctx->>'previousRevisionId')::uuid;
  SELECT r.digest INTO digest FROM m46.technical_revision r WHERE id=rev AND run_id=rid;
 END IF;
 at_time:=clock_timestamp();prev_digest:=decode(ctx->>'previousEventDigest','hex');
 event_payload:=cmd||CASE WHEN k='ADD_DISCUSSION' THEN jsonb_build_object('row',ctx->'sourceRef') ELSE '{}'::jsonb END;
 ed:=sha256(convert_to(jsonb_build_array(rid,rev,encode(digest,'hex'),expected+1,a,req,encode(prev_digest,'hex'),event_payload,v,s,av,to_char(at_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,'UTF8'));
 INSERT INTO m46.technical_event(run_id,revision_id,revision_digest,seq,actor_id,request_id,action,inquiry_version,payload,happened_at,session_id,auth_version,request_digest,previous_digest,event_digest)
 VALUES(rid,rev,digest,expected+1,a,req,k,v,event_payload,at_time,s,av,sha256(convert_to(jsonb_build_array(expected,cmd)::text,'UTF8')),prev_digest,ed);
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR (perms->>'inquiryVersion')::int<>v OR NOT COALESCE((perms->>CASE WHEN k='APPROVE' THEN 'approve' WHEN k IN ('ADD_DISCUSSION','RESPOND') THEN 'discuss' ELSE 'review' END)::boolean,false)
 THEN RAISE EXCEPTION 'M46_ENGINEERING_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 IF k IN ('CREATE','REVISE','SUBMIT','APPROVE') AND NOT m46.pdf_engineering_fresh(rid,rev,v,(perms->>'engineerId')::uuid)
 THEN RAISE EXCEPTION 'M46_ENGINEERING_SOURCE_STALE' USING ERRCODE='40001'; END IF;
 result:=m46.pdf_engineering_summary(rid,NULL,perms);
 IF m46.engineering_permissions(a,s,av,iq) IS DISTINCT FROM perms THEN RAISE EXCEPTION 'M46_ENGINEERING_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 IF k IN ('CREATE','REVISE','SUBMIT','APPROVE') AND result->'needsRefresh'='true'::jsonb THEN RAISE EXCEPTION 'M46_ENGINEERING_SOURCE_STALE' USING ERRCODE='40001'; END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,req,rid,op,'OK');
 IF m46.engineering_permissions(a,s,av,iq) IS DISTINCT FROM perms OR NOT m46.pdf_retained_extraction_ok(rid,iq) THEN RAISE EXCEPTION 'M46_PDF_ENGINEERING_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('data',result);
END $$;

CREATE FUNCTION m46.pdf_read_engineering(a uuid,s uuid,av int,iq uuid,rid uuid,kind text,rev uuid,other uuid,after_seq int,take int,target_id uuid,target_rev uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE perms jsonb; r m46.technical_revision%ROWTYPE; out jsonb; next int; targets jsonb;
BEGIN
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR NOT EXISTS(SELECT 1 FROM m46.extraction_run x WHERE x.id=rid AND x.inquiry_id=iq AND x.profile='PDF-TEXT-1')
 OR take IS NULL OR take NOT BETWEEN 1 AND 50 OR COALESCE(after_seq,0) NOT BETWEEN 0 AND 2048
 THEN RETURN m46.spec_denial(a,NULL,rid,'ENGINEERING_READ','NOT_FOUND'); END IF;
 IF kind IN ('CURRENT','DETAIL') THEN
  out:=m46.pdf_engineering_summary(rid,rev,perms);
 ELSIF kind='REVISIONS' THEN
  WITH page AS (SELECT id,number,row_number() OVER(ORDER BY number) n FROM m46.technical_revision WHERE run_id=rid AND number>COALESCE(after_seq,0) ORDER BY number LIMIT take+1)
  SELECT COALESCE(jsonb_agg(m46.pdf_engineering_summary(rid,id,perms) ORDER BY number) FILTER(WHERE n<=take),'[]'::jsonb),
   CASE WHEN max(n)>take THEN max(number) FILTER(WHERE n<=take) END INTO out,next FROM page;
 ELSIF kind='LINES' THEN
  SELECT * INTO r FROM m46.technical_revision WHERE run_id=rid AND id=rev;
  IF NOT FOUND THEN RETURN m46.spec_denial(a,NULL,rid,'ENGINEERING_READ','NOT_FOUND'); END IF;
  WITH page AS (SELECT j,(j->'row'->>'ordinal')::int ord,row_number() OVER(ORDER BY (j->'row'->>'ordinal')::int) n FROM jsonb_array_elements(r.snapshot->'lines') x(j)
    WHERE (j->'row'->>'ordinal')::int>COALESCE(after_seq,0) ORDER BY ord LIMIT take+1)
  SELECT COALESCE(jsonb_agg(j ORDER BY ord) FILTER(WHERE n<=take),'[]'::jsonb),CASE WHEN max(n)>take THEN max(ord) FILTER(WHERE n<=take) END INTO out,next FROM page;
 ELSIF kind='COMPARE' THEN
  IF (SELECT count(*) FROM m46.technical_revision WHERE run_id=rid AND id IN (rev,other))<>(CASE WHEN rev=other THEN 1 ELSE 2 END) THEN RETURN m46.spec_denial(a,NULL,rid,'ENGINEERING_READ','NOT_FOUND'); END IF;
  WITH old AS (SELECT j FROM m46.technical_revision compared_revision CROSS JOIN LATERAL jsonb_array_elements(compared_revision.snapshot->'lines') x(j) WHERE compared_revision.id=rev AND compared_revision.run_id=rid),
  newer AS (SELECT j FROM m46.technical_revision compared_revision CROSS JOIN LATERAL jsonb_array_elements(compared_revision.snapshot->'lines') x(j) WHERE compared_revision.id=other AND compared_revision.run_id=rid),
  changed AS (SELECT (old.j->'row'->>'ordinal')::int ord,old.j before,newer.j after,
   (SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(old.j) x(k) WHERE old.j->k IS DISTINCT FROM newer.j->k) fields
   FROM old JOIN newer ON old.j->'row'->'ordinal'=newer.j->'row'->'ordinal' WHERE old.j IS DISTINCT FROM newer.j AND (old.j->'row'->>'ordinal')::int>COALESCE(after_seq,0)),
  page AS (SELECT *,row_number()OVER(ORDER BY ord) n FROM changed ORDER BY ord LIMIT take+1)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('ordinal',ord,'before',before,'after',after,'changedFields',fields) ORDER BY ord) FILTER(WHERE n<=take),'[]'::jsonb),
   CASE WHEN max(n)>take THEN max(ord) FILTER(WHERE n<=take) END INTO out,next FROM page;
 ELSIF kind='EVENTS' THEN
  WITH page AS (SELECT *,row_number() OVER(ORDER BY seq) n FROM m46.technical_event WHERE run_id=rid AND seq>COALESCE(after_seq,0) ORDER BY seq LIMIT take+1)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('sequence',seq,'action',action,'actorId',actor_id,'at',m46.engineering_time(happened_at),
    'revisionId',revision_id,'revisionDigest',encode(revision_digest,'hex'),'reason',payload->'reason') ORDER BY seq) FILTER(WHERE n<=take),'[]'::jsonb),
   CASE WHEN max(n)>take THEN max(seq) FILTER(WHERE n<=take) END INTO out,next FROM page;
 ELSIF kind='DISCUSSIONS' THEN
  WITH page AS (SELECT *,row_number() OVER(ORDER BY seq) n FROM m46.technical_event WHERE run_id=rid AND action='ADD_DISCUSSION' AND seq>COALESCE(after_seq,0) ORDER BY seq LIMIT take+1)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('discussionId',request_id,'revisionDigest',encode(revision_digest,'hex'),'row',payload->'row','kind',payload->'discussionKind',
    'blocking',payload->'blocking','text',payload->'text','authorId',actor_id,'at',m46.engineering_time(happened_at),'sequence',seq,
    'responses',(SELECT COALESCE(jsonb_agg(jsonb_build_object('actorId',e.actor_id,'at',m46.engineering_time(e.happened_at),'text',e.payload->'text','revisionDigest',encode(e.revision_digest,'hex')) ORDER BY e.seq),'[]'::jsonb)
     FROM m46.technical_event e WHERE e.run_id=rid AND e.action='RESPOND' AND e.payload->>'discussionId'=page.request_id::text),
    'resolution',(SELECT jsonb_build_object('actorId',e.actor_id,'at',m46.engineering_time(e.happened_at),'reason',e.payload->'reason','revisionDigest',encode(e.revision_digest,'hex'))
     FROM m46.technical_event e WHERE e.run_id=rid AND e.action='RESOLVE_DISCUSSION' AND e.payload->>'discussionId'=page.request_id::text)) ORDER BY seq) FILTER(WHERE n<=take),'[]'::jsonb),
   CASE WHEN max(n)>take THEN max(seq) FILTER(WHERE n<=take) END INTO out,next FROM page;
 ELSIF kind='TARGET' THEN
  IF NOT m46.pdf_retained_extraction_ok(rid,iq) OR NOT COALESCE((perms->>'review')::boolean,false) OR target_id IS NULL OR target_rev IS NULL
   OR NOT EXISTS(SELECT 1 FROM m46.extraction_run x JOIN m46.processing_grant g ON g.id=x.grant_id AND g.state='COMPLETE' JOIN m46.extraction_result z ON z.run_id=x.id WHERE x.id=rid)
   OR NOT EXISTS(SELECT 1 FROM m46.match_plan p WHERE p.id=(SELECT id FROM m46.match_plan WHERE run_id=rid ORDER BY number DESC LIMIT 1) AND p.inquiry_version=(perms->>'inquiryVersion')::int AND p.catalog_snapshot=m46.match_catalog(rid)) THEN RETURN m46.spec_denial(a,NULL,rid,'ENGINEERING_READ','NOT_FOUND'); END IF;
  targets:=m46.engineering_targets(ARRAY[target_id]);
  SELECT j->'match' INTO out FROM jsonb_array_elements(targets) x(j) WHERE j->'match'->>'revisionId'=target_rev::text;
 ELSE RETURN m46.spec_denial(a,NULL,rid,'ENGINEERING_READ','VALIDATION_ERROR'); END IF;
 IF out IS NULL OR m46.engineering_permissions(a,s,av,iq) IS DISTINCT FROM perms THEN RETURN m46.spec_denial(a,NULL,rid,'ENGINEERING_READ','NOT_FOUND'); END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,gen_random_uuid(),rid,'ENGINEERING_READ','OK');
 IF m46.engineering_permissions(a,s,av,iq) IS DISTINCT FROM perms THEN RAISE EXCEPTION 'M46_PDF_READ_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('data',out,'nextCursor',next);
END $$;

CREATE FUNCTION m46.pdf_handoff_source_ok(rid uuid,iq uuid) RETURNS boolean
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT m46.pdf_retained_extraction_ok(rid,iq)
$$;

CREATE FUNCTION m46.pdf_handoff_history_ok(rid uuid,head_seq int) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE n int;
BEGIN
 SELECT count(*) INTO n FROM m46.technical_event WHERE run_id=rid;
 IF n IS DISTINCT FROM head_seq OR n NOT BETWEEN 1 AND 128 THEN RETURN false; END IF;
 IF EXISTS(WITH rows AS (SELECT t.*,row_number() OVER(ORDER BY seq) ord,lag(event_digest) OVER(ORDER BY seq) prior
  FROM m46.technical_event t WHERE run_id=rid)
  SELECT 1 FROM rows x WHERE x.seq<>x.ord OR x.previous_digest IS DISTINCT FROM x.prior
   OR x.action IS DISTINCT FROM x.payload->>'kind'
   OR x.request_digest IS DISTINCT FROM sha256(convert_to(jsonb_build_array(x.seq-1,
    CASE WHEN x.action='ADD_DISCUSSION' THEN x.payload-'row' ELSE x.payload END)::text,'UTF8'))
   OR x.event_digest IS DISTINCT FROM sha256(convert_to(jsonb_build_array(x.run_id,x.revision_id,encode(x.revision_digest,'hex'),x.seq,
    x.actor_id,x.request_id,encode(x.previous_digest,'hex'),x.payload,x.inquiry_version,x.session_id,x.auth_version,
    to_char(x.happened_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,'UTF8'))) THEN RETURN false; END IF;
 SELECT count(*) INTO n FROM m46.technical_revision WHERE run_id=rid;
 IF n NOT BETWEEN 1 AND 32 THEN RETURN false; END IF;
 RETURN NOT EXISTS(WITH rows AS (SELECT t.*,row_number() OVER(ORDER BY number) ord,lag(id) OVER(ORDER BY number) prior
  FROM m46.technical_revision t WHERE run_id=rid)
  SELECT 1 FROM rows x JOIN m46.extraction_run er ON er.id=x.run_id
  WHERE x.number<>x.ord OR x.predecessor_id IS DISTINCT FROM x.prior
   OR x.digest IS DISTINCT FROM sha256(convert_to(x.snapshot::text,'UTF8'))
   OR x.snapshot->>'contract' IS DISTINCT FROM 'R1-013-isolated-v1'
   OR x.snapshot->'revisionId' IS DISTINCT FROM to_jsonb(x.id) OR x.snapshot->'runId' IS DISTINCT FROM to_jsonb(x.run_id)
   OR x.snapshot->'inquiryId' IS DISTINCT FROM to_jsonb(er.inquiry_id) OR x.snapshot->'number' IS DISTINCT FROM to_jsonb(x.number)
   OR x.snapshot->'predecessorId' IS DISTINCT FROM COALESCE(to_jsonb(x.predecessor_id),'null'::jsonb)
   OR x.snapshot->'planId' IS DISTINCT FROM to_jsonb(x.plan_id) OR x.snapshot->'authoredBy' IS DISTINCT FROM to_jsonb(x.authored_by)
   OR x.snapshot->'responsibleEngineerId' IS DISTINCT FROM to_jsonb(x.responsible_engineer_id)
   OR x.snapshot->'inquiryVersion' IS DISTINCT FROM to_jsonb(x.inquiry_version)
   OR x.snapshot->>'authoredAt' IS DISTINCT FROM to_char(x.authored_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
END $$;

CREATE FUNCTION m46.pdf_handoff_inventory(rid uuid,er m46.extraction_run,z m46.extraction_result,p m46.match_plan,r m46.technical_revision) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE inventory jsonb; all_candidates jsonb; retained jsonb; source_ref jsonb; source_digest text; lines jsonb; output_lines jsonb;
 n int; data_n int; valid boolean; target_n int;
BEGIN
 SELECT count(*)::int,count(*) FILTER(WHERE c.candidate->>'row_kind' IN ('DATA','UNCLASSIFIED'))::int,
  bool_and(c.digest=sha256(convert_to(c.candidate::text,'UTF8')) AND c.candidate->'ordinal'=to_jsonb(c.ordinal)),
  jsonb_agg(c.candidate ORDER BY c.ordinal),jsonb_agg(m46.pdf_handoff_hash(c.candidate) ORDER BY c.ordinal)
 INTO n,data_n,valid,all_candidates,inventory FROM m46.extraction_candidate c WHERE c.run_id=rid;
 retained:=m46.pdf_retained_extraction_material(rid,er.inquiry_id);
 IF retained IS NULL OR NOT m46.pdf_match_projection_ok(rid,p.projection) OR n IS DISTINCT FROM z.candidate_count OR n NOT BETWEEN 1 AND 2048 OR data_n NOT BETWEEN 1 AND n OR valid IS DISTINCT FROM true
  OR z.header->'original' IS DISTINCT FROM jsonb_build_object('sha256',encode(er.sha,'hex'),'size_bytes',er.size_bytes,'format','PDF')
  OR z.digest IS DISTINCT FROM sha256(convert_to((z.header||jsonb_build_object('candidates',all_candidates))::text,'UTF8'))
 THEN RETURN NULL; END IF;
 source_ref:=jsonb_build_object('fixtureId',rid,'extraction',z.header,'candidateCount',n,'candidateInventoryDigest',m46.pdf_handoff_hash(inventory));
 source_digest:=m46.pdf_handoff_hash(source_ref);
 IF p.projection->'plan'->'header'->'source' IS DISTINCT FROM source_ref
  OR p.projection->'plan'->'header'->>'sourceDigest' IS DISTINCT FROM source_digest
  OR (SELECT count(*) FROM m46.match_rows(p.projection))<>n
  OR (SELECT count(DISTINCT j->'ref'->'ordinal') FROM m46.match_rows(p.projection) x(j))<>n
  OR EXISTS(SELECT 1 FROM m46.match_rows(p.projection) x(j) WHERE NOT EXISTS(
   SELECT 1 FROM m46.extraction_candidate c WHERE c.run_id=rid AND to_jsonb(c.ordinal)=j->'ref'->'ordinal' AND c.candidate=j->'candidate'
    AND j->'ref'=jsonb_build_object('sourceDigest',source_digest,'candidateDigest',inventory->(c.ordinal-1),
      'ordinal',c.ordinal,'coordinate',c.candidate->'coordinate')))
 THEN RETURN NULL; END IF;
 lines:=r.snapshot->'lines';
 IF jsonb_typeof(lines) IS DISTINCT FROM 'array' OR jsonb_array_length(lines)<>data_n
  OR (SELECT count(DISTINCT l->'row'->'ordinal') FROM jsonb_array_elements(lines) x(l))<>data_n
  OR jsonb_typeof(r.snapshot->'targets') IS DISTINCT FROM 'array'
 THEN RETURN NULL; END IF;
 SELECT count(DISTINCT l->'catalog'->>'productId') INTO target_n FROM jsonb_array_elements(lines) x(l);
 IF target_n<>jsonb_array_length(r.snapshot->'targets') OR EXISTS(SELECT 1 FROM jsonb_array_elements(lines) x(l) WHERE
   l->'unresolved' IS DISTINCT FROM '[]'::jsonb OR jsonb_typeof(l->'catalog') IS DISTINCT FROM 'object'
   OR NOT COALESCE(l->>'resolution' IN ('EXACT_STAGE_PROPOSAL','MANUAL_IDENTIFICATION','MANUAL_SUBSTITUTION'),false)
   OR jsonb_typeof(l->'quantityDecimal') IS DISTINCT FROM 'string' OR NOT COALESCE(m46.engineering_quantity(l->>'quantityDecimal'),false)
   OR jsonb_typeof(l->'unitLiteral') IS DISTINCT FROM 'string' OR NOT COALESCE(m46.engineering_unit(l->>'unitLiteral'),false)
   OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(r.snapshot->'targets') y(t) WHERE t->'match'=l->'catalog')
   OR NOT EXISTS(SELECT 1 FROM m46.extraction_candidate c WHERE c.run_id=rid AND c.candidate->>'row_kind' IN ('DATA','UNCLASSIFIED')
      AND l->'row'=jsonb_build_object('sourceDigest',source_digest,'candidateDigest',inventory->(c.ordinal-1),'ordinal',c.ordinal,'coordinate',c.candidate->'coordinate')
      AND l->'originGroupId'=COALESCE((SELECT to_jsonb(dm.group_id) FROM m46.duplicate_member dm WHERE dm.run_id=rid AND dm.plan_id=p.id AND dm.ordinal=c.ordinal),'null'::jsonb)))
 THEN RETURN NULL; END IF;
 SELECT jsonb_agg(jsonb_build_object('ordinal',l->'row'->'ordinal','rowRefDigest',m46.pdf_handoff_hash(l->'row'),
   'candidateDigest',l->'row'->'candidateDigest','originGroupId',l->'originGroupId',
   'productId',l->'catalog'->'productId','productRevisionId',l->'catalog'->'revisionId',
   'quantityDecimal',l->'quantityDecimal','unitLiteral',l->'unitLiteral',
   'origin',(retained->'origins'->((l->'row'->>'ordinal')::int-1))-'ordinal') ORDER BY (l->'row'->>'ordinal')::int)
 INTO output_lines FROM jsonb_array_elements(lines) x(l);
 RETURN output_lines;
END $$;

CREATE FUNCTION m46.pdf_handoff_material(a uuid,s uuid,av int,iq uuid,rid uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE perms jsonb; v int; er m46.extraction_run%ROWTYPE; z m46.extraction_result%ROWTYPE;
 r m46.technical_revision%ROWTYPE; h m46.technical_event%ROWTYPE; ap m46.technical_event%ROWTYPE; p m46.match_plan%ROWTYPE;
 output_lines jsonb; retained jsonb;
BEGIN
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR NOT COALESCE((perms->>'approve')::boolean,false) THEN RETURN jsonb_build_object('error','NOT_FOUND'); END IF;
 v:=(perms->>'inquiryVersion')::int;
 SELECT * INTO er FROM m46.extraction_run WHERE id=rid AND inquiry_id=iq;
 IF NOT FOUND OR er.profile<>'PDF-TEXT-1' THEN RETURN jsonb_build_object('error','NOT_FOUND'); END IF;
 SELECT * INTO r FROM m46.technical_revision WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 SELECT * INTO h FROM m46.technical_event WHERE run_id=rid ORDER BY seq DESC LIMIT 1;
 IF r.id IS NULL OR h.revision_id IS DISTINCT FROM r.id OR m46.engineering_status(r.id)<>'APPROVED' THEN RETURN jsonb_build_object('error','INVALID_STATE_TRANSITION'); END IF;
 IF NOT m46.pdf_engineering_fresh(rid,r.id,v,a) THEN RETURN jsonb_build_object('error','VERSION_CONFLICT'); END IF;
 SELECT * INTO ap FROM m46.technical_event WHERE run_id=rid AND revision_id=r.id AND action='APPROVE';
 SELECT * INTO p FROM m46.match_plan WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 SELECT * INTO z FROM m46.extraction_result WHERE run_id=rid;
 IF ap.id IS NULL OR ap.actor_id IS DISTINCT FROM a OR ap.auth_version<>av OR ap.inquiry_version<>v
  OR ap.revision_digest IS DISTINCT FROM r.digest OR ap.payload->>'kind' IS DISTINCT FROM 'APPROVE'
  OR ap.payload->'planId' IS DISTINCT FROM to_jsonb(p.id) OR ap.payload->>'revisionDigest' IS DISTINCT FROM encode(r.digest,'hex')
  OR p.id IS DISTINCT FROM r.plan_id OR p.inquiry_version<>v OR r.inquiry_version<>v OR r.responsible_engineer_id IS DISTINCT FROM a
  OR h.revision_digest IS DISTINCT FROM r.digest OR ap.seq>h.seq OR z.run_id IS NULL
  OR NOT m46.pdf_handoff_history_ok(rid,h.seq) OR NOT m46.pdf_handoff_source_ok(rid,iq)
  OR p.digest IS DISTINCT FROM sha256(convert_to(p.projection::text,'UTF8'))
  OR r.snapshot->>'sourcePlanDigest' IS DISTINCT FROM encode(sha256(convert_to((p.projection->'plan')::text,'UTF8')),'hex')
  OR r.snapshot->'blockingWarnings' IS DISTINCT FROM '[]'::jsonb OR m46.engineering_source_warnings(rid) IS DISTINCT FROM '[]'::jsonb
  OR m46.engineering_blocking(rid)<>0
 THEN RETURN jsonb_build_object('error','INVALID_STATE_TRANSITION'); END IF;
 retained:=m46.pdf_retained_extraction_material(rid,iq);
 IF retained IS NULL THEN RETURN jsonb_build_object('error','INVALID_STATE_TRANSITION'); END IF;
 output_lines:=m46.pdf_handoff_inventory(rid,er,z,p,r);
 IF output_lines IS NULL THEN RETURN jsonb_build_object('error','INVALID_STATE_TRANSITION'); END IF;
 RETURN jsonb_build_object('data',jsonb_build_object('schema','R1-013-pdf-technical-handoff-isolated-v1','scope','SINGLE_EXTRACTION_RUN',
  'wholeInquiryCoverage','NOT_ESTABLISHED','eligibleForQuote',false,'inquiryId',iq,'inquiryVersion',v,'runId',rid,'documentId',er.document_id,
  'source',jsonb_build_object('sha256',encode(er.sha,'hex'),'sizeBytes',er.size_bytes,'format','PDF','profile',er.profile,'policy',er.policy,
   'extractionDigest',encode(z.digest,'hex'),'candidateCount',z.candidate_count,'scanReceiptSha256',retained->'scanReceiptSha256',
   'manifestSha256',retained->'manifestSha256','rowOriginDigest',m46.pdf_handoff_hash(retained->'origins')),
  'planId',p.id,'planDigest',encode(p.digest,'hex'),'catalogDigest',m46.pdf_handoff_hash(jsonb_build_array(p.catalog_snapshot,r.snapshot->'targets')),
  'revisionId',r.id,'revisionNumber',r.number,'revisionDigest',encode(r.digest,'hex'),'approvalEventDigest',encode(ap.event_digest,'hex'),
  'eventHeadDigest',encode(h.event_digest,'hex'),'eventSequence',h.seq,'lines',output_lines));
END $$;

CREATE FUNCTION m46.pdf_handoff_final(a uuid,s uuid,av int,iq uuid,rid uuid,material jsonb) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE perms jsonb; v int; rev uuid; h m46.technical_event%ROWTYPE;
BEGIN
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR NOT COALESCE((perms->>'approve')::boolean,false) THEN RETURN false; END IF;
 v:=(perms->>'inquiryVersion')::int; rev:=(material->>'revisionId')::uuid;
 SELECT * INTO h FROM m46.technical_event WHERE run_id=rid ORDER BY seq DESC LIMIT 1;
 IF material->'inquiryVersion' IS DISTINCT FROM to_jsonb(v) OR h.revision_id IS DISTINCT FROM rev
  OR material->>'eventHeadDigest' IS DISTINCT FROM encode(h.event_digest,'hex') OR material->'eventSequence' IS DISTINCT FROM to_jsonb(h.seq)
  OR NOT m46.pdf_handoff_source_ok(rid,iq) OR NOT m46.pdf_engineering_fresh(rid,rev,v,a)
 THEN RETURN false; END IF;
 RETURN m46.engineering_permissions(a,s,av,iq) IS NOT DISTINCT FROM perms;
END $$;

CREATE FUNCTION m46.pdf_handoff_request_valid(expected int,cmd jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT COALESCE(expected BETWEEN 1 AND 128 AND octet_length(cmd::text)<=8192
  AND m46.engineering_keys(cmd,ARRAY['revisionId','revisionDigest','planId','eventHeadDigest','inquiryVersion'])
  AND m46.engineering_uuid(cmd->>'revisionId') AND m46.engineering_uuid(cmd->>'planId')
  AND jsonb_typeof(cmd->'revisionDigest')='string' AND cmd->>'revisionDigest' ~ '^[a-f0-9]{64}$'
  AND jsonb_typeof(cmd->'eventHeadDigest')='string' AND cmd->>'eventHeadDigest' ~ '^[a-f0-9]{64}$'
  AND jsonb_typeof(cmd->'inquiryVersion')='number' AND cmd->>'inquiryVersion' ~ '^[1-9][0-9]{0,8}$',false)
$$;

CREATE FUNCTION m46.pdf_issue_handoff(a uuid,s uuid,av int,iq uuid,rid uuid,req uuid,expected int,cmd jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE perms jsonb; h m46.technical_event%ROWTYPE; r m46.technical_revision%ROWTYPE; prior m46.pdf_technical_handoff%ROWTYPE;
 digest bytea; material jsonb; result jsonb; hid uuid; stamp timestamptz; receipt_hash text;
BEGIN
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR NOT COALESCE((perms->>'approve')::boolean,false) OR req IS NULL
  OR NOT EXISTS(SELECT 1 FROM m46.extraction_run x WHERE x.id=rid AND x.inquiry_id=iq AND x.profile='PDF-TEXT-1')
 THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','NOT_FOUND'); END IF;
 IF NOT m46.pdf_handoff_request_valid(expected,cmd) THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','VALIDATION_ERROR'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text||req::text,52));
 PERFORM pg_advisory_xact_lock(hashtextextended(rid::text,51));
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR NOT COALESCE((perms->>'approve')::boolean,false) THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','NOT_FOUND'); END IF;
 digest:=sha256(convert_to(jsonb_build_array(iq,rid,expected,cmd)::text,'UTF8'));
 SELECT * INTO prior FROM m46.pdf_technical_handoff WHERE actor_id=a AND request_id=req;
 IF FOUND AND (prior.run_id<>rid OR prior.inquiry_id<>iq OR prior.session_id<>s OR prior.auth_version<>av OR prior.request_digest<>digest)
 THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','IDEMPOTENCY_KEY_REUSED'); END IF;
 SELECT * INTO h FROM m46.technical_event WHERE run_id=rid ORDER BY seq DESC LIMIT 1;
 SELECT * INTO r FROM m46.technical_revision WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 IF h.seq IS DISTINCT FROM expected OR r.id IS DISTINCT FROM h.revision_id OR cmd->'revisionId' IS DISTINCT FROM to_jsonb(r.id)
  OR cmd->>'revisionDigest' IS DISTINCT FROM encode(r.digest,'hex') OR cmd->'planId' IS DISTINCT FROM to_jsonb(r.plan_id)
  OR cmd->>'eventHeadDigest' IS DISTINCT FROM encode(h.event_digest,'hex') OR cmd->'inquiryVersion' IS DISTINCT FROM perms->'inquiryVersion'
 THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','VERSION_CONFLICT'); END IF;
 IF NOT m46.pdf_handoff_source_ok(rid,iq) THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE',CASE WHEN prior.id IS NOT NULL THEN 'VERSION_CONFLICT' ELSE 'INVALID_STATE_TRANSITION' END); END IF;
 PERFORM m46.pdf_handoff_catalog_fence();
 result:=m46.pdf_handoff_material(a,s,av,iq,rid);
 IF result?'error' THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE',CASE WHEN prior.id IS NOT NULL AND result->>'error'<>'NOT_FOUND' THEN 'VERSION_CONFLICT' ELSE result->>'error' END); END IF;
 material:=result->'data';
 IF NOT m46.pdf_handoff_final(a,s,av,iq,rid,material) THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','VERSION_CONFLICT'); END IF;
 IF prior.id IS NOT NULL THEN
  IF prior.event_head_digest IS DISTINCT FROM h.event_digest OR prior.revision_digest IS DISTINCT FROM r.digest
   OR (prior.receipt-'handoffId'-'issuedAt'-'handoffDigest') IS DISTINCT FROM material
   OR encode(prior.receipt_digest,'hex') IS DISTINCT FROM m46.pdf_handoff_hash(prior.receipt-'handoffDigest')
  THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','VERSION_CONFLICT'); END IF;
  result:=prior.receipt;
 ELSE
  IF EXISTS(SELECT 1 FROM m46.pdf_technical_handoff x WHERE x.run_id=rid AND x.event_head_digest=h.event_digest)
   THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','VERSION_CONFLICT'); END IF;
  hid:=gen_random_uuid(); stamp:=date_trunc('milliseconds',clock_timestamp());
  result:=material||jsonb_build_object('handoffId',hid,'issuedAt',m46.engineering_time(stamp));
  receipt_hash:=m46.pdf_handoff_hash(result); result:=result||jsonb_build_object('handoffDigest',receipt_hash);
  IF octet_length(result::text)>2097152 THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','INVALID_STATE_TRANSITION'); END IF;
  INSERT INTO m46.pdf_technical_handoff(id,run_id,inquiry_id,document_id,plan_id,revision_id,revision_digest,approval_event_digest,event_head_digest,event_sequence,
   inquiry_version,actor_id,session_id,auth_version,request_id,request_digest,issued_at,receipt,receipt_digest)
  VALUES(hid,rid,iq,(material->>'documentId')::uuid,r.plan_id,r.id,r.digest,decode(material->>'approvalEventDigest','hex'),h.event_digest,h.seq,
   (material->>'inquiryVersion')::int,a,s,av,req,digest,stamp,result,decode(receipt_hash,'hex'));
 END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,req,rid,'HANDOFF_ISSUE','OK');
 IF NOT m46.pdf_handoff_final(a,s,av,iq,rid,material) THEN RAISE EXCEPTION 'M46_HANDOFF_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('data',result);
END $$;

CREATE FUNCTION m46.pdf_read_handoff(a uuid,s uuid,av int,iq uuid,rid uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE perms jsonb; h m46.technical_event%ROWTYPE; prior m46.pdf_technical_handoff%ROWTYPE; material jsonb; result jsonb;
BEGIN
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR NOT COALESCE((perms->>'approve')::boolean,false) OR NOT EXISTS(SELECT 1 FROM m46.extraction_run x WHERE x.id=rid AND x.inquiry_id=iq AND x.profile='PDF-TEXT-1')
 THEN RETURN m46.spec_denial(a,NULL,rid,'HANDOFF_READ','NOT_FOUND'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(rid::text,51));
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR NOT COALESCE((perms->>'approve')::boolean,false) THEN RETURN m46.spec_denial(a,NULL,rid,'HANDOFF_READ','NOT_FOUND'); END IF;
 SELECT * INTO h FROM m46.technical_event WHERE run_id=rid ORDER BY seq DESC LIMIT 1;
 SELECT * INTO prior FROM m46.pdf_technical_handoff WHERE run_id=rid AND inquiry_id=iq AND event_head_digest=h.event_digest;
 IF NOT FOUND OR prior.actor_id IS DISTINCT FROM a OR prior.auth_version<>av THEN RETURN m46.spec_denial(a,NULL,rid,'HANDOFF_READ','NOT_FOUND'); END IF;
 IF NOT m46.pdf_handoff_source_ok(rid,iq) THEN RETURN m46.spec_denial(a,NULL,rid,'HANDOFF_READ','NOT_FOUND'); END IF;
 PERFORM m46.pdf_handoff_catalog_fence();
 result:=m46.pdf_handoff_material(a,s,av,iq,rid);
 IF result?'error' THEN RETURN m46.spec_denial(a,NULL,rid,'HANDOFF_READ','NOT_FOUND'); END IF;
 material:=result->'data';
 IF (prior.receipt-'handoffId'-'issuedAt'-'handoffDigest') IS DISTINCT FROM material
  OR encode(prior.receipt_digest,'hex') IS DISTINCT FROM m46.pdf_handoff_hash(prior.receipt-'handoffDigest')
  OR NOT m46.pdf_handoff_final(a,s,av,iq,rid,material) THEN RETURN m46.spec_denial(a,NULL,rid,'HANDOFF_READ','NOT_FOUND'); END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,gen_random_uuid(),rid,'HANDOFF_READ','OK');
 IF NOT m46.pdf_handoff_final(a,s,av,iq,rid,material) THEN RAISE EXCEPTION 'M46_HANDOFF_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('data',prior.receipt);
END $$;


-- All public API commands use exact staff scoped definers; these helpers
-- remain restricted to the established persistence NOLOGIN role.
DO $$ DECLARE f record; BEGIN
 FOR f IN SELECT oid::regprocedure AS sig FROM pg_proc WHERE pronamespace='m46'::regnamespace
  AND (proname LIKE 'pdf_handoff_%' OR proname IN ('pdf_issue_handoff','pdf_read_handoff','pdf_match_context','pdf_match_projection_ok','pdf_append_match_plan',
   'pdf_read_match_plan','pdf_read_match_candidates','pdf_engineering_context','pdf_engineering_fresh','pdf_engineering_summary','pdf_append_technical_command','pdf_read_engineering'))
  AND proname<>'pdf_handoff_catalog_fence'
 LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO stdu_m46_persistence_owner',f.sig);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,stdu_runtime,stdu_m46_processor,stdu_scan_worker,stdu_m46_verifier,stdu_m46_pdf_processor,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor',f.sig);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION m46.pdf_match_context(uuid,uuid,int,uuid,uuid,uuid,jsonb),m46.pdf_append_match_plan(uuid,uuid,int,uuid,uuid,uuid,jsonb,jsonb,jsonb),
 m46.pdf_read_match_plan(uuid,uuid,int,uuid,uuid,uuid,text,int,text,int),m46.pdf_read_match_candidates(uuid,uuid,int,uuid,uuid,uuid,int,uuid,int),
 m46.pdf_engineering_context(uuid,uuid,int,uuid,uuid,uuid,int,jsonb),m46.pdf_append_technical_command(uuid,uuid,int,uuid,uuid,uuid,int,jsonb,jsonb),
 m46.pdf_read_engineering(uuid,uuid,int,uuid,uuid,text,uuid,uuid,int,int,uuid,uuid),
 m46.pdf_issue_handoff(uuid,uuid,int,uuid,uuid,uuid,int,jsonb),m46.pdf_read_handoff(uuid,uuid,int,uuid,uuid) TO stdu_runtime;
COMMIT;
