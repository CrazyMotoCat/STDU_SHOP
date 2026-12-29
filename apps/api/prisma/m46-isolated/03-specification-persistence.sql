-- M4.6.2: versioned, isolated-only additive persistence.
-- Install after 01/02; not part of the production/default Prisma chain.
BEGIN;
DO $$ BEGIN
 IF current_database()<>'stdu_m46_isolated' OR current_setting('stdu.m46_isolated',true) IS DISTINCT FROM 'reviewed-synthetic'
 THEN RAISE EXCEPTION 'M46_ISOLATED_DATABASE_REQUIRED'; END IF;
END $$;
CREATE ROLE stdu_m46_persistence_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public,m46 TO stdu_m46_persistence_owner;
GRANT SELECT ON public.staff_user,public.staff_session,public.inquiry,public.role,public.user_role,public.role_permission,public.permission,
 m46.processing_grant,public.inquiry_source_document TO stdu_m46_persistence_owner;
GRANT UPDATE(id) ON public.staff_user,public.staff_session,public.inquiry TO stdu_m46_persistence_owner;
GRANT EXECUTE ON FUNCTION m46.actor_scope(uuid,uuid,int,uuid),m46.issue(uuid,uuid,int,uuid,uuid,uuid),m46.step(uuid,bytea,text,uuid)
 TO stdu_m46_persistence_owner;

-- Isolated permission and existing closed audit validator extension; grant none.
DO $$
DECLARE def text; anchor constant text := '''specifications.process'''; k text; probe jsonb;
BEGIN
 SELECT pg_get_functiondef('public.audit_event_valid_r1_002(text,text,text,jsonb)'::regprocedure) INTO STRICT def;
 IF length(def)-length(replace(def,anchor,'')) <> length(anchor) OR position('specifications.read' in def)>0
 THEN RAISE EXCEPTION 'M46_RBAC_BASELINE_MISMATCH'; END IF;
 EXECUTE replace(def,anchor,anchor||',''specifications.read'',''specifications.review'',''specifications.approve''');
 FOREACH k IN ARRAY ARRAY['addedPermissions','removedPermissions'] LOOP
  probe:=jsonb_build_object('roleId','46000000-0000-4000-8000-000000000033','addedPermissions','[]'::jsonb,
   'removedPermissions','[]'::jsonb,'affectedUserCount',0) || jsonb_build_object(k,jsonb_build_array('specifications.read','specifications.review','specifications.approve'));
  IF public.audit_event_valid('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',probe) IS DISTINCT FROM true OR
     public.audit_event_valid('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',probe||jsonb_build_object(k,jsonb_build_array('specifications.arbitrary'))) IS DISTINCT FROM false
  THEN RAISE EXCEPTION 'M46_RBAC_PARITY_FAILED'; END IF;
 END LOOP;
END $$;
INSERT INTO public.permission(id,code,description) VALUES
 ('46000000-0000-4000-8000-000000000002','specifications.read','Read scoped retained extraction and technical history'),
 ('46000000-0000-4000-8000-000000000003','specifications.review','Review scoped technical specifications'),
 ('46000000-0000-4000-8000-000000000004','specifications.approve','Explicitly approve exact current technical revision');

