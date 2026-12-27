-- CAT-03 C: formal staged runtime transition after compatible readers/writers
-- and exact pinned scanner component review. This is NOT a lab-only ALTER;
-- remains fail-closed under inactive policy. Applying to a real DB is not
-- authorized by this source change or by green tests; deployment separate.
BEGIN;
DO $$
BEGIN
 IF to_regclass('public._prisma_migrations') IS NULL OR NOT EXISTS(
   SELECT 1 FROM public._prisma_migrations WHERE migration_name='20261227160000_cat03_compat_floor'
    AND checksum='90c93faf5dd1cd7767b83a16d78ceac474e51d3a6c1baace6c868a6b0574bed7' AND finished_at IS NOT NULL AND rolled_back_at IS NULL
 ) OR NOT EXISTS(
   SELECT 1 FROM public._prisma_migrations WHERE migration_name='20261227161000_cat03_document_domain'
    AND checksum='c7badcd2a0586a8ce2e312a481bb796a4412e682906f469c881c576b6dc04373' AND finished_at IS NOT NULL AND rolled_back_at IS NULL
 ) THEN RAISE EXCEPTION 'CAT03_COMPAT_LEDGER_REQUIRED'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.file_object'::regclass AND conname='file_object_cat03_floor_check' AND convalidated AND pg_get_expr(conbin,conrelid)='(purpose = ''LEGACY''::text)') THEN RAISE EXCEPTION 'CAT03_COMPAT_FLOOR_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM public.file_object WHERE purpose<>'LEGACY') OR EXISTS(SELECT 1 FROM public.catalog_document_asset) OR EXISTS(SELECT 1 FROM public.catalog_document_upload_command) OR EXISTS(SELECT 1 FROM public.catalog_document_scan_job) OR EXISTS(SELECT 1 FROM public.catalog_document_eligibility) OR EXISTS(SELECT 1 FROM public.catalog_revision_document) OR EXISTS(SELECT 1 FROM public.catalog_document_publication_attestation) OR EXISTS(SELECT 1 FROM public.audit_event WHERE action=ANY(public.cat03_actions())) THEN RAISE EXCEPTION 'CAT03_RUNTIME_PRISTINE_REQUIRED'; END IF;
 IF (SELECT count(*) FROM public.catalog_document_policy_readiness)<>1 OR NOT EXISTS(SELECT 1 FROM public.catalog_document_policy_readiness WHERE profile_version='PDF-PASSIVE-1' AND NOT active AND ready_until IS NULL AND signature_set_fingerprint IS NULL AND signature_db_date IS NULL) THEN RAISE EXCEPTION 'CAT03_POLICY_INACTIVE_REQUIRED'; END IF;
 IF (SELECT count(*) FROM public.permission WHERE code LIKE 'catalog.products.documents.v2.%')<>4 OR EXISTS(
   SELECT * FROM (VALUES
   ('ca730003-0000-4000-8000-000000000001'::uuid,'catalog.products.documents.v2.read','Read scoped typed catalog document metadata and eligible bytes'),
   ('ca730003-0000-4000-8000-000000000002'::uuid,'catalog.products.documents.v2.write','Upload and replace typed draft documents'),
   ('ca730003-0000-4000-8000-000000000003'::uuid,'catalog.products.documents.v2.approve','Explicitly attest exact rights in V2 publication'),
   ('ca730003-0000-4000-8000-000000000004'::uuid,'catalog.products.documents.v2.revoke','Terminally revoke typed catalog document')) AS expected(id,code,description)
   EXCEPT SELECT id,code,description FROM public.permission WHERE code LIKE 'catalog.products.documents.v2.%'
 ) OR EXISTS(SELECT 1 FROM public.role_permission rp JOIN public.permission p ON p.id=rp.permission_id WHERE p.code LIKE 'catalog.products.documents.v2.%') THEN RAISE EXCEPTION 'CAT03_REGISTRY_UNGRANTED_REQUIRED'; END IF;
END $$;
-- Install the replacement gate before retiring the compatibility-only guard,
-- in one transaction. Explicit active policy configuration is a separate
-- operator decision. A failed/missing readiness lease never grants eligibility.
CREATE FUNCTION cat03_typed_runtime_gate() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE enabled boolean;
BEGIN
 IF NEW.purpose='CATALOG_DOCUMENT' THEN
   SELECT active INTO enabled FROM public.catalog_document_policy_readiness WHERE profile_version='PDF-PASSIVE-1' FOR SHARE;
   IF enabled IS DISTINCT FROM true THEN RAISE EXCEPTION 'CAT03_POLICY_INACTIVE' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION cat03_typed_runtime_gate() FROM PUBLIC;
CREATE TRIGGER cat03_typed_runtime_gate BEFORE INSERT ON file_object FOR EACH ROW EXECUTE FUNCTION cat03_typed_runtime_gate();
ALTER TABLE file_object DROP CONSTRAINT file_object_cat03_floor_check;
-- No permissions granted, profile stays inactive, no ready lease or row added.
COMMIT;
