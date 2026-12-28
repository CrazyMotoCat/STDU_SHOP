-- M4.6 isolation-only. Reuses Stage B's four protected claim/read/finalize/retry
-- procedures from 5c4b6f4a, NOT its old audit-wrapper or enablement policy.
-- This file and 02-admission.sql are NEVER in the Prisma migration directory.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'stdu_m46_isolated' OR
     current_setting('stdu.m46_isolated', true) IS DISTINCT FROM 'reviewed-synthetic' THEN
    RAISE EXCEPTION 'M46_ISOLATED_DATABASE_REQUIRED';
  END IF;
END $$;
DO $$
BEGIN
  -- The names are reserved for this additive migration. Reusing an existing
  -- role could inherit unknown ACLs or object ownership into scanner authority.
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN (
      'stdu_scan_migration_owner','stdu_scan_worker','stdu_scan_operator'
    )
  ) THEN
    RAISE EXCEPTION 'R1-010D reserved scanner role names must be absent before migration';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stdu_scan_migration_owner') THEN
    CREATE ROLE stdu_scan_migration_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS;
  ELSIF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'stdu_scan_migration_owner'
      AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'stdu_scan_migration_owner exists with unsafe attributes';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stdu_scan_worker') THEN
    CREATE ROLE stdu_scan_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS;
  ELSIF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'stdu_scan_worker'
      AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'stdu_scan_worker exists with unsafe attributes';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stdu_scan_operator') THEN
    CREATE ROLE stdu_scan_operator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS;
  ELSIF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'stdu_scan_operator'
      AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'stdu_scan_operator exists with unsafe attributes';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_auth_members m
    JOIN pg_roles granted_role ON granted_role.oid=m.roleid
    JOIN pg_roles member_role ON member_role.oid=m.member
    WHERE granted_role.rolname IN (
      'stdu_scan_migration_owner','stdu_scan_worker','stdu_scan_operator'
    ) OR member_role.rolname IN (
      'stdu_scan_migration_owner','stdu_scan_worker','stdu_scan_operator'
    )
  ) THEN
    RAISE EXCEPTION 'R1-010D roles must not have pre-existing role memberships';
  END IF;
END;
$$;

