-- A01 isolated fixture installer. Never in Prisma production migrations.
-- Requires owner-pinned receipt validated on the same connection/transaction.
-- PostgreSQL 18 exact native preimage at 825d181; fail closed on divergence.
DO $guard$
DECLARE receipt jsonb; actual_oid text; actual_boot text; actual_sys text; preimage record;
BEGIN
  receipt := current_setting('m5dev.instance_install',true)::jsonb;
  IF receipt IS NULL OR current_user <> 'postgres' OR session_user <> 'postgres'
     OR current_database() <> 'stdu_m5_a01_test' OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR inet_server_port() IS NULL
     OR pg_is_in_recovery() OR current_setting('server_version_num')::integer / 10000 <> 18
     OR to_regnamespace('m5dev') IS NOT NULL THEN
    RAISE EXCEPTION 'A01_OWNER_TARGET_MISMATCH';
  END IF;
  SELECT d.oid::text INTO STRICT actual_oid FROM pg_database d
    WHERE d.datname=current_database() AND pg_get_userbyid(d.datdba)='postgres';
  SELECT system_identifier::text INTO STRICT actual_sys FROM pg_control_system();
  actual_boot := to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
  IF (receipt->>'databaseOid') IS DISTINCT FROM actual_oid OR (receipt->>'systemIdentifier') IS DISTINCT FROM actual_sys
    OR (receipt->>'postmasterStartedAt') IS DISTINCT FROM actual_boot
    OR (receipt->>'port') IS DISTINCT FROM inet_server_port()::text
    OR (receipt->>'databaseName') IS DISTINCT FROM current_database()
    OR (receipt->>'ownerRole') IS DISTINCT FROM current_user
    OR (receipt->>'runtimeRole') IS DISTINCT FROM 'stdu_runtime'
    OR (receipt->>'fixtureRole') IS DISTINCT FROM 'm5dev_fixture'
    OR (receipt->>'host') IS DISTINCT FROM '127.0.0.1'
    OR NOT COALESCE((receipt->>'markerDigest') ~ '^[0-9a-f]{64}$',false)
    OR NOT COALESCE((receipt->>'runId') ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$',false)
    THEN RAISE EXCEPTION 'A01_OWNER_RECEIPT_MISMATCH'; END IF;
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('stdu_runtime','m5dev_fixture')
    AND rolcanlogin AND NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolinherit
    AND NOT rolreplication AND NOT rolbypassrls
    AND NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=pg_roles.oid OR roleid=pg_roles.oid)
    AND NOT has_database_privilege(oid,current_database(),'CREATE,TEMP')
    AND NOT has_schema_privilege(oid,'public','CREATE')) <> 2
    THEN RAISE EXCEPTION 'A01_ROLE_MISMATCH'; END IF;
  -- Guard the complete predecessor CHECK set and retained audit definitions before
  -- any schema creation. No learning arbitrary permitted actions from a live DB.
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid='public.audit_event'::regclass AND contype='c') <> 18
    THEN RAISE EXCEPTION 'A01_AUDIT_PREIMAGE_MISMATCH'; END IF;
  FOR preimage IN SELECT * FROM (VALUES
      ('audit_event_actor_kind_check','aa6853b122b0c6e1d560b166a834bab1c8487957165e449e63301fc12d45d8e2'),
      ('audit_event_actor_pair_check','6f4bd76b95b7ee7b57dbaf86bf33a2ec23538bf6c3fd485febc07d864c9ea4cf'),
      ('audit_event_catalog_entity_action_check','12685c26001dd8296071890ad0b865e6cc9b2f29856a6cf798fc1e92a8805b5e'),
      ('audit_event_catalog_initializer_actor_check','9b4dbf7f2dfeae21aa996bff0939819c509590fa46f725d5427515e807243b48'),
      ('audit_event_catalog_staff_actor_check','0e8c8513e1c8b3c8ab6616c18d7b7629f10e3ec769c80b6dc201489e612b8c25'),
      ('audit_event_changes_check','a19e96550ad6261e77060c3a81e537f9dcb62941fb1e9e3866354f46b99b3c82'),
      ('audit_event_content_actor_entity_check','208b530fde67b577d2ffb2f1c7b966b5925124e3f93e726e4a01745dafb6e744'),
      ('audit_event_entity_pair_check','8d96069b426bbcfd9672d03647cc6d1d58878c3fe0f038ad17afcc19bc105844'),
      ('audit_event_entity_type_check','81e8eef158dc369caae292ef805f659f5cf17778dd80598ee1716a23617e0790'),
      ('audit_event_inquiry_actor_check','2b774a2fb653701afb4f2c4c4169bf5703b03c3e43e74afef44ac1d5c611ca89'),
      ('audit_event_inquiry_entity_action_check','de34d78fd6cd4aab21a99084b627271ce2ea460a7f7b7c0ad220ec78433c277e'),
      ('audit_event_operator_label_check','bde34890640fff17ab800203277245e4d62f2a9bf8d7dfe94befb39e889160a1'),
      ('audit_event_outcome_check','9f83806902ae51e585574ae095d72e05d963e1fc0189c585c8ce134ee07634c6'),
      ('audit_event_registry_check','fd632d667b91598eb8729e7ac656f926f01fd02f3ce0c392bd57ca60bfefe229'),
      ('audit_event_source_hash_check','1166d33145e583dcf9faa1a29b4798a69640ddd593a6fa104c32c9a11b84a1cb'),
      ('audit_event_supplier_entity_action_check','7fca390ccd27f8a3835129531350474915a5531961524944db108c3550ea058d'),
      ('audit_event_supplier_staff_actor_check','d9000922106887d7824074b619c59deb3fe1fcbe3b6dc2e5b96c5c2514975940'),
      ('ingestion_audit_actor','313b9e029fdcf31bb2e426c0ce180c1b19820b20f1f0f92d27bdb12ac098d62d')
    ) AS expected(name,digest) LOOP
    IF (SELECT count(*) FROM pg_constraint WHERE conrelid='public.audit_event'::regclass AND contype='c'
      AND conname=preimage.name AND convalidated
      AND encode(sha256(convert_to(pg_get_expr(conbin,conrelid),'UTF8')),'hex')=preimage.digest) <> 1
      THEN RAISE EXCEPTION 'A01_AUDIT_PREIMAGE_MISMATCH'; END IF;
  END LOOP;
  FOR preimage IN SELECT * FROM (VALUES
      ('audit_event_valid','899e6d4d00f72e03b27c33482a5298600da3cdc80c63a38b4ca98cf8e9367998'),
      ('audit_event_valid_pre_cat03','fda3737f24817a8208c1abb8a943764eebb3152969f65bf26e331ba41e1f0a09'),
      ('audit_event_valid_pre_identity_reconciliation','66215eacff096cef32c80a8301a044ad13a6868f979faf198862d313fe6c9fe7'),
      ('audit_event_valid_pre_r1_008b','ef7b42817cc7bc36ac8bfad4ba7fb5e9083afe0870d6428c39eec4a6e6d9822f'),
      ('audit_event_valid_pre_r1_010','d80560445e2e4758cdb33060c00e0affbbee3f42df54d127800a7d0edd90d836'),
      ('audit_event_valid_pre_r1_018','98c02753bf83d0c7593a24743f1962094b56d07ca0a70b73cbbc1f77bc04d633'),
      ('audit_event_valid_r1_002','1e3dc53b3732b10e9f931b2ac7654606d0a76f580b43e2ef8e99eb35c78d6bb5'),
      ('cat03_actions','acfe62ff240d3d0c7005572069566b103a7f3f21fcc2c1350299140220611ef0'),
      ('cat03_audit_registry','1c8a74ec0d939f27b35da324c6d1bcfb247e6fccd5941c1745037adff5d98000'),
      ('cat03_audit_valid','6485aa1a5dc2af37a0714b3ff18afcd8e0e6b474724044a59d9dca10c8e3d177'),
      ('cat03_plain','2b2b10e888768235554edf54af4c4e5b30c8332f14fd49344344fa9a4de2ba0d'),
      ('cat03_ref','b59549c3e9ae113d3ff963e83e4431683879303e57a7d95765394d72903d8078'),
      ('catalog_audit_event_valid','455f6dde33b75dfffb7fea3806b81cb05f24be1c3953b2599d21be6df43dcb1d'),
      ('catalog_import_audit_event_valid','e053524fbb087e0f2cf52d23e91cedcf6553e26f0c5c51a31c1cfae5752a0000'),
      ('content_audit_event_valid','f2e718e22b1df0f97d22c54211ec9a5059340994ca4d8d603b6b24984dff6a6a'),
      ('content_audit_success_deferred_guard','192197ebe66534a484e83fa932208f45cb742f40d8e023a3311e43184e1dc484'),
      ('content_initializer_audit_guard','a8af54c62779f759f0b65a15478d9c1f11d33115db13b47d1b0a220e95f86d17'),
      ('inquiry_audit_event_valid','e4152ce8e7e5a4e4e1e648c407d59b9785046ce5c3dcdbda06894dde6ded01d2'),
      ('supplier_audit_event_valid','136cc4fed7e75be2e7b740f948587a652092a99ce2a4e587550a1526f62783a6'),
      ('validate_catalog_import_decision_audit','38c1ddda1b987be91770a4000276a6731f1fcf30218b827562fe2baef26ec566')
    ) AS expected(name,digest) LOOP
    IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname=preimage.name
      AND encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex')=preimage.digest) <> 1
      THEN RAISE EXCEPTION 'A01_AUDIT_PREIMAGE_MISMATCH'; END IF;
  END LOOP;
  -- Existing permission rows are never adopted or overwritten.
  IF EXISTS(SELECT 1 FROM public.permission WHERE code IN ('pricing.costings.read','pricing.costings.write','pricing.procurement.select')
      OR id IN ('a0100000-0000-4000-8000-000000000001','a0100000-0000-4000-8000-000000000002','a0100000-0000-4000-8000-000000000003'))
    THEN RAISE EXCEPTION 'A01_PERMISSION_PREIMAGE_MISMATCH'; END IF;
