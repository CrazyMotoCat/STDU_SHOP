-- R1-011 / M4.6.1 processing-only admission. Isolated installation; never run
-- from the normal Prisma chain. SQL procedures are the authority, not Node flags.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'stdu_m46_isolated' OR
     current_setting('stdu.m46_isolated',true) IS DISTINCT FROM 'reviewed-synthetic' THEN
    RAISE EXCEPTION 'M46_ISOLATED_DATABASE_REQUIRED';
  END IF;
END $$;
CREATE ROLE stdu_m46_admission_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stdu_m46_processor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public,m46 TO stdu_m46_admission_owner;
GRANT USAGE ON SCHEMA m46 TO stdu_runtime, stdu_m46_processor;
-- Non-login owner only, no direct DML grants to processor or web. Single-column
-- UPDATE privilege is required by PG for FOR SHARE (identity never mutated).
GRANT SELECT ON public.inquiry,public.inquiry_source_document,public.inquiry_source_document_scan_job,
  public.staff_user,public.staff_session,public.role,public.user_role,public.role_permission,public.permission,
  m46.profile_proof,m46.fixture_corpus,m46.scanner_status TO stdu_m46_admission_owner;
GRANT UPDATE(ready) ON m46.scanner_status TO stdu_m46_admission_owner;
GRANT UPDATE(id) ON public.inquiry,public.staff_user,public.staff_session TO stdu_m46_admission_owner;
GRANT UPDATE(enabled) ON m46.fixture_corpus TO stdu_m46_admission_owner;

-- Add exactly this one isolated action to the existing closed staff-role audit
-- array. The wrapper/registry and every other permission/validation stay intact.
DO $$
DECLARE def text; anchor constant text := '''files.metadata.read'',''catalog.references.read''';
  probe jsonb; k text;
BEGIN
  SELECT pg_get_functiondef('public.audit_event_valid_r1_002(text,text,text,jsonb)'::regprocedure) INTO STRICT def;
  IF (length(def)-length(replace(def,anchor,''))) IS DISTINCT FROM length(anchor)
    OR position(quote_literal('specifications.process') in def)>0 THEN RAISE EXCEPTION 'M46_RBAC_BASELINE_MISMATCH'; END IF;
  EXECUTE replace(def,anchor,anchor||','||quote_literal('specifications.process'));
  FOREACH k IN ARRAY ARRAY['addedPermissions','removedPermissions'] LOOP
    probe:=jsonb_build_object('roleId','46000000-0000-4000-8000-000000000033','addedPermissions','[]'::jsonb,
      'removedPermissions','[]'::jsonb,'affectedUserCount',0) || jsonb_build_object(k,jsonb_build_array('specifications.process'));
    IF public.audit_event_valid('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',probe) IS DISTINCT FROM true OR
      public.audit_event_valid('staff.role.permissions.changed','SUCCESS','ROLE_PERMISSIONS_CHANGED',probe||jsonb_build_object(k,jsonb_build_array('specifications.arbitrary'))) IS DISTINCT FROM false
      THEN RAISE EXCEPTION 'M46_RBAC_PARITY_FAILED'; END IF;
  END LOOP;
END $$;
-- Register the new isolated action, never grant it to existing staff/roles here.
INSERT INTO public.permission(id,code,description)
VALUES ('46000000-0000-4000-8000-000000000001','specifications.process','Process an exact admitted source of the assigned inquiry without original download.');