CREATE TABLE inquiry_source_document_scan_job (
  id uuid PRIMARY KEY,
  source_document_id uuid NOT NULL UNIQUE,
  source_storage_key varchar(128) NOT NULL,
  source_sha256 bytea NOT NULL,
  source_size_bytes bigint NOT NULL,
  status text NOT NULL DEFAULT 'PENDING',
  attempt_count integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  available_at timestamptz(6) NOT NULL DEFAULT transaction_timestamp(),
  lease_token_hash bytea,
  lease_expires_at timestamptz(6),
  failure_code text,
  engine_version varchar(80),
  signature_database_version varchar(80),
  signature_database_date timestamptz(6),
  signature_set_fingerprint bytea,
  completed_job_version integer,
  completed_lease_token_hash bytea,
  finalize_fingerprint bytea,
  last_attempt_at timestamptz(6),
  last_scan_duration_ms integer,
  completed_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT transaction_timestamp(),
  updated_at timestamptz(6) NOT NULL DEFAULT transaction_timestamp(),
  CONSTRAINT inquiry_scan_job_source_fk FOREIGN KEY (source_document_id)
    REFERENCES inquiry_source_document(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT inquiry_scan_job_storage_key_check CHECK (source_storage_key ~ '^[a-f0-9]{64}$'),
  CONSTRAINT inquiry_scan_job_sha256_check CHECK (octet_length(source_sha256) = 32),
  CONSTRAINT inquiry_scan_job_size_check CHECK (source_size_bytes BETWEEN 1 AND 52428800),
  CONSTRAINT inquiry_scan_job_status_check CHECK (status IN ('PENDING','LEASED','RETRY_WAIT','COMPLETE','STOPPED')),
  CONSTRAINT inquiry_scan_job_attempt_check CHECK (attempt_count BETWEEN 0 AND 5),
  CONSTRAINT inquiry_scan_job_version_check CHECK (version > 0),
  CONSTRAINT inquiry_scan_job_lease_check CHECK (
    ((lease_token_hash IS NULL) = (lease_expires_at IS NULL))
    AND ((status = 'LEASED') = (lease_token_hash IS NOT NULL))
    AND (lease_token_hash IS NULL OR octet_length(lease_token_hash) = 32)
  ),
  CONSTRAINT inquiry_scan_job_failure_check CHECK (failure_code IS NULL OR failure_code IN (
    'SCANNER_UNAVAILABLE','SCAN_TIMEOUT','STREAM_INTERRUPTED','PROTOCOL_ERROR',
    'SIGNATURES_STALE','SIGNATURES_CHANGED','SOURCE_MISMATCH','SCAN_LIMIT_EXCEEDED',
    'ENCRYPTED_OR_UNSCANNABLE','INTERNAL_ERROR'
  )),
  CONSTRAINT inquiry_scan_job_metadata_pair_check CHECK (
    ((engine_version IS NULL) = (signature_database_version IS NULL))
    AND ((engine_version IS NULL) = (signature_database_date IS NULL))
    AND ((engine_version IS NULL) = (signature_set_fingerprint IS NULL))
    AND (signature_set_fingerprint IS NULL OR octet_length(signature_set_fingerprint) = 32)
  ),
  CONSTRAINT inquiry_scan_job_completed_pair_check CHECK (
    ((completed_job_version IS NULL) = (completed_lease_token_hash IS NULL))
    AND ((completed_job_version IS NULL) = (finalize_fingerprint IS NULL))
    AND (completed_job_version IS NULL OR completed_job_version > 0)
    AND (completed_lease_token_hash IS NULL OR octet_length(completed_lease_token_hash) = 32)
    AND (finalize_fingerprint IS NULL OR octet_length(finalize_fingerprint) = 32)
  ),
  CONSTRAINT inquiry_scan_job_duration_check CHECK (last_scan_duration_ms IS NULL OR last_scan_duration_ms BETWEEN 0 AND 180000),
  CONSTRAINT inquiry_scan_job_completion_check CHECK ((status IN ('COMPLETE','STOPPED')) = (completed_at IS NOT NULL))
);
CREATE INDEX inquiry_scan_job_queue_idx
  ON inquiry_source_document_scan_job(status, available_at, created_at, id);
CREATE INDEX inquiry_scan_job_lease_expiry_idx
  ON inquiry_source_document_scan_job(status, lease_expires_at, id);
CREATE UNIQUE INDEX inquiry_scan_job_active_lease_hash_key
  ON inquiry_source_document_scan_job(lease_token_hash) WHERE lease_token_hash IS NOT NULL;

-- Existing quarantined originals are preserved verbatim; terminal documents are not queued.
INSERT INTO inquiry_source_document_scan_job (
  id, source_document_id, source_storage_key, source_sha256, source_size_bytes,
  status, attempt_count, version, available_at, created_at, updated_at
)
SELECT gen_random_uuid(), id, storage_key, sha256, size_bytes,
       'PENDING', 0, 1, transaction_timestamp(), transaction_timestamp(), transaction_timestamp()
FROM inquiry_source_document
WHERE safety_state = 'QUARANTINED'
ON CONFLICT (source_document_id) DO NOTHING;

-- Preserve earlier audit validation and add only the allowlisted scan control action.
CREATE FUNCTION public.m46_scan_audit_valid(p_action text, p_outcome text, p_reason text, p_changes jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_keys text[] := ARRAY['version'];
  v_key text;
  v_value jsonb;
BEGIN
  IF p_action <> 'inquiry.document.scan_job_control_changed' THEN
    RETURN false;
  END IF;
  IF p_outcome <> 'SUCCESS' OR p_reason NOT IN (
    'SCAN_ATTEMPT_CLAIMED','SCAN_RETRY_SCHEDULED','SCAN_ATTEMPTS_EXHAUSTED','SCAN_OPERATOR_RETRY'
  ) THEN RETURN false; END IF;
  IF p_reason = 'SCAN_OPERATOR_RETRY' THEN v_keys := ARRAY['correlationId','version']; END IF;
  IF p_changes IS NULL OR jsonb_typeof(p_changes) <> 'object'
     OR (SELECT count(*) FROM jsonb_object_keys(p_changes)) <> cardinality(v_keys)
     OR EXISTS (SELECT 1 FROM unnest(v_keys) k WHERE NOT (p_changes ? k)) THEN RETURN false; END IF;
  FOR v_key,v_value IN SELECT key,value FROM jsonb_each(p_changes) LOOP
    IF v_key = 'version' THEN
      IF jsonb_typeof(v_value) <> 'number' OR v_value #>> '{}' !~ '^[1-9][0-9]*$'
         OR (v_value #>> '{}')::numeric > 2147483647 THEN RETURN false; END IF;
    ELSIF v_key = 'correlationId' THEN
      IF jsonb_typeof(v_value) <> 'string'
         OR v_value #>> '{}' !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{2,119}$' THEN RETURN false; END IF;
    ELSE RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END;
$$;


-- Keep every newer supplier/content/catalog audit validator and its shape.
ALTER FUNCTION public.audit_event_valid(text,text,text,jsonb) RENAME TO audit_event_valid_pre_m46;
CREATE FUNCTION public.audit_event_valid(p_action text,p_outcome text,p_reason text,p_changes jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE BEGIN ATOMIC
  SELECT CASE WHEN p_action='inquiry.document.scan_job_control_changed'
    THEN public.m46_scan_audit_valid(p_action,p_outcome,p_reason,p_changes)
    ELSE public.audit_event_valid_pre_m46(p_action,p_outcome,p_reason,p_changes) END;
END;
ALTER TABLE public.audit_event DROP CONSTRAINT audit_event_registry_check;
ALTER TABLE public.audit_event ADD CONSTRAINT audit_event_registry_check CHECK
  (public.audit_event_valid(action,outcome,reason_code,changes));
DO $$
DECLARE c text; prev text; new_shape text;
BEGIN
  FOREACH c IN ARRAY ARRAY['audit_event_entity_type_check','audit_event_inquiry_actor_check','audit_event_inquiry_entity_action_check'] LOOP
    SELECT pg_get_expr(conbin,conrelid) INTO STRICT prev FROM pg_constraint WHERE conname=c AND conrelid='public.audit_event'::regclass;
    new_shape := CASE WHEN c='audit_event_inquiry_actor_check' THEN 'actor_kind = ''OPERATOR'''
      ELSE 'entity_type = ''InquirySourceDocumentScanJob''' END;
    EXECUTE format('ALTER TABLE public.audit_event DROP CONSTRAINT %I',c);
    EXECUTE format('ALTER TABLE public.audit_event ADD CONSTRAINT %I CHECK (CASE WHEN action=%L THEN %s ELSE (%s) END)',c,'inquiry.document.scan_job_control_changed',new_shape,prev);
  END LOOP;
END $$;

-- No PUBLIC schema access, data, positive verdicts or processing grants by default.
CREATE ROLE stdu_m46_verifier NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE SCHEMA m46;
REVOKE ALL ON SCHEMA m46 FROM PUBLIC;
CREATE TABLE m46.fixture_corpus (
  sha bytea NOT NULL CHECK(octet_length(sha)=32), size_bytes bigint NOT NULL CHECK(size_bytes BETWEEN 1 AND 52428800),
  profile text NOT NULL CHECK(profile IN ('CSV-ASCII-1','NEGATIVE-SCAN-1')),
  CHECK(profile<>'CSV-ASCII-1' OR size_bytes<=262144), enabled boolean NOT NULL DEFAULT false, generation bigint NOT NULL DEFAULT 1 CHECK(generation>0),
  PRIMARY KEY (sha,size_bytes,profile)
);
CREATE FUNCTION m46.rotate_corpus() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF (OLD.sha,OLD.size_bytes,OLD.profile) IS DISTINCT FROM (NEW.sha,NEW.size_bytes,NEW.profile)
    OR NEW.generation IS DISTINCT FROM OLD.generation THEN RAISE EXCEPTION 'M46_CORPUS_IDENTITY_IMMUTABLE'; END IF;
  IF NEW.enabled IS DISTINCT FROM OLD.enabled THEN NEW.generation:=OLD.generation+1; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER m46_corpus_state BEFORE UPDATE ON m46.fixture_corpus FOR EACH ROW EXECUTE FUNCTION m46.rotate_corpus();
-- Runtime availability is independently checked through authenticated DB writes
-- from the isolated scanner principal. No original data are part of a heartbeat.
CREATE TABLE m46.scanner_status (
  singleton boolean PRIMARY KEY CHECK(singleton), ready boolean NOT NULL, epoch bigint NOT NULL DEFAULT 1 CHECK(epoch>0),
  observed_at timestamptz NOT NULL, engine text, sig_version text, sig_date timestamptz, fingerprint bytea,
  CHECK(NOT ready OR (engine='ClamAV 1.4.7' AND sig_version IS NOT NULL AND sig_date IS NOT NULL AND octet_length(fingerprint)=32))
);
GRANT SELECT,INSERT,UPDATE ON m46.scanner_status TO stdu_scan_migration_owner;
CREATE FUNCTION m46.note_scanner_readiness(r boolean, en text, sv text, sd timestamptz, fp bytea)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t timestamptz:=statement_timestamp(); qualified boolean;
BEGIN
  qualified:=COALESCE(r AND en='ClamAV 1.4.7' AND sv ~ '^[0-9]{1,10}$' AND sd BETWEEN t-interval '24 hours' AND t
    AND fp=sha256(convert_to('["'||en||'","'||sv||'","'||to_char(sd AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')||'"]','UTF8')),false);
  INSERT INTO m46.scanner_status AS now_status(singleton,ready,observed_at,engine,sig_version,sig_date,fingerprint)
  VALUES(true,qualified,t,CASE WHEN qualified THEN en END,CASE WHEN qualified THEN sv END,CASE WHEN qualified THEN sd END,CASE WHEN qualified THEN fp END)
  ON CONFLICT(singleton) DO UPDATE SET ready=excluded.ready,observed_at=excluded.observed_at,engine=excluded.engine,
    epoch=now_status.epoch+CASE WHEN (now_status.ready,now_status.fingerprint) IS DISTINCT FROM (excluded.ready,excluded.fingerprint)
      OR now_status.observed_at+interval '10 seconds'<=excluded.observed_at THEN 1 ELSE 0 END,
    sig_version=excluded.sig_version,sig_date=excluded.sig_date,fingerprint=excluded.fingerprint WHERE now_status.observed_at<=excluded.observed_at;
  RETURN qualified AND FOUND;
END $$;
ALTER FUNCTION m46.note_scanner_readiness(boolean,text,text,timestamptz,bytea) OWNER TO stdu_scan_migration_owner;
CREATE TABLE m46.profile_proof (
  job_id uuid NOT NULL REFERENCES public.inquiry_source_document_scan_job(id), job_version integer NOT NULL CHECK(job_version>0),
  inquiry_id uuid NOT NULL REFERENCES public.inquiry(id), document_id uuid NOT NULL REFERENCES public.inquiry_source_document(id),
  policy text NOT NULL CHECK(policy='spec-processing-v1'), profile text NOT NULL, corpus_generation bigint NOT NULL CHECK(corpus_generation>0), sha bytea NOT NULL,
  size_bytes bigint NOT NULL, lease_hash bytea CHECK(octet_length(lease_hash)=32),
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(), expires_at timestamptz NOT NULL,
  PRIMARY KEY(job_id,job_version), FOREIGN KEY(sha,size_bytes,profile) REFERENCES m46.fixture_corpus(sha,size_bytes,profile)
);
GRANT USAGE ON SCHEMA m46 TO stdu_scan_migration_owner,stdu_m46_verifier,stdu_scan_worker;
GRANT SELECT ON m46.fixture_corpus TO stdu_scan_migration_owner;
GRANT SELECT,INSERT,UPDATE(lease_hash) ON m46.profile_proof TO stdu_scan_migration_owner;
CREATE FUNCTION m46.fixture_job(p_doc uuid) RETURNS TABLE(job_id uuid,target_version integer)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT j.id, j.version+CASE WHEN j.status='PENDING' THEN 1 ELSE 0 END
  FROM public.inquiry_source_document_scan_job j WHERE j.source_document_id=p_doc
    AND (j.status='PENDING' OR (j.status='LEASED' AND j.lease_expires_at>clock_timestamp()));
$$;
CREATE FUNCTION m46.record_fixture_proof(p_job uuid,p_version int,p_profile text,p_sha bytea,p_size bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF p_profile IS DISTINCT FROM 'CSV-ASCII-1' THEN RETURN false; END IF;
  INSERT INTO m46.profile_proof(job_id,job_version,inquiry_id,document_id,policy,profile,corpus_generation,sha,size_bytes,expires_at)
  SELECT j.id,p_version,s.inquiry_id,s.id,'spec-processing-v1',p_profile,c.generation,s.sha256,s.size_bytes,clock_timestamp()+interval '10 minutes'
  FROM public.inquiry_source_document_scan_job j JOIN public.inquiry_source_document s ON s.id=j.source_document_id
  JOIN m46.fixture_corpus c ON c.sha=s.sha256 AND c.size_bytes=s.size_bytes AND c.profile=p_profile AND c.enabled
  JOIN public.inquiry_upload_intent i ON i.id=s.upload_intent_id AND i.inquiry_id=s.inquiry_id
  WHERE j.id=p_job AND ((j.status='PENDING' AND j.version+1=p_version)
    OR (j.status='LEASED' AND j.version=p_version AND j.lease_expires_at>clock_timestamp()))
    AND s.safety_state IN ('QUARANTINED','SCAN_ERROR') AND s.sha256=p_sha AND s.size_bytes=p_size
    AND j.source_sha256=s.sha256 AND j.source_size_bytes=s.size_bytes AND j.source_storage_key=s.storage_key
    AND s.detected_mime_type='text/csv' AND i.declared_mime_type='text/csv'
    AND i.declared_size_bytes=s.size_bytes AND (i.expected_sha256 IS NULL OR i.expected_sha256=s.sha256)
    AND i.state='CONSUMED' AND right(lower(s.original_filename),4)='.csv'
  ON CONFLICT DO NOTHING;
  RETURN FOUND;
END $$;
CREATE FUNCTION m46.pin_scan_profile(p_job uuid,p_version int,p_token bytea,p_profile text,p_sha bytea,p_size bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  UPDATE m46.profile_proof e SET lease_hash=p_token
  FROM public.inquiry_source_document_scan_job j, public.inquiry_source_document s, m46.fixture_corpus c
  WHERE e.job_id=p_job AND e.job_version=p_version AND j.id=p_job AND j.version=p_version
    AND j.status='LEASED' AND j.lease_token_hash=p_token AND j.lease_expires_at>clock_timestamp()
    AND (e.lease_hash IS NULL OR e.lease_hash=p_token) AND e.expires_at>clock_timestamp()
    AND s.id=e.document_id AND s.id=j.source_document_id AND s.inquiry_id=e.inquiry_id
    AND j.source_storage_key=s.storage_key AND s.sha256=e.sha AND s.size_bytes=e.size_bytes AND s.detected_mime_type='text/csv'
    AND j.source_sha256=p_sha AND j.source_size_bytes=p_size AND e.sha=p_sha AND e.size_bytes=p_size
    AND e.profile=p_profile AND c.sha=e.sha AND c.size_bytes=e.size_bytes AND c.profile=e.profile AND c.generation=e.corpus_generation AND c.enabled;
  RETURN FOUND;
END $$;
ALTER FUNCTION m46.fixture_job(uuid) OWNER TO stdu_scan_migration_owner;
ALTER FUNCTION m46.record_fixture_proof(uuid,int,text,bytea,bigint) OWNER TO stdu_scan_migration_owner;
ALTER FUNCTION m46.pin_scan_profile(uuid,int,bytea,text,bytea,bigint) OWNER TO stdu_scan_migration_owner;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA m46 FROM PUBLIC;
GRANT EXECUTE ON FUNCTION m46.fixture_job(uuid), m46.record_fixture_proof(uuid,int,text,bytea,bigint) TO stdu_m46_verifier;
GRANT EXECUTE ON FUNCTION m46.pin_scan_profile(uuid,int,bytea,text,bytea,bigint),m46.note_scanner_readiness(boolean,text,text,timestamptz,bytea) TO stdu_scan_worker;
GRANT UPDATE(enabled) ON m46.fixture_corpus TO stdu_scan_migration_owner;
GRANT SELECT(id,inquiry_id,declared_mime_type,declared_size_bytes,expected_sha256,state) ON public.inquiry_upload_intent TO stdu_scan_migration_owner;

CREATE FUNCTION inquiry_scan_job_insert_after_source()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.safety_state <> 'QUARANTINED' THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_SOURCE_INITIAL_STATE_INVALID' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.inquiry_source_document_scan_job (
    id,source_document_id,source_storage_key,source_sha256,source_size_bytes
  ) VALUES (gen_random_uuid(),NEW.id,NEW.storage_key,NEW.sha256,NEW.size_bytes);
  RETURN NEW;
END;
$$;
CREATE TRIGGER inquiry_scan_job_after_source_insert
  AFTER INSERT ON inquiry_source_document FOR EACH ROW EXECUTE FUNCTION inquiry_scan_job_insert_after_source();

CREATE FUNCTION inquiry_scan_claim(p_lease_token_hash bytea, p_request_id uuid)
RETURNS TABLE(job_id uuid,source_document_id uuid,expected_sha256 bytea,expected_size_bytes bigint,
              profile_limit_bytes bigint,job_version integer,lease_expires_at timestamptz,source_mime text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_job public.inquiry_source_document_scan_job%ROWTYPE;
  v_source public.inquiry_source_document%ROWTYPE;
  v_profile text;
  v_limit bigint;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF NOT pg_has_role(session_user,'stdu_scan_worker','MEMBER') THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_WORKER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_lease_token_hash IS NULL OR octet_length(p_lease_token_hash) <> 32 OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_CLAIM_ARGUMENT_INVALID' USING ERRCODE = '22023';
  END IF;

  -- Concurrency one across worker processes, not just within a Node instance.
  IF NOT pg_try_advisory_xact_lock(1398031445,46) OR EXISTS (
    SELECT 1 FROM public.inquiry_source_document_scan_job j WHERE j.status='LEASED' AND j.lease_expires_at>clock_timestamp()
  ) THEN RETURN; END IF;
  SELECT j.* INTO v_job
  FROM public.inquiry_source_document_scan_job j
  WHERE j.status = 'LEASED' AND j.lease_expires_at <= v_now AND j.attempt_count >= 5
  ORDER BY j.lease_expires_at,j.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF FOUND THEN
    SELECT s.* INTO v_source FROM public.inquiry_source_document s WHERE s.id=v_job.source_document_id FOR UPDATE;
    v_now := clock_timestamp();
    IF v_job.status<>'LEASED' OR v_job.lease_expires_at>v_now OR v_job.attempt_count<5 THEN
      RETURN;
    END IF;
    UPDATE public.inquiry_source_document_scan_job
      SET status='STOPPED',version=version+1,lease_token_hash=NULL,lease_expires_at=NULL,
          failure_code='SCANNER_UNAVAILABLE',completed_at=v_now,updated_at=v_now
      WHERE id=v_job.id RETURNING * INTO v_job;
    IF FOUND AND v_source.safety_state='QUARANTINED' THEN
      UPDATE public.inquiry_source_document SET safety_state='SCAN_ERROR' WHERE id=v_source.id;
      INSERT INTO public.audit_event(id,actor_kind,operator_label,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
      VALUES(gen_random_uuid(),'OPERATOR','inquiry-scanner-worker','inquiry.document.scan_state_changed',
        'InquirySourceDocument',v_source.id,'FAILURE','SCANNER_UNAVAILABLE',p_request_id,
        jsonb_build_object('previousState','QUARANTINED','state','SCAN_ERROR','version',v_job.version));
    END IF;
    INSERT INTO public.audit_event(id,actor_kind,operator_label,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
    VALUES(gen_random_uuid(),'OPERATOR','inquiry-scanner-worker','inquiry.document.scan_job_control_changed',
      'InquirySourceDocumentScanJob',v_job.id,'SUCCESS','SCAN_ATTEMPTS_EXHAUSTED',p_request_id,
      jsonb_build_object('version',v_job.version));
    RETURN;
  END IF;

  SELECT j.* INTO v_job
  FROM public.inquiry_source_document_scan_job j
  WHERE j.attempt_count < 5 AND (
    (j.status='PENDING' AND j.available_at <= v_now)
    OR (j.status='RETRY_WAIT' AND j.available_at <= v_now)
    OR (j.status='LEASED' AND j.lease_expires_at <= v_now)
  )
  ORDER BY j.available_at,j.created_at,j.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT s.* INTO v_source FROM public.inquiry_source_document s WHERE s.id=v_job.source_document_id FOR UPDATE;
  v_now := clock_timestamp();
  IF NOT ((v_job.status='PENDING' AND v_job.available_at<=v_now)
       OR (v_job.status='RETRY_WAIT' AND v_job.available_at<=v_now)
       OR (v_job.status='LEASED' AND v_job.lease_expires_at<=v_now)) THEN
    RETURN;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_SOURCE_MISSING' USING ERRCODE = '40001';
  END IF;
  IF v_source.storage_key IS DISTINCT FROM v_job.source_storage_key
     OR v_source.sha256 IS DISTINCT FROM v_job.source_sha256
     OR v_source.size_bytes IS DISTINCT FROM v_job.source_size_bytes
     OR v_source.safety_state NOT IN ('QUARANTINED','SCAN_ERROR') THEN
    UPDATE public.inquiry_source_document_scan_job
      SET status='STOPPED',version=version+1,lease_token_hash=NULL,lease_expires_at=NULL,
          failure_code='SOURCE_MISMATCH',completed_at=v_now,updated_at=v_now
      WHERE id=v_job.id RETURNING * INTO v_job;
    IF v_source.id IS NOT NULL AND v_source.safety_state='QUARANTINED' THEN
      UPDATE public.inquiry_source_document SET safety_state='SCAN_ERROR' WHERE id=v_source.id;
      INSERT INTO public.audit_event(id,actor_kind,operator_label,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
      VALUES(gen_random_uuid(),'OPERATOR','inquiry-scanner-worker','inquiry.document.scan_state_changed',
        'InquirySourceDocument',v_source.id,'FAILURE','INTERNAL_ERROR',p_request_id,
        jsonb_build_object('previousState','QUARANTINED','state','SCAN_ERROR','version',v_job.version));
    END IF;
    RETURN;
  END IF;
  SELECT i.upload_profile_code INTO v_profile FROM public.inquiry i WHERE i.id=v_source.inquiry_id;
  v_limit := CASE v_profile WHEN 'MVP_SAFE' THEN 10485760 WHEN 'ENGINEERING_DOCUMENTS' THEN 52428800 ELSE NULL END;
  IF v_limit IS NULL OR v_source.size_bytes > v_limit THEN
    UPDATE public.inquiry_source_document_scan_job
      SET status='STOPPED',version=version+1,lease_token_hash=NULL,lease_expires_at=NULL,
          failure_code='SOURCE_MISMATCH',completed_at=v_now,updated_at=v_now
      WHERE id=v_job.id RETURNING * INTO v_job;
    IF v_source.safety_state='QUARANTINED' THEN
      UPDATE public.inquiry_source_document SET safety_state='SCAN_ERROR' WHERE id=v_source.id;
      INSERT INTO public.audit_event(id,actor_kind,operator_label,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
      VALUES(gen_random_uuid(),'OPERATOR','inquiry-scanner-worker','inquiry.document.scan_state_changed',
        'InquirySourceDocument',v_source.id,'FAILURE','INTERNAL_ERROR',p_request_id,
        jsonb_build_object('previousState','QUARANTINED','state','SCAN_ERROR','version',v_job.version));
    END IF;
    RETURN;
  END IF;
  UPDATE public.inquiry_source_document_scan_job
    SET status='LEASED',attempt_count=attempt_count+1,version=version+1,
        lease_token_hash=p_lease_token_hash,lease_expires_at=v_now+interval '240 seconds',
        failure_code=NULL,completed_job_version=NULL,completed_lease_token_hash=NULL,
        finalize_fingerprint=NULL,completed_at=NULL,last_attempt_at=v_now,updated_at=v_now
    WHERE id=v_job.id RETURNING * INTO v_job;
  INSERT INTO public.audit_event(id,actor_kind,operator_label,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
  VALUES(gen_random_uuid(),'OPERATOR','inquiry-scanner-worker','inquiry.document.scan_job_control_changed',
    'InquirySourceDocumentScanJob',v_job.id,'SUCCESS','SCAN_ATTEMPT_CLAIMED',p_request_id,
    jsonb_build_object('version',v_job.version));
  RETURN QUERY SELECT v_job.id,v_source.id,v_source.sha256,v_source.size_bytes,v_limit,v_job.version,v_job.lease_expires_at,v_source.detected_mime_type::text;
END;
$$;

CREATE FUNCTION inquiry_scan_read_authorized(p_job_id uuid,p_job_version integer,p_lease_token_hash bytea)
RETURNS TABLE(source_document_id uuid,source_storage_key text,source_sha256 bytea,source_size_bytes bigint,budget_ms integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF session_user <> 'stdu_runtime' THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_API_RUNTIME_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_job_id IS NULL OR p_job_version IS NULL OR p_lease_token_hash IS NULL OR octet_length(p_lease_token_hash) <> 32 THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_READ_ARGUMENT_INVALID' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT s.id,s.storage_key::text,s.sha256,s.size_bytes,
    floor(extract(epoch FROM (least(j.lease_expires_at,j.last_attempt_at+interval '180 seconds')-clock_timestamp()))*1000)::integer
  FROM public.inquiry_source_document_scan_job j
  JOIN public.inquiry_source_document s ON s.id=j.source_document_id
  WHERE j.id=p_job_id AND j.version=p_job_version AND j.status='LEASED'
    AND j.lease_token_hash=p_lease_token_hash AND j.lease_expires_at>clock_timestamp()
    AND j.source_storage_key=s.storage_key AND j.source_sha256=s.sha256 AND j.source_size_bytes=s.size_bytes
    AND s.safety_state IN ('QUARANTINED','SCAN_ERROR')
    AND j.last_attempt_at+interval '180 seconds'>clock_timestamp()
    AND EXISTS(SELECT 1 FROM m46.fixture_corpus c WHERE c.sha=s.sha256 AND c.size_bytes=s.size_bytes AND c.enabled);
  IF NOT FOUND THEN RAISE EXCEPTION 'INQUIRY_SCAN_LEASE_INVALID' USING ERRCODE = '42501'; END IF;
END;
$$;

CREATE FUNCTION inquiry_scan_finalize(
  p_job_id uuid,p_expected_version integer,p_lease_token_hash bytea,p_result text,p_failure_code text,
  p_observed_sha256 bytea,p_observed_size_bytes bigint,
  p_start_engine_version text,p_start_signature_database_version text,p_start_signature_database_date timestamptz,
  p_start_signature_set_fingerprint bytea,p_start_signature_age_seconds integer,p_start_ready boolean,
  p_end_engine_version text,p_end_signature_database_version text,p_end_signature_database_date timestamptz,
  p_end_signature_set_fingerprint bytea,p_end_signature_age_seconds integer,p_end_ready boolean,
  p_scan_duration_ms integer,p_finalize_fingerprint bytea,p_request_id uuid
)
RETURNS TABLE(job_status text,source_state text,job_version integer,replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_job public.inquiry_source_document_scan_job%ROWTYPE;
  v_source public.inquiry_source_document%ROWTYPE;
  v_result text := p_result;
  v_failure text := p_failure_code;
  v_next text;
  v_due timestamptz;
  v_new_state text;
  v_now timestamptz := clock_timestamp();
  v_engine_version text;
  v_signature_database_version text;
  v_signature_database_date timestamptz;
  v_signature_set_fingerprint bytea;
  v_signature_age_seconds integer;
  v_canonical_values jsonb;
  v_canonical_json text := '{';
  v_canonical_first boolean := true;
  v_canonical_key text;
  v_canonical_value jsonb;
  v_expected_fingerprint bytea;
BEGIN
  IF NOT pg_has_role(session_user,'stdu_scan_worker','MEMBER') THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_WORKER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_job_id IS NULL OR p_expected_version IS NULL OR p_lease_token_hash IS NULL
     OR octet_length(p_lease_token_hash)<>32 OR p_finalize_fingerprint IS NULL
     OR octet_length(p_finalize_fingerprint)<>32 OR p_request_id IS NULL
     OR p_result IS NULL OR p_result NOT IN ('CLEAN','REJECTED','RETRY','SCAN_ERROR')
     OR p_scan_duration_ms IS NULL OR p_scan_duration_ms NOT BETWEEN 0 AND 180000 THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_FINALIZE_ARGUMENT_INVALID' USING ERRCODE = '22023';
  END IF;
  -- No broad Stage B CLEAN. A separately implemented, isolated, independently
  -- recorded proof for this exact fenced claim must have been bound by this worker.
  IF p_result='CLEAN' AND NOT EXISTS (
    SELECT 1 FROM m46.profile_proof e JOIN m46.fixture_corpus c USING (sha,size_bytes,profile)
    WHERE e.job_id=p_job_id AND e.job_version=p_expected_version
      AND e.sha=p_observed_sha256 AND e.size_bytes=p_observed_size_bytes
      AND e.lease_hash=p_lease_token_hash AND e.policy='spec-processing-v1'
      AND e.profile='CSV-ASCII-1' AND e.expires_at>clock_timestamp() AND c.generation=e.corpus_generation AND c.enabled
  ) THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_COMPLETENESS_POLICY_DENIED' USING ERRCODE='42501';
  END IF;
  SELECT j.* INTO v_job FROM public.inquiry_source_document_scan_job j WHERE j.id=p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INQUIRY_SCAN_JOB_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  v_now := clock_timestamp();
  IF ((p_start_engine_version IS NULL) <> (p_start_signature_database_version IS NULL))
     OR ((p_start_engine_version IS NULL) <> (p_start_signature_database_date IS NULL))
     OR ((p_start_engine_version IS NULL) <> (p_start_signature_set_fingerprint IS NULL))
     OR ((p_start_engine_version IS NULL) <> (p_start_signature_age_seconds IS NULL))
     OR ((p_end_engine_version IS NULL) <> (p_end_signature_database_version IS NULL))
     OR ((p_end_engine_version IS NULL) <> (p_end_signature_database_date IS NULL))
     OR ((p_end_engine_version IS NULL) <> (p_end_signature_set_fingerprint IS NULL))
     OR ((p_end_engine_version IS NULL) <> (p_end_signature_age_seconds IS NULL))
     OR (p_start_signature_set_fingerprint IS NOT NULL AND octet_length(p_start_signature_set_fingerprint)<>32)
     OR (p_end_signature_set_fingerprint IS NOT NULL AND octet_length(p_end_signature_set_fingerprint)<>32)
     OR (p_start_ready IS TRUE AND p_start_engine_version IS NULL)
     OR (p_end_ready IS TRUE AND p_end_engine_version IS NULL) THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_ATTESTATION_INVALID' USING ERRCODE = '22023';
  END IF;
  v_engine_version := COALESCE(p_end_engine_version,p_start_engine_version);
  v_signature_database_version := COALESCE(p_end_signature_database_version,p_start_signature_database_version);
  v_signature_database_date := COALESCE(p_end_signature_database_date,p_start_signature_database_date);
  v_signature_set_fingerprint := COALESCE(p_end_signature_set_fingerprint,p_start_signature_set_fingerprint);
  v_signature_age_seconds := COALESCE(p_end_signature_age_seconds,p_start_signature_age_seconds);
  v_canonical_values := jsonb_build_object(
    'jobId',v_job.id::text,
    'sourceDocumentId',v_job.source_document_id::text,
    'completedJobVersion',p_expected_version,
    'leaseTokenHash',encode(p_lease_token_hash,'hex'),
    'sourceSha256',encode(v_job.source_sha256,'hex'),
    'sourceSizeBytes',v_job.source_size_bytes::text,
    'result',p_result,
    'failureCode',p_failure_code,
    'engineVersion',v_engine_version,
    'signatureDatabaseVersion',v_signature_database_version,
    'signatureDatabaseDate',CASE WHEN v_signature_database_date IS NULL THEN NULL ELSE
      to_char(v_signature_database_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
    'signatureSetFingerprint',CASE WHEN v_signature_set_fingerprint IS NULL THEN NULL ELSE encode(v_signature_set_fingerprint,'hex') END,
    'signatureAgeSeconds',v_signature_age_seconds,
    'startReady',p_start_ready,
    'endReady',p_end_ready,
    'scanDurationMs',p_scan_duration_ms
  );
  FOR v_canonical_key,v_canonical_value IN
    SELECT key,value FROM jsonb_each(v_canonical_values) ORDER BY key COLLATE "C"
  LOOP
    IF NOT v_canonical_first THEN v_canonical_json := v_canonical_json || ','; END IF;
    v_canonical_first := false;
    v_canonical_json := v_canonical_json || to_json(v_canonical_key)::text || ':' || v_canonical_value::text;
  END LOOP;
  v_canonical_json := v_canonical_json || '}';
  v_expected_fingerprint := sha256(convert_to(v_canonical_json,'UTF8'));
  IF v_expected_fingerprint IS DISTINCT FROM p_finalize_fingerprint THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_FINALIZE_FINGERPRINT_INVALID' USING ERRCODE = '22023';
  END IF;
  IF v_job.completed_job_version=p_expected_version
     AND v_job.completed_lease_token_hash=p_lease_token_hash
     AND v_job.finalize_fingerprint=p_finalize_fingerprint THEN
    SELECT s.safety_state INTO v_new_state FROM public.inquiry_source_document s WHERE s.id=v_job.source_document_id;
    RETURN QUERY SELECT v_job.status,v_new_state,v_job.version,true;
    RETURN;
  END IF;
  IF v_job.status<>'LEASED' OR v_job.version<>p_expected_version
     OR v_job.lease_token_hash IS DISTINCT FROM p_lease_token_hash
     OR v_job.lease_expires_at IS NULL OR v_job.lease_expires_at<=v_now THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_FENCING_CONFLICT' USING ERRCODE = '40001';
  END IF;
  SELECT s.* INTO v_source FROM public.inquiry_source_document s WHERE s.id=v_job.source_document_id FOR UPDATE;
  v_now := clock_timestamp();
  IF v_job.status<>'LEASED' OR v_job.version<>p_expected_version
     OR v_job.lease_token_hash IS DISTINCT FROM p_lease_token_hash
     OR v_job.lease_expires_at IS NULL OR v_job.lease_expires_at<=v_now THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_FENCING_CONFLICT' USING ERRCODE = '40001';
  END IF;
  IF NOT FOUND OR v_source.storage_key IS DISTINCT FROM v_job.source_storage_key
     OR v_source.sha256 IS DISTINCT FROM v_job.source_sha256
     OR v_source.size_bytes IS DISTINCT FROM v_job.source_size_bytes
     OR v_source.safety_state NOT IN ('QUARANTINED','SCAN_ERROR') THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_SOURCE_MISMATCH' USING ERRCODE = '40001';
  END IF;
  IF v_result='CLEAN' THEN
    -- Lock the independently produced proof and installation policy after the
    -- job/source lock waits. Check the trusted clock *after* obtaining all locks.
    PERFORM 1 FROM m46.profile_proof e JOIN m46.fixture_corpus c USING(sha,size_bytes,profile)
      WHERE e.job_id=v_job.id AND e.job_version=v_job.version AND e.document_id=v_source.id AND e.inquiry_id=v_source.inquiry_id
        AND e.sha=v_source.sha256 AND e.size_bytes=v_source.size_bytes AND e.lease_hash=p_lease_token_hash
        AND e.policy='spec-processing-v1' AND e.profile='CSV-ASCII-1' AND c.generation=e.corpus_generation AND c.enabled FOR SHARE OF e,c;
    IF NOT FOUND THEN RAISE EXCEPTION 'INQUIRY_SCAN_COMPLETENESS_POLICY_DENIED' USING ERRCODE='42501'; END IF;
    v_now:=clock_timestamp();
    IF v_job.lease_expires_at<=v_now OR NOT EXISTS (
      SELECT 1 FROM m46.profile_proof e WHERE e.job_id=v_job.id AND e.job_version=v_job.version AND e.expires_at>v_now
    ) THEN RAISE EXCEPTION 'INQUIRY_SCAN_COMPLETENESS_POLICY_DENIED' USING ERRCODE='42501'; END IF;
  END IF;
  IF v_result IN ('CLEAN','REJECTED') AND (
     p_observed_sha256 IS DISTINCT FROM v_job.source_sha256
     OR p_observed_size_bytes IS DISTINCT FROM v_job.source_size_bytes
     OR p_start_ready IS DISTINCT FROM true OR p_end_ready IS DISTINCT FROM true
      OR p_start_engine_version IS DISTINCT FROM 'ClamAV 1.4.7'
      OR p_end_engine_version IS DISTINCT FROM p_start_engine_version
      OR p_start_signature_database_version IS NULL OR p_start_signature_database_version !~ '^[0-9]{1,10}$'
      OR p_end_signature_database_version IS DISTINCT FROM p_start_signature_database_version
      OR p_start_signature_database_date IS NULL OR p_start_signature_database_date>v_now
      OR p_start_signature_database_date<v_now-interval '24 hours'
      OR p_end_signature_database_date IS DISTINCT FROM p_start_signature_database_date
      OR p_start_signature_set_fingerprint IS NULL OR octet_length(p_start_signature_set_fingerprint)<>32
      OR p_end_signature_set_fingerprint IS DISTINCT FROM p_start_signature_set_fingerprint
      OR p_start_signature_age_seconds IS NULL OR p_start_signature_age_seconds NOT BETWEEN 0 AND 86400
      OR p_end_signature_age_seconds IS NULL OR p_end_signature_age_seconds NOT BETWEEN 0 AND 86400
      OR v_now-p_start_signature_database_date>interval '24 hours'
      OR p_start_signature_set_fingerprint IS DISTINCT FROM sha256(convert_to(
        '["'||p_start_engine_version||'","'||p_start_signature_database_version||'","'||
        to_char(p_start_signature_database_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')||'"]','UTF8'))
      OR p_end_signature_set_fingerprint IS DISTINCT FROM sha256(convert_to(
        '["'||p_end_engine_version||'","'||p_end_signature_database_version||'","'||
        to_char(p_end_signature_database_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')||'"]','UTF8'))
     OR p_failure_code IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_ATTESTATION_INVALID' USING ERRCODE = '22023';
  END IF;
  IF v_result IN ('CLEAN','REJECTED') AND v_failure IS NOT NULL THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_RESULT_FAILURE_MISMATCH' USING ERRCODE = '22023';
  END IF;
  IF v_result IN ('RETRY','SCAN_ERROR') AND (v_failure IS NULL OR v_failure NOT IN (
    'SCANNER_UNAVAILABLE','SCAN_TIMEOUT','STREAM_INTERRUPTED','PROTOCOL_ERROR',
    'SIGNATURES_STALE','SIGNATURES_CHANGED','SOURCE_MISMATCH','SCAN_LIMIT_EXCEEDED',
    'ENCRYPTED_OR_UNSCANNABLE','INTERNAL_ERROR'
  )) THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_FAILURE_CODE_INVALID' USING ERRCODE = '22023';
  END IF;
  IF v_result='RETRY' AND v_failure NOT IN ('SCANNER_UNAVAILABLE','SCAN_TIMEOUT','STREAM_INTERRUPTED','SIGNATURES_STALE','INTERNAL_ERROR') THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_RETRY_FAILURE_NOT_RETRYABLE' USING ERRCODE = '22023';
  END IF;
  IF v_result='SCAN_ERROR' AND v_failure NOT IN ('PROTOCOL_ERROR','SIGNATURES_CHANGED','SOURCE_MISMATCH','SCAN_LIMIT_EXCEEDED','ENCRYPTED_OR_UNSCANNABLE','INTERNAL_ERROR') THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_TERMINAL_FAILURE_INVALID' USING ERRCODE = '22023';
  END IF;
  v_next := CASE WHEN v_job.attempt_count=1 THEN '1 minute'
                 WHEN v_job.attempt_count=2 THEN '5 minutes'
                 WHEN v_job.attempt_count=3 THEN '15 minutes'
                 ELSE '60 minutes' END;
  IF v_result='CLEAN' THEN v_new_state:='CLEAN'; v_next:='COMPLETE';
  ELSIF v_result='REJECTED' THEN v_new_state:='REJECTED'; v_next:='COMPLETE';
  ELSIF v_result='RETRY' AND v_job.attempt_count<5 THEN v_new_state:=v_source.safety_state; v_next:='RETRY_WAIT';
  ELSE v_new_state:='SCAN_ERROR'; v_next:='STOPPED'; END IF;
  IF v_next='RETRY_WAIT' THEN
    v_due := v_now + CASE v_job.attempt_count
      WHEN 1 THEN interval '1 minute'
      WHEN 2 THEN interval '5 minutes'
      WHEN 3 THEN interval '15 minutes'
      ELSE interval '60 minutes'
    END;
  END IF;
  IF v_new_state IS DISTINCT FROM v_source.safety_state THEN
    UPDATE public.inquiry_source_document SET safety_state=v_new_state WHERE id=v_source.id;
    INSERT INTO public.audit_event(id,actor_kind,operator_label,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
    VALUES(gen_random_uuid(),'OPERATOR','inquiry-scanner-worker','inquiry.document.scan_state_changed',
      'InquirySourceDocument',v_source.id,
      CASE WHEN v_new_state IN ('CLEAN','REJECTED') THEN 'SUCCESS' ELSE 'FAILURE' END,
      CASE WHEN v_new_state='CLEAN' THEN 'SCAN_CLEAN' WHEN v_new_state='REJECTED' THEN 'SCAN_REJECTED'
           WHEN v_failure IN ('SCANNER_UNAVAILABLE','SCAN_TIMEOUT','STREAM_INTERRUPTED','SIGNATURES_STALE') THEN 'SCANNER_UNAVAILABLE'
           ELSE 'INTERNAL_ERROR' END,
      p_request_id,jsonb_build_object('previousState',v_source.safety_state,'state',v_new_state,'version',v_job.version+1));
  END IF;
  UPDATE public.inquiry_source_document_scan_job
    SET status=v_next,version=version+1,available_at=COALESCE(v_due,available_at),
        lease_token_hash=NULL,lease_expires_at=NULL,failure_code=CASE WHEN v_next='COMPLETE' THEN NULL ELSE v_failure END,
        engine_version=v_engine_version,signature_database_version=v_signature_database_version,
        signature_database_date=v_signature_database_date,signature_set_fingerprint=v_signature_set_fingerprint,
        completed_job_version=p_expected_version,completed_lease_token_hash=p_lease_token_hash,
        finalize_fingerprint=p_finalize_fingerprint,last_scan_duration_ms=p_scan_duration_ms,
        completed_at=CASE WHEN v_next IN ('COMPLETE','STOPPED') THEN v_now ELSE NULL END,updated_at=v_now
    WHERE id=v_job.id RETURNING * INTO v_job;
  IF v_next='RETRY_WAIT' OR (v_next='STOPPED' AND v_result='RETRY' AND v_job.attempt_count>=5) THEN
    INSERT INTO public.audit_event(id,actor_kind,operator_label,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
    VALUES(gen_random_uuid(),'OPERATOR','inquiry-scanner-worker','inquiry.document.scan_job_control_changed',
      'InquirySourceDocumentScanJob',v_job.id,'SUCCESS',
      CASE WHEN v_next='RETRY_WAIT' THEN 'SCAN_RETRY_SCHEDULED' ELSE 'SCAN_ATTEMPTS_EXHAUSTED' END,
      p_request_id,jsonb_build_object('version',v_job.version));
  END IF;
  RETURN QUERY SELECT v_job.status,v_new_state,v_job.version,false;
END;
$$;

CREATE FUNCTION inquiry_scan_retry(p_job_id uuid,p_expected_version integer,p_reason_code text,p_correlation_id text,p_request_id uuid)
RETURNS TABLE(job_id uuid,job_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_job public.inquiry_source_document_scan_job%ROWTYPE;
  v_source public.inquiry_source_document%ROWTYPE;
BEGIN
  IF NOT pg_has_role(session_user,'stdu_scan_operator','MEMBER') THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_OPERATOR_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_job_id IS NULL OR p_expected_version IS NULL OR p_request_id IS NULL
     OR p_reason_code IS NULL OR p_reason_code NOT IN ('SIGNATURES_UPDATED','SCANNER_RESTORED','STORAGE_REPAIRED','INCIDENT_RESOLVED')
     OR p_correlation_id IS NULL OR p_correlation_id !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{2,119}$' THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_RETRY_ARGUMENT_INVALID' USING ERRCODE = '22023';
  END IF;
  SELECT j.* INTO v_job FROM public.inquiry_source_document_scan_job j WHERE j.id=p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INQUIRY_SCAN_JOB_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  SELECT s.* INTO v_source FROM public.inquiry_source_document s WHERE s.id=v_job.source_document_id FOR UPDATE;
  IF v_job.version<>p_expected_version OR v_job.status<>'STOPPED' OR v_source.safety_state<>'SCAN_ERROR' THEN
    RAISE EXCEPTION 'INQUIRY_SCAN_RETRY_CONFLICT' USING ERRCODE = '40001';
  END IF;
  UPDATE public.inquiry_source_document_scan_job
    SET status='PENDING',attempt_count=0,version=version+1,available_at=clock_timestamp(),
        lease_token_hash=NULL,lease_expires_at=NULL,failure_code=NULL,engine_version=NULL,
        signature_database_version=NULL,signature_database_date=NULL,signature_set_fingerprint=NULL,
        completed_job_version=NULL,completed_lease_token_hash=NULL,finalize_fingerprint=NULL,
        last_scan_duration_ms=NULL,completed_at=NULL,updated_at=clock_timestamp()
    WHERE id=v_job.id RETURNING * INTO v_job;
  INSERT INTO public.audit_event(id,actor_kind,operator_label,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
  VALUES(gen_random_uuid(),'OPERATOR','inquiry-scanner-operator','inquiry.document.scan_job_control_changed',
    'InquirySourceDocumentScanJob',v_job.id,'SUCCESS','SCAN_OPERATOR_RETRY',p_request_id,
    jsonb_build_object('version',v_job.version,'correlationId',p_correlation_id));
  RETURN QUERY SELECT v_job.id,v_job.version;
END;
$$;

-- A non-login owner holds only the rights required by the four definer functions and insert trigger.
GRANT USAGE ON SCHEMA public TO stdu_scan_migration_owner;
GRANT SELECT ON inquiry TO stdu_scan_migration_owner;
GRANT SELECT ON inquiry_source_document TO stdu_scan_migration_owner;
GRANT UPDATE (safety_state) ON inquiry_source_document TO stdu_scan_migration_owner;
GRANT SELECT,INSERT,UPDATE ON inquiry_source_document_scan_job TO stdu_scan_migration_owner;
GRANT INSERT ON audit_event TO stdu_scan_migration_owner;
ALTER FUNCTION inquiry_scan_job_insert_after_source() OWNER TO stdu_scan_migration_owner;
ALTER FUNCTION inquiry_scan_claim(bytea,uuid) OWNER TO stdu_scan_migration_owner;
ALTER FUNCTION inquiry_scan_read_authorized(uuid,integer,bytea) OWNER TO stdu_scan_migration_owner;
ALTER FUNCTION inquiry_scan_finalize(uuid,integer,bytea,text,text,bytea,bigint,text,text,timestamptz,bytea,integer,boolean,text,text,timestamptz,bytea,integer,boolean,integer,bytea,uuid) OWNER TO stdu_scan_migration_owner;
ALTER FUNCTION inquiry_scan_retry(uuid,integer,text,text,uuid) OWNER TO stdu_scan_migration_owner;

REVOKE ALL ON inquiry_source_document_scan_job FROM PUBLIC,stdu_runtime,stdu_scan_worker,stdu_scan_operator;
REVOKE UPDATE ON inquiry_source_document FROM PUBLIC,stdu_runtime,stdu_scan_worker,stdu_scan_operator;
REVOKE UPDATE (safety_state) ON inquiry_source_document FROM PUBLIC,stdu_runtime,stdu_scan_worker,stdu_scan_operator;
REVOKE ALL ON FUNCTION inquiry_scan_job_insert_after_source() FROM PUBLIC;
REVOKE ALL ON FUNCTION inquiry_scan_claim(bytea,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION inquiry_scan_read_authorized(uuid,integer,bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION inquiry_scan_finalize(uuid,integer,bytea,text,text,bytea,bigint,text,text,timestamptz,bytea,integer,boolean,text,text,timestamptz,bytea,integer,boolean,integer,bytea,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION inquiry_scan_retry(uuid,integer,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION inquiry_scan_claim(bytea,uuid) TO stdu_scan_worker;
GRANT EXECUTE ON FUNCTION inquiry_scan_finalize(uuid,integer,bytea,text,text,bytea,bigint,text,text,timestamptz,bytea,integer,boolean,text,text,timestamptz,bytea,integer,boolean,integer,bytea,uuid) TO stdu_scan_worker;
GRANT EXECUTE ON FUNCTION inquiry_scan_read_authorized(uuid,integer,bytea) TO stdu_runtime;
GRANT EXECUTE ON FUNCTION inquiry_scan_retry(uuid,integer,text,text,uuid) TO stdu_scan_operator;

COMMIT;