-- Identity/attempt never overwritten. The grant remains the authority for
-- live state, and its existing append-only access_event records transitions.
CREATE TABLE m46.extraction_run (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 inquiry_id uuid NOT NULL REFERENCES public.inquiry(id),
 document_id uuid NOT NULL REFERENCES public.inquiry_source_document(id),
 grant_id uuid NOT NULL UNIQUE REFERENCES m46.processing_grant(id),
 actor_id uuid NOT NULL REFERENCES public.staff_user(id),
 request_id uuid NOT NULL,
 sha bytea NOT NULL CHECK(octet_length(sha)=32),
 size_bytes bigint NOT NULL CHECK(size_bytes BETWEEN 1 AND 262144),
 mime text NOT NULL CHECK(mime='text/csv'),
 policy text NOT NULL CHECK(policy='spec-processing-v1'),
 profile text NOT NULL CHECK(profile='CSV-ASCII-1'),
 job_id uuid NOT NULL REFERENCES public.inquiry_source_document_scan_job(id),
 job_version int NOT NULL CHECK(job_version>0),
 scan_fingerprint bytea NOT NULL CHECK(octet_length(scan_fingerprint)=32),
 contract_version text NOT NULL CHECK(contract_version='R1-011-synthetic-candidates-draft.1'),
 parser_version text NOT NULL CHECK(parser_version='specification-extraction/0.1.0'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(actor_id,request_id), UNIQUE(id,inquiry_id)
);
CREATE INDEX m46_extraction_run_source_idx ON m46.extraction_run(inquiry_id,document_id,created_at,id);
CREATE TABLE m46.extraction_access_event (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid NOT NULL, request_id uuid NOT NULL,
 run_id uuid, operation text NOT NULL CHECK(operation IN ('START','READ','PROCESS')),
 outcome text NOT NULL CHECK(outcome IN ('OK','DENIED')), happened_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE m46.extraction_result (
 run_id uuid PRIMARY KEY REFERENCES m46.extraction_run(id),
 status text NOT NULL CHECK(status IN ('CANDIDATES_ONLY','NEEDS_MANUAL_REVIEW')),
 header jsonb NOT NULL CHECK(jsonb_typeof(header)='object' AND NOT header ? 'candidates'),
 candidate_count integer NOT NULL CHECK(candidate_count BETWEEN 1 AND 2048),
 digest bytea NOT NULL CHECK(octet_length(digest)=32),
 stored_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE m46.extraction_candidate (
 run_id uuid NOT NULL REFERENCES m46.extraction_result(run_id),
 ordinal int NOT NULL CHECK(ordinal BETWEEN 1 AND 2048),
 row_start int NOT NULL CHECK(row_start>0),
 row_end int NOT NULL CHECK(row_end>=row_start),
 sheet text CHECK(length(sheet)<=128), page int CHECK(page>0),
 candidate jsonb NOT NULL CHECK(jsonb_typeof(candidate)='object'),
 digest bytea NOT NULL CHECK(octet_length(digest)=32),
 PRIMARY KEY(run_id,ordinal)
);

-- Append-only foundations for the forthcoming real catalog adapter and manual
-- engineering command procedures; these tables have NO web/processor writers.
-- A plan contains the exact immutable replayable matching projection; a group
-- is a proposal, never a technical decision or an approved total.
CREATE TABLE m46.match_plan (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), run_id uuid NOT NULL REFERENCES m46.extraction_result(run_id),
 number int NOT NULL CHECK(number>0), predecessor_id uuid,
 actor_id uuid NOT NULL REFERENCES public.staff_user(id), request_id uuid NOT NULL,
 catalog_snapshot jsonb NOT NULL CHECK(jsonb_typeof(catalog_snapshot)='object' AND octet_length(catalog_snapshot::text)<=16777216),
 projection jsonb NOT NULL CHECK(jsonb_typeof(projection)='object' AND octet_length(projection::text)<=16777216),
 digest bytea NOT NULL CHECK(octet_length(digest)=32),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(run_id,number),UNIQUE(run_id,id),UNIQUE(actor_id,request_id),
 FOREIGN KEY(run_id,predecessor_id) REFERENCES m46.match_plan(run_id,id),
 CHECK((number=1)=(predecessor_id IS NULL) AND predecessor_id IS DISTINCT FROM id)
);
CREATE TABLE m46.match_decision (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), run_id uuid NOT NULL, plan_id uuid NOT NULL, ordinal int NOT NULL,
 kind text NOT NULL CHECK(kind IN ('MANUAL_IDENTIFICATION','MANUAL_SUBSTITUTION','MARK_UNRESOLVED')),
 actor_id uuid NOT NULL REFERENCES public.staff_user(id), request_id uuid NOT NULL,
 product_id uuid, product_revision_id uuid,
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 2048),
 payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=1048576), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(run_id,plan_id) REFERENCES m46.match_plan(run_id,id),
 FOREIGN KEY(run_id,ordinal) REFERENCES m46.extraction_candidate(run_id,ordinal),
 FOREIGN KEY(product_revision_id,product_id) REFERENCES public.catalog_product_revision(id,product_id),
 CHECK((product_id IS NULL)=(product_revision_id IS NULL)),
 CHECK((kind='MARK_UNRESOLVED')=(product_id IS NULL)),
 UNIQUE(actor_id,request_id),UNIQUE(plan_id,ordinal)
);
CREATE TABLE m46.duplicate_group (
 run_id uuid NOT NULL, plan_id uuid NOT NULL, id text NOT NULL CHECK(length(id) BETWEEN 1 AND 128),
 product_id uuid NOT NULL, product_revision_id uuid NOT NULL,
 unit text NOT NULL CHECK(length(unit) BETWEEN 1 AND 160),
 quantity_decimal text NOT NULL CHECK(length(quantity_decimal)<=130 AND quantity_decimal ~ '^(0|[1-9][0-9]*)([.][0-9]+)?$' AND quantity_decimal::numeric>0),
 projection jsonb NOT NULL CHECK(jsonb_typeof(projection)='object' AND octet_length(projection::text)<=16777216),
 PRIMARY KEY(plan_id,id), UNIQUE(run_id,plan_id,id),
 FOREIGN KEY(run_id,plan_id) REFERENCES m46.match_plan(run_id,id),
 FOREIGN KEY(product_revision_id,product_id) REFERENCES public.catalog_product_revision(id,product_id)
);
CREATE TABLE m46.duplicate_member (
 run_id uuid NOT NULL, plan_id uuid NOT NULL, group_id text NOT NULL, ordinal int NOT NULL,
 quantity_decimal text NOT NULL CHECK(length(quantity_decimal)<=130 AND quantity_decimal ~ '^(0|[1-9][0-9]*)([.][0-9]+)?$' AND quantity_decimal::numeric>0),
 origin jsonb NOT NULL CHECK(jsonb_typeof(origin)='object' AND octet_length(origin::text)<=32768),
 PRIMARY KEY(plan_id,ordinal),
 FOREIGN KEY(run_id,plan_id,group_id) REFERENCES m46.duplicate_group(run_id,plan_id,id),
 FOREIGN KEY(run_id,ordinal) REFERENCES m46.extraction_candidate(run_id,ordinal)
);
CREATE TABLE m46.technical_revision (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), run_id uuid NOT NULL, plan_id uuid NOT NULL,
 number int NOT NULL CHECK(number>0), predecessor_id uuid,
 authored_by uuid NOT NULL REFERENCES public.staff_user(id),
 inquiry_version int NOT NULL CHECK(inquiry_version>0),
 snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object' AND octet_length(snapshot::text)<=16777216),
 digest bytea NOT NULL CHECK(octet_length(digest)=32),
 authored_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(run_id,id),UNIQUE(run_id,number),UNIQUE(run_id,id,digest),
 FOREIGN KEY(run_id,plan_id) REFERENCES m46.match_plan(run_id,id),
 FOREIGN KEY(run_id,predecessor_id) REFERENCES m46.technical_revision(run_id,id),
 CHECK((number=1)=(predecessor_id IS NULL) AND predecessor_id IS DISTINCT FROM id)
);
CREATE TABLE m46.technical_event (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), run_id uuid NOT NULL, revision_id uuid NOT NULL, revision_digest bytea NOT NULL,
 seq int NOT NULL CHECK(seq>0), actor_id uuid NOT NULL REFERENCES public.staff_user(id), request_id uuid NOT NULL,
 action text NOT NULL CHECK(action IN ('CREATE','SUBMIT','RETURN','REVISE','APPROVE','ADD_DISCUSSION','RESPOND','RESOLVE_DISCUSSION','ASSIGNMENT_CHANGED','WARNING_DISPOSITION')),
 inquiry_version int NOT NULL CHECK(inquiry_version>0),
 payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=1048576),
 happened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(run_id,revision_id,revision_digest) REFERENCES m46.technical_revision(run_id,id,digest),
 UNIQUE(actor_id,request_id),UNIQUE(run_id,seq)
);
CREATE UNIQUE INDEX m46_one_technical_approval ON m46.technical_event(revision_id) WHERE action='APPROVE';

