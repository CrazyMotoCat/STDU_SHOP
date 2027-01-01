-- M4.6.5: isolated per-run technical-only handoff. No M5 or quote readiness,
-- original opening, ordinary Prisma migration or positive profile enablement.
-- Independent of optional 06 PDF dry proof; install after isolated 01--05.
BEGIN;
DO $$ BEGIN
 IF current_database()<>'stdu_m46_isolated' OR current_setting('stdu.m46_isolated',true) IS DISTINCT FROM 'reviewed-synthetic'
  OR current_user<>'postgres' OR session_user<>'postgres'
 THEN RAISE EXCEPTION 'M46_ISOLATED_DATABASE_REQUIRED'; END IF;
END $$;
CREATE TABLE m46.technical_handoff(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), run_id uuid NOT NULL REFERENCES m46.extraction_result(run_id),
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
 CHECK(COALESCE(receipt->>'schema'='R1-013-technical-handoff-isolated-v1' AND receipt->>'scope'='SINGLE_EXTRACTION_RUN'
   AND receipt->>'wholeInquiryCoverage'='NOT_ESTABLISHED' AND receipt->'eligibleForQuote'='false'::jsonb
   AND receipt->>'handoffId'=id::text AND receipt->>'runId'=run_id::text AND receipt->>'inquiryId'=inquiry_id::text
   AND receipt->>'documentId'=document_id::text AND receipt->>'planId'=plan_id::text AND receipt->>'revisionId'=revision_id::text
   AND receipt->>'revisionDigest'=encode(revision_digest,'hex') AND receipt->>'approvalEventDigest'=encode(approval_event_digest,'hex')
   AND receipt->>'eventHeadDigest'=encode(event_head_digest,'hex') AND receipt->'eventSequence'=to_jsonb(event_sequence)
   AND receipt->'inquiryVersion'=to_jsonb(inquiry_version) AND receipt->>'handoffDigest'=encode(receipt_digest,'hex'),false))
);
CREATE TRIGGER technical_handoff_immutable BEFORE UPDATE OR DELETE ON m46.technical_handoff FOR EACH ROW EXECUTE FUNCTION public.reject_immutable_history();
CREATE TRIGGER technical_handoff_no_truncate BEFORE TRUNCATE ON m46.technical_handoff FOR EACH STATEMENT EXECUTE FUNCTION public.reject_immutable_truncate();
REVOKE ALL ON TABLE m46.technical_handoff FROM PUBLIC,stdu_runtime,stdu_m46_processor,stdu_scan_worker,stdu_m46_verifier;
GRANT SELECT,INSERT ON m46.technical_handoff TO stdu_m46_persistence_owner;
ALTER TABLE m46.spec_workflow_event DROP CONSTRAINT spec_workflow_event_operation_check,
 ADD CONSTRAINT spec_workflow_event_operation_check CHECK(operation IN ('LIST','READ','START','CANCEL','PLAN','DECISION','GROUP','ENGINEERING_READ','ENGINEERING_COMMAND','ENGINEERING_APPROVE','HANDOFF_ISSUE','HANDOFF_READ'));
-- Historical scan identity only, not current scanner admission. Column UPDATE
-- on id is PostgreSQL's row-lock privilege; no handoff function mutates these.
GRANT SELECT(id,source_document_id,source_storage_key,source_sha256,source_size_bytes,status,failure_code,version,
 completed_job_version,finalize_fingerprint,engine_version,completed_at) ON public.inquiry_source_document_scan_job TO stdu_m46_persistence_owner;
GRANT UPDATE(id) ON public.inquiry_source_document_scan_job,public.inquiry_source_document TO stdu_m46_persistence_owner;

