-- R1-011: isolated-only sealed PDF-TEXT-1 processing and immutable extraction.
-- Installs after positive 08, never upgrades dry evidence, no production migration.
BEGIN;
DO $$ BEGIN
 IF current_database()<>'stdu_m46_isolated' OR session_user<>'postgres' OR current_user<>'postgres'
  OR current_setting('stdu.m46_isolated',true) IS DISTINCT FROM 'reviewed-synthetic'
  OR current_setting('stdu.m46_pdf_positive',true) IS DISTINCT FROM 'sealed-synthetic-v1'
  OR current_setting('stdu.m46_pdf_extraction',true) IS DISTINCT FROM 'sealed-synthetic-v1'
  OR to_regclass('m46.pdf_positive_qualified_source') IS NULL OR to_regclass('m46.pdf_dry_corpus') IS NOT NULL
  OR to_regclass('m46.technical_handoff') IS NOT NULL OR to_regclass('m46.pdf_extraction_binding') IS NOT NULL
  OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('stdu_m46_pdf_processing_owner','stdu_m46_pdf_processor','stdu_m46_pdf_processor_test'))
  OR EXISTS(SELECT 1 FROM public.inquiry_source_document) OR EXISTS(SELECT 1 FROM m46.processing_grant)
  OR EXISTS(SELECT 1 FROM m46.extraction_run) OR EXISTS(SELECT 1 FROM m46.pdf_positive_receipt)
 THEN RAISE EXCEPTION 'M46_PDF_EXTRACTION_INSTALLATION_REFUSED'; END IF;
END $$;
CREATE ROLE stdu_m46_pdf_processing_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stdu_m46_pdf_processor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public,m46 TO stdu_m46_pdf_processing_owner;
GRANT USAGE ON SCHEMA m46 TO stdu_m46_pdf_processor;
GRANT SELECT ON public.staff_user,public.staff_session,public.inquiry,public.role,public.user_role,public.role_permission,public.permission TO stdu_m46_pdf_processing_owner;
GRANT UPDATE(id) ON public.staff_user,public.staff_session,public.inquiry TO stdu_m46_pdf_processing_owner;
GRANT EXECUTE ON FUNCTION m46.actor_scope(uuid,uuid,int,uuid),m46.extraction_read_scope(uuid,uuid,int,uuid),m46.spec_denial(uuid,uuid,uuid,text,text) TO stdu_m46_pdf_processing_owner;
GRANT SELECT,INSERT ON m46.processing_grant,m46.extraction_run,m46.extraction_result,m46.extraction_candidate,m46.cancel_extraction_command TO stdu_m46_pdf_processing_owner;
GRANT UPDATE(state,token_hash) ON m46.processing_grant TO stdu_m46_pdf_processing_owner;
GRANT INSERT ON m46.access_event,m46.extraction_access_event,m46.spec_workflow_event TO stdu_m46_pdf_processing_owner;
GRANT USAGE ON SEQUENCE m46.access_event_id_seq TO stdu_m46_pdf_processing_owner;
GRANT SELECT ON m46.pdf_positive_expected_stream TO stdu_m46_pdf_processing_owner;
GRANT EXECUTE ON FUNCTION m46.pdf_positive_canonical(jsonb,integer),m46.pdf_positive_must(boolean) TO stdu_m46_pdf_processing_owner;
-- Common immutable domain and exact unchanged CSV arm; PDF arm sealed only.
ALTER TABLE m46.processing_grant ADD COLUMN profile text NOT NULL DEFAULT 'CSV-ASCII-1';
ALTER TABLE m46.processing_grant DROP CONSTRAINT processing_grant_size_bytes_check,DROP CONSTRAINT processing_grant_mime_check;
ALTER TABLE m46.processing_grant ADD CONSTRAINT processing_grant_profile_identity CHECK (
 (profile='CSV-ASCII-1' AND mime='text/csv' AND size_bytes BETWEEN 1 AND 262144) OR
 (profile='PDF-TEXT-1' AND mime='application/pdf' AND ((size_bytes=967 AND sha=decode('93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1','hex')) OR
 (size_bytes=8351 AND sha=decode('4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50','hex')))));
ALTER TABLE m46.extraction_run DROP CONSTRAINT extraction_run_size_bytes_check,DROP CONSTRAINT extraction_run_mime_check,DROP CONSTRAINT extraction_run_profile_check;
ALTER TABLE m46.extraction_run ADD CONSTRAINT extraction_run_profile_identity CHECK (
 (profile='CSV-ASCII-1' AND mime='text/csv' AND size_bytes BETWEEN 1 AND 262144) OR
 (profile='PDF-TEXT-1' AND mime='application/pdf' AND ((size_bytes=967 AND sha=decode('93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1','hex')) OR
 (size_bytes=8351 AND sha=decode('4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50','hex'))))),ADD CONSTRAINT extraction_run_id_grant UNIQUE(id,grant_id);