END $guard$;

CREATE SCHEMA m5dev AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA m5dev FROM PUBLIC;
CREATE TABLE m5dev.instance_marker (
  singleton boolean PRIMARY KEY CHECK(singleton),
  run_id uuid NOT NULL, marker_digest text NOT NULL CHECK(marker_digest ~ '^[0-9a-f]{64}$'),
  system_identifier text NOT NULL, database_oid text NOT NULL, database_name text NOT NULL CHECK(database_name='stdu_m5_a01_test'),
  owner_role text NOT NULL CHECK(owner_role='postgres'), runtime_role text NOT NULL CHECK(runtime_role='stdu_runtime'),
  fixture_role text NOT NULL CHECK(fixture_role='m5dev_fixture'), server_host text NOT NULL CHECK(server_host='127.0.0.1'),
  server_port integer NOT NULL CHECK(server_port BETWEEN 1025 AND 65535),
  postmaster_started_at text NOT NULL
);
INSERT INTO m5dev.instance_marker(singleton,run_id,marker_digest,system_identifier,database_oid,database_name,owner_role,runtime_role,fixture_role,server_host,server_port,postmaster_started_at)
SELECT true,(r->>'runId')::uuid,r->>'markerDigest',r->>'systemIdentifier',r->>'databaseOid',r->>'databaseName',r->>'ownerRole',r->>'runtimeRole',r->>'fixtureRole',r->>'host',(r->>'port')::integer,r->>'postmasterStartedAt'
FROM (SELECT current_setting('m5dev.instance_install')::jsonb AS r) p;
CREATE FUNCTION m5dev.reject_mutation() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN RAISE EXCEPTION 'A01_IMMUTABLE'; END $$;
CREATE TRIGGER marker_immutable BEFORE UPDATE OR DELETE ON m5dev.instance_marker FOR EACH ROW EXECUTE FUNCTION m5dev.reject_mutation();
CREATE TRIGGER marker_no_truncate BEFORE TRUNCATE ON m5dev.instance_marker FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation();
REVOKE ALL ON m5dev.instance_marker FROM PUBLIC,stdu_runtime,m5dev_fixture;
REVOKE ALL ON FUNCTION m5dev.reject_mutation() FROM PUBLIC;
GRANT USAGE ON SCHEMA m5dev TO stdu_runtime,m5dev_fixture;
GRANT SELECT ON m5dev.instance_marker TO stdu_runtime,m5dev_fixture;