CREATE TABLE m46.processing_grant (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose text NOT NULL DEFAULT 'EXTRACT_SPECIFICATION' CHECK(purpose='EXTRACT_SPECIFICATION'),
  policy text NOT NULL DEFAULT 'spec-processing-v1' CHECK(policy='spec-processing-v1'),
  inquiry_id uuid NOT NULL REFERENCES public.inquiry(id), inquiry_version int NOT NULL,
  document_id uuid NOT NULL REFERENCES public.inquiry_source_document(id),
  job_id uuid NOT NULL REFERENCES public.inquiry_source_document_scan_job(id), job_version int NOT NULL, health_epoch bigint NOT NULL CHECK(health_epoch>0),
  scan_fingerprint bytea NOT NULL CHECK(octet_length(scan_fingerprint)=32),
  source_key varchar(128) NOT NULL, sha bytea NOT NULL CHECK(octet_length(sha)=32),
  size_bytes bigint NOT NULL CHECK(size_bytes BETWEEN 1 AND 262144), mime text NOT NULL CHECK(mime='text/csv'),
  actor_id uuid NOT NULL REFERENCES public.staff_user(id), session_id uuid NOT NULL REFERENCES public.staff_session(id),
  auth_version int NOT NULL, request_id uuid NOT NULL, issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK(expires_at>issued_at),
  state text NOT NULL CHECK(state IN ('ISSUED','CLAIMED','READING','DISPATCHED','COMPLETE','REVOKED','CANCELLED','FAILED')),
  token_hash bytea CHECK(octet_length(token_hash)=32),
  UNIQUE(actor_id,request_id)
);
CREATE INDEX m46_grant_document_idx ON m46.processing_grant(document_id,state);
CREATE TABLE m46.access_event (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  happened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  grant_id uuid, actor_id uuid, request_id uuid NOT NULL,
  operation text NOT NULL CHECK(operation IN ('ISSUE','CLAIM','OPEN','DISPATCH','FINISH','CANCEL','FAIL','REVOKE','CHECK')),
  outcome text NOT NULL CHECK(outcome IN ('OK','DENIED','FAILED'))
);
CREATE TRIGGER m46_audit_immutable BEFORE UPDATE OR DELETE ON m46.access_event
  FOR EACH ROW EXECUTE FUNCTION public.reject_immutable_history();
CREATE TRIGGER m46_audit_no_truncate BEFORE TRUNCATE ON m46.access_event
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_immutable_truncate();
ALTER TABLE m46.processing_grant OWNER TO stdu_m46_admission_owner;
GRANT INSERT ON m46.access_event TO stdu_m46_admission_owner;
GRANT USAGE ON SEQUENCE m46.access_event_id_seq TO stdu_m46_admission_owner;

-- No client evidence arguments. A legacy CLEAN, Cloudmersive verdict, bare hash,
-- grant UUID or even a Stage B result without the independent proof cannot join.
CREATE VIEW m46.qualified_source AS
SELECT d.id AS document_id,d.inquiry_id,d.sha256 AS sha,d.size_bytes,d.storage_key,d.detected_mime_type AS mime,
       j.id AS job_id,j.completed_job_version AS job_version,j.finalize_fingerprint AS scan_fingerprint,h.epoch AS health_epoch,
       j.signature_database_date + interval '24 hours' AS scanner_deadline, h.observed_at + interval '10 seconds' AS health_deadline
FROM public.inquiry_source_document d
JOIN public.inquiry_source_document_scan_job j ON j.source_document_id=d.id AND j.source_storage_key=d.storage_key
 AND j.source_sha256=d.sha256 AND j.source_size_bytes=d.size_bytes
JOIN m46.profile_proof e ON e.job_id=j.id AND e.job_version=j.completed_job_version AND e.document_id=d.id
 AND e.inquiry_id=d.inquiry_id AND e.sha=d.sha256 AND e.size_bytes=d.size_bytes AND e.lease_hash=j.completed_lease_token_hash
JOIN m46.fixture_corpus c ON c.sha=e.sha AND c.size_bytes=e.size_bytes AND c.profile=e.profile AND c.generation=e.corpus_generation AND c.enabled
JOIN m46.scanner_status h ON h.singleton AND h.ready AND h.engine=j.engine_version
 AND h.sig_version=j.signature_database_version AND h.sig_date=j.signature_database_date AND h.fingerprint=j.signature_set_fingerprint
 AND h.observed_at<=clock_timestamp() AND h.observed_at+interval '10 seconds'>clock_timestamp()
WHERE d.safety_state='CLEAN' AND d.detected_mime_type='text/csv' AND j.status='COMPLETE' AND j.failure_code IS NULL
 AND j.engine_version='ClamAV 1.4.7' AND j.version=j.completed_job_version+1
 AND j.signature_set_fingerprint IS NOT NULL AND j.finalize_fingerprint IS NOT NULL
 AND j.signature_database_version IS NOT NULL AND j.signature_database_date <= clock_timestamp()
 AND j.signature_database_date + interval '24 hours'>clock_timestamp()
 AND j.completed_at <= clock_timestamp() AND j.completed_at>=e.verified_at AND j.completed_at<e.expires_at
 AND e.policy='spec-processing-v1' AND e.profile='CSV-ASCII-1';