-- All rows are historical facts; no replace/delete/truncate even by the
-- nonlogin function owners. Downstream write procedures arrive in later slices.
DO $$
DECLARE name text;
BEGIN
 FOREACH name IN ARRAY ARRAY['extraction_run','extraction_access_event','extraction_result','extraction_candidate','match_plan','match_decision','duplicate_group','duplicate_member','technical_revision','technical_event'] LOOP
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON m46.%I FOR EACH ROW EXECUTE FUNCTION public.reject_immutable_history()',name||'_immutable',name);
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON m46.%I FOR EACH STATEMENT EXECUTE FUNCTION public.reject_immutable_truncate()',name||'_no_truncate',name);
  EXECUTE format('REVOKE ALL ON TABLE m46.%I FROM PUBLIC,stdu_runtime,stdu_m46_processor,stdu_scan_worker,stdu_m46_verifier',name);
 END LOOP;
END $$;
GRANT SELECT,INSERT ON m46.extraction_run,m46.extraction_result,m46.extraction_candidate TO stdu_m46_persistence_owner;
GRANT INSERT ON m46.extraction_access_event TO stdu_m46_persistence_owner;

-- Read retained candidates is a separate action; never open file or rely on
-- scanner readiness for reading a retained result, and never leak a key/lease.
CREATE FUNCTION m46.extraction_read_scope(a uuid,s uuid,av int,iq uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE assigned boolean; allowed boolean;
BEGIN
 IF a IS NULL OR s IS NULL OR av IS NULL OR iq IS NULL THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock_shared(1398031445,2);
 PERFORM 1 FROM public.staff_user WHERE id=a FOR SHARE;
 PERFORM 1 FROM public.staff_session WHERE id=s FOR SHARE;
 SELECT (i.assigned_engineer_user_id=a OR i.assigned_manager_user_id=a) INTO assigned FROM public.inquiry i WHERE i.id=iq FOR SHARE;
 IF NOT FOUND OR NOT EXISTS(
  SELECT 1 FROM public.staff_user u JOIN public.staff_session ss ON ss.staff_user_id=u.id
  WHERE u.id=a AND ss.id=s AND u.state='ACTIVE' AND NOT u.password_change_required AND u.auth_version=av
   AND ss.auth_version=av AND ss.revoked_at IS NULL AND ss.absolute_expires_at>clock_timestamp()
   AND ss.last_seen_at+make_interval(secs=>ss.idle_timeout_seconds)>clock_timestamp()
 ) THEN RETURN false; END IF;
 SELECT COALESCE(bool_or(p.code='specifications.read'),false)
  AND COALESCE(bool_or(p.code='inquiries.documents.read'),false)
  AND (COALESCE(bool_or(p.code='inquiries.read_all'),false) OR
       (COALESCE(assigned,false) AND COALESCE(bool_or(p.code='inquiries.read_assigned'),false)))
 INTO allowed FROM public.user_role ur JOIN public.role r ON r.id=ur.role_id AND r.state='ACTIVE'
 JOIN public.role_permission rp ON rp.role_id=r.id JOIN public.permission p ON p.id=rp.permission_id
 WHERE ur.staff_user_id=a;
 RETURN COALESCE(allowed,false);
END $$;

CREATE FUNCTION m46.extraction_receipt(rid uuid) RETURNS jsonb
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('runId',r.id,'documentId',r.document_id,
   'state',CASE WHEN g.state='COMPLETE' THEN CASE WHEN z.status='CANDIDATES_ONLY' THEN 'COMPLETE' ELSE 'NEEDS_MANUAL_REVIEW' END
     WHEN g.state IN ('FAILED','CANCELLED','REVOKED') THEN g.state
     WHEN g.expires_at<=clock_timestamp() THEN 'EXPIRED' ELSE 'IN_PROGRESS' END,
   'candidateCount',COALESCE(z.candidate_count,0),
   'result',CASE WHEN g.state='COMPLETE' AND z.run_id IS NOT NULL THEN z.header||jsonb_build_object('candidates',
    (SELECT jsonb_agg(c.candidate ORDER BY c.ordinal) FROM m46.extraction_candidate c WHERE c.run_id=r.id)) END)
 FROM m46.extraction_run r JOIN m46.processing_grant g ON g.id=r.grant_id
 LEFT JOIN m46.extraction_result z ON z.run_id=r.id WHERE r.id=rid
$$;

CREATE FUNCTION m46.inspect_extraction(a uuid,s uuid,av int,iq uuid,rid uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE receipt jsonb;
BEGIN
 IF a IS NULL THEN RETURN NULL; END IF;
 IF m46.extraction_read_scope(a,s,av,iq) AND EXISTS(SELECT 1 FROM m46.extraction_run WHERE id=rid AND inquiry_id=iq) THEN
  receipt:=m46.extraction_receipt(rid);
  IF NOT m46.extraction_read_scope(a,s,av,iq) THEN receipt:=NULL; END IF;
 END IF;
 INSERT INTO m46.extraction_access_event(actor_id,request_id,run_id,operation,outcome)
 VALUES(a,gen_random_uuid(),rid,'READ',CASE WHEN receipt IS NULL THEN 'DENIED' ELSE 'OK' END);
 RETURN receipt;
END $$;

-- Distinct request namespace from raw grant operations. One command grants
-- one attempt, atomic insert and grant issue. Reusing the request never runs again.
CREATE FUNCTION m46.start_extraction(a uuid,s uuid,av int,iq uuid,doc uuid,req uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v int; gid uuid; g m46.processing_grant%ROWTYPE; r m46.extraction_run%ROWTYPE;
BEGIN
 IF req IS NULL OR a IS NULL THEN RETURN NULL; END IF;
 v:=m46.actor_scope(a,s,av,iq);
 IF v IS NOT NULL AND m46.extraction_read_scope(a,s,av,iq) THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(a::text||req::text,48));
  v:=m46.actor_scope(a,s,av,iq);
 ELSE v:=NULL; END IF;
 IF v IS NULL OR NOT m46.extraction_read_scope(a,s,av,iq) THEN
  INSERT INTO m46.extraction_access_event(actor_id,request_id,operation,outcome) VALUES(a,req,'START','DENIED');
  RETURN NULL;
 END IF;
 SELECT * INTO r FROM m46.extraction_run WHERE actor_id=a AND request_id=req;
 IF FOUND THEN
  SELECT * INTO STRICT g FROM m46.processing_grant WHERE id=r.grant_id;
  IF r.inquiry_id IS DISTINCT FROM iq OR r.document_id IS DISTINCT FROM doc OR g.session_id IS DISTINCT FROM s
    OR g.auth_version IS DISTINCT FROM av OR g.inquiry_version IS DISTINCT FROM v THEN
   INSERT INTO m46.extraction_access_event(actor_id,request_id,operation,outcome) VALUES(a,req,'START','DENIED');
   RETURN NULL;
  END IF;
  INSERT INTO m46.extraction_access_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,req,r.id,'START','OK');
  RETURN jsonb_build_object('runId',r.id,'created',false,'grantId',NULL);
 END IF;
 gid:=m46.issue(a,s,av,iq,doc,gen_random_uuid());
 IF gid IS NULL THEN
  INSERT INTO m46.extraction_access_event(actor_id,request_id,operation,outcome) VALUES(a,req,'START','DENIED');
  RETURN NULL;
 END IF;
 SELECT * INTO STRICT g FROM m46.processing_grant WHERE id=gid;
 INSERT INTO m46.extraction_run(inquiry_id,document_id,grant_id,actor_id,request_id,sha,size_bytes,mime,policy,profile,
   job_id,job_version,scan_fingerprint,contract_version,parser_version)
 VALUES(g.inquiry_id,g.document_id,g.id,g.actor_id,req,g.sha,g.size_bytes,g.mime,g.policy,'CSV-ASCII-1',
   g.job_id,g.job_version,g.scan_fingerprint,'R1-011-synthetic-candidates-draft.1','specification-extraction/0.1.0')
 RETURNING * INTO r;
 IF m46.actor_scope(a,s,av,iq) IS DISTINCT FROM g.inquiry_version OR NOT m46.extraction_read_scope(a,s,av,iq)
    OR g.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'M46_START_AUTHORITY_EXPIRED' USING ERRCODE='42501'; END IF;
 INSERT INTO m46.extraction_access_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,req,r.id,'START','OK');
 RETURN jsonb_build_object('runId',r.id,'created',true,'grantId',gid);