CREATE TABLE m46.pdf_extraction_binding(
 run_id uuid PRIMARY KEY,grant_id uuid NOT NULL UNIQUE,job_id uuid NOT NULL,job_version int NOT NULL CHECK(job_version>0),
 receipt_sha bytea NOT NULL CHECK(octet_length(receipt_sha)=32),manifest_sha bytea NOT NULL CHECK(octet_length(manifest_sha)=32),
 corpus_generation bigint NOT NULL CHECK(corpus_generation>0),health_epoch bigint NOT NULL CHECK(health_epoch>0),scanner_instance text NOT NULL,
 fixture_id text NOT NULL REFERENCES m46.pdf_positive_corpus(fixture_id),source_sha bytea NOT NULL CHECK(octet_length(source_sha)=32),
 size_bytes bigint NOT NULL CHECK(size_bytes IN (967,8351)),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(run_id,grant_id) REFERENCES m46.extraction_run(id,grant_id),FOREIGN KEY(job_id,job_version) REFERENCES m46.pdf_positive_receipt(job_id,job_version),UNIQUE(run_id,fixture_id)
);
CREATE TABLE m46.pdf_extraction_row_origin(
 run_id uuid NOT NULL,ordinal int NOT NULL CHECK(ordinal BETWEEN 1 AND 64),fixture_id text NOT NULL,
 stream_ordinal int NOT NULL CHECK(stream_ordinal BETWEEN 1 AND 32),object_id int NOT NULL CHECK(object_id BETWEEN 1 AND 256),
 page int NOT NULL CHECK(page BETWEEN 1 AND 16),row_start int NOT NULL CHECK(row_start BETWEEN 1 AND 4),row_end int NOT NULL CHECK(row_end=row_start),
 raw_offset integer NOT NULL CHECK(raw_offset>=0),raw_size integer NOT NULL CHECK(raw_size BETWEEN 1 AND 262144),
 raw_sha bytea NOT NULL CHECK(octet_length(raw_sha)=32),decoded_size integer NOT NULL CHECK(decoded_size BETWEEN 1 AND 262144),decoded_sha bytea NOT NULL CHECK(octet_length(decoded_sha)=32),
 PRIMARY KEY(run_id,ordinal),FOREIGN KEY(run_id,ordinal) REFERENCES m46.extraction_candidate(run_id,ordinal),
 FOREIGN KEY(run_id,fixture_id) REFERENCES m46.pdf_extraction_binding(run_id,fixture_id),FOREIGN KEY(fixture_id,stream_ordinal) REFERENCES m46.pdf_positive_expected_stream(fixture_id,ordinal)
);
DO $$ DECLARE n text; BEGIN
 FOREACH n IN ARRAY ARRAY['pdf_extraction_binding','pdf_extraction_row_origin'] LOOP
  EXECUTE format('ALTER TABLE m46.%I OWNER TO stdu_m46_pdf_processing_owner',n);
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON m46.%I FOR EACH ROW EXECUTE FUNCTION public.reject_immutable_history()',n||'_immutable',n);
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON m46.%I FOR EACH STATEMENT EXECUTE FUNCTION public.reject_immutable_truncate()',n||'_no_truncate',n);
  EXECUTE format('REVOKE ALL ON TABLE m46.%I FROM PUBLIC,stdu_runtime,stdu_m46_pdf_processor,stdu_m46_processor,stdu_scan_worker,stdu_m46_verifier,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor',n);
 END LOOP;
END $$;
-- Add profile guards for old SQL entrypoints in this isolated installation;
-- exact original function anchors are required. No prior file is edited.
DO $$ DECLARE item text[]; def text; anchor text; BEGIN
 FOREACH item SLICE 1 IN ARRAY ARRAY[
 ['m46.start_extraction(uuid,uuid,integer,uuid,uuid,uuid)','IF r.inquiry_id IS DISTINCT FROM iq','IF r.profile<>''CSV-ASCII-1'' OR r.inquiry_id IS DISTINCT FROM iq','1'],
 ['m46.inspect_extraction(uuid,uuid,integer,uuid,uuid)','WHERE id=rid AND inquiry_id=iq)','WHERE id=rid AND inquiry_id=iq AND profile=''CSV-ASCII-1'')','1'],
 ['m46.step_extraction(uuid,bytea,text,uuid)','WHERE x.id=gid;','WHERE x.id=gid AND r.profile=''CSV-ASCII-1'' AND x.profile=''CSV-ASCII-1'';','1'],
 ['m46.revoke(uuid,uuid,integer,uuid,uuid,uuid)','WHERE id=gid AND inquiry_id=iq','WHERE id=gid AND inquiry_id=iq AND profile=''CSV-ASCII-1''','2'],
 ['m46.read_extractions(uuid,uuid,integer,uuid,uuid,text,uuid,integer,integer)','WHERE id=rid AND inquiry_id=iq)','WHERE id=rid AND inquiry_id=iq AND profile=''CSV-ASCII-1'')','1'],
 ['m46.read_extractions(uuid,uuid,integer,uuid,uuid,text,uuid,integer,integer)','FROM m46.extraction_run WHERE inquiry_id=iq AND (after_id','FROM m46.extraction_run WHERE inquiry_id=iq AND profile=''CSV-ASCII-1'' AND (after_id','1'],
 ['m46.cancel_extraction(uuid,uuid,integer,uuid,uuid,uuid)','WHERE id=rid AND inquiry_id=iq','WHERE id=rid AND inquiry_id=iq AND profile=''CSV-ASCII-1''','2'],
 ['m46.match_context(uuid,uuid,integer,uuid,uuid,uuid,jsonb)','WHERE r.id=rid AND r.inquiry_id=iq)','WHERE r.id=rid AND r.inquiry_id=iq AND r.profile=''CSV-ASCII-1'')','1'],
 ['m46.read_match_plan(uuid,uuid,integer,uuid,uuid,uuid,text,integer,text,integer)','WHERE id=rid AND inquiry_id=iq)','WHERE id=rid AND inquiry_id=iq AND profile=''CSV-ASCII-1'')','1'],
 ['m46.read_match_candidates(uuid,uuid,integer,uuid,uuid,uuid,integer,uuid,integer)','WHERE id=rid AND inquiry_id=iq)','WHERE id=rid AND inquiry_id=iq AND profile=''CSV-ASCII-1'')','1'],
 ['m46.engineering_context(uuid,uuid,integer,uuid,uuid,uuid,integer,jsonb)','WHERE r.id=rid AND r.inquiry_id=iq)','WHERE r.id=rid AND r.inquiry_id=iq AND r.profile=''CSV-ASCII-1'')','1'],
 ['m46.read_engineering(uuid,uuid,integer,uuid,uuid,text,uuid,uuid,integer,integer,uuid,uuid)','WHERE x.id=rid AND x.inquiry_id=iq)','WHERE x.id=rid AND x.inquiry_id=iq AND x.profile=''CSV-ASCII-1'')','1']
 ] LOOP
  SELECT pg_get_functiondef(item[1]::regprocedure) INTO STRICT def; anchor:=item[2];
  IF (length(def)-length(replace(def,anchor,'')))/length(anchor)<>item[4]::int THEN RAISE EXCEPTION 'M46_PDF_LEGACY_BASELINE_MISMATCH: %',item[1]; END IF;
  EXECUTE replace(def,anchor,item[3]);
 END LOOP;