ALTER VIEW m46.qualified_source OWNER TO stdu_m46_admission_owner;

-- Share the existing account/role writer lock; lock user, session, then inquiry
-- in the same order used by Nest. Hold through each individual action transaction.
CREATE FUNCTION m46.actor_scope(a uuid, s uuid, av int, iq uuid)
RETURNS int LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE v int;
BEGIN
  IF a IS NULL OR s IS NULL OR av IS NULL OR iq IS NULL THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock_shared(1398031445,2);
  PERFORM 1 FROM public.staff_user WHERE id=a FOR SHARE;
  PERFORM 1 FROM public.staff_session WHERE id=s FOR SHARE;
  SELECT i.version INTO v FROM public.inquiry i WHERE i.id=iq AND i.assigned_engineer_user_id=a
    AND i.status IN ('TRIAGE','NEEDS_CLARIFICATION','ENGINEERING_REVIEW') FOR SHARE;
  IF v IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.staff_user u JOIN public.staff_session ss ON ss.staff_user_id=u.id
    WHERE u.id=a AND ss.id=s AND u.state='ACTIVE' AND NOT u.password_change_required AND u.auth_version=av
      AND ss.auth_version=av AND ss.revoked_at IS NULL AND ss.absolute_expires_at>clock_timestamp()
      AND ss.last_seen_at+make_interval(secs=>ss.idle_timeout_seconds)>clock_timestamp()
  ) THEN RETURN NULL; END IF;
  IF NOT (SELECT COALESCE(bool_or(p.code='specifications.process'),false)
    AND COALESCE(bool_or(p.code='inquiries.documents.read'),false)
    AND COALESCE(bool_or(p.code IN ('inquiries.read_assigned','inquiries.read_all')),false)
    FROM public.user_role ur JOIN public.role r ON r.id=ur.role_id AND r.state='ACTIVE'
    JOIN public.role_permission rp ON rp.role_id=r.id JOIN public.permission p ON p.id=rp.permission_id
    WHERE ur.staff_user_id=a) THEN RETURN NULL; END IF;
  RETURN v;
END $$;

CREATE FUNCTION m46.issue(a uuid,s uuid,av int,iq uuid,doc uuid,req uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v int; sid uuid; existing m46.processing_grant%ROWTYPE; source m46.qualified_source%ROWTYPE; n timestamptz; staff_deadline timestamptz;
BEGIN
  IF req IS NULL THEN RETURN NULL; END IF;
  v:=m46.actor_scope(a,s,av,iq);
  IF v IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(a::text||req::text,46));
    PERFORM pg_advisory_xact_lock(hashtextextended(doc::text,47));
    PERFORM 1 FROM m46.fixture_corpus c JOIN public.inquiry_source_document d ON d.id=doc AND d.inquiry_id=iq
      AND c.sha=d.sha256 AND c.size_bytes=d.size_bytes AND c.profile='CSV-ASCII-1' AND c.enabled FOR SHARE OF c;
    PERFORM 1 FROM m46.scanner_status h WHERE h.singleton FOR SHARE;
    SELECT g.* INTO existing FROM m46.processing_grant g WHERE g.actor_id=a AND g.request_id=req FOR UPDATE;
    -- Actor session, source and scanner must still be valid *after* every lock wait.
    v:=m46.actor_scope(a,s,av,iq);
    SELECT q.* INTO source FROM m46.qualified_source q WHERE q.document_id=doc AND q.inquiry_id=iq;
    SELECT least(ss.absolute_expires_at,ss.last_seen_at+make_interval(secs=>ss.idle_timeout_seconds)) INTO staff_deadline
      FROM public.staff_session ss WHERE ss.id=s;
    n:=clock_timestamp();
    IF v IS NOT NULL AND source.document_id IS NOT NULL AND staff_deadline>n AND source.scanner_deadline>n THEN
      IF existing.id IS NOT NULL THEN
        IF existing.inquiry_id=iq AND existing.document_id=doc AND existing.session_id=s AND existing.auth_version=av
           AND existing.inquiry_version=v AND existing.expires_at>n AND existing.state IN ('ISSUED','CLAIMED','READING','DISPATCHED','COMPLETE')
           AND existing.scan_fingerprint=source.scan_fingerprint AND existing.health_epoch=source.health_epoch THEN sid:=existing.id; END IF;
      ELSIF least(staff_deadline,source.scanner_deadline)>n+interval '1 second' AND (SELECT count(*) FROM m46.processing_grant g
          WHERE g.document_id=doc AND g.expires_at>n AND g.state IN ('ISSUED','CLAIMED','READING','DISPATCHED'))<8 THEN
        INSERT INTO m46.processing_grant(inquiry_id,inquiry_version,document_id,job_id,job_version,health_epoch,scan_fingerprint,source_key,sha,size_bytes,mime,
          actor_id,session_id,auth_version,request_id,issued_at,expires_at,state)
        VALUES(iq,v,doc,source.job_id,source.job_version,source.health_epoch,source.scan_fingerprint,source.storage_key,source.sha,source.size_bytes,source.mime,
          a,s,av,req,n,least(n+interval '120 seconds',staff_deadline,source.scanner_deadline),'ISSUED') RETURNING id INTO sid;
      END IF;
    END IF;
  END IF;
  INSERT INTO m46.access_event(grant_id,actor_id,request_id,operation,outcome)
    VALUES(sid,a,req,'ISSUE',CASE WHEN sid IS NULL THEN 'DENIED' ELSE 'OK' END);
  RETURN sid;