-- Current candidate inventory includes newly published or newly active same-SKU
-- products, not just existing rows which FOR SHARE can see. Fence the exact
-- isolated catalogue/audit tables through commit before reading catalogue facts.
-- The migration owner owns this parameterless, static lock-only capability;
-- avoid broad table-level UPDATE grants on the established persistence owner.
CREATE FUNCTION m46.handoff_catalog_fence() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='1700ms' AS $$
BEGIN
 IF current_database()<>'stdu_m46_isolated' OR session_user<>'stdu_runtime'
 THEN RAISE EXCEPTION 'M46_HANDOFF_FENCE_REFUSED' USING ERRCODE='42501'; END IF;
 LOCK TABLE public.brand,public.catalog_product,public.catalog_product_revision,public.audit_event IN SHARE MODE;
END $$;
REVOKE ALL ON FUNCTION m46.handoff_catalog_fence() FROM PUBLIC,stdu_runtime,stdu_m46_processor,stdu_scan_worker,stdu_m46_verifier;
GRANT EXECUTE ON FUNCTION m46.handoff_catalog_fence() TO stdu_m46_persistence_owner;

-- Match the existing canonicalDigest for known persisted JSON keys, integer
-- numbers and literal strings. No authority follows from hash equality.
CREATE FUNCTION m46.handoff_canonical(j jsonb,d int DEFAULT 0) RETURNS text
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
  SELECT '['||COALESCE(string_agg(m46.handoff_canonical(v,d+1),',' ORDER BY o),'')||']' INTO result
   FROM jsonb_array_elements(j) WITH ORDINALITY AS x(v,o);
 WHEN 'object' THEN
  SELECT count(*) INTO n FROM jsonb_each(j);
  IF n>64 OR EXISTS(SELECT 1 FROM jsonb_each(j) x(k,v) WHERE k COLLATE "C" !~ '^[A-Za-z0-9_]{1,128}$')
   THEN RAISE EXCEPTION 'M46_HANDOFF_CANONICAL_KEYS'; END IF;
  SELECT '{'||COALESCE(string_agg(to_jsonb(k)::text||':'||m46.handoff_canonical(v,d+1),',' ORDER BY k COLLATE "C"),'')||'}' INTO result
   FROM jsonb_each(j) x(k,v);
 ELSE RAISE EXCEPTION 'M46_HANDOFF_CANONICAL_SHAPE';
 END CASE;
 RETURN result;
END $$;
CREATE FUNCTION m46.handoff_hash(j jsonb) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
 SELECT encode(sha256(convert_to(m46.handoff_canonical(j),'UTF8')),'hex')
$$;