END $$;
-- Only narrow 08-owner cross-role action: lock exact positive proof and return
-- currently qualified metadata; never writes scan evidence or opens bytes.
CREATE FUNCTION m46.pdf_extraction_lock_source(doc uuid,iq uuid)
RETURNS TABLE(document_id uuid,inquiry_id uuid,job_id uuid,job_version int,sha bytea,size_bytes bigint,storage_key text,mime text,profile text,policy text,
 corpus_generation bigint,health_epoch bigint,scanner_instance text,scan_fingerprint bytea,scanner_deadline timestamptz,health_deadline timestamptz,
 receipt_sha bytea,manifest_sha bytea,fixture_id text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE j uuid; s public.inquiry_source_document%ROWTYPE;
BEGIN
 IF doc IS NULL OR iq IS NULL THEN RETURN; END IF;
 SELECT x.id INTO j FROM public.inquiry_source_document_scan_job x WHERE x.source_document_id=doc FOR SHARE;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT x.* INTO s FROM public.inquiry_source_document x WHERE x.id=doc AND x.inquiry_id=iq FOR SHARE;
 IF NOT FOUND THEN RETURN; END IF;
 PERFORM 1 FROM public.inquiry_upload_intent x WHERE x.id=s.upload_intent_id FOR SHARE;
 PERFORM 1 FROM m46.pdf_positive_corpus x WHERE x.sha=s.sha256 AND x.size_bytes=s.size_bytes FOR SHARE;
 IF NOT FOUND THEN RETURN; END IF;
 PERFORM 1 FROM m46.pdf_positive_health WHERE singleton FOR SHARE;
 RETURN QUERY SELECT q.document_id,q.inquiry_id,q.job_id,q.job_version,q.sha,q.size_bytes,q.storage_key::text,q.mime::text,q.profile,q.policy,q.corpus_generation,q.health_epoch,q.scanner_instance,
  q.scan_fingerprint,q.scanner_deadline,q.health_deadline,q.receipt_sha,e.manifest_sha,q.fixture_id
 FROM m46.pdf_positive_qualified_source q JOIN m46.pdf_positive_verifier_evidence e ON e.job_id=q.job_id AND e.job_version=q.job_version
 WHERE q.document_id=doc AND q.inquiry_id=iq AND q.job_id=j;
END $$;
ALTER FUNCTION m46.pdf_extraction_lock_source(uuid,uuid) OWNER TO stdu_m46_pdf_positive_owner;
REVOKE ALL ON FUNCTION m46.pdf_extraction_lock_source(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION m46.pdf_extraction_lock_source(uuid,uuid) TO stdu_m46_pdf_processing_owner;
CREATE FUNCTION m46.pdf_extraction_scope(a uuid,s uuid,av int,iq uuid) RETURNS int
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE n int;
BEGIN n:=m46.actor_scope(a,s,av,iq); IF n IS NULL OR NOT m46.extraction_read_scope(a,s,av,iq) THEN RETURN NULL; END IF; RETURN n; END $$;
CREATE FUNCTION m46.pdf_extraction_processor_role() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='stdu_m46_pdf_processor_test' AND EXISTS(SELECT 1 FROM pg_roles p WHERE p.rolname=session_user AND p.rolcanlogin AND NOT (p.rolsuper OR p.rolcreatedb OR p.rolcreaterole OR p.rolreplication OR p.rolbypassrls)
  AND pg_has_role(p.oid,'stdu_m46_pdf_processor','USAGE') AND NOT pg_has_role(p.oid,'stdu_m46_pdf_processor','SET')
  AND (SELECT count(*) FROM pg_auth_members x WHERE x.member=p.oid)=1
  AND NOT EXISTS(SELECT 1 FROM pg_roles x WHERE x.rolname IN ('stdu_runtime','stdu_scan_worker','stdu_scan_operator','stdu_scan_migration_owner','stdu_m46_admission_owner','stdu_m46_persistence_owner','stdu_m46_processor','stdu_m46_verifier','stdu_m46_pdf_positive_owner','stdu_m46_pdf_positive_raw','stdu_m46_pdf_positive_verifier','stdu_m46_pdf_positive_monitor','stdu_m46_pdf_processing_owner') AND pg_has_role(p.oid,x.oid,'MEMBER'))
  AND NOT has_function_privilege(p.oid,'m46.step_extraction(uuid,bytea,text,uuid)','EXECUTE')
  AND NOT has_function_privilege(p.oid,'m46.store_extraction(uuid,bytea,uuid,jsonb)','EXECUTE')
  AND NOT has_function_privilege(p.oid,'m46.pdf_positive_claim(uuid,bytea,uuid)','EXECUTE')
  AND NOT has_function_privilege(p.oid,'m46.pdf_positive_read_authorized(uuid,integer,bytea)','EXECUTE'))
$$;
-- Recheck exact receipt and manifest under source/health/corpus locks. Bare
-- CLEAN, old generic grant, legacy scanner result or dry receipt cannot join.
CREATE FUNCTION m46.pdf_extraction_grant_current(g m46.processing_grant,b m46.pdf_extraction_binding)
RETURNS TABLE(remaining_ms int) LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT floor(extract(epoch FROM (least(g.expires_at,q.scanner_deadline,q.health_deadline,ss.absolute_expires_at,ss.last_seen_at+make_interval(secs=>ss.idle_timeout_seconds))-clock_timestamp()))*1000)::int
 FROM m46.pdf_extraction_lock_source(g.document_id,g.inquiry_id) q JOIN public.staff_session ss ON ss.id=g.session_id
 WHERE g.profile='PDF-TEXT-1' AND g.policy=q.policy AND g.purpose='EXTRACT_SPECIFICATION' AND g.job_id=q.job_id AND g.job_version=q.job_version
  AND g.sha=q.sha AND g.size_bytes=q.size_bytes AND g.source_key=q.storage_key AND g.mime=q.mime AND g.scan_fingerprint=q.scan_fingerprint AND g.health_epoch=q.health_epoch
  AND b.grant_id=g.id AND b.job_id=q.job_id AND b.job_version=q.job_version AND b.source_sha=q.sha AND b.size_bytes=q.size_bytes
  AND b.receipt_sha=q.receipt_sha AND b.manifest_sha=q.manifest_sha AND b.corpus_generation=q.corpus_generation AND b.health_epoch=q.health_epoch
  AND b.scanner_instance=q.scanner_instance AND b.fixture_id=q.fixture_id AND m46.pdf_extraction_scope(g.actor_id,g.session_id,g.auth_version,g.inquiry_id)=g.inquiry_version
$$;
CREATE FUNCTION m46.pdf_extraction_summary(rid uuid) RETURNS jsonb
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('runId',r.id,'documentId',r.document_id,'profile',r.profile,
  'scanReceiptSha256',encode(b.receipt_sha,'hex'),'manifestSha256',encode(b.manifest_sha,'hex'),
  'state',CASE WHEN g.state='COMPLETE' THEN CASE WHEN z.status='CANDIDATES_ONLY' THEN 'COMPLETE' ELSE 'NEEDS_MANUAL_REVIEW' END
   WHEN g.state IN ('FAILED','CANCELLED','REVOKED') THEN g.state WHEN g.expires_at<=clock_timestamp() THEN 'EXPIRED' ELSE 'IN_PROGRESS' END,
  'candidateCount',COALESCE(z.candidate_count,0),'createdAt',to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'result',CASE WHEN g.state='COMPLETE' THEN z.header END)
 FROM m46.extraction_run r JOIN m46.pdf_extraction_binding b ON b.run_id=r.id AND b.grant_id=r.grant_id JOIN m46.processing_grant g ON g.id=r.grant_id
 LEFT JOIN m46.extraction_result z ON z.run_id=r.id WHERE r.id=rid AND r.profile='PDF-TEXT-1' AND g.profile='PDF-TEXT-1'
$$;
CREATE FUNCTION m46.pdf_start_extraction(a uuid,s uuid,av int,iq uuid,doc uuid,req uuid,expected int) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE n int; g m46.processing_grant%ROWTYPE; r m46.extraction_run%ROWTYPE; b m46.pdf_extraction_binding%ROWTYPE;
 q record; t timestamptz; staff_deadline timestamptz; left_ms int;
BEGIN
 n:=m46.pdf_extraction_scope(a,s,av,iq);
 IF session_user<>'stdu_runtime' OR req IS NULL OR doc IS NULL OR n IS NULL THEN RETURN m46.spec_denial(a,req,NULL,'START','NOT_FOUND'); END IF;
 IF n IS DISTINCT FROM expected THEN RETURN m46.spec_denial(a,req,NULL,'START','VERSION_CONFLICT'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text||req::text,48));
 PERFORM pg_advisory_xact_lock(hashtextextended(doc::text,47));
 SELECT * INTO r FROM m46.extraction_run x WHERE x.actor_id=a AND x.request_id=req;
 IF FOUND THEN
  SELECT * INTO STRICT g FROM m46.processing_grant x WHERE x.id=r.grant_id;
  IF r.profile<>'PDF-TEXT-1' OR r.inquiry_id<>iq OR r.document_id<>doc OR g.session_id<>s OR g.auth_version<>av THEN RETURN m46.spec_denial(a,req,NULL,'START','IDEMPOTENCY_KEY_REUSED'); END IF;
  SELECT * INTO b FROM m46.pdf_extraction_binding x WHERE x.run_id=r.id;
  SELECT remaining_ms INTO left_ms FROM m46.pdf_extraction_grant_current(g,b);
  IF g.inquiry_version<>expected OR m46.pdf_extraction_scope(a,s,av,iq) IS DISTINCT FROM expected OR left_ms IS NULL OR left_ms<=0 THEN RETURN m46.spec_denial(a,req,r.id,'START','VERSION_CONFLICT'); END IF;
  IF g.state<>'COMPLETE' THEN RETURN m46.spec_denial(a,req,r.id,'START','INVALID_STATE_TRANSITION'); END IF;
  INSERT INTO m46.extraction_access_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,req,r.id,'START','OK');
  SELECT remaining_ms INTO left_ms FROM m46.pdf_extraction_grant_current(g,b);
  IF left_ms IS NULL OR left_ms<=0 THEN RAISE EXCEPTION 'M46_PDF_REPLAY_EXPIRED' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('runId',r.id,'created',false,'grantId',NULL);
 END IF;
 SELECT * INTO q FROM m46.pdf_extraction_lock_source(doc,iq);
 IF NOT FOUND THEN RETURN m46.spec_denial(a,req,NULL,'START','NOT_FOUND'); END IF;
 SELECT least(ss.absolute_expires_at,ss.last_seen_at+make_interval(secs=>ss.idle_timeout_seconds)) INTO staff_deadline FROM public.staff_session ss WHERE ss.id=s;
 t:=clock_timestamp();
 IF m46.pdf_extraction_scope(a,s,av,iq) IS DISTINCT FROM expected OR staff_deadline IS NULL OR least(staff_deadline,q.scanner_deadline,q.health_deadline)<=t+interval '1 second'
  OR (SELECT count(*) FROM m46.processing_grant x WHERE x.document_id=doc AND x.state IN ('ISSUED','CLAIMED','READING','DISPATCHED') AND x.expires_at>t)>=8
 THEN RETURN m46.spec_denial(a,req,NULL,'START','VERSION_CONFLICT'); END IF;
 INSERT INTO m46.processing_grant(inquiry_id,inquiry_version,document_id,job_id,job_version,health_epoch,scan_fingerprint,source_key,sha,size_bytes,mime,profile,actor_id,session_id,auth_version,request_id,issued_at,expires_at,state)
 VALUES(iq,n,doc,q.job_id,q.job_version,q.health_epoch,q.scan_fingerprint,q.storage_key,q.sha,q.size_bytes,q.mime,'PDF-TEXT-1',a,s,av,gen_random_uuid(),t,least(t+interval '120 seconds',staff_deadline,q.scanner_deadline),'ISSUED') RETURNING * INTO g;
 INSERT INTO m46.extraction_run(inquiry_id,document_id,grant_id,actor_id,request_id,sha,size_bytes,mime,policy,profile,job_id,job_version,scan_fingerprint,contract_version,parser_version)
 VALUES(iq,doc,g.id,a,req,g.sha,g.size_bytes,g.mime,g.policy,g.profile,g.job_id,g.job_version,g.scan_fingerprint,'R1-011-synthetic-candidates-draft.1','specification-extraction/0.1.0') RETURNING * INTO r;
 INSERT INTO m46.pdf_extraction_binding(run_id,grant_id,job_id,job_version,receipt_sha,manifest_sha,corpus_generation,health_epoch,scanner_instance,fixture_id,source_sha,size_bytes)
 VALUES(r.id,g.id,g.job_id,g.job_version,q.receipt_sha,q.manifest_sha,q.corpus_generation,q.health_epoch,q.scanner_instance,q.fixture_id,g.sha,g.size_bytes) RETURNING * INTO b;
 INSERT INTO m46.access_event(grant_id,actor_id,request_id,operation,outcome) VALUES(g.id,a,req,'ISSUE','OK');
 INSERT INTO m46.extraction_access_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,req,r.id,'START','OK');
 SELECT remaining_ms INTO left_ms FROM m46.pdf_extraction_grant_current(g,b);
 IF left_ms IS NULL OR left_ms<=0 THEN RAISE EXCEPTION 'M46_PDF_START_EXPIRED' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('runId',r.id,'created',true,'grantId',g.id);