END $$;

-- Verify lexical and structural inventory independently of Nest and of grant
-- authority. This function never grants, opens or writes; it is not exposed
-- to application roles. Full parsed field derivation is rechecked in Nest.
-- Keep the existing generic processing SQL contract at the old name, but
-- make its prior implementation internal. A role able to process an ordinary
-- .1 grant cannot route a run-bound grant around the .2 read-scope checks.
ALTER FUNCTION m46.step(uuid,bytea,text,uuid) RENAME TO step_admission_v1;
REVOKE ALL ON FUNCTION m46.step_admission_v1(uuid,bytea,text,uuid) FROM PUBLIC,stdu_m46_processor;
GRANT EXECUTE ON FUNCTION m46.step_admission_v1(uuid,bytea,text,uuid) TO stdu_m46_persistence_owner;
CREATE FUNCTION m46.step(gid uuid,tok bytea,op text,req uuid)
RETURNS TABLE(ok boolean,storage_key text,sha bytea,size_bytes bigint,mime text,document_id uuid,inquiry_id uuid,budget_ms integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r m46.extraction_run%ROWTYPE;
BEGIN
 SELECT * INTO r FROM m46.extraction_run WHERE grant_id=gid;
 IF FOUND THEN
  IF req IS NOT NULL THEN
   INSERT INTO m46.extraction_access_event(actor_id,request_id,run_id,operation,outcome)
   VALUES(r.actor_id,req,r.id,'PROCESS','DENIED');
  END IF;
  RETURN QUERY SELECT false,NULL::text,NULL::bytea,NULL::bigint,NULL::text,NULL::uuid,NULL::uuid,NULL::integer;
  RETURN;
 END IF;
 RETURN QUERY SELECT * FROM m46.step_admission_v1(gid,tok,op,req);
END $$;
ALTER FUNCTION m46.step(uuid,bytea,text,uuid) OWNER TO stdu_m46_persistence_owner;
REVOKE ALL ON FUNCTION m46.step(uuid,bytea,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION m46.step(uuid,bytea,text,uuid) TO stdu_m46_processor;

CREATE FUNCTION m46.step_extraction(gid uuid,tok bytea,op text,req uuid)
RETURNS TABLE(ok boolean,storage_key text,sha bytea,size_bytes bigint,mime text,document_id uuid,inquiry_id uuid,budget_ms integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g m46.processing_grant%ROWTYPE; step_row record;
BEGIN
 SELECT x.* INTO g FROM m46.processing_grant x JOIN m46.extraction_run r ON r.grant_id=x.id WHERE x.id=gid;
 IF NOT FOUND THEN RETURN; END IF;
 IF op NOT IN ('CANCEL','FAIL') AND NOT m46.extraction_read_scope(g.actor_id,g.session_id,g.auth_version,g.inquiry_id) THEN
  IF req IS NOT NULL THEN
   INSERT INTO m46.extraction_access_event(actor_id,request_id,run_id,operation,outcome)
   SELECT g.actor_id,req,r.id,'PROCESS','DENIED' FROM m46.extraction_run r WHERE r.grant_id=gid;
  END IF;
  RETURN QUERY SELECT false,NULL::text,NULL::bytea,NULL::bigint,NULL::text,NULL::uuid,NULL::uuid,NULL::integer;
  RETURN;
 END IF;
 SELECT * INTO step_row FROM m46.step_admission_v1(gid,tok,op,req);
 IF NOT FOUND THEN RETURN; END IF;
 IF step_row.ok AND op NOT IN ('CANCEL','FAIL') AND NOT m46.extraction_read_scope(g.actor_id,g.session_id,g.auth_version,g.inquiry_id)
 THEN RAISE EXCEPTION 'M46_EXTRACTION_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT step_row.ok,step_row.storage_key,step_row.sha,step_row.size_bytes,step_row.mime,step_row.document_id,step_row.inquiry_id,step_row.budget_ms;
END $$;
ALTER FUNCTION m46.step_extraction(uuid,bytea,text,uuid) OWNER TO stdu_m46_persistence_owner;
REVOKE ALL ON FUNCTION m46.step_extraction(uuid,bytea,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION m46.step_extraction(uuid,bytea,text,uuid) TO stdu_m46_processor;

CREATE FUNCTION m46.csv_candidate_inventory(p jsonb,expected_sha bytea,expected_size bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE n int; raw text; count_cells bigint;
BEGIN
 IF p IS NULL OR jsonb_typeof(p)<>'object' OR expected_size IS NULL OR expected_size NOT BETWEEN 1 AND 262144
 OR expected_sha IS NULL OR octet_length(expected_sha)<>32
 OR octet_length(convert_to(p::text,'UTF8'))>16777216 THEN RETURN false; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(p))<>11 OR NOT p ?& ARRAY['contract_version','parser_version','original','status','candidates','warnings','csv_encoding','csv_delimiter','decimal_separator','sheet_names','page_count'] THEN RETURN false; END IF;
 IF p->>'contract_version' IS DISTINCT FROM 'R1-011-synthetic-candidates-draft.1' OR p->>'parser_version' IS DISTINCT FROM 'specification-extraction/0.1.0'
  OR p->'original' IS DISTINCT FROM jsonb_build_object('sha256',encode(expected_sha,'hex'),'size_bytes',expected_size,'format','CSV')
  OR p->>'csv_encoding' IS DISTINCT FROM 'UTF-8' OR p->>'csv_delimiter' IS DISTINCT FROM ','
  OR p->>'decimal_separator' IS DISTINCT FROM '.' OR p->'sheet_names' IS DISTINCT FROM '[]'::jsonb
  OR p->'page_count' IS DISTINCT FROM 'null'::jsonb
  OR NOT COALESCE(p->>'status' IN ('CANDIDATES_ONLY','NEEDS_MANUAL_REVIEW'),false)
  OR jsonb_typeof(p->'warnings') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'warnings')>128
  OR jsonb_typeof(p->'candidates') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
 n:=jsonb_array_length(p->'candidates');
 IF n<2 OR n>2048 THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p->'candidates') WITH ORDINALITY AS c(j,o)
  WHERE jsonb_typeof(j) IS DISTINCT FROM 'object' OR j->'ordinal' IS DISTINCT FROM to_jsonb(o)
   OR j->'coordinate' IS DISTINCT FROM jsonb_build_object('row_start',o,'row_end',o,'sheet',NULL,'page',NULL)
   OR jsonb_typeof(j->'original_text') IS DISTINCT FROM 'string' OR length(j->>'original_text')=0
   OR jsonb_typeof(j->'original_cells') IS DISTINCT FROM 'array'
   OR jsonb_array_length(j->'original_cells') NOT BETWEEN 2 AND 32
   OR jsonb_typeof(j->'warnings') IS DISTINCT FROM 'array' OR jsonb_array_length(j->'warnings')>128
   OR (p->>'status'='CANDIDATES_ONLY' AND jsonb_array_length(j->'warnings')<>0)) THEN RETURN false; END IF;
 -- CSV-ASCII-1 delimits physical rows and fields unambiguously. Verify
 -- framing and the entire independent raw-cell array, not just joined text.
 IF EXISTS(
  SELECT 1 FROM jsonb_array_elements(p->'candidates') WITH ORDINALITY AS c(j,o)
  CROSS JOIN LATERAL (SELECT regexp_replace(j->>'original_text',chr(13)||'?'||chr(10)||'$', '') AS body) b
  WHERE (SELECT count(*) FROM jsonb_object_keys(j))<>9
   OR NOT j ?& ARRAY['ordinal','coordinate','row_kind','hierarchy','original_text','original_cells','parsed_fields','mapping_confidence','warnings']
   OR (o<n AND right(j->>'original_text',1)<>chr(10))
   OR position(chr(10) in b.body)>0 OR position(chr(13) in b.body)>0
   OR j->'original_cells' IS DISTINCT FROM (
    SELECT jsonb_agg(jsonb_build_object('column',f.i,'coordinate','field:'||f.i::text,'value',f.v,'kind','TEXT') ORDER BY f.i)
    FROM unnest(string_to_array(b.body,',')) WITH ORDINALITY AS f(v,i))
 ) THEN RETURN false; END IF;
 SELECT string_agg(j->>'original_text','' ORDER BY o),sum(jsonb_array_length(j->'original_cells'))
 INTO raw,count_cells FROM jsonb_array_elements(p->'candidates') WITH ORDINALITY AS c(j,o);
 IF count_cells>32768 OR octet_length(convert_to(raw,'UTF8'))<>expected_size OR sha256(convert_to(raw,'UTF8'))<>expected_sha
 OR (p->>'status'='CANDIDATES_ONLY' AND jsonb_array_length(p->'warnings')<>0) THEN RETURN false; END IF;
 RETURN true;
END $$;
ALTER FUNCTION m46.csv_candidate_inventory(jsonb,bytea,bigint) OWNER TO stdu_m46_persistence_owner;
REVOKE ALL ON FUNCTION m46.csv_candidate_inventory(jsonb,bytea,bigint) FROM PUBLIC;

-- Trusted processor only, exact fenced token. Independently reconstruct the
-- admitted raw CSV inventory from candidates in SQL; a dropped/changed/reordered
-- row cannot silently become a successful extraction. No source key flows out.
CREATE FUNCTION m46.store_extraction(gid uuid,tok bytea,req uuid,p jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r m46.extraction_run%ROWTYPE; n int; ok boolean;
BEGIN
 SELECT step.ok INTO ok FROM m46.step_extraction(gid,tok,'CHECK',req) AS step;
 IF ok IS DISTINCT FROM true THEN RETURN false; END IF;
 SELECT x.* INTO r FROM m46.extraction_run x JOIN m46.processing_grant g ON g.id=x.grant_id
  WHERE g.id=gid AND g.state='DISPATCHED' AND g.token_hash=sha256(tok)
   AND g.inquiry_id=x.inquiry_id AND g.document_id=x.document_id AND g.sha=x.sha AND g.size_bytes=x.size_bytes
   AND g.job_id=x.job_id AND g.job_version=x.job_version AND g.scan_fingerprint=x.scan_fingerprint;
 IF NOT FOUND OR p IS NULL OR jsonb_typeof(p)<>'object'
  OR octet_length(convert_to(p::text,'UTF8'))>16777216 THEN RETURN false; END IF;
 IF NOT m46.csv_candidate_inventory(p,r.sha,r.size_bytes) THEN RETURN false; END IF;
 n:=jsonb_array_length(p->'candidates');
 INSERT INTO m46.extraction_result(run_id,status,header,candidate_count,digest)
 VALUES(r.id,p->>'status',p-'candidates',n,sha256(convert_to(p::text,'UTF8')));
 INSERT INTO m46.extraction_candidate(run_id,ordinal,row_start,row_end,sheet,page,candidate,digest)
 SELECT r.id,o::integer,o::integer,o::integer,NULL,NULL,j,sha256(convert_to(j::text,'UTF8'))
 FROM jsonb_array_elements(p->'candidates') WITH ORDINALITY AS c(j,o);
 RETURN true;
END $$;

-- The paired deferred integrity guards prevent a processor from committing
-- a result before FINISH, or FINISH without a corresponding complete result.
CREATE FUNCTION m46.extraction_completion_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE rid uuid; gid uuid; cnt integer; expected integer; final_state text;
BEGIN
 IF TG_TABLE_NAME='processing_grant' THEN
  gid:=NEW.id;
  SELECT id INTO rid FROM m46.extraction_run WHERE grant_id=gid;
  IF NOT FOUND THEN RETURN NULL; END IF;
 ELSE
  rid:=NEW.run_id;
  SELECT grant_id INTO STRICT gid FROM m46.extraction_run WHERE id=rid;
 END IF;
 SELECT state INTO STRICT final_state FROM m46.processing_grant WHERE id=gid;
 SELECT candidate_count INTO expected FROM m46.extraction_result WHERE run_id=rid;
 IF final_state='COMPLETE' OR expected IS NOT NULL THEN
  SELECT count(*) INTO cnt FROM m46.extraction_candidate WHERE run_id=rid;
  IF final_state<>'COMPLETE' OR expected IS NULL OR cnt<>expected THEN
   RAISE EXCEPTION 'M46_EXTRACTION_RESULT_NOT_ATOMIC' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER m46_extraction_grant_complete AFTER UPDATE ON m46.processing_grant
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.state='COMPLETE') EXECUTE FUNCTION m46.extraction_completion_guard();
CREATE CONSTRAINT TRIGGER m46_extraction_result_complete AFTER INSERT ON m46.extraction_result
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION m46.extraction_completion_guard();

ALTER FUNCTION m46.extraction_read_scope(uuid,uuid,int,uuid) OWNER TO stdu_m46_persistence_owner;
ALTER FUNCTION m46.extraction_receipt(uuid) OWNER TO stdu_m46_persistence_owner;
ALTER FUNCTION m46.inspect_extraction(uuid,uuid,int,uuid,uuid) OWNER TO stdu_m46_persistence_owner;
ALTER FUNCTION m46.start_extraction(uuid,uuid,int,uuid,uuid,uuid) OWNER TO stdu_m46_persistence_owner;
ALTER FUNCTION m46.store_extraction(uuid,bytea,uuid,jsonb) OWNER TO stdu_m46_persistence_owner;
ALTER FUNCTION m46.extraction_completion_guard() OWNER TO stdu_m46_persistence_owner;
REVOKE ALL ON FUNCTION m46.extraction_read_scope(uuid,uuid,int,uuid),m46.extraction_receipt(uuid),
 m46.inspect_extraction(uuid,uuid,int,uuid,uuid),m46.start_extraction(uuid,uuid,int,uuid,uuid,uuid),
 m46.store_extraction(uuid,bytea,uuid,jsonb),m46.extraction_completion_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION m46.inspect_extraction(uuid,uuid,int,uuid,uuid),m46.start_extraction(uuid,uuid,int,uuid,uuid,uuid) TO stdu_runtime;
GRANT EXECUTE ON FUNCTION m46.store_extraction(uuid,bytea,uuid,jsonb) TO stdu_m46_processor;
COMMIT;