-- The durable completed extraction is the historical source of authority for
-- provenance. Never call qualified_source, issue a grant or reopen bytes, and
-- do not require a live scanner/signature heartbeat for a retained result.
-- Lock current scan job THEN original metadata, the scanner's existing order.
CREATE FUNCTION m46.handoff_source_ok(rid uuid,iq uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r m46.extraction_run%ROWTYPE;
BEGIN
 SELECT * INTO r FROM m46.extraction_run WHERE id=rid AND inquiry_id=iq;
 IF NOT FOUND OR r.mime<>'text/csv' OR r.profile<>'CSV-ASCII-1' OR r.policy<>'spec-processing-v1' THEN RETURN false; END IF;
 PERFORM 1 FROM public.inquiry_source_document_scan_job j WHERE j.id=r.job_id AND j.source_document_id=r.document_id
  AND j.status='COMPLETE' AND j.failure_code IS NULL AND j.engine_version='ClamAV 1.4.7'
  AND j.completed_job_version=r.job_version AND j.version=j.completed_job_version+1
  AND j.finalize_fingerprint=r.scan_fingerprint AND j.source_sha256=r.sha AND j.source_size_bytes=r.size_bytes
  AND j.completed_at IS NOT NULL AND j.completed_at<=r.created_at FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM public.inquiry_source_document src JOIN m46.processing_grant g ON g.id=r.grant_id
  JOIN public.inquiry_source_document_scan_job j ON j.id=r.job_id
  WHERE src.id=r.document_id AND src.inquiry_id=iq AND src.safety_state='CLEAN' AND src.detected_mime_type=r.mime
  AND src.sha256=r.sha AND src.size_bytes=r.size_bytes AND src.storage_key=j.source_storage_key
  AND g.state='COMPLETE' AND g.purpose='EXTRACT_SPECIFICATION' AND g.policy=r.policy AND g.inquiry_id=iq
  AND g.document_id=r.document_id AND g.job_id=r.job_id AND g.job_version=r.job_version AND g.scan_fingerprint=r.scan_fingerprint
  AND g.source_key=src.storage_key AND g.sha=r.sha AND g.size_bytes=r.size_bytes AND g.mime=r.mime AND g.actor_id=r.actor_id FOR SHARE OF src;
 RETURN FOUND;
END $$;

-- Recheck the exact append-only event chain and retained revision identities.
-- A hash is never interpreted as an approval by itself.
CREATE FUNCTION m46.handoff_history_ok(rid uuid,head_seq int) RETURNS boolean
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

-- Independently exercise and recompute actual retained row inventory. Private
-- projection only; it cannot establish source safety, approval, role or grant.
CREATE FUNCTION m46.handoff_inventory(rid uuid,er m46.extraction_run,z m46.extraction_result,p m46.match_plan,r m46.technical_revision) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE inventory jsonb; all_candidates jsonb; raw_text text; source_ref jsonb; source_digest text; lines jsonb; output_lines jsonb;
 n int; data_n int; valid boolean; target_n int;
BEGIN
 SELECT count(*)::int,count(*) FILTER(WHERE c.candidate->>'row_kind' IN ('DATA','UNCLASSIFIED'))::int,
  bool_and(c.digest=sha256(convert_to(c.candidate::text,'UTF8')) AND c.candidate->'ordinal'=to_jsonb(c.ordinal)),
  jsonb_agg(c.candidate ORDER BY c.ordinal),jsonb_agg(m46.handoff_hash(c.candidate) ORDER BY c.ordinal),
  string_agg(c.candidate->>'original_text','' ORDER BY c.ordinal)
 INTO n,data_n,valid,all_candidates,inventory,raw_text FROM m46.extraction_candidate c WHERE c.run_id=rid;
 IF n IS DISTINCT FROM z.candidate_count OR n NOT BETWEEN 1 AND 2048 OR data_n NOT BETWEEN 1 AND n OR valid IS DISTINCT FROM true
  OR z.header->'original' IS DISTINCT FROM jsonb_build_object('sha256',encode(er.sha,'hex'),'size_bytes',er.size_bytes,'format','CSV')
  OR z.digest IS DISTINCT FROM sha256(convert_to((z.header||jsonb_build_object('candidates',all_candidates))::text,'UTF8'))
  OR octet_length(convert_to(raw_text,'UTF8')) IS DISTINCT FROM er.size_bytes OR sha256(convert_to(raw_text,'UTF8')) IS DISTINCT FROM er.sha
 THEN RETURN NULL; END IF;
 source_ref:=jsonb_build_object('fixtureId',rid,'extraction',z.header,'candidateCount',n,'candidateInventoryDigest',m46.handoff_hash(inventory));
 source_digest:=m46.handoff_hash(source_ref);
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
 SELECT jsonb_agg(jsonb_build_object('ordinal',l->'row'->'ordinal','rowRefDigest',m46.handoff_hash(l->'row'),
   'candidateDigest',l->'row'->'candidateDigest','originGroupId',l->'originGroupId',
   'productId',l->'catalog'->'productId','productRevisionId',l->'catalog'->'revisionId',
   'quantityDecimal',l->'quantityDecimal','unitLiteral',l->'unitLiteral') ORDER BY (l->'row'->>'ordinal')::int)
 INTO output_lines FROM jsonb_array_elements(lines) x(l);
 RETURN output_lines;
END $$;

-- Authoritative read of a current approved head, under the same run lock as
-- matching/review. Reconstruct the persisted source, full row inventory and
-- opaque digests without returning raw rows, notes, assignments or credentials.
CREATE FUNCTION m46.handoff_material(a uuid,s uuid,av int,iq uuid,rid uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE perms jsonb; v int; er m46.extraction_run%ROWTYPE; z m46.extraction_result%ROWTYPE;
 r m46.technical_revision%ROWTYPE; h m46.technical_event%ROWTYPE; ap m46.technical_event%ROWTYPE; p m46.match_plan%ROWTYPE;
 output_lines jsonb;
BEGIN
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR NOT COALESCE((perms->>'approve')::boolean,false) THEN RETURN jsonb_build_object('error','NOT_FOUND'); END IF;
 v:=(perms->>'inquiryVersion')::int;
 SELECT * INTO er FROM m46.extraction_run WHERE id=rid AND inquiry_id=iq;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','NOT_FOUND'); END IF;
 SELECT * INTO r FROM m46.technical_revision WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 SELECT * INTO h FROM m46.technical_event WHERE run_id=rid ORDER BY seq DESC LIMIT 1;
 IF r.id IS NULL OR h.revision_id IS DISTINCT FROM r.id OR m46.engineering_status(r.id)<>'APPROVED' THEN RETURN jsonb_build_object('error','INVALID_STATE_TRANSITION'); END IF;
 IF NOT m46.engineering_fresh(rid,r.id,v,a) THEN RETURN jsonb_build_object('error','VERSION_CONFLICT'); END IF;
 SELECT * INTO ap FROM m46.technical_event WHERE run_id=rid AND revision_id=r.id AND action='APPROVE';
 SELECT * INTO p FROM m46.match_plan WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 SELECT * INTO z FROM m46.extraction_result WHERE run_id=rid;
 IF ap.id IS NULL OR ap.actor_id IS DISTINCT FROM a OR ap.auth_version<>av OR ap.inquiry_version<>v
  OR ap.revision_digest IS DISTINCT FROM r.digest OR ap.payload->>'kind' IS DISTINCT FROM 'APPROVE'
  OR ap.payload->'planId' IS DISTINCT FROM to_jsonb(p.id) OR ap.payload->>'revisionDigest' IS DISTINCT FROM encode(r.digest,'hex')
  OR p.id IS DISTINCT FROM r.plan_id OR p.inquiry_version<>v OR r.inquiry_version<>v OR r.responsible_engineer_id IS DISTINCT FROM a
  OR h.revision_digest IS DISTINCT FROM r.digest OR ap.seq>h.seq OR z.run_id IS NULL
  OR NOT m46.handoff_history_ok(rid,h.seq) OR NOT m46.handoff_source_ok(rid,iq)
  OR p.digest IS DISTINCT FROM sha256(convert_to(p.projection::text,'UTF8'))
  OR r.snapshot->>'sourcePlanDigest' IS DISTINCT FROM encode(sha256(convert_to((p.projection->'plan')::text,'UTF8')),'hex')
  OR r.snapshot->'blockingWarnings' IS DISTINCT FROM '[]'::jsonb OR m46.engineering_source_warnings(rid) IS DISTINCT FROM '[]'::jsonb
  OR m46.engineering_blocking(rid)<>0
 THEN RETURN jsonb_build_object('error','INVALID_STATE_TRANSITION'); END IF;
 output_lines:=m46.handoff_inventory(rid,er,z,p,r);
 IF output_lines IS NULL THEN RETURN jsonb_build_object('error','INVALID_STATE_TRANSITION'); END IF;
 RETURN jsonb_build_object('data',jsonb_build_object('schema','R1-013-technical-handoff-isolated-v1','scope','SINGLE_EXTRACTION_RUN',
  'wholeInquiryCoverage','NOT_ESTABLISHED','eligibleForQuote',false,'inquiryId',iq,'inquiryVersion',v,'runId',rid,'documentId',er.document_id,
  'source',jsonb_build_object('sha256',encode(er.sha,'hex'),'sizeBytes',er.size_bytes,'format','CSV','profile',er.profile,'policy',er.policy,
   'extractionDigest',encode(z.digest,'hex'),'candidateCount',z.candidate_count),
  'planId',p.id,'planDigest',encode(p.digest,'hex'),'catalogDigest',m46.handoff_hash(jsonb_build_array(p.catalog_snapshot,r.snapshot->'targets')),
  'revisionId',r.id,'revisionNumber',r.number,'revisionDigest',encode(r.digest,'hex'),'approvalEventDigest',encode(ap.event_digest,'hex'),
  'eventHeadDigest',encode(h.event_digest,'hex'),'eventSequence',h.seq,'lines',output_lines));
END $$;

-- Small post-wait guard. Both immutable history and source rows are still
-- fenced by the transaction's run/row locks; verify live catalogue and scope
-- again AFTER potentially blocking receipt/audit inserts. Any lost authority
-- rolls back the transaction instead of leaving a stale success receipt.
CREATE FUNCTION m46.handoff_final(a uuid,s uuid,av int,iq uuid,rid uuid,material jsonb) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE perms jsonb; v int; rev uuid; h m46.technical_event%ROWTYPE;
BEGIN
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR NOT COALESCE((perms->>'approve')::boolean,false) THEN RETURN false; END IF;
 v:=(perms->>'inquiryVersion')::int; rev:=(material->>'revisionId')::uuid;
 SELECT * INTO h FROM m46.technical_event WHERE run_id=rid ORDER BY seq DESC LIMIT 1;
 IF material->'inquiryVersion' IS DISTINCT FROM to_jsonb(v) OR h.revision_id IS DISTINCT FROM rev
  OR material->>'eventHeadDigest' IS DISTINCT FROM encode(h.event_digest,'hex') OR material->'eventSequence' IS DISTINCT FROM to_jsonb(h.seq)
  OR NOT m46.handoff_source_ok(rid,iq) OR NOT m46.engineering_fresh(rid,rev,v,a)
 THEN RETURN false; END IF;
 RETURN m46.engineering_permissions(a,s,av,iq) IS NOT DISTINCT FROM perms;
END $$;

CREATE FUNCTION m46.handoff_request_valid(expected int,cmd jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT COALESCE(expected BETWEEN 1 AND 128 AND octet_length(cmd::text)<=8192
  AND m46.engineering_keys(cmd,ARRAY['revisionId','revisionDigest','planId','eventHeadDigest','inquiryVersion'])
  AND m46.engineering_uuid(cmd->>'revisionId') AND m46.engineering_uuid(cmd->>'planId')
  AND jsonb_typeof(cmd->'revisionDigest')='string' AND cmd->>'revisionDigest' ~ '^[a-f0-9]{64}$'
  AND jsonb_typeof(cmd->'eventHeadDigest')='string' AND cmd->>'eventHeadDigest' ~ '^[a-f0-9]{64}$'
  AND jsonb_typeof(cmd->'inquiryVersion')='number' AND cmd->>'inquiryVersion' ~ '^[1-9][0-9]{0,8}$',false)
$$;

CREATE FUNCTION m46.issue_handoff(a uuid,s uuid,av int,iq uuid,rid uuid,req uuid,expected int,cmd jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE perms jsonb; h m46.technical_event%ROWTYPE; r m46.technical_revision%ROWTYPE; prior m46.technical_handoff%ROWTYPE;
 digest bytea; material jsonb; result jsonb; hid uuid; stamp timestamptz; receipt_hash text;
BEGIN
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR NOT COALESCE((perms->>'approve')::boolean,false) OR req IS NULL
  OR NOT EXISTS(SELECT 1 FROM m46.extraction_run x WHERE x.id=rid AND x.inquiry_id=iq)
 THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','NOT_FOUND'); END IF;
 IF NOT m46.handoff_request_valid(expected,cmd) THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','VALIDATION_ERROR'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text||req::text,52));
 PERFORM pg_advisory_xact_lock(hashtextextended(rid::text,51));
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR NOT COALESCE((perms->>'approve')::boolean,false) THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','NOT_FOUND'); END IF;
 digest:=sha256(convert_to(jsonb_build_array(iq,rid,expected,cmd)::text,'UTF8'));
 SELECT * INTO prior FROM m46.technical_handoff WHERE actor_id=a AND request_id=req;
 IF FOUND AND (prior.run_id<>rid OR prior.inquiry_id<>iq OR prior.session_id<>s OR prior.auth_version<>av OR prior.request_digest<>digest)
 THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','IDEMPOTENCY_KEY_REUSED'); END IF;
 SELECT * INTO h FROM m46.technical_event WHERE run_id=rid ORDER BY seq DESC LIMIT 1;
 SELECT * INTO r FROM m46.technical_revision WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 IF h.seq IS DISTINCT FROM expected OR r.id IS DISTINCT FROM h.revision_id OR cmd->'revisionId' IS DISTINCT FROM to_jsonb(r.id)
  OR cmd->>'revisionDigest' IS DISTINCT FROM encode(r.digest,'hex') OR cmd->'planId' IS DISTINCT FROM to_jsonb(r.plan_id)
  OR cmd->>'eventHeadDigest' IS DISTINCT FROM encode(h.event_digest,'hex') OR cmd->'inquiryVersion' IS DISTINCT FROM perms->'inquiryVersion'
 THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','VERSION_CONFLICT'); END IF;
 IF NOT m46.handoff_source_ok(rid,iq) THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE',CASE WHEN prior.id IS NOT NULL THEN 'VERSION_CONFLICT' ELSE 'INVALID_STATE_TRANSITION' END); END IF;
 PERFORM m46.handoff_catalog_fence();
 result:=m46.handoff_material(a,s,av,iq,rid);
 IF result?'error' THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE',CASE WHEN prior.id IS NOT NULL AND result->>'error'<>'NOT_FOUND' THEN 'VERSION_CONFLICT' ELSE result->>'error' END); END IF;
 material:=result->'data';
 IF NOT m46.handoff_final(a,s,av,iq,rid,material) THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','VERSION_CONFLICT'); END IF;
 IF prior.id IS NOT NULL THEN
  IF prior.event_head_digest IS DISTINCT FROM h.event_digest OR prior.revision_digest IS DISTINCT FROM r.digest
   OR (prior.receipt-'handoffId'-'issuedAt'-'handoffDigest') IS DISTINCT FROM material
   OR encode(prior.receipt_digest,'hex') IS DISTINCT FROM m46.handoff_hash(prior.receipt-'handoffDigest')
  THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','VERSION_CONFLICT'); END IF;
  result:=prior.receipt;
 ELSE
  IF EXISTS(SELECT 1 FROM m46.technical_handoff x WHERE x.run_id=rid AND x.event_head_digest=h.event_digest)
   THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','VERSION_CONFLICT'); END IF;
  hid:=gen_random_uuid(); stamp:=date_trunc('milliseconds',clock_timestamp());
  result:=material||jsonb_build_object('handoffId',hid,'issuedAt',m46.engineering_time(stamp));
  receipt_hash:=m46.handoff_hash(result); result:=result||jsonb_build_object('handoffDigest',receipt_hash);
  IF octet_length(result::text)>2097152 THEN RETURN m46.spec_denial(a,req,rid,'HANDOFF_ISSUE','INVALID_STATE_TRANSITION'); END IF;
  INSERT INTO m46.technical_handoff(id,run_id,inquiry_id,document_id,plan_id,revision_id,revision_digest,approval_event_digest,event_head_digest,event_sequence,
   inquiry_version,actor_id,session_id,auth_version,request_id,request_digest,issued_at,receipt,receipt_digest)
  VALUES(hid,rid,iq,(material->>'documentId')::uuid,r.plan_id,r.id,r.digest,decode(material->>'approvalEventDigest','hex'),h.event_digest,h.seq,
   (material->>'inquiryVersion')::int,a,s,av,req,digest,stamp,result,decode(receipt_hash,'hex'));
 END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,req,rid,'HANDOFF_ISSUE','OK');
 IF NOT m46.handoff_final(a,s,av,iq,rid,material) THEN RAISE EXCEPTION 'M46_HANDOFF_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('data',result);
END $$;

CREATE FUNCTION m46.read_handoff(a uuid,s uuid,av int,iq uuid,rid uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE perms jsonb; h m46.technical_event%ROWTYPE; prior m46.technical_handoff%ROWTYPE; material jsonb; result jsonb;
BEGIN
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR NOT COALESCE((perms->>'approve')::boolean,false) OR NOT EXISTS(SELECT 1 FROM m46.extraction_run x WHERE x.id=rid AND x.inquiry_id=iq)
 THEN RETURN m46.spec_denial(a,NULL,rid,'HANDOFF_READ','NOT_FOUND'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(rid::text,51));
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR NOT COALESCE((perms->>'approve')::boolean,false) THEN RETURN m46.spec_denial(a,NULL,rid,'HANDOFF_READ','NOT_FOUND'); END IF;
 SELECT * INTO h FROM m46.technical_event WHERE run_id=rid ORDER BY seq DESC LIMIT 1;
 SELECT * INTO prior FROM m46.technical_handoff WHERE run_id=rid AND inquiry_id=iq AND event_head_digest=h.event_digest;
 IF NOT FOUND OR prior.actor_id IS DISTINCT FROM a OR prior.auth_version<>av THEN RETURN m46.spec_denial(a,NULL,rid,'HANDOFF_READ','NOT_FOUND'); END IF;
 IF NOT m46.handoff_source_ok(rid,iq) THEN RETURN m46.spec_denial(a,NULL,rid,'HANDOFF_READ','NOT_FOUND'); END IF;
 PERFORM m46.handoff_catalog_fence();
 result:=m46.handoff_material(a,s,av,iq,rid);
 IF result?'error' THEN RETURN m46.spec_denial(a,NULL,rid,'HANDOFF_READ','NOT_FOUND'); END IF;
 material:=result->'data';
 IF (prior.receipt-'handoffId'-'issuedAt'-'handoffDigest') IS DISTINCT FROM material
  OR encode(prior.receipt_digest,'hex') IS DISTINCT FROM m46.handoff_hash(prior.receipt-'handoffDigest')
  OR NOT m46.handoff_final(a,s,av,iq,rid,material) THEN RETURN m46.spec_denial(a,NULL,rid,'HANDOFF_READ','NOT_FOUND'); END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,gen_random_uuid(),rid,'HANDOFF_READ','OK');
 IF NOT m46.handoff_final(a,s,av,iq,rid,material) THEN RAISE EXCEPTION 'M46_HANDOFF_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('data',prior.receipt);
END $$;

-- All helpers remain private to the established restricted NOLOGIN owner.
DO $$ DECLARE f record;
BEGIN
 FOR f IN SELECT oid::regprocedure AS sig FROM pg_proc WHERE pronamespace='m46'::regnamespace
 AND (proname LIKE 'handoff_%' OR proname IN ('issue_handoff','read_handoff')) AND proname<>'handoff_catalog_fence' LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO stdu_m46_persistence_owner',f.sig);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,stdu_runtime,stdu_m46_processor,stdu_scan_worker,stdu_m46_verifier',f.sig);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION m46.issue_handoff(uuid,uuid,int,uuid,uuid,uuid,int,jsonb),m46.read_handoff(uuid,uuid,int,uuid,uuid) TO stdu_runtime;
COMMIT;