END $$;
CREATE FUNCTION m46.pdf_step_extraction(gid uuid,tok bytea,op text,req uuid)
RETURNS TABLE(ok boolean,storage_key text,sha bytea,size_bytes bigint,mime text,document_id uuid,inquiry_id uuid,budget_ms int,profile text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g m46.processing_grant%ROWTYPE; b m46.pdf_extraction_binding%ROWTYPE; left_ms int; accepted boolean:=false; next_state text;
BEGIN
 IF NOT m46.pdf_extraction_processor_role() OR gid IS NULL OR tok IS NULL OR octet_length(tok)<>32 OR req IS NULL OR op IS NULL OR op NOT IN ('CLAIM','OPEN','DISPATCH','FINISH','CANCEL','FAIL','CHECK') THEN RETURN; END IF;
 SELECT x.* INTO g FROM m46.processing_grant x WHERE x.id=gid AND x.profile='PDF-TEXT-1';
 IF NOT FOUND THEN RETURN; END IF;
 SELECT x.* INTO STRICT b FROM m46.pdf_extraction_binding x WHERE x.grant_id=gid;
 IF op NOT IN ('CANCEL','FAIL') THEN
  IF m46.pdf_extraction_scope(g.actor_id,g.session_id,g.auth_version,g.inquiry_id) IS DISTINCT FROM g.inquiry_version THEN left_ms:=NULL;
  ELSE SELECT remaining_ms INTO left_ms FROM m46.pdf_extraction_grant_current(g,b); END IF;
 END IF;
 SELECT x.* INTO STRICT g FROM m46.processing_grant x WHERE x.id=gid FOR UPDATE;
 IF op IN ('CANCEL','FAIL') AND g.token_hash=sha256(tok) AND g.state IN ('CLAIMED','READING','DISPATCHED') THEN accepted:=true; next_state:=CASE WHEN op='FAIL' THEN 'FAILED' ELSE 'CANCELLED' END;
 ELSIF op NOT IN ('CANCEL','FAIL') AND left_ms>0 THEN
  SELECT remaining_ms INTO left_ms FROM m46.pdf_extraction_grant_current(g,b);
  IF left_ms>0 THEN
   IF op='CLAIM' AND g.state='ISSUED' AND g.token_hash IS NULL AND pg_try_advisory_xact_lock(1398031445,47)
    AND NOT EXISTS(SELECT 1 FROM m46.processing_grant x WHERE x.id<>gid AND x.state IN ('CLAIMED','READING','DISPATCHED') AND x.expires_at>clock_timestamp()) THEN accepted:=true; next_state:='CLAIMED';
   ELSIF g.token_hash=sha256(tok) THEN
    IF op='OPEN' AND g.state='CLAIMED' THEN accepted:=true; next_state:='READING';
    ELSIF op='DISPATCH' AND g.state='READING' THEN accepted:=true; next_state:='DISPATCHED';
    ELSIF op='CHECK' AND g.state IN ('READING','DISPATCHED') THEN accepted:=true;
    ELSIF op='FINISH' AND g.state='DISPATCHED' AND EXISTS(SELECT 1 FROM m46.extraction_result x WHERE x.run_id=b.run_id) THEN accepted:=true; next_state:='COMPLETE'; END IF;
   END IF;
  END IF;
 END IF;
 IF accepted AND next_state IS NOT NULL THEN UPDATE m46.processing_grant x SET state=next_state,token_hash=CASE WHEN op='CLAIM' THEN sha256(tok) ELSE g.token_hash END WHERE x.id=gid; END IF;
 INSERT INTO m46.access_event(grant_id,actor_id,request_id,operation,outcome) VALUES(gid,g.actor_id,req,op,CASE WHEN NOT accepted THEN 'DENIED' WHEN op='FAIL' THEN 'FAILED' ELSE 'OK' END);
 INSERT INTO m46.extraction_access_event(actor_id,request_id,run_id,operation,outcome) VALUES(g.actor_id,req,b.run_id,'PROCESS',CASE WHEN accepted THEN 'OK' ELSE 'DENIED' END);
 IF accepted AND op NOT IN ('CANCEL','FAIL') THEN
  SELECT remaining_ms INTO left_ms FROM m46.pdf_extraction_grant_current(g,b);
  IF left_ms IS NULL OR left_ms<=0 THEN RAISE EXCEPTION 'M46_PDF_STEP_EXPIRED' USING ERRCODE='42501'; END IF;
 END IF;
 RETURN QUERY SELECT accepted,CASE WHEN accepted AND op='OPEN' THEN g.source_key::text END,CASE WHEN accepted AND op='OPEN' THEN g.sha END,
  CASE WHEN accepted AND op='OPEN' THEN g.size_bytes END,CASE WHEN accepted AND op='OPEN' THEN g.mime END,CASE WHEN accepted AND op='OPEN' THEN g.document_id END,
  CASE WHEN accepted AND op='OPEN' THEN g.inquiry_id END,CASE WHEN accepted AND op NOT IN ('CANCEL','FAIL') THEN left_ms END,CASE WHEN accepted AND op='OPEN' THEN g.profile END;
END $$;
-- Independent full exact canonical projection witness for the two sealed recipes.
-- Never reconstruct compressed originals from candidate strings.
CREATE FUNCTION m46.pdf_extraction_projection_ok(p jsonb,b m46.pdf_extraction_binding) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE body text; wanted_sha text; wanted_size int;
BEGIN
 IF p IS NULL OR jsonb_typeof(p)<>'object' OR octet_length(p::text)>65536 THEN RETURN false; END IF;
 IF b.fixture_id='pdf-text-1-two-pages-v1' AND b.size_bytes=967 THEN wanted_sha:='5cee58d06a8bb7fa9e26936ee08d40d75389ba7a6dcb5ff401e5f01a762008d2'; wanted_size:=2454;
 ELSIF b.fixture_id='pdf-text-1-sixteen-pages-v1' AND b.size_bytes=8351 THEN wanted_sha:='e588d8b1161d3abed331a536234f6ce2a3294acbb37f5c74a7b69b2272b406eb'; wanted_size:=33777;
 ELSE RETURN false; END IF;
 body:=m46.pdf_positive_canonical(p,0);
 RETURN octet_length(body)=wanted_size AND sha256(convert_to(body,'UTF8'))=decode(wanted_sha,'hex');
EXCEPTION WHEN SQLSTATE '42501' THEN RETURN false;
END $$;
CREATE FUNCTION m46.pdf_store_extraction(gid uuid,tok bytea,req uuid,p jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g m46.processing_grant%ROWTYPE; b m46.pdf_extraction_binding%ROWTYPE; r m46.extraction_run%ROWTYPE; accepted boolean; n int; count_origins int;
BEGIN
 IF NOT m46.pdf_extraction_processor_role() THEN RETURN false; END IF;
 SELECT step.ok INTO accepted FROM m46.pdf_step_extraction(gid,tok,'CHECK',req) step;
 IF accepted IS DISTINCT FROM true THEN RETURN false; END IF;
 SELECT x.* INTO g FROM m46.processing_grant x WHERE x.id=gid AND x.state='DISPATCHED' AND x.profile='PDF-TEXT-1' AND x.token_hash=sha256(tok);
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO STRICT b FROM m46.pdf_extraction_binding x WHERE x.grant_id=gid;
 SELECT * INTO STRICT r FROM m46.extraction_run x WHERE x.id=b.run_id AND x.grant_id=gid;
 IF r.profile<>'PDF-TEXT-1' OR r.sha<>g.sha OR r.size_bytes<>g.size_bytes OR r.job_id<>g.job_id OR r.job_version<>g.job_version
  OR r.scan_fingerprint<>g.scan_fingerprint OR r.document_id<>g.document_id OR r.inquiry_id<>g.inquiry_id OR NOT m46.pdf_extraction_projection_ok(p,b) THEN RETURN false; END IF;
 n:=jsonb_array_length(p->'candidates');
 INSERT INTO m46.extraction_result(run_id,status,header,candidate_count,digest) VALUES(r.id,p->>'status',p-'candidates',n,sha256(convert_to(p::text,'UTF8')));
 INSERT INTO m46.extraction_candidate(run_id,ordinal,row_start,row_end,sheet,page,candidate,digest)
 SELECT r.id,o::int,(j->'coordinate'->>'row_start')::int,(j->'coordinate'->>'row_end')::int,NULL,(j->'coordinate'->>'page')::int,j,sha256(convert_to(j::text,'UTF8'))
 FROM jsonb_array_elements(p->'candidates') WITH ORDINALITY AS c(j,o);
 INSERT INTO m46.pdf_extraction_row_origin(run_id,ordinal,fixture_id,stream_ordinal,object_id,page,row_start,row_end,raw_offset,raw_size,raw_sha,decoded_size,decoded_sha)
 SELECT r.id,c.ordinal,e.fixture_id,e.ordinal,e.object_id,e.page,c.row_start,c.row_end,e.raw_offset,e.raw_size,e.raw_sha,e.decoded_size,e.decoded_sha
 FROM m46.extraction_candidate c JOIN m46.pdf_positive_expected_stream e ON e.fixture_id=b.fixture_id AND e.ordinal=(c.ordinal-1)/2+1 AND e.page=c.page WHERE c.run_id=r.id;
 GET DIAGNOSTICS count_origins=ROW_COUNT;
 IF count_origins<>n THEN RAISE EXCEPTION 'M46_PDF_ORIGIN_INCOMPLETE' USING ERRCODE='23514'; END IF;
 SELECT step.ok INTO accepted FROM m46.pdf_step_extraction(gid,tok,'CHECK',req) step;
 IF accepted IS DISTINCT FROM true THEN RAISE EXCEPTION 'M46_PDF_STORE_EXPIRED' USING ERRCODE='42501'; END IF;
 RETURN true;
END $$;
CREATE FUNCTION m46.pdf_read_extractions(a uuid,s uuid,av int,iq uuid,rid uuid,kind text,after_id uuid,after_ord int,take int) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE out jsonb; next jsonb; op text:=CASE WHEN kind='LIST' THEN 'LIST' ELSE 'READ' END;
BEGIN
 IF session_user<>'stdu_runtime' OR NOT m46.extraction_read_scope(a,s,av,iq) OR take IS NULL OR take NOT BETWEEN 1 AND 50
  OR NOT COALESCE(kind IN ('LIST','DETAIL','ROWS'),false) OR coalesce(after_ord,0) NOT BETWEEN 0 AND 64
  OR (kind<>'LIST' AND NOT EXISTS(SELECT 1 FROM m46.extraction_run x JOIN m46.pdf_extraction_binding b ON b.run_id=x.id WHERE x.id=rid AND x.inquiry_id=iq AND x.profile='PDF-TEXT-1')) THEN RETURN m46.spec_denial(a,NULL,rid,op,'NOT_FOUND'); END IF;
 IF kind='LIST' THEN
  WITH page AS (SELECT x.id,row_number() OVER(ORDER BY x.id) n FROM m46.extraction_run x JOIN m46.pdf_extraction_binding b ON b.run_id=x.id WHERE x.inquiry_id=iq AND x.profile='PDF-TEXT-1' AND (after_id IS NULL OR x.id>after_id) ORDER BY x.id LIMIT take+1)
  SELECT coalesce(jsonb_agg(m46.pdf_extraction_summary(id) ORDER BY id) FILTER(WHERE n<=take),'[]'::jsonb),CASE WHEN max(n)>take THEN to_jsonb(max(id::text) FILTER(WHERE n<=take)) END INTO out,next FROM page;
 ELSIF kind='DETAIL' THEN out:=m46.pdf_extraction_summary(rid);
 ELSE
  WITH page AS (SELECT ordinal,candidate,row_number() OVER(ORDER BY ordinal) n FROM m46.extraction_candidate WHERE run_id=rid AND ordinal>coalesce(after_ord,0) ORDER BY ordinal LIMIT take+1)
  SELECT coalesce(jsonb_agg(candidate ORDER BY ordinal) FILTER(WHERE n<=take),'[]'::jsonb),CASE WHEN max(n)>take THEN to_jsonb(max(ordinal) FILTER(WHERE n<=take)) END INTO out,next FROM page;
 END IF;
 IF NOT m46.extraction_read_scope(a,s,av,iq) OR out IS NULL THEN RETURN m46.spec_denial(a,NULL,rid,op,'NOT_FOUND'); END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,gen_random_uuid(),rid,op,'OK');
 IF NOT m46.extraction_read_scope(a,s,av,iq) THEN RAISE EXCEPTION 'M46_PDF_READ_EXPIRED' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('data',out,'nextCursor',next);
END $$;
CREATE FUNCTION m46.pdf_cancel_extraction(a uuid,s uuid,av int,iq uuid,rid uuid,req uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE n int; g m46.processing_grant%ROWTYPE; prior m46.cancel_extraction_command%ROWTYPE;
BEGIN
 n:=m46.pdf_extraction_scope(a,s,av,iq);
 IF session_user<>'stdu_runtime' OR req IS NULL OR n IS NULL THEN RETURN m46.spec_denial(a,req,rid,'CANCEL','NOT_FOUND'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text||req::text,49));
 SELECT x.* INTO g FROM m46.processing_grant x JOIN m46.extraction_run r ON r.grant_id=x.id JOIN m46.pdf_extraction_binding b ON b.run_id=r.id
 WHERE r.id=rid AND r.inquiry_id=iq AND r.profile='PDF-TEXT-1' AND x.profile='PDF-TEXT-1' FOR UPDATE OF x;
 IF NOT FOUND OR m46.pdf_extraction_scope(a,s,av,iq) IS DISTINCT FROM n THEN RETURN m46.spec_denial(a,req,rid,'CANCEL','NOT_FOUND'); END IF;
 SELECT * INTO prior FROM m46.cancel_extraction_command x WHERE x.actor_id=a AND x.request_id=req;
 IF FOUND THEN
  IF prior.run_id<>rid OR prior.session_id<>s OR prior.auth_version<>av OR prior.inquiry_version<>n OR g.state<>'REVOKED' THEN RETURN m46.spec_denial(a,req,rid,'CANCEL','IDEMPOTENCY_KEY_REUSED'); END IF;
 ELSE
  IF g.state NOT IN ('ISSUED','CLAIMED','READING','DISPATCHED') THEN RETURN m46.spec_denial(a,req,rid,'CANCEL','INVALID_STATE_TRANSITION'); END IF;
  UPDATE m46.processing_grant x SET state='REVOKED' WHERE x.id=g.id;
  INSERT INTO m46.access_event(grant_id,actor_id,request_id,operation,outcome) VALUES(g.id,a,req,'REVOKE','OK');
  INSERT INTO m46.cancel_extraction_command(actor_id,request_id,run_id,session_id,auth_version,inquiry_version) VALUES(a,req,rid,s,av,n);
 END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,req,rid,'CANCEL','OK');
 IF m46.pdf_extraction_scope(a,s,av,iq) IS DISTINCT FROM n THEN RAISE EXCEPTION 'M46_PDF_CANCEL_EXPIRED' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('data',m46.pdf_extraction_summary(rid));