-- Exact private synthetic registry only. No role_permission inserts or static
-- application registry changes, and no new grants to any existing staff member.
INSERT INTO public.permission(id,code,description) VALUES
 ('a0100000-0000-4000-8000-000000000001','pricing.costings.read','Read scoped synthetic A01 costings.'),
 ('a0100000-0000-4000-8000-000000000002','pricing.costings.write','Create synthetic A01 costing draft versions.'),
 ('a0100000-0000-4000-8000-000000000003','pricing.procurement.select','Manually select or rebind synthetic A01 procurement sources.');

CREATE FUNCTION m5dev.audit_a01_valid(p_actor_kind text,p_actor uuid,p_operator text,p_action text,p_entity text,p_entity_id uuid,p_outcome text,p_reason text,p_changes jsonb,p_source_hash bytea)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE v bigint; n bigint; fresh bigint; rebound bigint; unknown_n bigint; k text;
BEGIN
  IF NOT COALESCE(p_actor_kind='STAFF' AND p_actor IS NOT NULL AND p_operator IS NULL AND p_source_hash IS NULL
       AND p_action IN ('m5.costing.created','m5.costing.draft.saved') AND jsonb_typeof(p_changes)='object',false) THEN RETURN false; END IF;
  IF p_outcome='DENIED' THEN
    RETURN COALESCE(p_entity IS NULL AND p_entity_id IS NULL AND p_changes='{}'::jsonb AND
       p_reason IN ('AUTH_REQUIRED','FORBIDDEN','PASSWORD_CHANGE_REQUIRED','NOT_FOUND','VALIDATION_ERROR','VERSION_CONFLICT','IDEMPOTENCY_KEY_REUSED','INVALID_STATE_TRANSITION','DEPENDENCY_UNAVAILABLE'),false);
  END IF;
  IF NOT COALESCE(p_outcome='SUCCESS' AND p_entity='Costing' AND p_entity_id IS NOT NULL
      AND ((p_action='m5.costing.created' AND p_reason='COSTING_CREATED') OR (p_action='m5.costing.draft.saved' AND p_reason='DRAFT_SAVED'))
      AND p_changes ?& ARRAY['inquiryId','draftVersionId','version','occurrenceCount','newChoiceCount','rebindCount','unknownCount']
      AND (SELECT count(*) FROM jsonb_object_keys(p_changes))=7,false) THEN RETURN false; END IF;
  FOREACH k IN ARRAY ARRAY['inquiryId','draftVersionId'] LOOP
    IF NOT COALESCE(jsonb_typeof(p_changes->k)='string' AND (p_changes->>k) ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$',false)
     THEN RETURN false; END IF;
  END LOOP;
  FOREACH k IN ARRAY ARRAY['version','occurrenceCount','newChoiceCount','rebindCount','unknownCount'] LOOP
    IF NOT COALESCE(jsonb_typeof(p_changes->k)='number' AND (p_changes->>k) ~ '^(0|[1-9][0-9]{0,9})$',false)
      THEN RETURN false; END IF;
  END LOOP;
  v:=(p_changes->>'version')::bigint; n:=(p_changes->>'occurrenceCount')::bigint;
  fresh:=(p_changes->>'newChoiceCount')::bigint; rebound:=(p_changes->>'rebindCount')::bigint; unknown_n:=(p_changes->>'unknownCount')::bigint;
  RETURN COALESCE(v BETWEEN 1 AND 2147483647 AND n BETWEEN 1 AND 32 AND fresh<=n AND rebound<=n AND unknown_n<=n AND fresh+rebound+unknown_n=n
    AND ((p_action='m5.costing.created' AND v=1 AND fresh=0 AND rebound=0) OR (p_action='m5.costing.draft.saved' AND v>=2)),false);
END $$;
REVOKE ALL ON FUNCTION m5dev.audit_a01_valid(text,uuid,text,text,text,uuid,text,text,jsonb,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION m5dev.audit_a01_valid(text,uuid,text,text,text,uuid,text,text,jsonb,bytea) TO stdu_runtime;

-- Only the two predecessor checks necessary for exact A01 actions are wrapped.
-- ELSE is the exact native old expression: do not replace old allowed values,
-- change audit_event_valid(), extend any DTO or add a prefix-based OR.
DO $audit$ DECLARE c text; old_expr text; BEGIN
 FOREACH c IN ARRAY ARRAY['audit_event_entity_type_check','audit_event_registry_check'] LOOP
  SELECT pg_get_expr(conbin,conrelid) INTO STRICT old_expr FROM pg_constraint WHERE conrelid='public.audit_event'::regclass AND conname=c;
  EXECUTE format('ALTER TABLE public.audit_event DROP CONSTRAINT %I',c);
  EXECUTE format('ALTER TABLE public.audit_event ADD CONSTRAINT %I CHECK(CASE WHEN action IN (''m5.costing.created'',''m5.costing.draft.saved'') THEN COALESCE(m5dev.audit_a01_valid(actor_kind,actor_user_id,operator_label,action,entity_type,entity_id,outcome,reason_code,changes,source_hash),false) ELSE (%s) END)',c,old_expr);
 END LOOP;
END $audit$;