END $$;

-- A grant is not a bearer token. Only the dedicated broker identity with a new
-- 256-bit in-memory secret may claim; the DB retains only its SHA-256. Every
-- step uses trusted time and current role/session/assignment/scan/source facts.
CREATE FUNCTION m46.step(gid uuid,tok bytea,op text,req uuid)
RETURNS TABLE(ok boolean, storage_key text, sha bytea, size_bytes bigint, mime text, document_id uuid,inquiry_id uuid, budget_ms integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g m46.processing_grant%ROWTYPE; src m46.qualified_source%ROWTYPE; v int; accepted boolean:=false; next_state text; remaining int;
BEGIN
  IF req IS NULL OR op IS NULL OR op NOT IN ('CLAIM','OPEN','DISPATCH','FINISH','CANCEL','FAIL','CHECK') THEN RETURN; END IF;
  SELECT * INTO g FROM m46.processing_grant WHERE id=gid;
  IF FOUND AND tok IS NOT NULL AND octet_length(tok)=32 THEN
    -- Lock in invariant order; reread the grant after all waits.
    v:=m46.actor_scope(g.actor_id,g.session_id,g.auth_version,g.inquiry_id);
    PERFORM 1 FROM m46.fixture_corpus c WHERE c.sha=g.sha AND c.size_bytes=g.size_bytes AND c.profile='CSV-ASCII-1' AND c.enabled FOR SHARE;
    PERFORM 1 FROM m46.scanner_status h WHERE h.singleton FOR SHARE;
    SELECT * INTO g FROM m46.processing_grant WHERE id=gid FOR UPDATE;
    v:=m46.actor_scope(g.actor_id,g.session_id,g.auth_version,g.inquiry_id);
    IF op IN ('CANCEL','FAIL') AND g.token_hash=sha256(tok) AND g.state IN ('CLAIMED','READING','DISPATCHED') THEN
      accepted:=true; next_state:=CASE WHEN op='FAIL' THEN 'FAILED' ELSE 'CANCELLED' END;
    ELSIF g.inquiry_version=v AND g.expires_at>clock_timestamp() AND g.policy='spec-processing-v1' AND g.purpose='EXTRACT_SPECIFICATION' THEN
      SELECT q.* INTO src FROM m46.qualified_source q WHERE q.job_id=g.job_id AND q.job_version=g.job_version
        AND q.document_id=g.document_id AND q.inquiry_id=g.inquiry_id AND q.sha=g.sha AND q.size_bytes=g.size_bytes
        AND q.storage_key=g.source_key AND q.mime=g.mime AND q.scan_fingerprint=g.scan_fingerprint AND q.health_epoch=g.health_epoch;
      SELECT floor(extract(epoch from (least(g.expires_at,src.scanner_deadline,src.health_deadline,ss.absolute_expires_at,
        ss.last_seen_at+make_interval(secs=>ss.idle_timeout_seconds))-clock_timestamp()))*1000)::integer INTO remaining
      FROM public.staff_session ss WHERE ss.id=g.session_id;
      IF src.document_id IS NOT NULL AND remaining>0 THEN
        IF op='CLAIM' AND g.state='ISSUED' AND g.token_hash IS NULL
          AND pg_try_advisory_xact_lock(1398031445,47) AND NOT EXISTS (
            SELECT 1 FROM m46.processing_grant other WHERE other.id<>gid AND other.state IN ('CLAIMED','READING','DISPATCHED') AND other.expires_at>clock_timestamp()
          ) THEN accepted:=true; next_state:='CLAIMED';
        ELSIF g.token_hash=sha256(tok) THEN
          IF op='OPEN' AND g.state='CLAIMED' THEN accepted:=true; next_state:='READING';
          ELSIF op='DISPATCH' AND g.state='READING' THEN accepted:=true; next_state:='DISPATCHED';
          ELSIF op='FINISH' AND g.state='DISPATCHED' THEN accepted:=true; next_state:='COMPLETE';
          ELSIF op='CHECK' AND g.state IN ('READING','DISPATCHED') THEN accepted:=true;
          END IF;
        END IF;
      END IF;
    END IF;
    IF accepted AND next_state IS NOT NULL THEN
      UPDATE m46.processing_grant SET state=next_state,token_hash=CASE WHEN op='CLAIM' THEN sha256(tok) ELSE token_hash END WHERE id=gid;
    END IF;
  END IF;
  IF op<>'CHECK' OR NOT accepted THEN
    INSERT INTO m46.access_event(grant_id,actor_id,request_id,operation,outcome)
      VALUES(gid,g.actor_id,req,op,CASE WHEN accepted AND op='FAIL' THEN 'FAILED' WHEN accepted THEN 'OK' ELSE 'DENIED' END);
  END IF;
  RETURN QUERY SELECT accepted,
    CASE WHEN accepted AND op='OPEN' THEN g.source_key::text END,
    CASE WHEN accepted AND op='OPEN' THEN g.sha END,CASE WHEN accepted AND op='OPEN' THEN g.size_bytes END,
    CASE WHEN accepted AND op='OPEN' THEN g.mime END,CASE WHEN accepted AND op='OPEN' THEN g.document_id END,
    CASE WHEN accepted AND op='OPEN' THEN g.inquiry_id END,CASE WHEN accepted THEN remaining END;
END $$;

CREATE FUNCTION m46.revoke(a uuid,s uuid,av int,iq uuid,gid uuid,req uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE success boolean:=false;
BEGIN
  IF req IS NULL THEN RETURN false; END IF;
  IF m46.actor_scope(a,s,av,iq) IS NOT NULL THEN
    PERFORM 1 FROM m46.processing_grant WHERE id=gid AND inquiry_id=iq FOR UPDATE;
    IF m46.actor_scope(a,s,av,iq) IS NOT NULL THEN
    UPDATE m46.processing_grant SET state='REVOKED' WHERE id=gid AND inquiry_id=iq AND state IN ('ISSUED','CLAIMED','READING','DISPATCHED');
    success:=FOUND;
    END IF;
  END IF;
  INSERT INTO m46.access_event(grant_id,actor_id,request_id,operation,outcome)
    VALUES(gid,a,req,'REVOKE',CASE WHEN success THEN 'OK' ELSE 'DENIED' END);
  RETURN success;
END $$;
ALTER FUNCTION m46.actor_scope(uuid,uuid,int,uuid) OWNER TO stdu_m46_admission_owner;
ALTER FUNCTION m46.issue(uuid,uuid,int,uuid,uuid,uuid) OWNER TO stdu_m46_admission_owner;
ALTER FUNCTION m46.step(uuid,bytea,text,uuid) OWNER TO stdu_m46_admission_owner;
ALTER FUNCTION m46.revoke(uuid,uuid,int,uuid,uuid,uuid) OWNER TO stdu_m46_admission_owner;
REVOKE ALL ON FUNCTION m46.actor_scope(uuid,uuid,int,uuid),m46.issue(uuid,uuid,int,uuid,uuid,uuid),
  m46.step(uuid,bytea,text,uuid),m46.revoke(uuid,uuid,int,uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION m46.issue(uuid,uuid,int,uuid,uuid,uuid),m46.revoke(uuid,uuid,int,uuid,uuid,uuid) TO stdu_runtime;
GRANT EXECUTE ON FUNCTION m46.step(uuid,bytea,text,uuid) TO stdu_m46_processor;
COMMIT;