END $$;
-- Existing paired deferred guard remains in force. PDF additionally requires
-- binding and complete physical origin inventory in the same commit.
CREATE FUNCTION m46.pdf_extraction_completion_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r m46.extraction_run%ROWTYPE; b m46.pdf_extraction_binding%ROWTYPE; g m46.processing_grant%ROWTYPE; expected int; n int; left_ms int;
BEGIN
 IF TG_TABLE_NAME='extraction_run' THEN SELECT * INTO r FROM m46.extraction_run x WHERE x.id=NEW.id;
 ELSIF TG_TABLE_NAME='processing_grant' THEN SELECT * INTO r FROM m46.extraction_run x WHERE x.grant_id=NEW.id;
 ELSE SELECT * INTO r FROM m46.extraction_run x WHERE x.id=NEW.run_id; END IF;
 IF NOT FOUND OR r.profile<>'PDF-TEXT-1' THEN RETURN NULL; END IF;
 SELECT * INTO STRICT g FROM m46.processing_grant x WHERE x.id=r.grant_id;
 SELECT * INTO STRICT b FROM m46.pdf_extraction_binding x WHERE x.run_id=r.id AND x.grant_id=g.id;
 IF g.profile<>'PDF-TEXT-1' OR g.document_id<>r.document_id OR g.inquiry_id<>r.inquiry_id OR g.job_id<>r.job_id OR g.job_version<>r.job_version
  OR b.job_id<>r.job_id OR b.job_version<>r.job_version OR b.source_sha<>r.sha OR b.size_bytes<>r.size_bytes THEN RAISE EXCEPTION 'M46_PDF_BINDING_MISMATCH' USING ERRCODE='23514'; END IF;
 SELECT candidate_count INTO expected FROM m46.extraction_result x WHERE x.run_id=r.id;
 IF g.state IN ('ISSUED','COMPLETE') THEN
  SELECT remaining_ms INTO left_ms FROM m46.pdf_extraction_grant_current(g,b);
  IF left_ms IS NULL OR left_ms<=0 THEN RAISE EXCEPTION 'M46_PDF_COMMIT_AUTHORITY_EXPIRED' USING ERRCODE='42501'; END IF;
 END IF;
 IF g.state='COMPLETE' OR expected IS NOT NULL THEN
  SELECT count(*) INTO n FROM m46.pdf_extraction_row_origin o JOIN m46.pdf_positive_expected_stream e ON e.fixture_id=o.fixture_id AND e.ordinal=o.stream_ordinal JOIN m46.extraction_candidate c ON c.run_id=o.run_id AND c.ordinal=o.ordinal
  WHERE o.run_id=r.id AND o.fixture_id=b.fixture_id AND o.stream_ordinal=(o.ordinal-1)/2+1 AND o.object_id=e.object_id AND o.page=e.page AND c.page=o.page
   AND o.row_start=c.row_start AND o.row_end=c.row_end AND o.raw_offset=e.raw_offset AND o.raw_size=e.raw_size AND o.raw_sha=e.raw_sha AND o.decoded_size=e.decoded_size AND o.decoded_sha=e.decoded_sha;
  IF g.state<>'COMPLETE' OR expected IS NULL OR n<>expected THEN RAISE EXCEPTION 'M46_PDF_RESULT_NOT_ATOMIC' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER m46_pdf_binding_required AFTER INSERT ON m46.extraction_run DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION m46.pdf_extraction_completion_guard();
