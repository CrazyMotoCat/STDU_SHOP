-- CAT-03 Stage B: exact isolated data domain. Stage A hard floor stays closed
-- until the separate admitted runtime activation. No default role assignments.
BEGIN;
CREATE FUNCTION cat03_ref(v text) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT
 SET search_path=pg_catalog AS $$ SELECT length(v) BETWEEN 1 AND 240 AND v COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9._-]*$' $$;
CREATE FUNCTION cat03_plain(v text,n int) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT
 SET search_path=pg_catalog AS $$ SELECT length(v) BETWEEN 1 AND n
 AND v=btrim(v, U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
 AND translate(v,U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF','')<>''
 AND v COLLATE "C" !~ '[[:cntrl:]<>]'
 AND translate(v,U&'\0080\0081\0082\0083\0084\0085\0086\0087\0088\0089\008A\008B\008C\008D\008E\008F\0090\0091\0092\0093\0094\0095\0096\0097\0098\0099\009A\009B\009C\009D\009E\009F','')=v
 AND v COLLATE "C" !~* '(https?|ftp|file|javascript|data|mailto|tel):|//|!\[|\]\(' $$;
CREATE TABLE catalog_document_asset (
 id uuid PRIMARY KEY,
 product_id uuid NOT NULL REFERENCES catalog_product(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 file_object_id uuid NOT NULL UNIQUE REFERENCES file_object(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 file_version_id uuid NOT NULL UNIQUE,
 source_kind text NOT NULL CHECK(source_kind IN ('OWNED','AUTHORIZED_THIRD_PARTY')),
 source_ref text NOT NULL CHECK(cat03_ref(source_ref)),
 publication_rights_ref text NOT NULL CHECK(cat03_ref(publication_rights_ref)),
 uploaded_by uuid NOT NULL REFERENCES staff_user(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(created_at)),
 revoked_at timestamptz(6) CHECK(isfinite(revoked_at)),
 revoked_by uuid REFERENCES staff_user(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 revoke_reason text CHECK(cat03_plain(revoke_reason,1000)),
 current_eligibility_id uuid,
 UNIQUE(id,product_id), UNIQUE(id,file_version_id), UNIQUE(id,product_id,file_version_id),
 FOREIGN KEY(file_version_id,file_object_id) REFERENCES file_version(id,file_object_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CHECK((revoked_at IS NULL AND revoked_by IS NULL AND revoke_reason IS NULL) OR
       (revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND revoke_reason IS NOT NULL AND revoked_at>=created_at))
);
CREATE INDEX cat03_asset_page_idx ON catalog_document_asset(product_id,created_at DESC,id DESC);
CREATE TABLE catalog_document_upload_command (
 id uuid PRIMARY KEY,
 actor_id uuid NOT NULL REFERENCES staff_user(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 key text NOT NULL CHECK(length(key) BETWEEN 16 AND 128 AND key COLLATE "C" ~ '^[A-Za-z0-9_-]+$'),
 operation text NOT NULL CHECK(operation='UPLOAD_DOCUMENT'),
 product_id uuid NOT NULL,
 fingerprint bytea NOT NULL CHECK(octet_length(fingerprint)=32),
 asset_id uuid NOT NULL UNIQUE,
 created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(created_at)),
 UNIQUE(actor_id,operation,key),
 FOREIGN KEY(asset_id,product_id) REFERENCES catalog_document_asset(id,product_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE TABLE catalog_document_scan_job (
 id uuid PRIMARY KEY,
 asset_id uuid NOT NULL UNIQUE,
 product_id uuid NOT NULL,
 file_version_id uuid NOT NULL,
 source_sha256 bytea NOT NULL CHECK(octet_length(source_sha256)=32),
 source_size_bytes bigint NOT NULL CHECK(source_size_bytes BETWEEN 1 AND 20971520),
 status text NOT NULL CHECK(status IN ('PENDING','LEASED','RETRY_WAIT','COMPLETE','STOPPED')),
 version integer NOT NULL CHECK(version>0),
 attempt_count integer NOT NULL CHECK(attempt_count BETWEEN 0 AND 5),
 generation integer NOT NULL CHECK(generation>0),
 available_at timestamptz(6) NOT NULL CHECK(isfinite(available_at)),
 lease_token_hash bytea CHECK(octet_length(lease_token_hash)=32),
 lease_expires_at timestamptz(6) CHECK(isfinite(lease_expires_at)),
 created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(created_at)),
 updated_at timestamptz(6) NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(updated_at)),
 last_eligibility_id uuid,
 UNIQUE(id,asset_id,product_id,file_version_id), UNIQUE(id,asset_id,file_version_id),
 FOREIGN KEY(asset_id,product_id,file_version_id) REFERENCES catalog_document_asset(id,product_id,file_version_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CHECK((status='LEASED' AND lease_token_hash IS NOT NULL AND lease_expires_at IS NOT NULL AND attempt_count>0)
       OR (status<>'LEASED' AND lease_token_hash IS NULL AND lease_expires_at IS NULL))
);
CREATE INDEX cat03_job_available_idx ON catalog_document_scan_job(status,available_at,id);
CREATE INDEX cat03_job_lease_idx ON catalog_document_scan_job(status,lease_expires_at,id);
CREATE TABLE catalog_document_eligibility (
 id uuid PRIMARY KEY,
 asset_id uuid NOT NULL,
 product_id uuid NOT NULL,
 file_version_id uuid NOT NULL,
 job_id uuid NOT NULL,
 generation integer NOT NULL CHECK(generation>0),
 attempt integer NOT NULL CHECK(attempt BETWEEN 1 AND 5),
 sha256 bytea NOT NULL CHECK(octet_length(sha256)=32),
 size_bytes bigint NOT NULL CHECK(size_bytes BETWEEN 1 AND 20971520),
 profile_version text NOT NULL CHECK(profile_version='PDF-PASSIVE-1'),
 verdict text NOT NULL CHECK(verdict IN ('ELIGIBLE','REJECTED','ERROR')),
 reason text NOT NULL,
 parser_version text CHECK(parser_version='10.19.0'),
 qpdf_version text CHECK(qpdf_version='12.4.4'),
 av_version text CHECK(av_version='1.4.7'),
 signature_set_fingerprint bytea CHECK(octet_length(signature_set_fingerprint)=32),
 signature_db_date timestamptz(6) CHECK(isfinite(signature_db_date)),
 checked_at timestamptz(6) NOT NULL CHECK(isfinite(checked_at)),
 valid_until timestamptz(6) CHECK(isfinite(valid_until)),
 request_id uuid NOT NULL,
 UNIQUE(job_id,generation,attempt), UNIQUE(id,asset_id,file_version_id), UNIQUE(id,job_id,asset_id,file_version_id,generation),
 FOREIGN KEY(job_id,asset_id,product_id,file_version_id) REFERENCES catalog_document_scan_job(id,asset_id,product_id,file_version_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CHECK(CASE verdict WHEN 'ELIGIBLE' THEN reason='STRUCTURAL_AND_AV_OK'
     AND parser_version IS NOT NULL AND qpdf_version IS NOT NULL AND av_version IS NOT NULL
     AND signature_set_fingerprint IS NOT NULL AND signature_db_date IS NOT NULL AND valid_until IS NOT NULL
     AND signature_db_date<=checked_at AND valid_until>checked_at
     AND valid_until<=least(checked_at+interval '24 hours',signature_db_date+interval '24 hours')
   WHEN 'REJECTED' THEN valid_until IS NULL AND reason IN ('STRUCTURE_INVALID','UNSUPPORTED_FEATURE','ENCRYPTED','MALWARE_FOUND')
   ELSE valid_until IS NULL AND reason IN ('PARSER_UNAVAILABLE','PARSER_RESOURCE_LIMIT','AV_UNAVAILABLE','AV_INCOMPLETE','SIGNATURE_STALE','BYTE_INTEGRITY_MISMATCH','POLICY_INACTIVE') END)
);
ALTER TABLE catalog_document_asset ADD CONSTRAINT cat03_asset_eligibility_fk FOREIGN KEY(current_eligibility_id,id,file_version_id)
 REFERENCES catalog_document_eligibility(id,asset_id,file_version_id) ON UPDATE RESTRICT ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE catalog_document_scan_job ADD CONSTRAINT cat03_job_eligibility_fk FOREIGN KEY(last_eligibility_id,id,asset_id,file_version_id,generation)
 REFERENCES catalog_document_eligibility(id,job_id,asset_id,file_version_id,generation) ON UPDATE RESTRICT ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE catalog_revision_document (
 public_document_id uuid PRIMARY KEY CHECK(public_document_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
 product_id uuid NOT NULL,
 product_revision_id uuid NOT NULL,
 asset_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('PASSPORT','SCHEME','CERTIFICATE')),
 display_name text NOT NULL CHECK(cat03_plain(display_name,240)),
 sort_order integer NOT NULL CHECK(sort_order>=0),
 created_by uuid NOT NULL REFERENCES staff_user(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(created_at)),
 UNIQUE(product_revision_id,asset_id), UNIQUE(product_revision_id,sort_order), UNIQUE(public_document_id,product_id,product_revision_id,asset_id),
 FOREIGN KEY(product_revision_id,product_id) REFERENCES catalog_product_revision(id,product_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(asset_id,product_id) REFERENCES catalog_document_asset(id,product_id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE TABLE catalog_document_publication_attestation (
 id uuid PRIMARY KEY,
 public_document_id uuid NOT NULL UNIQUE,
 product_id uuid NOT NULL,
 product_revision_id uuid NOT NULL,
 asset_id uuid NOT NULL,
 eligibility_id uuid NOT NULL,
 rights_ref text NOT NULL CHECK(cat03_ref(rights_ref)),
 confirmation_ref text NOT NULL CHECK(cat03_ref(confirmation_ref)),
 rights_term text NOT NULL CHECK(rights_term IN ('FINITE','PERPETUAL')),
 rights_valid_until timestamptz(6) CHECK(isfinite(rights_valid_until)),
 actor_id uuid NOT NULL REFERENCES staff_user(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 decided_at timestamptz(6) NOT NULL CHECK(isfinite(decided_at)),
 request_id uuid NOT NULL,
 product_version integer NOT NULL CHECK(product_version>0),
 FOREIGN KEY(public_document_id,product_id,product_revision_id,asset_id) REFERENCES catalog_revision_document(public_document_id,product_id,product_revision_id,asset_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(eligibility_id) REFERENCES catalog_document_eligibility(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CHECK((rights_term='FINITE' AND rights_valid_until IS NOT NULL AND rights_valid_until>decided_at)
 OR (rights_term='PERPETUAL' AND rights_valid_until IS NULL))
);
CREATE TABLE catalog_document_policy_readiness (
 profile_version text PRIMARY KEY CHECK(profile_version='PDF-PASSIVE-1'),
 active boolean NOT NULL,
 engine_version text NOT NULL CHECK(engine_version='1.4.7'),
 signature_set_fingerprint bytea CHECK(octet_length(signature_set_fingerprint)=32),
 signature_db_date timestamptz(6) CHECK(isfinite(signature_db_date)),
 observed_at timestamptz(6) NOT NULL CHECK(isfinite(observed_at)),
 ready_until timestamptz(6) CHECK(isfinite(ready_until)),
 CHECK((ready_until IS NULL AND signature_set_fingerprint IS NULL AND signature_db_date IS NULL) OR
 (ready_until IS NOT NULL AND signature_set_fingerprint IS NOT NULL AND signature_db_date IS NOT NULL
 AND signature_db_date<=observed_at AND ready_until>observed_at AND ready_until<=least(observed_at+interval '5 minutes', signature_db_date+interval '24 hours')))
);
-- Inactive by default; no production activation through a staff API.
INSERT INTO catalog_document_policy_readiness(profile_version,active,engine_version,observed_at) VALUES('PDF-PASSIVE-1',false,'1.4.7',clock_timestamp());

-- Append-only history and terminal asset identity. stdu_runtime may only
-- mutate the three revocation columns, not admission, jobs or readiness.
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['catalog_document_upload_command','catalog_document_eligibility','catalog_revision_document','catalog_document_publication_attestation'] LOOP
  EXECUTE format('CREATE TRIGGER cat03_immutable BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.reject_immutable_history()',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['catalog_document_asset','catalog_document_upload_command','catalog_document_scan_job','catalog_document_eligibility','catalog_revision_document','catalog_document_publication_attestation','catalog_document_policy_readiness'] LOOP
  EXECUTE format('CREATE TRIGGER cat03_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.reject_immutable_truncate()',t);
 END LOOP;
END $$;
CREATE FUNCTION cat03_asset_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CAT03_ASSET_IMMUTABLE'; END IF;
 IF TG_OP='UPDATE' THEN
   IF (to_jsonb(NEW)-ARRAY['revoked_at','revoked_by','revoke_reason','current_eligibility_id']) IS DISTINCT FROM
      (to_jsonb(OLD)-ARRAY['revoked_at','revoked_by','revoke_reason','current_eligibility_id'])
      OR (OLD.revoked_at IS NOT NULL AND NEW IS DISTINCT FROM OLD) THEN RAISE EXCEPTION 'CAT03_ASSET_IMMUTABLE'; END IF;
   RETURN NEW;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.file_object o JOIN public.file_version v ON v.file_object_id=o.id
  WHERE o.id=NEW.file_object_id AND v.id=NEW.file_version_id AND o.purpose='CATALOG_DOCUMENT' AND o.visibility='PRIVATE'
   AND o.state='ACTIVE' AND o.owner_staff_user_id=NEW.uploaded_by AND v.created_by_user_id=NEW.uploaded_by
   AND v.number=1 AND v.mime_type='application/pdf' AND v.safety_state='UNCHECKED' AND v.size_bytes BETWEEN 1 AND 20971520) THEN
   RAISE EXCEPTION 'CAT03_ASSET_SOURCE_INVALID';
 END IF;
 IF NEW.revoked_at IS NOT NULL OR NEW.current_eligibility_id IS NOT NULL THEN RAISE EXCEPTION 'CAT03_ASSET_INITIAL_STATE'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cat03_asset_guard BEFORE INSERT OR UPDATE OR DELETE ON catalog_document_asset FOR EACH ROW EXECUTE FUNCTION cat03_asset_guard();
CREATE FUNCTION cat03_typed_file_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.file_object WHERE id=NEW.file_object_id AND purpose='CATALOG_DOCUMENT') AND
  (NEW.number<>1 OR NEW.mime_type<>'application/pdf' OR NEW.safety_state<>'UNCHECKED' OR NEW.size_bytes NOT BETWEEN 1 AND 20971520 OR
   NEW.original_filename <> ('document-'||NEW.file_object_id::text||'.pdf')) THEN
   RAISE EXCEPTION 'CAT03_TYPED_FILE_INVALID'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cat03_typed_file_guard BEFORE INSERT ON file_version FOR EACH ROW EXECUTE FUNCTION cat03_typed_file_guard();
CREATE FUNCTION cat03_typed_object_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP<>'INSERT' AND OLD.purpose='CATALOG_DOCUMENT' THEN RAISE EXCEPTION 'CAT03_TYPED_OBJECT_IMMUTABLE'; END IF;
 IF TG_OP='INSERT' AND NEW.purpose='CATALOG_DOCUMENT' AND (NEW.visibility<>'PRIVATE' OR NEW.state<>'ACTIVE' OR NEW.version<>1 OR NEW.display_name<>('document-'||NEW.id::text||'.pdf')) THEN RAISE EXCEPTION 'CAT03_TYPED_OBJECT_INVALID'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER cat03_typed_object_guard BEFORE INSERT OR UPDATE OR DELETE ON file_object FOR EACH ROW EXECUTE FUNCTION cat03_typed_object_guard();
CREATE FUNCTION cat03_job_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CAT03_JOB_IMMUTABLE'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.file_version v WHERE v.id=NEW.file_version_id AND v.sha256=NEW.source_sha256 AND v.size_bytes=NEW.source_size_bytes) THEN RAISE EXCEPTION 'CAT03_JOB_SOURCE_INVALID'; END IF;
 IF TG_OP='INSERT' AND (NEW.status<>'PENDING' OR NEW.version<>1 OR NEW.generation<>1 OR NEW.attempt_count<>0 OR NEW.last_eligibility_id IS NOT NULL) THEN RAISE EXCEPTION 'CAT03_JOB_INITIAL_STATE'; END IF;
 IF TG_OP='UPDATE' AND ((to_jsonb(NEW)-ARRAY['status','version','attempt_count','generation','available_at','lease_token_hash','lease_expires_at','updated_at','last_eligibility_id']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version','attempt_count','generation','available_at','lease_token_hash','lease_expires_at','updated_at','last_eligibility_id']) OR NEW.version<>OLD.version+1 OR NEW.generation NOT IN (OLD.generation,OLD.generation+1) OR NEW.updated_at<OLD.updated_at) THEN RAISE EXCEPTION 'CAT03_JOB_TRANSITION_INVALID'; END IF;
 IF TG_OP='UPDATE' AND NOT (
    (OLD.status IN ('PENDING','RETRY_WAIT') AND NEW.status='LEASED' AND NEW.generation=OLD.generation AND NEW.attempt_count=OLD.attempt_count+1 AND NEW.last_eligibility_id IS NOT DISTINCT FROM OLD.last_eligibility_id AND NEW.lease_expires_at<=NEW.updated_at+interval '240 seconds' AND NEW.lease_expires_at>NEW.updated_at)
 OR (OLD.status='LEASED' AND NEW.status IN ('COMPLETE','RETRY_WAIT','STOPPED') AND NEW.generation=OLD.generation AND NEW.attempt_count=OLD.attempt_count AND NEW.last_eligibility_id IS NOT NULL AND NEW.last_eligibility_id IS DISTINCT FROM OLD.last_eligibility_id)
 OR (OLD.status='COMPLETE' AND NEW.status='PENDING' AND NEW.generation=OLD.generation+1 AND NEW.attempt_count=0 AND NEW.last_eligibility_id IS NULL AND EXISTS(SELECT 1 FROM public.catalog_document_asset a JOIN public.catalog_document_eligibility e ON e.id=a.current_eligibility_id WHERE a.id=OLD.asset_id AND a.revoked_at IS NULL AND e.verdict='ELIGIBLE' AND e.valid_until>clock_timestamp()))
 OR (OLD.status<>'STOPPED' AND NEW.status='STOPPED' AND NEW.generation=OLD.generation AND NEW.attempt_count=OLD.attempt_count AND NEW.last_eligibility_id IS NOT DISTINCT FROM OLD.last_eligibility_id AND EXISTS(SELECT 1 FROM public.catalog_document_asset a WHERE a.id=OLD.asset_id AND a.revoked_at IS NOT NULL))
 ) THEN RAISE EXCEPTION 'CAT03_JOB_TRANSITION_INVALID'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cat03_job_guard BEFORE INSERT OR UPDATE OR DELETE ON catalog_document_scan_job FOR EACH ROW EXECUTE FUNCTION cat03_job_guard();
CREATE FUNCTION cat03_eligibility_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.catalog_document_scan_job j JOIN public.catalog_document_asset a ON a.id=j.asset_id WHERE j.id=NEW.job_id AND j.status='LEASED' AND j.generation=NEW.generation AND j.attempt_count=NEW.attempt AND j.source_sha256=NEW.sha256 AND j.source_size_bytes=NEW.size_bytes AND a.revoked_at IS NULL) THEN RAISE EXCEPTION 'CAT03_ELIGIBILITY_FENCE'; END IF;
 IF NEW.verdict='ELIGIBLE' AND NOT EXISTS(SELECT 1 FROM public.catalog_document_scan_job j WHERE j.id=NEW.job_id AND j.lease_expires_at>clock_timestamp()) THEN RAISE EXCEPTION 'STALE_LEASE'; END IF;
 IF NEW.verdict='ELIGIBLE' AND NOT EXISTS(SELECT 1 FROM public.catalog_document_policy_readiness p WHERE p.profile_version=NEW.profile_version AND p.active AND p.ready_until>clock_timestamp()) THEN RAISE EXCEPTION 'CAT03_POLICY_UNAVAILABLE'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cat03_eligibility_guard BEFORE INSERT ON catalog_document_eligibility FOR EACH ROW EXECUTE FUNCTION cat03_eligibility_guard();
-- Root/pointer guards defer until transaction contains the complete immutable set.
CREATE FUNCTION cat03_same_transaction(x xid) RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$ SELECT x::text=mod(pg_current_xact_id()::text::numeric,4294967296)::text $$;
CREATE FUNCTION cat03_eligibility_complete() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.catalog_document_scan_job j JOIN public.catalog_document_asset a ON a.id=j.asset_id WHERE j.id=NEW.job_id AND j.generation=NEW.generation AND j.attempt_count=NEW.attempt AND j.last_eligibility_id=NEW.id AND a.current_eligibility_id=NEW.id AND j.status=CASE WHEN NEW.verdict='ELIGIBLE' THEN 'COMPLETE' WHEN NEW.verdict='REJECTED' OR NEW.attempt=5 THEN 'STOPPED' ELSE 'RETRY_WAIT' END AND public.cat03_same_transaction(j.xmin) AND public.cat03_same_transaction(a.xmin)) OR NOT EXISTS(SELECT 1 FROM public.audit_event e WHERE e.action='catalog.document.eligibility_finalized' AND e.actor_kind='OPERATOR' AND e.operator_label='catalog-document-scanner' AND e.outcome='SUCCESS' AND e.reason_code=NEW.verdict AND e.entity_id=NEW.asset_id AND e.entity_type='CatalogDocumentAsset' AND e.request_id=NEW.request_id AND e.changes->>'productId'=NEW.product_id::text AND e.changes->>'assetId'=NEW.asset_id::text AND (e.changes->>'attempt')::int=NEW.attempt AND (e.changes->>'generation')::int=NEW.generation AND e.changes->>'profileVersion'=NEW.profile_version AND (e.changes->>'validUntil')::timestamptz IS NOT DISTINCT FROM NEW.valid_until AND (e.changes->>'signatureFingerprint') IS NOT DISTINCT FROM CASE WHEN NEW.signature_set_fingerprint IS NULL THEN NULL ELSE encode(NEW.signature_set_fingerprint,'hex') END AND public.cat03_same_transaction(e.xmin)) THEN RAISE EXCEPTION 'CAT03_ELIGIBILITY_ATOMICITY'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cat03_eligibility_complete AFTER INSERT ON catalog_document_eligibility DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cat03_eligibility_complete();
CREATE FUNCTION cat03_revision_binding_insert() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM 1 FROM public.catalog_product WHERE id=NEW.product_id FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM public.catalog_product p JOIN public.catalog_product_revision r ON r.id=NEW.product_revision_id AND r.product_id=p.id WHERE p.id=NEW.product_id AND r.state='DRAFT' AND p.current_draft_revision_id=r.id AND public.cat03_same_transaction(r.xmin)) THEN RAISE EXCEPTION 'CAT03_BINDING_REVISION_NOT_EDITABLE'; END IF;
 IF (SELECT count(*) FROM public.catalog_revision_document WHERE product_revision_id=NEW.product_revision_id)>=100 THEN RAISE EXCEPTION 'CAT03_BINDING_LIMIT'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cat03_revision_binding_insert BEFORE INSERT ON catalog_revision_document FOR EACH ROW EXECUTE FUNCTION cat03_revision_binding_insert();

-- Exact additive registry. All original actions delegate to the historical validator.
CREATE FUNCTION cat03_actions() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT ARRAY['catalog.document.uploaded','catalog.document.eligibility_finalized','catalog.document.draft_bound','catalog.document.publication_attested','catalog.document.revoked','catalog.document.permissions_initialized']::text[] $$;
CREATE FUNCTION cat03_audit_registry() RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT $registry${"catalog.document.uploaded":{"actorKind":"STAFF","entityType":"CatalogDocumentAsset","successReason":"QUARANTINED","successChangeKeys":["productId","assetId","sizeBytes","sha256","sourceKind"],"neverStore":["bytes","sourceRef","publicationRightsRef","storageKey","originalPath"]},"catalog.document.eligibility_finalized":{"actorKind":"OPERATOR","entityType":"CatalogDocumentAsset","successReasonCodes":["ELIGIBLE","REJECTED","ERROR"],"successChangeKeys":["productId","assetId","attempt","generation","profileVersion","result","validUntil","signatureFingerprint"],"neverStore":["rawScannerReply","signatureName","leaseToken","storageKey"]},"catalog.document.draft_bound":{"actorKind":"STAFF","entityType":"CatalogProduct","successReason":"DRAFT_REPLACED","successChangeKeys":["productId","previousRevisionId","revisionId","version","bindingCount"],"neverStore":["rawPayload","displayName","rightsReference"]},"catalog.document.publication_attested":{"actorKind":"STAFF","entityType":"CatalogProduct","successReason":"PUBLISHED","successChangeKeys":["productId","revisionId","version","bindingCount","attestationCount"],"neverStore":["confirmationRefs","rightsRefs","rawBody"],"mustCoCommitExisting":"catalog.product.reviewed"},"catalog.document.revoked":{"actorKind":"STAFF","entityType":"CatalogDocumentAsset","successReason":"REVOKED","successChangeKeys":["productId","assetId","reasonHash","revokedAt"],"neverStore":["rawReason","fileBytes","storageKey"]},"catalog.document.permissions_initialized":{"actorKind":"OPERATOR","entityType":"Role","successReason":"OWNER_APPROVED","successChangeKeys":["targetUserId","roleId","permissions","approvalRefSha256","version","revokedSessionCount"],"neverStore":["rawApprovalRef","credentials","endpointSecret"]}}$registry$::jsonb $$;
CREATE FUNCTION cat03_audit_valid(p_action text,p_outcome text,p_reason text,p_changes jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,public AS $$
DECLARE cfg jsonb:=public.cat03_audit_registry()->p_action; k text; v jsonb; text_value text; n numeric; expected_keys text[];
BEGIN
 IF cfg IS NULL OR p_changes IS NULL OR jsonb_typeof(p_changes)<>'object' OR p_reason IS NULL THEN RETURN false; END IF;
 IF p_outcome IN ('DENIED','FAILURE') THEN RETURN p_reason=ANY(ARRAY['AUTH_REQUIRED','FORBIDDEN','PASSWORD_CHANGE_REQUIRED','ORIGIN_FORBIDDEN','CSRF_INVALID','NOT_FOUND','VALIDATION_ERROR','VERSION_CONFLICT','PUBLICATION_NOT_READY','FILE_TOO_LARGE','UNSUPPORTED_MEDIA_TYPE','IDEMPOTENCY_CONFLICT','INVALID_STATE_TRANSITION','DEPENDENCY_UNAVAILABLE','INTERNAL_ERROR','AUDIT_UNAVAILABLE','STALE_LEASE']::text[]) AND p_changes='{}'::jsonb; END IF;
 IF p_outcome<>'SUCCESS' THEN RETURN false; END IF;
 IF cfg?'successReason' THEN IF p_reason<>cfg->>'successReason' THEN RETURN false; END IF;
 ELSIF NOT ((cfg->'successReasonCodes') ? p_reason) THEN RETURN false; END IF;
 SELECT array_agg(value ORDER BY value) INTO expected_keys FROM jsonb_array_elements_text(cfg->'successChangeKeys');
 IF expected_keys IS DISTINCT FROM ARRAY(SELECT key FROM jsonb_object_keys(p_changes) AS key ORDER BY key) THEN RETURN false; END IF;
 FOR k,v IN SELECT key,value FROM jsonb_each(p_changes) LOOP
   text_value:=v#>>'{}';
   IF k=ANY(ARRAY['productId','assetId','previousRevisionId','revisionId','targetUserId','roleId']) THEN
     IF jsonb_typeof(v)<>'string' OR text_value !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN false; END IF;
   ELSIF k=ANY(ARRAY['sha256','reasonHash','approvalRefSha256','signatureFingerprint']) THEN
     IF k='signatureFingerprint' AND v='null'::jsonb AND p_reason<>'ELIGIBLE' THEN CONTINUE; END IF;
     IF jsonb_typeof(v)<>'string' OR text_value !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
   ELSIF k=ANY(ARRAY['sizeBytes','attempt','generation','version','bindingCount','attestationCount','revokedSessionCount']) THEN
     IF jsonb_typeof(v)<>'number' OR text_value !~ '^(0|[1-9][0-9]*)$' THEN RETURN false; END IF;
     n:=text_value::numeric;
     IF n>2147483647 OR (k='sizeBytes' AND n NOT BETWEEN 1 AND 20971520) OR (k='attempt' AND n NOT BETWEEN 1 AND 5)
       OR (k IN ('generation','version') AND n<1) OR (k IN ('bindingCount','attestationCount') AND n>100) THEN RETURN false; END IF;
   ELSIF k=ANY(ARRAY['validUntil','revokedAt']) THEN
     IF k='validUntil' AND v='null'::jsonb AND p_reason<>'ELIGIBLE' THEN CONTINUE; END IF;
     IF jsonb_typeof(v)<>'string' OR text_value !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$' OR NOT isfinite(text_value::timestamptz) THEN RETURN false; END IF;
   ELSIF k='sourceKind' THEN IF jsonb_typeof(v)<>'string' OR text_value NOT IN ('OWNED','AUTHORIZED_THIRD_PARTY') THEN RETURN false; END IF;
   ELSIF k='profileVersion' THEN IF v<>'"PDF-PASSIVE-1"'::jsonb THEN RETURN false; END IF;
   ELSIF k='result' THEN IF jsonb_typeof(v)<>'string' OR text_value<>p_reason THEN RETURN false; END IF;
   ELSIF k='permissions' THEN IF v<>'["catalog.products.documents.v2.read","catalog.products.documents.v2.write","catalog.products.documents.v2.approve","catalog.products.documents.v2.revoke"]'::jsonb THEN RETURN false; END IF;
   ELSE RETURN false; END IF;
 END LOOP;
 IF p_action='catalog.document.publication_attested' AND ((p_changes->>'bindingCount')::int<1 OR p_changes->'bindingCount'<>p_changes->'attestationCount') THEN RETURN false; END IF;
 IF p_action='catalog.document.eligibility_finalized' AND p_reason<>'ELIGIBLE' AND p_changes->'validUntil'<>'null'::jsonb THEN RETURN false; END IF;
 RETURN true;
EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow OR numeric_value_out_of_range THEN RETURN false;
END $$;
ALTER FUNCTION public.audit_event_valid(text,text,text,jsonb) RENAME TO audit_event_valid_pre_cat03;
CREATE FUNCTION public.audit_event_valid(p_action text,p_outcome text,p_reason text,p_changes jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,public AS $$
BEGIN
 IF p_action=ANY(public.cat03_actions()) THEN RETURN public.cat03_audit_valid(p_action,p_outcome,p_reason,p_changes); END IF;
 RETURN public.audit_event_valid_pre_cat03(p_action,p_outcome,p_reason,p_changes);
END $$;
ALTER TABLE audit_event DROP CONSTRAINT audit_event_registry_check;
ALTER TABLE audit_event ADD CONSTRAINT audit_event_registry_check CHECK(audit_event_valid(action,outcome,reason_code,changes));
-- Preserve the exact old constraint expression for old actions, not a rewritten list.
DO $$ DECLARE c text; old_expr text; extra text; BEGIN
 FOREACH c IN ARRAY ARRAY['audit_event_entity_type_check','audit_event_catalog_staff_actor_check','audit_event_catalog_entity_action_check'] LOOP
  SELECT pg_get_expr(conbin,conrelid) INTO STRICT old_expr FROM pg_constraint WHERE conrelid='public.audit_event'::regclass AND conname=c;
  IF c='audit_event_entity_type_check' THEN extra:='entity_type = ''CatalogDocumentAsset'' AND action=ANY(public.cat03_actions())';
  ELSIF c='audit_event_catalog_staff_actor_check' THEN extra:='action=ANY(public.cat03_actions()) AND actor_kind=(public.cat03_audit_registry()->action->>''actorKind'')';
    old_expr:='NOT (action=ANY(public.cat03_actions())) AND ('||old_expr||')';
  ELSE extra:='action=ANY(public.cat03_actions()) AND ((outcome<>''SUCCESS'' AND entity_type IS NULL AND entity_id IS NULL) OR entity_type=(public.cat03_audit_registry()->action->>''entityType''))';
    old_expr:='NOT (action=ANY(public.cat03_actions())) AND ('||old_expr||')'; END IF;
  EXECUTE format('ALTER TABLE public.audit_event DROP CONSTRAINT %I',c);
  EXECUTE format('ALTER TABLE public.audit_event ADD CONSTRAINT %I CHECK(COALESCE((%s) OR (%s),false))',c,old_expr,extra);
 END LOOP;
END $$;
-- Existing role permission audit retains its exact prior rules, but learns
-- the four newly approved code values. Old grants and protected sets unchanged.
DO $$ DECLARE def text; BEGIN
 SELECT pg_get_functiondef('public.audit_event_valid_r1_002(text,text,text,jsonb)'::regprocedure) INTO STRICT def;
 IF strpos(def, $anchor$'ingestion.reconcile.execute'$anchor$)=0 THEN RAISE EXCEPTION 'CAT03_PERMISSION_AUDIT_ANCHOR'; END IF;
 EXECUTE replace(def,$anchor$'ingestion.reconcile.execute'$anchor$,$extension$'ingestion.reconcile.execute','catalog.products.documents.v2.read','catalog.products.documents.v2.write','catalog.products.documents.v2.approve','catalog.products.documents.v2.revoke'$extension$);
END $$;
INSERT INTO permission(id,code,description) VALUES
 ('ca730003-0000-4000-8000-000000000001','catalog.products.documents.v2.read','Read scoped typed catalog document metadata and eligible bytes'),
 ('ca730003-0000-4000-8000-000000000002','catalog.products.documents.v2.write','Upload and replace typed draft documents'),
 ('ca730003-0000-4000-8000-000000000003','catalog.products.documents.v2.approve','Explicitly attest exact rights in V2 publication'),
 ('ca730003-0000-4000-8000-000000000004','catalog.products.documents.v2.revoke','Terminally revoke typed catalog document');
-- Dedicated immutable typed file cannot commit outside its complete command.
CREATE FUNCTION cat03_upload_complete() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE object_id uuid; a public.catalog_document_asset%ROWTYPE; v public.file_version%ROWTYPE;
BEGIN
 IF TG_TABLE_NAME='file_object' THEN IF NEW.purpose<>'CATALOG_DOCUMENT' THEN RETURN NULL; END IF; object_id:=NEW.id;
 ELSIF TG_TABLE_NAME='file_version' THEN object_id:=NEW.file_object_id;
   IF NOT EXISTS(SELECT 1 FROM public.file_object WHERE id=object_id AND purpose='CATALOG_DOCUMENT') THEN RETURN NULL; END IF;
 ELSE object_id:=NEW.file_object_id; END IF;
 SELECT * INTO a FROM public.catalog_document_asset WHERE file_object_id=object_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'CAT03_TYPED_OBJECT_ORPHAN'; END IF;
 SELECT * INTO STRICT v FROM public.file_version WHERE id=a.file_version_id AND file_object_id=object_id;
 IF NOT EXISTS(SELECT 1 FROM public.catalog_document_scan_job j WHERE j.asset_id=a.id AND j.file_version_id=v.id AND j.source_sha256=v.sha256 AND j.source_size_bytes=v.size_bytes)
 OR NOT EXISTS(SELECT 1 FROM public.catalog_document_upload_command c WHERE c.asset_id=a.id AND c.product_id=a.product_id AND c.actor_id=a.uploaded_by)
 OR NOT EXISTS(SELECT 1 FROM public.audit_event e WHERE e.action='catalog.document.uploaded' AND e.outcome='SUCCESS' AND e.actor_user_id=a.uploaded_by AND e.entity_id=a.id AND e.entity_type='CatalogDocumentAsset' AND e.changes->>'productId'=a.product_id::text AND e.changes->>'assetId'=a.id::text AND e.changes->>'sha256'=encode(v.sha256,'hex') AND (e.changes->>'sizeBytes')::bigint=v.size_bytes AND e.changes->>'sourceKind'=a.source_kind AND public.cat03_same_transaction(e.xmin)) THEN
  RAISE EXCEPTION 'CAT03_UPLOAD_ATOMICITY'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cat03_file_object_complete AFTER INSERT ON file_object DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cat03_upload_complete();
CREATE CONSTRAINT TRIGGER cat03_file_version_complete AFTER INSERT ON file_version DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cat03_upload_complete();
CREATE CONSTRAINT TRIGGER cat03_asset_complete AFTER INSERT ON catalog_document_asset DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cat03_upload_complete();
-- All V1 same-product clones carry exactly the old V2 asset/kind/name/order
-- set; V2 editor can replace only by its explicit, co-committed audit. All
-- new public IDs are naturally fresh PKs; no old attestation is copied.
CREATE FUNCTION cat03_revision_set_complete() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE revision_id uuid; source_id uuid; product uuid; creator uuid; vcount int; root_version int;
BEGIN
 IF TG_TABLE_NAME='catalog_product_revision' THEN revision_id:=NEW.id; ELSE revision_id:=NEW.product_revision_id; END IF;
 SELECT r.product_id,r.source_revision_id,r.created_by_user_id INTO STRICT product,source_id,creator FROM public.catalog_product_revision r WHERE r.id=revision_id;
 SELECT count(*) INTO vcount FROM public.catalog_revision_document WHERE product_revision_id=revision_id;
 IF vcount>100 THEN RAISE EXCEPTION 'CAT03_BINDING_LIMIT'; END IF;
 IF source_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.catalog_product_revision WHERE id=source_id AND product_id=product) THEN
  IF vcount<>0 THEN RAISE EXCEPTION 'CAT03_CROSS_PRODUCT_COPY'; END IF; RETURN NULL;
 END IF;
 IF NOT EXISTS((SELECT asset_id,kind,display_name,sort_order FROM public.catalog_revision_document WHERE product_revision_id=revision_id EXCEPT SELECT asset_id,kind,display_name,sort_order FROM public.catalog_revision_document WHERE product_revision_id=source_id)
              UNION ALL
              (SELECT asset_id,kind,display_name,sort_order FROM public.catalog_revision_document WHERE product_revision_id=source_id EXCEPT SELECT asset_id,kind,display_name,sort_order FROM public.catalog_revision_document WHERE product_revision_id=revision_id)) THEN RETURN NULL; END IF;
 SELECT version INTO STRICT root_version FROM public.catalog_product WHERE id=product AND current_draft_revision_id=revision_id;
 IF NOT EXISTS(SELECT 1 FROM public.audit_event e WHERE e.action='catalog.document.draft_bound' AND e.outcome='SUCCESS' AND e.entity_type='CatalogProduct' AND e.entity_id=product AND e.actor_user_id=creator AND e.changes->>'productId'=product::text AND e.changes->>'revisionId'=revision_id::text AND e.changes->>'previousRevisionId'=source_id::text AND (e.changes->>'version')::int=root_version AND (e.changes->>'bindingCount')::int=vcount AND public.cat03_same_transaction(e.xmin)) THEN RAISE EXCEPTION 'CAT03_REVISION_SET_ATOMICITY'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cat03_revision_set_complete AFTER INSERT ON catalog_product_revision DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cat03_revision_set_complete();
CREATE CONSTRAINT TRIGGER cat03_binding_set_complete AFTER INSERT ON catalog_revision_document DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cat03_revision_set_complete();
CREATE FUNCTION cat03_lock_policy_readiness() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$ BEGIN
 PERFORM 1 FROM public.catalog_document_policy_readiness WHERE profile_version='PDF-PASSIVE-1' FOR SHARE;
END $$;
REVOKE ALL ON FUNCTION cat03_lock_policy_readiness() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cat03_lock_policy_readiness() TO stdu_runtime;
CREATE FUNCTION cat03_attestation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 -- Lock in the exact domain order even on a direct SQL insert. The API
 -- already holds sorted roots/references/assets; these locks are reentrant.
 PERFORM 1 FROM public.catalog_product WHERE id=NEW.product_id FOR UPDATE;
 PERFORM 1 FROM public.catalog_document_asset WHERE id=NEW.asset_id AND product_id=NEW.product_id FOR UPDATE;
 PERFORM public.cat03_lock_policy_readiness();
 IF NOT EXISTS(SELECT 1 FROM public.catalog_document_asset a JOIN public.catalog_document_eligibility e ON e.id=NEW.eligibility_id AND e.asset_id=a.id AND e.file_version_id=a.file_version_id
 JOIN public.catalog_document_policy_readiness p ON p.profile_version=e.profile_version
 JOIN public.catalog_product r ON r.id=NEW.product_id
 WHERE a.id=NEW.asset_id AND a.product_id=NEW.product_id AND a.revoked_at IS NULL AND a.current_eligibility_id=e.id AND e.verdict='ELIGIBLE' AND e.valid_until>clock_timestamp() AND p.active AND p.ready_until>clock_timestamp() AND a.publication_rights_ref=NEW.rights_ref
 AND NOT EXISTS(SELECT 1 FROM public.catalog_document_scan_job j WHERE j.asset_id=a.id AND j.status='LEASED' AND j.lease_expires_at<=clock_timestamp()) AND r.pending_revision_id=NEW.product_revision_id AND r.version+1=NEW.product_version AND NEW.decided_at<=clock_timestamp() AND (NEW.rights_term='PERPETUAL' OR NEW.rights_valid_until>clock_timestamp())) THEN RAISE EXCEPTION 'PUBLICATION_NOT_READY'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER cat03_attestation_guard BEFORE INSERT ON catalog_document_publication_attestation FOR EACH ROW EXECUTE FUNCTION cat03_attestation_guard();
CREATE FUNCTION cat03_publication_complete() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE revision_id uuid; root_id uuid; root_version int; publisher uuid; request uuid; cnt integer; att_count integer; instant timestamptz:=clock_timestamp();
BEGIN
 IF TG_TABLE_NAME='catalog_product_revision' THEN
   IF NEW.state<>'PUBLISHED' OR OLD.state='PUBLISHED' THEN RETURN NULL; END IF; revision_id:=NEW.id;
 ELSIF TG_TABLE_NAME='catalog_product' THEN
   IF NEW.published_revision_id IS NULL OR NEW.published_revision_id IS NOT DISTINCT FROM OLD.published_revision_id THEN RETURN NULL; END IF; revision_id:=NEW.published_revision_id;
 ELSE revision_id:=NEW.product_revision_id; END IF;
 SELECT count(*) INTO cnt FROM public.catalog_revision_document WHERE product_revision_id=revision_id;
 IF cnt=0 THEN RETURN NULL; END IF;
 SELECT p.id,p.version,r.decided_by_user_id INTO STRICT root_id,root_version,publisher FROM public.catalog_product p JOIN public.catalog_product_revision r ON r.id=p.published_revision_id AND r.product_id=p.id WHERE r.id=revision_id AND r.state='PUBLISHED' AND p.publication_state='PUBLISHED';
 SELECT count(*) INTO att_count FROM public.catalog_document_publication_attestation a JOIN public.catalog_revision_document d ON d.public_document_id=a.public_document_id AND d.asset_id=a.asset_id AND d.product_revision_id=a.product_revision_id AND d.product_id=a.product_id JOIN public.catalog_document_asset asset ON asset.id=a.asset_id JOIN public.catalog_document_eligibility e ON e.id=a.eligibility_id AND e.asset_id=asset.id AND asset.current_eligibility_id=e.id JOIN public.catalog_document_policy_readiness p ON p.profile_version=e.profile_version WHERE a.product_revision_id=revision_id AND a.product_version=root_version AND a.actor_id=publisher AND a.rights_ref=asset.publication_rights_ref AND asset.revoked_at IS NULL AND NOT EXISTS(SELECT 1 FROM public.catalog_document_scan_job j WHERE j.asset_id=asset.id AND j.status='LEASED' AND j.lease_expires_at<=instant) AND e.verdict='ELIGIBLE' AND e.valid_until>instant AND p.active AND p.ready_until>instant AND (a.rights_term='PERPETUAL' OR a.rights_valid_until>instant) AND public.cat03_same_transaction(a.xmin);
 IF att_count<>cnt THEN RAISE EXCEPTION 'PUBLICATION_NOT_READY'; END IF;
 SELECT e.request_id INTO STRICT request FROM public.audit_event e WHERE e.action='catalog.document.publication_attested' AND e.outcome='SUCCESS' AND e.reason_code='PUBLISHED' AND e.actor_user_id=publisher AND e.entity_id=root_id AND e.entity_type='CatalogProduct' AND e.changes->>'productId'=root_id::text AND e.changes->>'revisionId'=revision_id::text AND (e.changes->>'version')::int=root_version AND (e.changes->>'bindingCount')::int=cnt AND public.cat03_same_transaction(e.xmin);
 IF EXISTS(SELECT 1 FROM public.catalog_document_publication_attestation a WHERE a.product_revision_id=revision_id AND a.request_id<>request) OR NOT EXISTS(SELECT 1 FROM public.audit_event e WHERE e.action='catalog.product.reviewed' AND e.outcome='SUCCESS' AND e.reason_code='PUBLISHED' AND e.entity_id=revision_id AND e.entity_type='CatalogProductRevision' AND e.actor_user_id=publisher AND e.request_id=request AND e.changes->>'revisionId'=revision_id::text AND e.changes->>'decision'='PUBLISH' AND e.changes->>'publishedRevisionId'=revision_id::text AND (e.changes->>'version')::int=root_version AND public.cat03_same_transaction(e.xmin)) THEN RAISE EXCEPTION 'CAT03_PUBLICATION_ATOMICITY'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cat03_revision_publication_complete AFTER UPDATE ON catalog_product_revision DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cat03_publication_complete();
CREATE CONSTRAINT TRIGGER cat03_root_publication_complete AFTER UPDATE ON catalog_product DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cat03_publication_complete();
CREATE CONSTRAINT TRIGGER cat03_attestation_complete AFTER INSERT ON catalog_document_publication_attestation DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cat03_publication_complete();
-- New domain scoped audit/readiness. No generic table grants for worker.
GRANT SELECT, INSERT ON catalog_document_asset,catalog_document_upload_command,catalog_document_scan_job,catalog_revision_document,catalog_document_publication_attestation TO stdu_runtime;
GRANT SELECT ON catalog_document_policy_readiness,catalog_document_eligibility TO stdu_runtime;
GRANT UPDATE(revoked_at,revoked_by,revoke_reason) ON catalog_document_asset TO stdu_runtime;
-- Scanner capabilities are separate from the application role. NOLOGIN is
-- intentional; later owner-approved provisioning supplies a dedicated login.
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='stdu_catalog_document_scanner') THEN
  CREATE ROLE stdu_catalog_document_scanner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='stdu_catalog_document_scanner' AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit OR rolcanlogin)) THEN RAISE EXCEPTION 'CAT03_SCANNER_ROLE_UNSAFE'; END IF;
 IF EXISTS(SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='stdu_catalog_document_scanner') OR roleid=(SELECT oid FROM pg_roles WHERE rolname='stdu_catalog_document_scanner')) THEN RAISE EXCEPTION 'CAT03_SCANNER_ROLE_MEMBERSHIP'; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO stdu_catalog_document_scanner;
REVOKE EXECUTE ON FUNCTION enforce_catalog_import_file_private(),validate_catalog_import_decision_audit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION enforce_catalog_import_file_private(),validate_catalog_import_decision_audit() TO stdu_runtime;

CREATE UNIQUE INDEX cat03_one_scan_lease ON catalog_document_scan_job((true)) WHERE status='LEASED';
CREATE FUNCTION cat03_readiness(p_fingerprint bytea,p_signature_date timestamptz) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE t timestamptz; prev timestamptz;
BEGIN
 SELECT signature_db_date INTO prev FROM public.catalog_document_policy_readiness WHERE profile_version='PDF-PASSIVE-1' FOR UPDATE;
 t:=clock_timestamp();
 IF p_fingerprint IS NULL OR octet_length(p_fingerprint)<>32 OR p_signature_date IS NULL OR NOT isfinite(p_signature_date) OR p_signature_date>t OR p_signature_date+interval '24 hours'<=t OR (prev IS NOT NULL AND p_signature_date<prev) THEN
   UPDATE public.catalog_document_policy_readiness SET signature_set_fingerprint=NULL,signature_db_date=NULL,ready_until=NULL,observed_at=t WHERE profile_version='PDF-PASSIVE-1'; RETURN false;
 END IF;
 UPDATE public.catalog_document_policy_readiness SET signature_set_fingerprint=p_fingerprint,signature_db_date=p_signature_date,observed_at=t,ready_until=least(t+interval '5 minutes',p_signature_date+interval '24 hours') WHERE profile_version='PDF-PASSIVE-1';
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION cat03_readiness(bytea,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cat03_readiness(bytea,timestamptz) TO stdu_catalog_document_scanner;
-- Internal finalize helper runs under the trusted definer only. It also
-- handles actual expired-lease recovery, never a delayed stale worker reply.
CREATE FUNCTION cat03_finalize_locked(j public.catalog_document_scan_job,p_result jsonb,p_request uuid,p_recovery boolean) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE a public.catalog_document_asset%ROWTYPE; pr public.catalog_document_policy_readiness%ROWTYPE; t timestamptz:=clock_timestamp(); result_id uuid:=gen_random_uuid(); verdict text; reason text; parser text; qpdf text; av text; fp bytea; sig timestamptz; until_at timestamptz; next_status text; next_at timestamptz; keys text[];
BEGIN
 SELECT * INTO STRICT a FROM public.catalog_document_asset WHERE id=j.asset_id;
 SELECT * INTO STRICT pr FROM public.catalog_document_policy_readiness WHERE profile_version='PDF-PASSIVE-1';
 IF a.revoked_at IS NOT NULL OR j.status<>'LEASED' OR (p_recovery AND j.lease_expires_at>t) OR (NOT p_recovery AND j.lease_expires_at<=t) THEN RAISE EXCEPTION 'STALE_LEASE'; END IF;
 IF p_recovery THEN verdict:='ERROR'; reason:='AV_INCOMPLETE';
 ELSE
  SELECT array_agg(key ORDER BY key) INTO keys FROM jsonb_object_keys(p_result) key;
  IF keys IS DISTINCT FROM ARRAY['avVersion','parserVersion','qpdfVersion','reason','signatureDbDate','signatureSetFingerprint','verdict'] THEN RAISE EXCEPTION 'CAT03_WORKER_RESULT_INVALID'; END IF;
  verdict:=p_result->>'verdict'; reason:=p_result->>'reason'; parser:=p_result->>'parserVersion'; qpdf:=p_result->>'qpdfVersion'; av:=p_result->>'avVersion';
  IF p_result->>'signatureSetFingerprint' IS NOT NULL THEN
   IF jsonb_typeof(p_result->'signatureSetFingerprint')<>'string' OR p_result->>'signatureSetFingerprint' !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'CAT03_WORKER_RESULT_INVALID'; END IF;
   fp:=decode(p_result->>'signatureSetFingerprint','hex');
  END IF;
  IF p_result->>'signatureDbDate' IS NOT NULL THEN
   IF jsonb_typeof(p_result->'signatureDbDate')<>'string' OR p_result->>'signatureDbDate' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$' THEN RAISE EXCEPTION 'CAT03_WORKER_RESULT_INVALID'; END IF;
   sig:=(p_result->>'signatureDbDate')::timestamptz;
  END IF;
 END IF;
 IF verdict='ELIGIBLE' THEN
   IF NOT pr.active THEN verdict:='ERROR'; reason:='POLICY_INACTIVE';
   ELSIF pr.ready_until IS NULL OR pr.ready_until<=t THEN verdict:='ERROR'; reason:='AV_UNAVAILABLE';
   ELSIF sig IS NULL OR sig>t OR sig+interval '24 hours'<=t THEN verdict:='ERROR'; reason:='SIGNATURE_STALE';
   ELSIF parser IS DISTINCT FROM '10.19.0' OR qpdf IS DISTINCT FROM '12.4.4' OR av IS DISTINCT FROM '1.4.7' OR fp IS NULL OR reason IS DISTINCT FROM 'STRUCTURAL_AND_AV_OK' THEN verdict:='ERROR'; reason:='AV_INCOMPLETE';
   ELSE until_at:=least(t+interval '24 hours',sig+interval '24 hours'); END IF;
 END IF;
 INSERT INTO public.catalog_document_eligibility(id,asset_id,product_id,file_version_id,job_id,generation,attempt,sha256,size_bytes,profile_version,verdict,reason,parser_version,qpdf_version,av_version,signature_set_fingerprint,signature_db_date,checked_at,valid_until,request_id)
 VALUES(result_id,j.asset_id,j.product_id,j.file_version_id,j.id,j.generation,j.attempt_count,j.source_sha256,j.source_size_bytes,'PDF-PASSIVE-1',verdict,reason,parser,qpdf,av,fp,sig,t,until_at,p_request);
 next_at:=t;
 IF verdict='ELIGIBLE' THEN next_status:='COMPLETE';
 ELSIF verdict='REJECTED' OR j.attempt_count>=5 THEN next_status:='STOPPED';
 ELSE next_status:='RETRY_WAIT'; next_at:=t+make_interval(mins=>(ARRAY[1,5,15,30])[j.attempt_count]); END IF;
 UPDATE public.catalog_document_scan_job SET status=next_status,available_at=next_at,version=version+1,lease_token_hash=NULL,lease_expires_at=NULL,last_eligibility_id=result_id,updated_at=t WHERE id=j.id;
 UPDATE public.catalog_document_asset SET current_eligibility_id=result_id WHERE id=j.asset_id;
 INSERT INTO public.audit_event(id,actor_kind,operator_label,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
 VALUES(gen_random_uuid(),'OPERATOR','catalog-document-scanner','catalog.document.eligibility_finalized','CatalogDocumentAsset',j.asset_id,'SUCCESS',verdict,p_request,jsonb_build_object('productId',j.product_id,'assetId',j.asset_id,'attempt',j.attempt_count,'generation',j.generation,'profileVersion','PDF-PASSIVE-1','result',verdict,'validUntil',CASE WHEN until_at IS NULL THEN NULL ELSE to_char(until_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END,'signatureFingerprint',CASE WHEN fp IS NULL THEN NULL ELSE encode(fp,'hex') END));
 -- Revalidate after audit and every deferred lock, before commit. Expired
 -- replies never leave an eligibility/audit/pointer; recovery is distinct.
 SET CONSTRAINTS ALL IMMEDIATE;
 t:=clock_timestamp();
 IF NOT p_recovery AND j.lease_expires_at<=t THEN RAISE EXCEPTION 'STALE_LEASE'; END IF;
 IF NOT p_recovery AND verdict='ELIGIBLE' AND (until_at<=t OR NOT EXISTS(SELECT 1 FROM public.catalog_document_policy_readiness p WHERE p.profile_version='PDF-PASSIVE-1' AND p.active AND p.ready_until>t)) THEN RAISE EXCEPTION 'CAT03_READINESS_EXPIRED'; END IF;
 RETURN result_id;
END $$;
REVOKE ALL ON FUNCTION cat03_finalize_locked(public.catalog_document_scan_job,jsonb,uuid,boolean) FROM PUBLIC;
CREATE FUNCTION cat03_claim(p_hash bytea,p_request uuid) RETURNS TABLE(job_id uuid,asset_id uuid,product_id uuid,file_version_id uuid,generation integer,version integer,attempt integer,source_sha256 bytea,source_size_bytes bigint,lease_expires_at timestamptz) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE candidate public.catalog_document_scan_job%ROWTYPE; j public.catalog_document_scan_job%ROWTYPE; a public.catalog_document_asset%ROWTYPE; pr public.catalog_document_policy_readiness%ROWTYPE; t timestamptz;
BEGIN
 IF p_hash IS NULL OR octet_length(p_hash)<>32 OR p_request IS NULL THEN RAISE EXCEPTION 'CAT03_LEASE_INVALID'; END IF;
 IF NOT pg_try_advisory_xact_lock(1398031445,7303) THEN RETURN; END IF;
 t:=clock_timestamp();
 SELECT q.* INTO candidate FROM public.catalog_document_scan_job q JOIN public.catalog_document_asset aa ON aa.id=q.asset_id
 LEFT JOIN public.catalog_document_eligibility e ON e.id=aa.current_eligibility_id CROSS JOIN public.catalog_document_policy_readiness p
 WHERE aa.revoked_at IS NULL AND (q.status='LEASED' AND q.lease_expires_at<=t OR ((p.active AND p.ready_until>t) AND (q.status IN ('PENDING','RETRY_WAIT') AND q.available_at<=t OR q.status='COMPLETE' AND e.verdict='ELIGIBLE' AND e.valid_until>t AND (e.valid_until<=t+interval '1 hour' OR e.signature_set_fingerprint IS DISTINCT FROM p.signature_set_fingerprint))))
 ORDER BY (q.status='LEASED') DESC,q.available_at,q.id LIMIT 1;
 IF NOT FOUND THEN RETURN; END IF;
 PERFORM 1 FROM public.catalog_product p WHERE p.id=candidate.product_id FOR UPDATE;
 SELECT aa.* INTO STRICT a FROM public.catalog_document_asset aa WHERE aa.id=candidate.asset_id FOR UPDATE;
 SELECT p.* INTO STRICT pr FROM public.catalog_document_policy_readiness p WHERE p.profile_version='PDF-PASSIVE-1' FOR SHARE;
 SELECT q.* INTO STRICT j FROM public.catalog_document_scan_job q WHERE q.id=candidate.id FOR UPDATE;
 t:=clock_timestamp();
 IF a.revoked_at IS NOT NULL OR j.version<>candidate.version THEN RETURN; END IF;
 IF j.status='LEASED' THEN
  IF j.lease_expires_at<=t THEN PERFORM public.cat03_finalize_locked(j,NULL,p_request,true); END IF;
  RETURN;
 END IF;
 IF NOT pr.active OR pr.ready_until IS NULL OR pr.ready_until<=t OR EXISTS(SELECT 1 FROM public.catalog_document_scan_job q WHERE q.status='LEASED') THEN RETURN; END IF;
 IF j.status='COMPLETE' THEN
  IF NOT EXISTS(SELECT 1 FROM public.catalog_document_eligibility e WHERE e.id=a.current_eligibility_id AND e.verdict='ELIGIBLE' AND e.valid_until>t AND (e.valid_until<=t+interval '1 hour' OR e.signature_set_fingerprint IS DISTINCT FROM pr.signature_set_fingerprint)) THEN RETURN; END IF;
  UPDATE public.catalog_document_scan_job q SET status='PENDING',version=q.version+1,generation=q.generation+1,attempt_count=0,last_eligibility_id=NULL,available_at=t,updated_at=t WHERE q.id=j.id RETURNING q.* INTO j;
 END IF;
 IF j.status NOT IN ('PENDING','RETRY_WAIT') OR j.available_at>t OR j.attempt_count>=5 THEN RETURN; END IF;
 UPDATE public.catalog_document_scan_job q SET status='LEASED',version=q.version+1,attempt_count=q.attempt_count+1,lease_token_hash=p_hash,lease_expires_at=t+interval '240 seconds',updated_at=t WHERE q.id=j.id RETURNING q.* INTO j;
 RETURN QUERY SELECT j.id,j.asset_id,j.product_id,j.file_version_id,j.generation,j.version,j.attempt_count,j.source_sha256,j.source_size_bytes,j.lease_expires_at;
END $$;
REVOKE ALL ON FUNCTION cat03_claim(bytea,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cat03_claim(bytea,uuid) TO stdu_catalog_document_scanner;
CREATE FUNCTION cat03_finalize(p_job uuid,p_generation integer,p_version integer,p_hash bytea,p_sha bytea,p_size bigint,p_result jsonb,p_request uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE j public.catalog_document_scan_job%ROWTYPE; root uuid; asset uuid;
BEGIN
 SELECT q.product_id,q.asset_id INTO root,asset FROM public.catalog_document_scan_job q WHERE q.id=p_job;
 IF root IS NOT NULL THEN
  PERFORM 1 FROM public.catalog_product WHERE id=root FOR UPDATE;
  PERFORM 1 FROM public.catalog_document_asset WHERE id=asset FOR UPDATE;
  PERFORM 1 FROM public.catalog_document_policy_readiness WHERE profile_version='PDF-PASSIVE-1' FOR SHARE;
  SELECT * INTO STRICT j FROM public.catalog_document_scan_job WHERE id=p_job FOR UPDATE;
 END IF;
 IF root IS NULL OR j.status<>'LEASED' OR j.generation IS DISTINCT FROM p_generation OR j.version IS DISTINCT FROM p_version OR j.lease_token_hash IS DISTINCT FROM p_hash OR j.lease_expires_at<=clock_timestamp() OR j.source_sha256 IS DISTINCT FROM p_sha OR j.source_size_bytes IS DISTINCT FROM p_size OR EXISTS(SELECT 1 FROM public.catalog_document_asset a WHERE a.id=asset AND a.revoked_at IS NOT NULL) THEN
  INSERT INTO public.audit_event(id,actor_kind,operator_label,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
  VALUES(gen_random_uuid(),'OPERATOR','catalog-document-scanner','catalog.document.eligibility_finalized',CASE WHEN asset IS NULL THEN NULL ELSE 'CatalogDocumentAsset' END,asset,'DENIED','STALE_LEASE',p_request,'{}');
  RETURN NULL;
 END IF;
 -- A valid finalize uses the top transaction (no PL/pgSQL EXCEPTION
 -- subtransaction) so deferred exact-co-commit witnesses see the native xmin.
 -- If a late expiry aborts it, the private broker re-enters this same bounded
 -- command once: precheck records denial, or a fresh ERROR closes admission.
 RETURN public.cat03_finalize_locked(j,p_result,p_request,false);
END $$;
REVOKE ALL ON FUNCTION cat03_finalize(uuid,integer,integer,bytea,bytea,bigint,jsonb,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cat03_finalize(uuid,integer,integer,bytea,bytea,bigint,jsonb,uuid) TO stdu_catalog_document_scanner;
-- A broker authenticated with app DB role gets ONLY the typed source
-- descriptor for an exact currently live private lease; never to worker DTO.
CREATE FUNCTION cat03_lease_source(p_job uuid,p_generation integer,p_version integer,p_hash bytea) RETURNS TABLE(storage_key varchar,source_sha256 bytea,source_size_bytes bigint) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT v.storage_key,j.source_sha256,j.source_size_bytes FROM public.catalog_document_scan_job j JOIN public.catalog_document_asset a ON a.id=j.asset_id JOIN public.file_version v ON v.id=a.file_version_id JOIN public.file_object o ON o.id=a.file_object_id
 WHERE j.id=p_job AND j.generation=p_generation AND j.version=p_version AND j.lease_token_hash=p_hash AND j.status='LEASED' AND j.lease_expires_at>clock_timestamp() AND a.revoked_at IS NULL AND o.purpose='CATALOG_DOCUMENT' AND o.visibility='PRIVATE'
$$;
REVOKE ALL ON FUNCTION cat03_lease_source(uuid,integer,integer,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cat03_lease_source(uuid,integer,integer,bytea) TO stdu_runtime;
CREATE FUNCTION cat03_stop_revoked(p_asset uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.catalog_document_asset a WHERE a.id=p_asset AND a.revoked_at IS NOT NULL) THEN RAISE EXCEPTION 'CAT03_NOT_REVOKED'; END IF;
 UPDATE public.catalog_document_scan_job SET status='STOPPED',version=version+1,lease_token_hash=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE asset_id=p_asset AND status<>'STOPPED';
END $$;
REVOKE ALL ON FUNCTION cat03_stop_revoked(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cat03_stop_revoked(uuid) TO stdu_runtime;
CREATE FUNCTION cat03_revoke_complete() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.catalog_document_scan_job WHERE asset_id=NEW.id AND status='STOPPED') OR NOT EXISTS(SELECT 1 FROM public.audit_event e WHERE e.action='catalog.document.revoked' AND e.outcome='SUCCESS' AND e.entity_id=NEW.id AND e.entity_type='CatalogDocumentAsset' AND e.actor_user_id=NEW.revoked_by AND e.changes->>'productId'=NEW.product_id::text AND e.changes->>'assetId'=NEW.id::text AND e.changes->>'reasonHash'=encode(sha256(convert_to(NEW.revoke_reason,'UTF8')),'hex') AND (e.changes->>'revokedAt')::timestamptz=NEW.revoked_at AND public.cat03_same_transaction(e.xmin)) THEN RAISE EXCEPTION 'CAT03_REVOKE_ATOMICITY'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cat03_revoke_complete AFTER UPDATE ON catalog_document_asset DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cat03_revoke_complete();
-- Exact owner initializer audit co-commit witness (the command itself verifies
-- independently approved deployment/endpoint/database/user and zero prior grants).
CREATE FUNCTION cat03_initializer_success_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE target uuid; granted_role uuid; expected text[]:=ARRAY['catalog.products.documents.v2.approve','catalog.products.documents.v2.read','catalog.products.documents.v2.revoke','catalog.products.documents.v2.write']; observed text[]; revoked integer; n integer;
BEGIN
 IF NEW.action<>'catalog.document.permissions_initialized' OR NEW.outcome<>'SUCCESS' THEN RETURN NULL; END IF;
 target:=(NEW.changes->>'targetUserId')::uuid; granted_role:=(NEW.changes->>'roleId')::uuid; revoked:=(NEW.changes->>'revokedSessionCount')::int;
 IF NEW.entity_id IS DISTINCT FROM granted_role OR EXISTS(SELECT 1 FROM public.audit_event WHERE action=NEW.action AND outcome='SUCCESS' AND id<>NEW.id) THEN RAISE EXCEPTION 'CAT03_INITIALIZER_ALREADY_USED'; END IF;
 SELECT array_agg(p.code ORDER BY p.code) INTO observed FROM public.role_permission rp JOIN public.permission p ON p.id=rp.permission_id WHERE rp.role_id=granted_role;
 IF observed IS DISTINCT FROM expected OR NOT EXISTS(SELECT 1 FROM public.role r WHERE r.id=granted_role AND r.state='ACTIVE' AND r.code LIKE 'cat03-bootstrap-%' AND public.cat03_same_transaction(r.xmin)) OR NOT EXISTS(SELECT 1 FROM public.user_role ur WHERE ur.role_id=granted_role AND ur.staff_user_id=target AND public.cat03_same_transaction(ur.xmin)) OR (SELECT count(*) FROM public.user_role WHERE role_id=granted_role)<>1 OR EXISTS(SELECT 1 FROM public.role_permission rp JOIN public.permission p ON p.id=rp.permission_id WHERE p.code=ANY(expected) AND rp.role_id<>granted_role) OR NOT EXISTS(SELECT 1 FROM public.staff_user u WHERE u.id=target AND u.state='ACTIVE' AND NOT u.password_change_required AND u.version=(NEW.changes->>'version')::int AND public.cat03_same_transaction(u.xmin)) THEN RAISE EXCEPTION 'CAT03_INITIALIZER_SCOPE'; END IF;
 SELECT count(*)::int INTO n FROM public.staff_session ss JOIN public.staff_user u ON u.id=ss.staff_user_id WHERE u.id=target AND ss.revoked_at=u.updated_at AND ss.revocation_reason='ROLE_ASSIGNED' AND public.cat03_same_transaction(ss.xmin);
 IF n<>revoked OR EXISTS(SELECT 1 FROM public.staff_session WHERE staff_user_id=target AND revoked_at IS NULL) OR (revoked>0 AND NOT EXISTS(SELECT 1 FROM public.audit_event ev WHERE ev.action='staff.sessions.revoked' AND ev.actor_kind='OPERATOR' AND ev.operator_label=NEW.operator_label AND ev.entity_id=target AND ev.entity_type='StaffUser' AND ev.outcome='SUCCESS' AND ev.reason_code='ROLE_ASSIGNED' AND ev.request_id=NEW.request_id AND ev.changes->>'targetUserId'=target::text AND (ev.changes->>'count')::int=revoked AND public.cat03_same_transaction(ev.xmin))) THEN RAISE EXCEPTION 'CAT03_INITIALIZER_REVOKE'; END IF;
 RETURN NULL;
END $$;
CREATE UNIQUE INDEX cat03_initializer_once ON audit_event(action) WHERE action='catalog.document.permissions_initialized' AND outcome='SUCCESS';
CREATE CONSTRAINT TRIGGER cat03_initializer_success_guard AFTER INSERT ON audit_event DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cat03_initializer_success_guard();

COMMIT;