CREATE CONSTRAINT TRIGGER m46_pdf_grant_complete AFTER UPDATE ON m46.processing_grant DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.state='COMPLETE') EXECUTE FUNCTION m46.pdf_extraction_completion_guard();
CREATE CONSTRAINT TRIGGER m46_pdf_result_complete AFTER INSERT ON m46.extraction_result DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION m46.pdf_extraction_completion_guard();
DO $$ DECLARE f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='m46'
  AND (p.proname LIKE 'pdf_extraction_%' OR p.proname IN ('pdf_start_extraction','pdf_step_extraction','pdf_store_extraction','pdf_read_extractions','pdf_cancel_extraction')) AND p.proname<>'pdf_extraction_lock_source'
 LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO stdu_m46_pdf_processing_owner',f.sig);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,stdu_runtime,stdu_m46_processor,stdu_m46_pdf_processor,stdu_scan_worker,stdu_m46_verifier,stdu_m46_pdf_positive_raw,stdu_m46_pdf_positive_verifier,stdu_m46_pdf_positive_monitor',f.sig);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION m46.pdf_start_extraction(uuid,uuid,int,uuid,uuid,uuid,int),m46.pdf_read_extractions(uuid,uuid,int,uuid,uuid,text,uuid,int,int),m46.pdf_cancel_extraction(uuid,uuid,int,uuid,uuid,uuid) TO stdu_runtime;
GRANT EXECUTE ON FUNCTION m46.pdf_step_extraction(uuid,bytea,text,uuid),m46.pdf_store_extraction(uuid,bytea,uuid,jsonb) TO stdu_m46_pdf_processor;
COMMIT;
