-- A04-Q actual 07: private synthetic quote-only profile.
-- Direct owner-only isolated upgrade on genuine 06, never ordinary deploy.
DO $guard$
DECLARE r jsonb:=current_setting('m5dev.a04_install',true)::jsonb;
BEGIN
 IF current_user<>'postgres' OR session_user<>'postgres' OR current_database()<>'stdu_m5_a01_test' OR current_setting('server_version_num')::integer<>180006 OR pg_is_in_recovery()
 OR NOT COALESCE(r->>'profile'='a04-private-quote-v1' AND r->>'preimage'='8201a0bd51f6a5172645da7d4bca80ad72c101f6267d9100125a3c48fc554780' AND r->>'quoteDigest' ~ '^[0-9a-f]{64}$',false)
 OR to_regclass('m5dev.a04_marker') IS NOT NULL OR to_regclass('m5dev.structure_marker') IS NOT NULL
 OR EXISTS(SELECT 1 FROM pg_stat_activity WHERE datid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND pid<>pg_backend_pid() AND backend_type='client backend')
 OR NOT EXISTS(SELECT 1 FROM m5dev.instance_marker m JOIN m5dev.a02_marker p ON p.singleton JOIN m5dev.a02_c_marker c ON c.singleton JOIN m5dev.a02_l_marker l ON l.singleton JOIN m5dev.a03_marker a ON a.singleton
   WHERE m.singleton AND p.profile='a02-v1' AND c.profile='a02-c-v1' AND p.parent_digest=m.marker_digest AND c.parent_digest=p.a02_digest AND l.profile='a02-l-v1' AND l.parent_digest=c.c_digest AND l.l_digest=r->>'lDigest' AND a.profile='a03-margin-v1' AND a.parent_digest=l.l_digest AND a.margin_digest=r->>'marginDigest'
   AND m.marker_digest=r->>'parentDigest' AND p.a02_digest=r->>'a02Digest' AND c.c_digest=r->>'cDigest'
   AND m.run_id::text=r->>'runId' AND p.run_id=m.run_id AND c.run_id=m.run_id AND l.run_id=m.run_id AND a.run_id=m.run_id
   AND m.system_identifier=(SELECT system_identifier::text FROM pg_control_system()) AND m.system_identifier=r->>'systemIdentifier' AND p.system_identifier=m.system_identifier AND c.system_identifier=m.system_identifier AND l.system_identifier=m.system_identifier AND a.system_identifier=m.system_identifier
   AND m.database_oid=(SELECT oid::text FROM pg_database WHERE datname=current_database() AND pg_get_userbyid(datdba)='postgres') AND m.database_oid=r->>'databaseOid' AND p.database_oid=m.database_oid AND c.database_oid=m.database_oid AND l.database_oid=m.database_oid AND a.database_oid=m.database_oid
   AND m.database_name=current_database() AND m.database_name=r->>'databaseName' AND p.database_name=m.database_name AND c.database_name=m.database_name AND l.database_name=m.database_name AND a.database_name=m.database_name
   AND m.owner_role='postgres' AND m.runtime_role='stdu_runtime' AND m.fixture_role='m5dev_fixture'
   AND m.server_host=host(inet_server_addr()) AND m.server_host='127.0.0.1' AND m.server_host=r->>'host' AND p.server_host=m.server_host AND c.server_host=m.server_host AND l.server_host=m.server_host AND a.server_host=m.server_host
   AND m.server_port=inet_server_port() AND m.server_port::text=r->>'port' AND p.server_port=m.server_port AND c.server_port=m.server_port AND l.server_port=m.server_port AND a.server_port=m.server_port
   AND m.postmaster_started_at=to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AND m.postmaster_started_at=r->>'postmasterStartedAt' AND p.postmaster_started_at=m.postmaster_started_at AND c.postmaster_started_at=m.postmaster_started_at AND l.postmaster_started_at=m.postmaster_started_at AND a.postmaster_started_at=m.postmaster_started_at)
 THEN RAISE EXCEPTION 'A04_OWNER_MARKER_MISMATCH'; END IF;
END $guard$;
CREATE TABLE m5dev.a04_marker(singleton boolean PRIMARY KEY CHECK(singleton),profile text NOT NULL CHECK(profile='a04-private-quote-v1'),parent_digest text NOT NULL CHECK(m5dev.digest_text(parent_digest)),quote_digest text NOT NULL CHECK(m5dev.digest_text(quote_digest)),run_id uuid NOT NULL,system_identifier text NOT NULL,database_oid text NOT NULL,database_name text NOT NULL CHECK(database_name='stdu_m5_a01_test'),server_host text NOT NULL CHECK(server_host='127.0.0.1'),server_port integer NOT NULL CHECK(server_port BETWEEN 1025 AND 65535),postmaster_started_at text NOT NULL,CHECK(parent_digest<>quote_digest));
INSERT INTO m5dev.a04_marker SELECT true,'a04-private-quote-v1',margin_digest,current_setting('m5dev.a04_install')::jsonb->>'quoteDigest',run_id,system_identifier,database_oid,database_name,server_host,server_port,postmaster_started_at FROM m5dev.a03_marker WHERE singleton;
CREATE TRIGGER q_marker_immutable BEFORE UPDATE OR DELETE ON m5dev.a04_marker FOR EACH ROW EXECUTE FUNCTION m5dev.reject_mutation();
CREATE TRIGGER q_marker_no_truncate BEFORE TRUNCATE ON m5dev.a04_marker FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation();
REVOKE ALL ON m5dev.a04_marker FROM PUBLIC,stdu_runtime,m5dev_fixture;
GRANT SELECT ON m5dev.a04_marker TO stdu_runtime,m5dev_fixture;
REVOKE ALL ON m5dev.instance_marker,m5dev.a02_marker,m5dev.a02_c_marker,m5dev.a02_l_marker,m5dev.a03_marker FROM PUBLIC,stdu_runtime,m5dev_fixture;

-- Four private-quote authorities in this isolated owned test database only.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.permission WHERE code IN('quotes.read','quotes.history.read','quotes.drafts.write','quotes.approve') OR id IN('a0400000-0000-4000-8000-000000000001','a0400000-0000-4000-8000-000000000002','a0400000-0000-4000-8000-000000000003','a0400000-0000-4000-8000-000000000004')) THEN RAISE EXCEPTION 'A04_PERMISSION_PREIMAGE';END IF;
END $$;
INSERT INTO public.permission(id,code,description) VALUES
('a0400000-0000-4000-8000-000000000001','quotes.read','Read scoped synthetic private quote.'),
('a0400000-0000-4000-8000-000000000002','quotes.history.read','Read scoped synthetic immutable private quote history.'),
('a0400000-0000-4000-8000-000000000003','quotes.drafts.write','Create scoped synthetic private quote drafts.'),
('a0400000-0000-4000-8000-000000000004','quotes.approve','Approve scoped synthetic private quote without issuance.');
-- A04-Q TEST_ONLY immutable fixture authority and private quote verification.
-- Appended after verified isolated 06 preimage / marker bootstrap. Not a normal migration.
CREATE FUNCTION m5dev.q_label(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT COALESCE(jsonb_typeof(v)='string' AND (v#>>'{}') ~ '^TEST_ONLY [A-Za-z][A-Za-z -]{0,119}$' AND btrim(v#>>'{}')=(v#>>'{}'),false)
$$;
CREATE FUNCTION m5dev.q_evidence(v jsonb,vf timestamptz,vu timestamptz) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT COALESCE(m5dev.a02_uuid(v->'evidenceRef') AND m5dev.a02_uuid(v->'confirmedBy') AND m5dev.a02_stamp(v->'validFrom',vf) AND m5dev.a02_stamp(v->'validUntil',vu)
  AND jsonb_typeof(v->'confirmedAt')='string' AND m5dev.canonical_time((v->>'confirmedAt')::timestamptz) AND m5dev.a02_stamp(v->'confirmedAt',(v->>'confirmedAt')::timestamptz)
  AND (v->>'confirmedAt')::timestamptz<=clock_timestamp(),false)
$$;
CREATE FUNCTION m5dev.q_fixture_mutation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF TG_OP<>'UPDATE' OR NOT OLD.is_current OR NEW.is_current OR (to_jsonb(OLD)-'is_current') IS DISTINCT FROM (to_jsonb(NEW)-'is_current') THEN
   RAISE EXCEPTION 'A04_FIXTURE_IMMUTABLE';
 END IF;
 RETURN NEW;
END $$;
CREATE TABLE m5dev.fixture_q_technical_version(
 id uuid PRIMARY KEY,root_ref uuid NOT NULL,version_no integer NOT NULL CHECK(version_no>0),inquiry_id uuid NOT NULL REFERENCES public.inquiry(id),technical_basis_id uuid NOT NULL REFERENCES m5dev.fixture_basis(id),technical_basis_digest text NOT NULL CHECK(m5dev.digest_text(technical_basis_digest)),engineer_id uuid NOT NULL REFERENCES public.staff_user(id),
 valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until) AND valid_until>valid_from),is_current boolean NOT NULL,
 witness_snapshot jsonb NOT NULL CHECK(jsonb_typeof(witness_snapshot)='object' AND octet_length(witness_snapshot::text)<=2097152),witness_digest text NOT NULL CHECK(m5dev.digest_text(witness_digest)),UNIQUE(root_ref,version_no));
CREATE UNIQUE INDEX q_technical_current_scope ON m5dev.fixture_q_technical_version(inquiry_id,technical_basis_id) WHERE is_current;
CREATE UNIQUE INDEX q_technical_current_root ON m5dev.fixture_q_technical_version(root_ref) WHERE is_current;
CREATE TABLE m5dev.fixture_q_technical_member(
 witness_id uuid NOT NULL REFERENCES m5dev.fixture_q_technical_version(id),ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 32),occurrence_ref uuid NOT NULL,product_ref uuid NOT NULL,product_version_ref uuid NOT NULL,quantity text NOT NULL CHECK(length(quantity) BETWEEN 1 AND 64),requested_unit text NOT NULL CHECK(requested_unit='PCS'),PRIMARY KEY(witness_id,ordinal),UNIQUE(witness_id,occurrence_ref));
CREATE TABLE m5dev.fixture_q_legal_version(
 id uuid PRIMARY KEY,root_ref uuid NOT NULL,version_no integer NOT NULL CHECK(version_no>0),seller_ref uuid NOT NULL,
 valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until) AND valid_until>valid_from),is_current boolean NOT NULL,
 legal_snapshot jsonb NOT NULL CHECK(jsonb_typeof(legal_snapshot)='object' AND octet_length(legal_snapshot::text)<=4096),legal_digest text NOT NULL CHECK(m5dev.digest_text(legal_digest)),UNIQUE(root_ref,version_no));
CREATE UNIQUE INDEX q_legal_current_seller ON m5dev.fixture_q_legal_version(seller_ref) WHERE is_current;
CREATE UNIQUE INDEX q_legal_current_root ON m5dev.fixture_q_legal_version(root_ref) WHERE is_current;
CREATE TABLE m5dev.fixture_q_bank_version(
 id uuid PRIMARY KEY,root_ref uuid NOT NULL,version_no integer NOT NULL CHECK(version_no>0),seller_ref uuid NOT NULL,
 valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until) AND valid_until>valid_from),is_current boolean NOT NULL,
 bank_snapshot jsonb NOT NULL CHECK(jsonb_typeof(bank_snapshot)='object' AND octet_length(bank_snapshot::text)<=4096),bank_digest text NOT NULL CHECK(m5dev.digest_text(bank_digest)),UNIQUE(root_ref,version_no));
CREATE UNIQUE INDEX q_bank_current_seller ON m5dev.fixture_q_bank_version(seller_ref) WHERE is_current;
CREATE UNIQUE INDEX q_bank_current_root ON m5dev.fixture_q_bank_version(root_ref) WHERE is_current;
CREATE TABLE m5dev.fixture_q_seller_profile_version(
 id uuid PRIMARY KEY,root_ref uuid NOT NULL,version_no integer NOT NULL CHECK(version_no>0),seller_ref uuid NOT NULL,seller_profile_version_id uuid NOT NULL REFERENCES m5dev.fixture_seller_profile(id),cost_basis_policy_version_id uuid NOT NULL REFERENCES m5dev.fixture_a02_policy(id),
 legal_version_id uuid NOT NULL REFERENCES m5dev.fixture_q_legal_version(id),bank_version_id uuid NOT NULL REFERENCES m5dev.fixture_q_bank_version(id),CHECK(legal_version_id<>bank_version_id),
 valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until) AND valid_until>valid_from),is_current boolean NOT NULL,
 profile_snapshot jsonb NOT NULL CHECK(jsonb_typeof(profile_snapshot)='object' AND octet_length(profile_snapshot::text)<=4096),profile_digest text NOT NULL CHECK(m5dev.digest_text(profile_digest)),UNIQUE(root_ref,version_no));
CREATE UNIQUE INDEX q_seller_current_scope ON m5dev.fixture_q_seller_profile_version(seller_ref,seller_profile_version_id,cost_basis_policy_version_id) WHERE is_current;
CREATE UNIQUE INDEX q_seller_current_root ON m5dev.fixture_q_seller_profile_version(root_ref) WHERE is_current;
CREATE TABLE m5dev.fixture_q_terms_version(
 id uuid PRIMARY KEY,root_ref uuid NOT NULL,version_no integer NOT NULL CHECK(version_no>0),seller_quote_profile_id uuid NOT NULL REFERENCES m5dev.fixture_q_seller_profile_version(id),
 valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until) AND valid_until>valid_from),is_current boolean NOT NULL,
 terms_snapshot jsonb NOT NULL CHECK(jsonb_typeof(terms_snapshot)='object' AND octet_length(terms_snapshot::text)<=4096),terms_digest text NOT NULL CHECK(m5dev.digest_text(terms_digest)),UNIQUE(root_ref,version_no));
CREATE UNIQUE INDEX q_terms_current_scope ON m5dev.fixture_q_terms_version(seller_quote_profile_id) WHERE is_current;
CREATE UNIQUE INDEX q_terms_current_root ON m5dev.fixture_q_terms_version(root_ref) WHERE is_current;
CREATE TABLE m5dev.fixture_q_display_version(
 id uuid PRIMARY KEY,root_ref uuid NOT NULL,version_no integer NOT NULL CHECK(version_no>0),seller_quote_profile_id uuid NOT NULL REFERENCES m5dev.fixture_q_seller_profile_version(id),technical_basis_id uuid NOT NULL REFERENCES m5dev.fixture_basis(id),composition_plan_id uuid NOT NULL REFERENCES m5dev.fixture_c_plan_version(id),composition_input_digest text NOT NULL CHECK(m5dev.digest_text(composition_input_digest)),
 valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until) AND valid_until>valid_from),is_current boolean NOT NULL,
 display_snapshot jsonb NOT NULL CHECK(jsonb_typeof(display_snapshot)='object' AND octet_length(display_snapshot::text)<=2097152),display_digest text NOT NULL CHECK(m5dev.digest_text(display_digest)),UNIQUE(root_ref,version_no));
CREATE UNIQUE INDEX q_display_current_scope ON m5dev.fixture_q_display_version(seller_quote_profile_id,technical_basis_id,composition_plan_id,composition_input_digest) WHERE is_current;
CREATE UNIQUE INDEX q_display_current_root ON m5dev.fixture_q_display_version(root_ref) WHERE is_current;
CREATE TABLE m5dev.fixture_q_display_section(
 display_id uuid NOT NULL REFERENCES m5dev.fixture_q_display_version(id),ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 32),section_ref uuid NOT NULL,title text NOT NULL CHECK(m5dev.q_label(to_jsonb(title))),evidence_ref uuid NOT NULL,PRIMARY KEY(display_id,ordinal),UNIQUE(display_id,section_ref));
CREATE TABLE m5dev.fixture_q_display_line(
 display_id uuid NOT NULL REFERENCES m5dev.fixture_q_display_version(id),ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 32),sales_line_ref uuid NOT NULL,section_ref uuid NOT NULL,title text NOT NULL CHECK(m5dev.q_label(to_jsonb(title))),quantity text NOT NULL CHECK(length(quantity) BETWEEN 1 AND 64),confirmed_unit text NOT NULL CHECK(length(confirmed_unit) BETWEEN 1 AND 32),display_unit_label text NOT NULL CHECK(m5dev.q_label(to_jsonb(display_unit_label))),evidence_ref uuid NOT NULL,PRIMARY KEY(display_id,ordinal),UNIQUE(display_id,sales_line_ref),FOREIGN KEY(display_id,section_ref) REFERENCES m5dev.fixture_q_display_section(display_id,section_ref));

CREATE FUNCTION m5dev.q_basis_occurrences(b uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('occurrenceRef',occurrence_ref,'ordinal',ordinal,'productRef',product_ref,'productVersionRef',product_version_ref,'quantity',quantity,'requestedUnit',unit) ORDER BY ordinal),'[]') FROM m5dev.fixture_occurrence WHERE basis_id=b
$$;
CREATE FUNCTION m5dev.q_technical_complete(w uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT COALESCE((SELECT v.witness_snapshot->'occurrences'=(SELECT COALESCE(jsonb_agg(jsonb_build_object('occurrenceRef',m.occurrence_ref,'ordinal',m.ordinal,'productRef',m.product_ref,'productVersionRef',m.product_version_ref,'quantity',m.quantity,'requestedUnit',m.requested_unit) ORDER BY m.ordinal),'[]') FROM m5dev.fixture_q_technical_member m WHERE m.witness_id=v.id) FROM m5dev.fixture_q_technical_version v WHERE v.id=w),false)
$$;
CREATE FUNCTION m5dev.q_display_complete(w uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT COALESCE((SELECT v.display_snapshot->'sections'=(SELECT COALESCE(jsonb_agg(jsonb_build_object('sectionRef',s.section_ref,'title',s.title,'evidenceRef',s.evidence_ref) ORDER BY s.ordinal),'[]') FROM m5dev.fixture_q_display_section s WHERE s.display_id=v.id)
 AND v.display_snapshot->'lines'=(SELECT COALESCE(jsonb_agg(jsonb_build_object('salesLineRef',l.sales_line_ref,'sectionRef',l.section_ref,'title',l.title,'quantity',l.quantity,'confirmedUnit',l.confirmed_unit,'displayUnitLabel',l.display_unit_label,'evidenceRef',l.evidence_ref) ORDER BY l.ordinal),'[]') FROM m5dev.fixture_q_display_line l WHERE l.display_id=v.id) FROM m5dev.fixture_q_display_version v WHERE v.id=w),false)
$$;
CREATE FUNCTION m5dev.q_guard_technical() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE v jsonb:=NEW.witness_snapshot;members jsonb;
BEGIN
 PERFORM 1 FROM m5dev.fixture_basis WHERE id=NEW.technical_basis_id AND inquiry_id=NEW.inquiry_id AND digest=NEW.technical_basis_digest AND is_current FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'A04_TECHNICAL_BASIS'; END IF;
 members:=m5dev.q_basis_occurrences(NEW.technical_basis_id);
 IF NOT COALESCE(m5dev.a02_object(v,ARRAY['kind','witnessVersionRef','inquiryRef','technicalBasisRef','technicalBasisDigest','occurrences','membershipDigest','engineerRef','evidenceRef','confirmedAt','reason','validFrom','validUntil']) AND v->>'kind'='M5_TEST_OWNED_WHOLE_BASIS'
  AND v->'witnessVersionRef'=to_jsonb(NEW.id) AND v->'inquiryRef'=to_jsonb(NEW.inquiry_id) AND v->'technicalBasisRef'=to_jsonb(NEW.technical_basis_id) AND v->'technicalBasisDigest'=to_jsonb(NEW.technical_basis_digest)
  AND v->'engineerRef'=to_jsonb(NEW.engineer_id) AND m5dev.a02_uuid(v->'evidenceRef') AND m5dev.c_reason(v->'reason') AND m5dev.a02_stamp(v->'validFrom',NEW.valid_from) AND m5dev.a02_stamp(v->'validUntil',NEW.valid_until)
  AND m5dev.a02_stamp(v->'confirmedAt',(v->>'confirmedAt')::timestamptz) AND m5dev.canonical_time((v->>'confirmedAt')::timestamptz) AND (v->>'confirmedAt')::timestamptz<=clock_timestamp()
  AND m5dev.c_array(v->'occurrences',1,32) AND v->'occurrences'=members AND v->'membershipDigest'=to_jsonb(m5dev.c_digest(members)) AND NEW.witness_digest=m5dev.c_digest(v),false) THEN RAISE EXCEPTION 'A04_TECHNICAL_WITNESS'; END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION m5dev.q_project_technical() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,m5dev AS $$
BEGIN
 INSERT INTO m5dev.fixture_q_technical_member(witness_id,ordinal,occurrence_ref,product_ref,product_version_ref,quantity,requested_unit)
 SELECT NEW.id,(x->>'ordinal')::integer,(x->>'occurrenceRef')::uuid,(x->>'productRef')::uuid,(x->>'productVersionRef')::uuid,x->>'quantity',x->>'requestedUnit' FROM jsonb_array_elements(NEW.witness_snapshot->'occurrences') a(x);
 RETURN NULL;
END $$;
CREATE TRIGGER exact_q_technical BEFORE INSERT ON m5dev.fixture_q_technical_version FOR EACH ROW EXECUTE FUNCTION m5dev.q_guard_technical();
CREATE TRIGGER project_q_technical AFTER INSERT ON m5dev.fixture_q_technical_version FOR EACH ROW EXECUTE FUNCTION m5dev.q_project_technical();
CREATE FUNCTION m5dev.q_guard_legal_bank() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE v jsonb;d text;k text;
BEGIN
 IF TG_TABLE_NAME='fixture_q_legal_version' THEN v:=NEW.legal_snapshot;d:=NEW.legal_digest;k:='TEST_ONLY_LEGAL_IDENTITY'; ELSE v:=NEW.bank_snapshot;d:=NEW.bank_digest;k:='TEST_ONLY_BANK_DETAILS'; END IF;
 IF NOT COALESCE(m5dev.a02_object(v,ARRAY['kind','versionRef','sellerRef','label','evidenceRef','confirmedBy','confirmedAt','validFrom','validUntil']) AND v->>'kind'=k AND v->'versionRef'=to_jsonb(NEW.id) AND v->'sellerRef'=to_jsonb(NEW.seller_ref) AND m5dev.q_label(v->'label') AND m5dev.q_evidence(v,NEW.valid_from,NEW.valid_until) AND d=m5dev.c_digest(v),false) THEN RAISE EXCEPTION 'A04_LEGAL_BANK_WITNESS';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_q_legal BEFORE INSERT ON m5dev.fixture_q_legal_version FOR EACH ROW EXECUTE FUNCTION m5dev.q_guard_legal_bank();
CREATE TRIGGER exact_q_bank BEFORE INSERT ON m5dev.fixture_q_bank_version FOR EACH ROW EXECUTE FUNCTION m5dev.q_guard_legal_bank();
CREATE FUNCTION m5dev.q_guard_seller() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE v jsonb:=NEW.profile_snapshot;le m5dev.fixture_q_legal_version%ROWTYPE;ba m5dev.fixture_q_bank_version%ROWTYPE;
BEGIN
 SELECT * INTO STRICT le FROM m5dev.fixture_q_legal_version WHERE id=NEW.legal_version_id FOR SHARE;
 SELECT * INTO STRICT ba FROM m5dev.fixture_q_bank_version WHERE id=NEW.bank_version_id FOR SHARE;
 IF NOT COALESCE(m5dev.a02_object(v,ARRAY['kind','versionRef','sellerRef','profileVersionRef','costBasisPolicyVersionRef','currency','legalIdentityVersionRef','bankDetailsVersionRef','displayName','legalLabel','bankLabel','componentLabel','evidenceRef','confirmedBy','confirmedAt','validFrom','validUntil'])
 AND v->>'kind'='TEST_ONLY_SELLER_QUOTE_PROFILE' AND v->'versionRef'=to_jsonb(NEW.id) AND v->'sellerRef'=to_jsonb(NEW.seller_ref) AND v->'profileVersionRef'=to_jsonb(NEW.seller_profile_version_id) AND v->'costBasisPolicyVersionRef'=to_jsonb(NEW.cost_basis_policy_version_id) AND v->'currency'='"DST"'
 AND v->'legalIdentityVersionRef'=to_jsonb(le.id) AND v->'bankDetailsVersionRef'=to_jsonb(ba.id) AND le.seller_ref=NEW.seller_ref AND ba.seller_ref=NEW.seller_ref AND le.is_current AND ba.is_current
 AND v->'legalLabel'=le.legal_snapshot->'label' AND v->'bankLabel'=ba.bank_snapshot->'label' AND m5dev.q_label(v->'displayName') AND m5dev.q_label(v->'componentLabel') AND m5dev.q_evidence(v,NEW.valid_from,NEW.valid_until) AND NEW.profile_digest=m5dev.c_digest(v)
 AND EXISTS(SELECT 1 FROM m5dev.fixture_seller_profile s JOIN m5dev.fixture_a02_policy p ON p.seller_profile_ref=s.id WHERE s.id=NEW.seller_profile_version_id AND s.seller_ref=NEW.seller_ref AND s.currency='DST' AND s.is_current AND p.id=NEW.cost_basis_policy_version_id AND p.is_current),false) THEN RAISE EXCEPTION 'A04_SELLER_WITNESS';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_q_seller BEFORE INSERT ON m5dev.fixture_q_seller_profile_version FOR EACH ROW EXECUTE FUNCTION m5dev.q_guard_seller();
CREATE FUNCTION m5dev.q_guard_terms() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE v jsonb:=NEW.terms_snapshot;
BEGIN
 IF NOT COALESCE(m5dev.a02_object(v,ARRAY['kind','versionRef','sellerQuoteProfileVersionRef','publicTerms','evidenceRef','confirmedBy','confirmedAt','validFrom','validUntil']) AND v->>'kind'='TEST_ONLY_TERMS' AND v->'versionRef'=to_jsonb(NEW.id) AND v->'sellerQuoteProfileVersionRef'=to_jsonb(NEW.seller_quote_profile_id) AND m5dev.q_label(v->'publicTerms') AND m5dev.q_evidence(v,NEW.valid_from,NEW.valid_until) AND NEW.terms_digest=m5dev.c_digest(v),false) THEN RAISE EXCEPTION 'A04_TERMS_WITNESS';END IF;RETURN NEW;
END $$;
CREATE TRIGGER exact_q_terms BEFORE INSERT ON m5dev.fixture_q_terms_version FOR EACH ROW EXECUTE FUNCTION m5dev.q_guard_terms();
CREATE FUNCTION m5dev.q_guard_display() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE v jsonb:=NEW.display_snapshot;x jsonb;sec jsonb:='[]';lines jsonb:='[]';
BEGIN
 IF NOT COALESCE(m5dev.a02_object(v,ARRAY['kind','versionRef','sellerQuoteProfileVersionRef','technicalBasisRef','compositionPlanVersionRef','compositionInputDigest','sections','lines','evidenceRef','confirmedBy','confirmedAt','validFrom','validUntil']) AND v->>'kind'='TEST_ONLY_DISPLAY_BASIS' AND v->'versionRef'=to_jsonb(NEW.id) AND v->'sellerQuoteProfileVersionRef'=to_jsonb(NEW.seller_quote_profile_id) AND v->'technicalBasisRef'=to_jsonb(NEW.technical_basis_id) AND v->'compositionPlanVersionRef'=to_jsonb(NEW.composition_plan_id) AND v->'compositionInputDigest'=to_jsonb(NEW.composition_input_digest) AND m5dev.q_evidence(v,NEW.valid_from,NEW.valid_until) AND NEW.display_digest=m5dev.c_digest(v) AND m5dev.c_array(v->'sections',1,32) AND m5dev.c_array(v->'lines',1,32),false) THEN RAISE EXCEPTION 'A04_DISPLAY_WITNESS';END IF;
 FOR x IN SELECT value FROM jsonb_array_elements(v->'sections') LOOP
 IF NOT COALESCE(m5dev.a02_object(x,ARRAY['sectionRef','title','evidenceRef']) AND m5dev.a02_uuid(x->'sectionRef') AND m5dev.q_label(x->'title') AND m5dev.a02_uuid(x->'evidenceRef') AND NOT sec @> jsonb_build_array(x->'sectionRef'),false) THEN RAISE EXCEPTION 'A04_DISPLAY_SECTION';END IF;
 sec:=sec||jsonb_build_array(x->'sectionRef');END LOOP;
 FOR x IN SELECT value FROM jsonb_array_elements(v->'lines') LOOP
 IF NOT COALESCE(m5dev.a02_object(x,ARRAY['salesLineRef','sectionRef','title','quantity','confirmedUnit','displayUnitLabel','evidenceRef']) AND m5dev.a02_uuid(x->'salesLineRef') AND m5dev.a02_uuid(x->'sectionRef') AND sec @> jsonb_build_array(x->'sectionRef') AND m5dev.a02_uuid(x->'evidenceRef') AND m5dev.q_label(x->'title') AND m5dev.q_label(x->'displayUnitLabel') AND jsonb_typeof(x->'quantity')='string' AND x->>'quantity'~'^[0-9]+(\.[0-9]+)?$' AND length(x->>'quantity')<=64 AND jsonb_typeof(x->'confirmedUnit')='string' AND length(x->>'confirmedUnit') BETWEEN 1 AND 32 AND NOT lines @> jsonb_build_array(x->'salesLineRef'),false) THEN RAISE EXCEPTION 'A04_DISPLAY_LINE';END IF;
 lines:=lines||jsonb_build_array(x->'salesLineRef');END LOOP;
 RETURN NEW;
END $$;
CREATE FUNCTION m5dev.q_project_display() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,m5dev AS $$
BEGIN
 INSERT INTO m5dev.fixture_q_display_section(display_id,ordinal,section_ref,title,evidence_ref)
 SELECT NEW.id,n,(x->>'sectionRef')::uuid,x->>'title',(x->>'evidenceRef')::uuid FROM jsonb_array_elements(NEW.display_snapshot->'sections') WITH ORDINALITY a(x,n);
 INSERT INTO m5dev.fixture_q_display_line(display_id,ordinal,sales_line_ref,section_ref,title,quantity,confirmed_unit,display_unit_label,evidence_ref)
 SELECT NEW.id,n,(x->>'salesLineRef')::uuid,(x->>'sectionRef')::uuid,x->>'title',x->>'quantity',x->>'confirmedUnit',x->>'displayUnitLabel',(x->>'evidenceRef')::uuid FROM jsonb_array_elements(NEW.display_snapshot->'lines') WITH ORDINALITY a(x,n);
 RETURN NULL;
END $$;
CREATE TRIGGER exact_q_display BEFORE INSERT ON m5dev.fixture_q_display_version FOR EACH ROW EXECUTE FUNCTION m5dev.q_guard_display();
CREATE TRIGGER project_q_display AFTER INSERT ON m5dev.fixture_q_display_version FOR EACH ROW EXECUTE FUNCTION m5dev.q_project_display();
-- Each source root has one ordered immutable lineage. The first generation
-- enters current at 1; replacement only after explicit predecessor retirement,
-- on exactly the same scope. A genuinely different authority uses a new root.
CREATE FUNCTION m5dev.q_fixture_lineage() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE prev jsonb;scope_keys text[];k text;cur jsonb:=to_jsonb(NEW);
BEGIN
 IF NOT NEW.is_current THEN RAISE EXCEPTION 'A04_FIXTURE_LINEAGE';END IF;
 EXECUTE format('SELECT to_jsonb(x) FROM m5dev.%I x WHERE root_ref=$1 ORDER BY version_no DESC LIMIT 1 FOR SHARE',TG_TABLE_NAME) INTO prev USING NEW.root_ref;
 IF prev IS NULL THEN
  IF NEW.version_no<>1 THEN RAISE EXCEPTION 'A04_FIXTURE_LINEAGE';END IF;
  RETURN NEW;
 END IF;
 IF prev->'is_current'<>'false' OR NEW.version_no::bigint<>(prev->>'version_no')::bigint+1 THEN RAISE EXCEPTION 'A04_FIXTURE_LINEAGE';END IF;
 scope_keys:=CASE TG_TABLE_NAME
 WHEN 'fixture_q_technical_version' THEN ARRAY['inquiry_id','technical_basis_id','technical_basis_digest']
 WHEN 'fixture_q_legal_version' THEN ARRAY['seller_ref']
 WHEN 'fixture_q_bank_version' THEN ARRAY['seller_ref']
 WHEN 'fixture_q_seller_profile_version' THEN ARRAY['seller_ref','seller_profile_version_id','cost_basis_policy_version_id']
 WHEN 'fixture_q_terms_version' THEN ARRAY['seller_quote_profile_id']
 WHEN 'fixture_q_display_version' THEN ARRAY['seller_quote_profile_id','technical_basis_id','composition_plan_id','composition_input_digest'] END;
 IF scope_keys IS NULL THEN RAISE EXCEPTION 'A04_FIXTURE_LINEAGE';END IF;
 FOREACH k IN ARRAY scope_keys LOOP
  IF prev->k IS DISTINCT FROM cur->k THEN RAISE EXCEPTION 'A04_FIXTURE_LINEAGE_SCOPE';END IF;
 END LOOP;RETURN NEW;
END $$;
DO $$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['fixture_q_technical_version','fixture_q_legal_version','fixture_q_bank_version','fixture_q_seller_profile_version','fixture_q_terms_version','fixture_q_display_version'] LOOP
 EXECUTE format('CREATE TRIGGER a_q_source_lineage BEFORE INSERT ON m5dev.%I FOR EACH ROW EXECUTE FUNCTION m5dev.q_fixture_lineage()',t);
 EXECUTE format('CREATE TRIGGER q_source_immutable BEFORE UPDATE OR DELETE ON m5dev.%I FOR EACH ROW EXECUTE FUNCTION m5dev.q_fixture_mutation_guard()',t);
 END LOOP;
END $$;

-- Actual persisted native authority, not a reconstruction from user-supplied values.
CREATE FUNCTION m5dev.q_lock_context(inquiry_id uuid,costing_id uuid,calc_id uuid,assessment_id uuid,costing_generation int,p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE r m5dev.costing_root%ROWTYPE;d m5dev.draft_version%ROWTYPE;c m5dev.calculation_version%ROWTYPE;a m5dev.m_assessment%ROWTYPE;mi m5dev.m_draft_input%ROWTYPE;mr m5dev.m_calculation_result%ROWTYPE;lr m5dev.l_calculation_result%ROWTYPE;cr m5dev.c_calculation_result%ROWTYPE;
 decs jsonb;refs uuid[];input jsonb;assess jsonb;context jsonb;out jsonb;
BEGIN
 SELECT * INTO r FROM m5dev.costing_root z WHERE z.id=$2 AND z.inquiry_id=$1 FOR SHARE;
 IF r.id IS NULL OR (r.current_calculation_id,r.current_margin_assessment_id,r.version) IS DISTINCT FROM ($3,$4,$5) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A04_COSTING_CONTEXT_STALE';END IF;
 SELECT * INTO STRICT d FROM m5dev.draft_version z WHERE z.id=r.current_draft_id AND z.costing_id=r.id;
 SELECT * INTO STRICT c FROM m5dev.calculation_version z WHERE z.id=$3 AND z.costing_id=r.id AND z.draft_id=d.id;
 SELECT * INTO STRICT a FROM m5dev.m_assessment z WHERE z.id=$4 AND z.costing_id=r.id AND z.calculation_id=c.id AND z.draft_id=d.id AND z.root_generation=r.version;
 SELECT * INTO STRICT mi FROM m5dev.m_draft_input z WHERE z.draft_id=d.id AND z.costing_id=r.id;
 SELECT * INTO STRICT mr FROM m5dev.m_calculation_result z WHERE z.calculation_id=c.id AND z.costing_id=r.id AND z.draft_id=d.id;
 SELECT * INTO STRICT lr FROM m5dev.l_calculation_result z WHERE z.calculation_id=c.id AND z.costing_id=r.id AND z.draft_id=d.id;
 SELECT * INTO STRICT cr FROM m5dev.c_calculation_result z WHERE z.calculation_id=c.id AND z.costing_id=r.id AND z.draft_id=d.id;
 IF d.margin_profile IS DISTINCT FROM 'A03_MARGIN_V1' OR c.margin_profile IS DISTINCT FROM 'A03_MARGIN_V1'
 OR mi.selection_snapshot->>'kind' IS DISTINCT FROM 'SELECTED' OR lr.state<>'CALCULATED' OR cr.state<>'CALCULATED' OR cr.coverage_state<>'VALIDATED' OR lr.result_snapshot#>'{scope,money}' IS NULL OR lr.result_snapshot#>'{scope,money}'='null'
 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='A04_INCOMPLETE_COSTING';END IF;
 IF NOT m5dev.m_calc_projection_complete(c.id) OR NOT m5dev.l_calc_projection_complete(c.id) OR NOT m5dev.c_calc_projection_complete(c.id)
 OR mr.initial_input_digest IS DISTINCT FROM m5dev.c_digest(mr.initial_input_snapshot) OR lr.input_digest IS DISTINCT FROM m5dev.c_digest(lr.input_snapshot) OR cr.input_digest IS DISTINCT FROM m5dev.c_digest(cr.input_snapshot)
 OR mr.initial_input_snapshot->'sales' IS DISTINCT FROM lr.input_snapshot OR lr.input_snapshot->'composition' IS DISTINCT FROM cr.input_snapshot OR mr.initial_result_snapshot->'salesResult' IS DISTINCT FROM lr.result_snapshot
 OR mi.selection_snapshot IS DISTINCT FROM mr.initial_input_snapshot->'policySelection' OR mi.selection_digest IS DISTINCT FROM mr.selection_digest OR mi.selection_digest IS DISTINCT FROM m5dev.c_digest(mi.selection_snapshot)
 THEN RAISE EXCEPTION 'A04_COSTING_INTEGRITY';END IF;
 SELECT COALESCE(jsonb_agg(m5dev.m_decision_snapshot(v) ORDER BY v.root_generation),'[]'),COALESCE(array_agg(v.id ORDER BY v.root_generation),'{}'::uuid[]) INTO decs,refs FROM m5dev.m_decision v WHERE v.calculation_id=c.id AND v.costing_id=r.id AND v.draft_id=d.id;
 input:=mr.initial_input_snapshot||jsonb_build_object('assessedAt',m5dev.utc_text(a.assessed_at),'decisions',decs);
 assess:=m5dev.m_expected_assessment(c.id,lr.result_snapshot,mi.selection_snapshot,mr.initial_result_snapshot->'checks',decs,a.assessed_at);
 IF a.decision_refs IS DISTINCT FROM refs OR a.assessment_input_digest IS DISTINCT FROM m5dev.c_digest(input) OR a.assessment_snapshot IS DISTINCT FROM assess THEN RAISE EXCEPTION 'A04_ASSESSMENT_INTEGRITY';END IF;
 IF assess->>'state'<>'MARGIN_CONTROL_SATISFIED' OR assess->'marginControlSatisfied'<>'true' OR assess->'issues'<>'[]' OR a.assessed_at>p_at THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='A04_MARGIN_NOT_SATISFIED';END IF;
 PERFORM m5dev.m_lock_selection(d,mi.scope_set_id,mi.selection_snapshot,p_at);
 context:=jsonb_build_object('inquiryRef',r.inquiry_id,'costingRef',r.id,'draftVersionRef',d.id,'calculationVersionRef',c.id,'assessmentVersionRef',a.id,'costingGeneration',r.version,'technicalBasisRef',d.technical_basis_ref,'technicalBasisDigest',d.technical_basis_digest,'compositionPlanVersionRef',cr.plan_id,'pricingPlanVersionRef',lr.pricing_plan_id,'salesInputDigest',lr.input_digest,'marginInputDigest',a.assessment_input_digest,'assessmentDigest',m5dev.c_digest(a.assessment_snapshot));
 out:=jsonb_build_object('context',context,'marginInput',input);IF octet_length(out::text)>8388608 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='A04_INPUT_LIMIT';END IF;RETURN out;
END $$;

CREATE FUNCTION m5dev.q_lock_witnesses(context jsonb,technical_id uuid,profile_id uuid,terms_id uuid,display_id uuid,manager_id uuid,p_at timestamptz) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE tw m5dev.fixture_q_technical_version%ROWTYPE;sp m5dev.fixture_q_seller_profile_version%ROWTYPE;le m5dev.fixture_q_legal_version%ROWTYPE;ba m5dev.fixture_q_bank_version%ROWTYPE;te m5dev.fixture_q_terms_version%ROWTYPE;dw m5dev.fixture_q_display_version%ROWTYPE;d m5dev.draft_version%ROWTYPE;cr m5dev.c_calculation_result%ROWTYPE;lr m5dev.l_calculation_result%ROWTYPE;cov jsonb;actual_now timestamptz;out jsonb;
BEGIN
 SELECT * INTO STRICT tw FROM m5dev.fixture_q_technical_version z WHERE z.id=$2 FOR SHARE;
 -- Discover immutable foreign keys, lock legal then bank then seller profile.
 SELECT * INTO STRICT sp FROM m5dev.fixture_q_seller_profile_version z WHERE z.id=$3;
 SELECT * INTO STRICT le FROM m5dev.fixture_q_legal_version z WHERE z.id=sp.legal_version_id FOR SHARE;
 SELECT * INTO STRICT ba FROM m5dev.fixture_q_bank_version z WHERE z.id=sp.bank_version_id FOR SHARE;
 SELECT * INTO STRICT sp FROM m5dev.fixture_q_seller_profile_version z WHERE z.id=$3 FOR SHARE;
 SELECT * INTO STRICT te FROM m5dev.fixture_q_terms_version z WHERE z.id=$4 FOR SHARE;
 SELECT * INTO STRICT dw FROM m5dev.fixture_q_display_version z WHERE z.id=$5 FOR SHARE;
 actual_now:=clock_timestamp();
 IF NOT COALESCE(p_at BETWEEN transaction_timestamp() AND actual_now AND tw.is_current AND sp.is_current AND le.is_current AND ba.is_current AND te.is_current AND dw.is_current
 AND p_at>=greatest(tw.valid_from,sp.valid_from,le.valid_from,ba.valid_from,te.valid_from,dw.valid_from) AND actual_now<least(tw.valid_until,sp.valid_until,le.valid_until,ba.valid_until,te.valid_until,dw.valid_until)
 AND p_at>=greatest((tw.witness_snapshot->>'confirmedAt')::timestamptz,(sp.profile_snapshot->>'confirmedAt')::timestamptz,(le.legal_snapshot->>'confirmedAt')::timestamptz,(ba.bank_snapshot->>'confirmedAt')::timestamptz,(te.terms_snapshot->>'confirmedAt')::timestamptz,(dw.display_snapshot->>'confirmedAt')::timestamptz),false) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A04_WITNESS_STALE'; END IF;
 SELECT * INTO STRICT d FROM m5dev.draft_version z WHERE z.id=(context->>'draftVersionRef')::uuid AND z.costing_id=(context->>'costingRef')::uuid;
 SELECT * INTO STRICT cr FROM m5dev.c_calculation_result z WHERE z.calculation_id=(context->>'calculationVersionRef')::uuid AND z.draft_id=d.id AND z.costing_id=d.costing_id;
 SELECT * INTO STRICT lr FROM m5dev.l_calculation_result z WHERE z.calculation_id=cr.calculation_id AND z.draft_id=d.id AND z.costing_id=d.costing_id;
 cov:=cr.input_snapshot->'coverage';
 IF NOT COALESCE(tw.witness_digest=m5dev.c_digest(tw.witness_snapshot) AND m5dev.q_technical_complete(tw.id)
 AND le.legal_digest=m5dev.c_digest(le.legal_snapshot) AND ba.bank_digest=m5dev.c_digest(ba.bank_snapshot) AND sp.profile_digest=m5dev.c_digest(sp.profile_snapshot)
 AND te.terms_digest=m5dev.c_digest(te.terms_snapshot) AND dw.display_digest=m5dev.c_digest(dw.display_snapshot) AND m5dev.q_display_complete(dw.id),false) THEN RAISE EXCEPTION 'A04_WITNESS_INTEGRITY';END IF;
 IF NOT COALESCE(tw.inquiry_id::text=context->>'inquiryRef' AND tw.technical_basis_id=d.technical_basis_ref AND tw.technical_basis_digest=d.technical_basis_digest AND tw.engineer_id<>manager_id
 AND tw.witness_snapshot->'occurrences'=m5dev.q_basis_occurrences(d.technical_basis_ref)
 AND EXISTS(SELECT 1 FROM public.inquiry i JOIN public.staff_user e ON e.id=i.assigned_engineer_user_id WHERE i.id=tw.inquiry_id AND i.assigned_manager_user_id=manager_id AND e.id=tw.engineer_id AND e.state='ACTIVE' AND NOT e.password_change_required AND i.status='TRIAGE')
 AND sp.seller_ref=d.seller_ref AND sp.seller_profile_version_id=d.seller_profile_ref AND sp.cost_basis_policy_version_id=d.cost_basis_policy_ref AND le.id=sp.legal_version_id AND ba.id=sp.bank_version_id AND le.seller_ref=sp.seller_ref AND ba.seller_ref=sp.seller_ref
 AND sp.profile_snapshot->'legalLabel'=le.legal_snapshot->'label' AND sp.profile_snapshot->'bankLabel'=ba.bank_snapshot->'label'

 AND te.seller_quote_profile_id=sp.id
 AND dw.seller_quote_profile_id=sp.id AND dw.technical_basis_id=d.technical_basis_ref AND dw.composition_plan_id=cr.plan_id AND dw.composition_input_digest=cr.input_digest
 AND cov->>'kind'='EXPLICIT'
 AND (SELECT jsonb_agg(x->'sectionRef' ORDER BY n) FROM jsonb_array_elements(dw.display_snapshot->'sections') WITH ORDINALITY a(x,n))=(SELECT jsonb_agg(x->'sectionRef' ORDER BY n) FROM jsonb_array_elements(cov->'sections') WITH ORDINALITY a(x,n))
 AND (SELECT jsonb_agg(jsonb_build_array(x->'salesLineRef',x->'sectionRef',x->'quantity',x->'confirmedUnit') ORDER BY n) FROM jsonb_array_elements(dw.display_snapshot->'lines') WITH ORDINALITY a(x,n))=(SELECT jsonb_agg(jsonb_build_array(x->'salesLineRef',x->'sectionRef',x->'saleQuantity',x->'saleUnit') ORDER BY n) FROM jsonb_array_elements(cov->'salesLines') WITH ORDINALITY a(x,n)),false) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A04_WITNESS_SCOPE';END IF;
 out:=jsonb_build_object('technicalWitness',tw.witness_snapshot,'sellerProfile',sp.profile_snapshot,'termsWitness',te.terms_snapshot,'displayWitness',dw.display_snapshot);IF octet_length(out::text)>8388608 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='A04_INPUT_LIMIT';END IF;RETURN out;
 EXCEPTION WHEN no_data_found THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A04_WITNESS_NOT_CURRENT';END $$;

-- Existing actual staff/session authority is app-owned. Native defense in depth
-- checks persisted manager UUID/explicit grant/source scope and distinct active engineer.
CREATE FUNCTION m5dev.q_actor_allowed(actor_ref uuid,inquiry_ref uuid,action text,engineer_ref uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE codes text[];needed text;
BEGIN
 needed:=CASE WHEN action='APPROVE' THEN 'quotes.approve' WHEN action IN('CREATE','SUCCESSOR','NEW_REVISION') THEN 'quotes.drafts.write' ELSE NULL END;
 IF needed IS NULL OR actor_ref=engineer_ref THEN RAISE EXCEPTION 'A04_ACTOR_FORBIDDEN';END IF;
 PERFORM 1 FROM public.staff_user WHERE id IN(actor_ref,engineer_ref) ORDER BY id FOR SHARE NOWAIT;
 PERFORM 1 FROM public.role r JOIN public.user_role u ON u.role_id=r.id AND u.staff_user_id=actor_ref ORDER BY r.id FOR SHARE OF r NOWAIT;
 PERFORM 1 FROM public.inquiry WHERE id=inquiry_ref FOR SHARE NOWAIT;
 IF (SELECT count(*) FROM public.staff_user WHERE id IN(actor_ref,engineer_ref) AND state='ACTIVE' AND NOT password_change_required)<>2 THEN RAISE EXCEPTION 'A04_ACTOR_FORBIDDEN';END IF;
 SELECT COALESCE(array_agg(DISTINCT p.code::text),'{}'::text[]) INTO codes FROM public.user_role u JOIN public.role r ON r.id=u.role_id AND r.state='ACTIVE' JOIN public.role_permission q ON q.role_id=r.id JOIN public.permission p ON p.id=q.permission_id WHERE u.staff_user_id=actor_ref;
 IF NOT codes @> ARRAY[needed,'pricing.costings.read','suppliers.read','suppliers.offers.read','catalog.products.read','catalog.references.read','sellers.read']::text[] OR NOT ('inquiries.read_all'=ANY(codes) OR 'inquiries.read_assigned'=ANY(codes))
 OR NOT EXISTS(SELECT 1 FROM public.inquiry WHERE id=inquiry_ref AND status='TRIAGE' AND assigned_manager_user_id=actor_ref AND assigned_engineer_user_id=engineer_ref) THEN RAISE EXCEPTION 'A04_ACTOR_FORBIDDEN';END IF;
 EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A04_ACTOR_AUTHORITY_CONFLICT';END $$;

-- Exact projection: consume only the immutable L rounded line ledger.
CREATE FUNCTION m5dev.q_json_strings(v jsonb) RETURNS SETOF jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 WITH RECURSIVE tree(x) AS (SELECT v UNION ALL SELECT q.y FROM tree t CROSS JOIN LATERAL
 (SELECT value AS y FROM jsonb_each(CASE WHEN jsonb_typeof(t.x)='object' THEN t.x ELSE '{}' END) UNION ALL
 SELECT value AS y FROM jsonb_array_elements(CASE WHEN jsonb_typeof(t.x)='array' THEN t.x ELSE '[]' END)) q)
 SELECT x FROM tree WHERE jsonb_typeof(x)='string'
$$;
CREATE FUNCTION m5dev.q_map_ref(map_json jsonb,kind text,private_ref jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE r jsonb;field text;
BEGIN
 IF kind='QUOTE' THEN RETURN map_json->'quoteRef';END IF;
 field:=CASE kind WHEN 'PART' THEN 'partRef' WHEN 'SECTION' THEN 'sectionRef' WHEN 'LINE' THEN 'salesLineRef' ELSE NULL END;
 SELECT x->'displayRef' INTO STRICT r FROM jsonb_array_elements(map_json->(lower(kind)||'s')) a(x) WHERE x->field=private_ref;
 RETURN r;
END $$;
CREATE FUNCTION m5dev.q_expected_maps(input jsonb,refs jsonb,extra jsonb DEFAULT 'null') RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE kind text;field text;v jsonb;x jsonb;expected jsonb;ids jsonb;out jsonb:='[]';n integer;
BEGIN
 IF NOT COALESCE(m5dev.a02_object(refs,ARRAY['quoteRef','parts','sections','lines']) AND m5dev.a02_uuid(refs->'quoteRef'),false) THEN RAISE EXCEPTION 'A04_DISPLAY_MAP';END IF;
 ids:=jsonb_build_array(refs->'quoteRef');
 out:=jsonb_build_array(jsonb_build_object('displayKind','QUOTE','ordinal',1,'privateRef',NULL,'displayRef',refs->'quoteRef'));
 FOREACH kind IN ARRAY ARRAY['PART','SECTION','LINE'] LOOP
  field:=CASE kind WHEN 'PART' THEN 'partRef' WHEN 'SECTION' THEN 'sectionRef' ELSE 'salesLineRef' END;
  expected:=CASE kind WHEN 'PART' THEN input#>'{intent,parts}' WHEN 'SECTION' THEN input#>'{displayWitness,sections}' ELSE input#>'{displayWitness,lines}' END;
  v:=refs->(lower(kind)||'s');n:=0;
  IF NOT m5dev.c_array(v,1,32) OR jsonb_array_length(v)<>jsonb_array_length(expected) THEN RAISE EXCEPTION 'A04_DISPLAY_MAP';END IF;
  FOR x IN SELECT value FROM jsonb_array_elements(v) LOOP
   n:=n+1;
   IF NOT COALESCE(m5dev.a02_object(x,ARRAY[field,'displayRef']) AND m5dev.a02_uuid(x->field) AND m5dev.a02_uuid(x->'displayRef') AND NOT ids @> jsonb_build_array(x->'displayRef') AND EXISTS(SELECT 1 FROM jsonb_array_elements(expected)a(e) WHERE e->field=x->field),false) THEN RAISE EXCEPTION 'A04_DISPLAY_MAP';END IF;
   ids:=ids||jsonb_build_array(x->'displayRef');
   out:=out||jsonb_build_array(jsonb_build_object('displayKind',kind,'ordinal',n,'privateRef',x->field,'displayRef',x->'displayRef'));
  END LOOP;
  IF (SELECT count(DISTINCT a.x->field) FROM jsonb_array_elements(v)a(x))<>jsonb_array_length(v) THEN RAISE EXCEPTION 'A04_DISPLAY_MAP';END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(ids)a(x) WHERE a.x IN(SELECT * FROM m5dev.q_json_strings(input-'displayRefs') UNION ALL SELECT * FROM m5dev.q_json_strings(extra))) THEN RAISE EXCEPTION 'A04_PRIVATE_ALIAS';END IF;
 RETURN out;
END $$;
CREATE FUNCTION m5dev.q_expected_projection(input jsonb,refs jsonb,revision_no integer,lres jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE cov jsonb:=input#>'{marginInput,sales,composition,coverage}';dw jsonb:=input->'displayWitness';intent jsonb:=input->'intent';sections jsonb:='[]';parts jsonb:='[]';covered jsonb:='[]';partition jsonb:='[]';section_money jsonb:='{}';section_rows jsonb:='[]';part_rows jsonb:='[]';detail jsonb;line_rows jsonb;line_money jsonb;section_amount jsonb;part_amount jsonb;total_money jsonb;part_secs jsonb;z jsonb;l jsonb;info jsonb;s jsonb;m jsonb;p jsonb;idval jsonb;stored jsonb;display_section jsonb;scale integer;mode text;presentation text;
BEGIN
 PERFORM m5dev.q_expected_maps(input,refs);
 presentation:=intent->>'presentation';detail:=intent->'detailSectionRefs';
 scale:=(lres#>>'{scope,moneyScale}')::integer;
 IF NOT COALESCE(lres->>'state'='CALCULATED' AND lres#>>'{scope,currency}'='DST' AND scale BETWEEN 0 AND 64 AND cov->>'kind'='EXPLICIT'
  AND presentation IN('LINE','SUMMARY','MIXED') AND m5dev.c_refs(detail,0,32)
  AND ((presentation='MIXED' AND jsonb_array_length(detail)>0 AND jsonb_array_length(detail)<jsonb_array_length(cov->'sections')) OR(presentation<>'MIXED' AND detail='[]'))
  AND m5dev.c_array(intent->'parts',1,32),false) THEN RAISE EXCEPTION 'A04_PROJECTION_SCOPE';END IF;
 FOR idval IN SELECT value FROM jsonb_array_elements(detail) LOOP
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(cov->'sections')a(x) WHERE x->'sectionRef'=idval) THEN RAISE EXCEPTION 'A04_DETAIL_SECTION';END IF;
 END LOOP;
 FOR s IN SELECT value FROM jsonb_array_elements(cov->'sections') LOOP
  SELECT x INTO STRICT display_section FROM jsonb_array_elements(dw->'sections')a(x) WHERE x->'sectionRef'=s->'sectionRef';
  SELECT x INTO STRICT stored FROM jsonb_array_elements(lres->'sections')a(x) WHERE x->'sectionRef'=s->'sectionRef';
  IF stored->'salesLineRefs' IS DISTINCT FROM s->'salesLineRefs' THEN RAISE EXCEPTION 'A04_SECTION_MEMBERS';END IF;
  line_rows:='[]';line_money:='[]';
  FOR idval IN SELECT value FROM jsonb_array_elements(s->'salesLineRefs') LOOP
   IF covered @> jsonb_build_array(idval) THEN RAISE EXCEPTION 'A04_LINE_OVERLAP';END IF;
   covered:=covered||jsonb_build_array(idval);
   SELECT x INTO STRICT l FROM jsonb_array_elements(lres->'lines')a(x) WHERE x->'salesLineRef'=idval;
   SELECT x INTO STRICT info FROM jsonb_array_elements(dw->'lines')a(x) WHERE x->'salesLineRef'=idval;
   IF NOT COALESCE(l->>'state'='CALCULATED' AND l->'sectionRef'=s->'sectionRef' AND l->'saleQuantity'=info->'quantity' AND l->'saleUnit'=info->'confirmedUnit' AND m5dev.q_label(info->'title') AND m5dev.q_label(info->'displayUnitLabel'),false) THEN RAISE EXCEPTION 'A04_LINE_BINDING';END IF;
   m:=l#>'{pricing,money}';
   IF m IS DISTINCT FROM m5dev.l_money((m->>'baseMinor')::numeric,(m->>'componentMinor')::numeric,(m->>'totalMinor')::numeric,scale) THEN RAISE EXCEPTION 'A04_LINE_MONEY';END IF;
   line_money:=line_money||jsonb_build_array(m);
   line_rows:=line_rows||jsonb_build_array(jsonb_build_object('ref',m5dev.q_map_ref(refs,'LINE',idval),'title',info->'title','quantity',info->'quantity','unit',info->'displayUnitLabel','money',m));
  END LOOP;
  section_amount:=m5dev.l_sum_money(line_money,scale);
  IF section_amount IS DISTINCT FROM stored->'money' THEN RAISE EXCEPTION 'A04_SECTION_MONEY';END IF;
  section_money:=section_money||jsonb_build_object(s->>'sectionRef',section_amount);section_rows:=section_rows||jsonb_build_array(section_amount);
  z:=jsonb_build_object('ref',m5dev.q_map_ref(refs,'SECTION',s->'sectionRef'),'title',display_section->'title','money',section_amount,'mode',CASE WHEN presentation='LINE' OR detail @> jsonb_build_array(s->'sectionRef') THEN 'DETAIL' ELSE 'SUMMARY' END);
  IF z->>'mode'='DETAIL' THEN z:=z||jsonb_build_object('lines',line_rows);END IF;
  sections:=sections||jsonb_build_array(z);
 END LOOP;
 IF jsonb_array_length(covered)<>jsonb_array_length(lres->'lines') OR jsonb_array_length(sections)<>jsonb_array_length(lres->'sections') THEN RAISE EXCEPTION 'A04_PROJECTION_COVERAGE';END IF;
 FOR p IN SELECT value FROM jsonb_array_elements(intent->'parts') LOOP
  IF NOT COALESCE(m5dev.a02_object(p,ARRAY['partRef','sectionRefs']) AND m5dev.a02_uuid(p->'partRef') AND m5dev.c_refs(p->'sectionRefs',1,32),false) THEN RAISE EXCEPTION 'A04_PART';END IF;
  part_secs:='[]';line_money:='[]';
  FOR idval IN SELECT value FROM jsonb_array_elements(p->'sectionRefs') LOOP
   IF partition @> jsonb_build_array(idval) OR NOT section_money ? (idval#>>'{}') THEN RAISE EXCEPTION 'A04_PART_PARTITION';END IF;
   partition:=partition||jsonb_build_array(idval);part_secs:=part_secs||jsonb_build_array(m5dev.q_map_ref(refs,'SECTION',idval));
   line_money:=line_money||jsonb_build_array(section_money->(idval#>>'{}'));
  END LOOP;
  part_amount:=m5dev.l_sum_money(line_money,scale);part_rows:=part_rows||jsonb_build_array(part_amount);
  parts:=parts||jsonb_build_array(jsonb_build_object('ref',m5dev.q_map_ref(refs,'PART',p->'partRef'),'sectionRefs',part_secs,'money',part_amount));
 END LOOP;
 total_money:=m5dev.l_sum_money(section_rows,scale);
 IF jsonb_array_length(partition)<>jsonb_array_length(sections) OR total_money IS DISTINCT FROM lres#>'{scope,money}' OR total_money IS DISTINCT FROM m5dev.l_sum_money(part_rows,scale) THEN RAISE EXCEPTION 'A04_WHOLE_MONEY';END IF;
 RETURN jsonb_build_object('kind','SYNTHETIC_PRIVATE_QUOTE_PROJECTION_V1','quoteRef',refs->'quoteRef','revisionNo',revision_no,'seller',jsonb_build_object('name',input#>'{sellerProfile,displayName}','legalLabel',input#>'{sellerProfile,legalLabel}','bankLabel',input#>'{sellerProfile,bankLabel}','componentLabel',input#>'{sellerProfile,componentLabel}'),'expiresAt',intent->'expiresAt','currency','DST','scale',scale,'presentation',presentation,'publicTerms',input#>'{termsWitness,publicTerms}','parts',parts,'sections',sections,'totals',total_money);
END $$;

CREATE TABLE m5dev.q_package(
 id uuid PRIMARY KEY,inquiry_id uuid NOT NULL REFERENCES public.inquiry(id),version integer NOT NULL CHECK(version BETWEEN 1 AND 2147483647),current_draft_id uuid NOT NULL,latest_approved_revision_id uuid NULL,created_by uuid NOT NULL REFERENCES public.staff_user(id),created_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(created_at)),UNIQUE(id,inquiry_id));
CREATE TABLE m5dev.q_draft_version(
 id uuid PRIMARY KEY,package_id uuid NOT NULL,inquiry_id uuid NOT NULL,inquiry_version integer NOT NULL CHECK(inquiry_version BETWEEN 1 AND 2147483647),no integer NOT NULL CHECK(no BETWEEN 1 AND 2147483647),parent_draft_id uuid NULL,predecessor_revision_id uuid NULL,root_generation integer NOT NULL CHECK(root_generation BETWEEN 1 AND 2147483647),
 costing_id uuid NOT NULL,costing_draft_id uuid NOT NULL,calculation_id uuid NOT NULL,assessment_id uuid NOT NULL,costing_generation integer NOT NULL CHECK(costing_generation BETWEEN 2 AND 2147483647),
 technical_witness_id uuid NOT NULL REFERENCES m5dev.fixture_q_technical_version(id),seller_quote_profile_id uuid NOT NULL REFERENCES m5dev.fixture_q_seller_profile_version(id),terms_version_id uuid NOT NULL REFERENCES m5dev.fixture_q_terms_version(id),display_version_id uuid NOT NULL REFERENCES m5dev.fixture_q_display_version(id),created_by uuid NOT NULL REFERENCES public.staff_user(id),created_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(created_at)),expires_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(expires_at) AND expires_at>created_at),
 algorithm_version text NOT NULL CHECK(algorithm_version='A04_PRIVATE_SYNTHETIC_QUOTE_PROJECTION_V1'),input_snapshot jsonb NOT NULL CHECK(jsonb_typeof(input_snapshot)='object' AND octet_length(input_snapshot::text)<=8388608),draft_digest text NOT NULL CHECK(m5dev.digest_text(draft_digest)),projection_snapshot jsonb NOT NULL CHECK(jsonb_typeof(projection_snapshot)='object' AND octet_length(projection_snapshot::text)<=8388608),projection_digest text NOT NULL CHECK(m5dev.digest_text(projection_digest)),
 CHECK(octet_length(input_snapshot::text)+octet_length(projection_snapshot::text)<=8384512),UNIQUE(package_id,no),UNIQUE(package_id,root_generation),UNIQUE(id,package_id,inquiry_id),CHECK((no=1)=(parent_draft_id IS NULL)),CHECK(no>1 OR predecessor_revision_id IS NULL),
 FOREIGN KEY(package_id,inquiry_id) REFERENCES m5dev.q_package(id,inquiry_id),FOREIGN KEY(parent_draft_id,package_id,inquiry_id) REFERENCES m5dev.q_draft_version(id,package_id,inquiry_id),
 FOREIGN KEY(costing_id,inquiry_id) REFERENCES m5dev.costing_root(id,inquiry_id),FOREIGN KEY(costing_id,costing_draft_id,calculation_id,assessment_id,costing_generation) REFERENCES m5dev.m_assessment(costing_id,draft_id,calculation_id,id,root_generation));
CREATE TABLE m5dev.q_revision(
 id uuid PRIMARY KEY,package_id uuid NOT NULL,inquiry_id uuid NOT NULL,draft_id uuid NOT NULL UNIQUE,revision_no integer NOT NULL CHECK(revision_no BETWEEN 1 AND 2147483647),predecessor_revision_id uuid NULL,root_generation integer NOT NULL CHECK(root_generation BETWEEN 2 AND 2147483647),
 approved_by uuid NOT NULL REFERENCES public.staff_user(id),approved_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(approved_at)),algorithm_version text NOT NULL CHECK(algorithm_version='A04_PRIVATE_SYNTHETIC_QUOTE_PROJECTION_V1'),draft_digest text NOT NULL CHECK(m5dev.digest_text(draft_digest)),
 approval_intent_snapshot jsonb NOT NULL CHECK(jsonb_typeof(approval_intent_snapshot)='object' AND octet_length(approval_intent_snapshot::text)<=2097152),projection_snapshot jsonb NOT NULL CHECK(jsonb_typeof(projection_snapshot)='object' AND octet_length(projection_snapshot::text)<=8388608),projection_digest text NOT NULL CHECK(m5dev.digest_text(projection_digest)),approval_digest text NOT NULL CHECK(m5dev.digest_text(approval_digest)),
 CHECK(octet_length(approval_intent_snapshot::text)+octet_length(projection_snapshot::text)<=8384512),UNIQUE(package_id,revision_no),UNIQUE(package_id,root_generation),UNIQUE(id,package_id,inquiry_id),UNIQUE(id,package_id,inquiry_id,draft_id),CHECK((revision_no=1)=(predecessor_revision_id IS NULL)),
 FOREIGN KEY(draft_id,package_id,inquiry_id) REFERENCES m5dev.q_draft_version(id,package_id,inquiry_id),FOREIGN KEY(predecessor_revision_id,package_id,inquiry_id) REFERENCES m5dev.q_revision(id,package_id,inquiry_id));
ALTER TABLE m5dev.q_draft_version ADD FOREIGN KEY(predecessor_revision_id,package_id,inquiry_id) REFERENCES m5dev.q_revision(id,package_id,inquiry_id);
ALTER TABLE m5dev.q_package ADD FOREIGN KEY(current_draft_id,id,inquiry_id) REFERENCES m5dev.q_draft_version(id,package_id,inquiry_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE m5dev.q_package ADD FOREIGN KEY(latest_approved_revision_id,id,inquiry_id) REFERENCES m5dev.q_revision(id,package_id,inquiry_id) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE m5dev.q_draft_part(draft_id uuid NOT NULL REFERENCES m5dev.q_draft_version(id),part_ref uuid NOT NULL,ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 32),display_ref uuid NOT NULL,money_snapshot jsonb NOT NULL CHECK(jsonb_typeof(money_snapshot)='object'),PRIMARY KEY(draft_id,part_ref),UNIQUE(draft_id,ordinal));
CREATE TABLE m5dev.q_draft_part_section(draft_id uuid NOT NULL,part_ref uuid NOT NULL,ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 32),section_ref uuid NOT NULL,PRIMARY KEY(draft_id,part_ref,ordinal),UNIQUE(draft_id,section_ref),FOREIGN KEY(draft_id,part_ref) REFERENCES m5dev.q_draft_part(draft_id,part_ref));
CREATE TABLE m5dev.q_revision_part(revision_id uuid NOT NULL REFERENCES m5dev.q_revision(id),part_ref uuid NOT NULL,ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 32),display_ref uuid NOT NULL,money_snapshot jsonb NOT NULL CHECK(jsonb_typeof(money_snapshot)='object'),PRIMARY KEY(revision_id,part_ref),UNIQUE(revision_id,ordinal));
CREATE TABLE m5dev.q_revision_part_section(revision_id uuid NOT NULL,part_ref uuid NOT NULL,ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 32),section_ref uuid NOT NULL,PRIMARY KEY(revision_id,part_ref,ordinal),UNIQUE(revision_id,section_ref),FOREIGN KEY(revision_id,part_ref) REFERENCES m5dev.q_revision_part(revision_id,part_ref));
CREATE TABLE m5dev.q_display_map(display_ref uuid PRIMARY KEY,package_id uuid NOT NULL,draft_id uuid NOT NULL,revision_id uuid NULL,display_kind text NOT NULL CHECK(display_kind IN('QUOTE','PART','SECTION','LINE')),ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 32),private_ref uuid NULL,CHECK((display_kind='QUOTE')=(private_ref IS NULL)),FOREIGN KEY(package_id) REFERENCES m5dev.q_package(id),FOREIGN KEY(draft_id) REFERENCES m5dev.q_draft_version(id),FOREIGN KEY(revision_id) REFERENCES m5dev.q_revision(id),UNIQUE NULLS NOT DISTINCT(draft_id,revision_id,display_kind,ordinal),UNIQUE NULLS NOT DISTINCT(draft_id,revision_id,display_kind,private_ref));

CREATE FUNCTION m5dev.q_validate_current(d m5dev.q_draft_version,decision timestamptz,actor_ref uuid,action text,require_captured_version boolean) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE v jsonb:=d.input_snapshot;cx jsonb;wx jsonb;actual_version integer;current_time_value timestamptz;original_witness jsonb;
BEGIN
 PERFORM m5dev.q_actor_allowed(actor_ref,d.inquiry_id,action,(v#>>'{technicalWitness,engineerRef}')::uuid);
 SELECT i.version INTO STRICT actual_version FROM public.inquiry i WHERE i.id=d.inquiry_id;
 IF require_captured_version AND actual_version<>d.inquiry_version THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A04_INQUIRY_VERSION_CHANGED';END IF;
 IF NOT COALESCE(m5dev.a02_object(v,ARRAY['kind','packageRef','quoteDraftRef','quoteDraftNo','parentDraftRef','predecessorRevisionRef','context','marginInput','technicalWitness','sellerProfile','termsWitness','displayWitness','intent','displayRefs']) AND v->>'kind'='A04_PRIVATE_QUOTE_DRAFT_WITNESS_V1'
 AND v->'packageRef'=to_jsonb(d.package_id) AND v->'quoteDraftRef'=to_jsonb(d.id) AND v->'quoteDraftNo'=to_jsonb(d.no) AND v->'parentDraftRef'=COALESCE(to_jsonb(d.parent_draft_id),'null') AND v->'predecessorRevisionRef'=COALESCE(to_jsonb(d.predecessor_revision_id),'null')
 AND m5dev.a02_object(v->'intent',ARRAY['managerRef','capturedAt','expiresAt','presentation','detailSectionRefs','parts','selectedTermsVersionRef','selectedTermsEvidenceRef','reason'])
 AND v#>'{intent,managerRef}'=to_jsonb(d.created_by) AND m5dev.a02_stamp(v#>'{intent,capturedAt}',d.created_at) AND m5dev.a02_stamp(v#>'{intent,expiresAt}',d.expires_at) AND m5dev.c_reason(v#>'{intent,reason}')
 AND v#>'{intent,selectedTermsVersionRef}'=to_jsonb(d.terms_version_id) AND v#>'{intent,selectedTermsEvidenceRef}'=v#>'{termsWitness,evidenceRef}'
 AND d.created_by=actor_ref AND decision>=d.created_at AND decision<d.expires_at AND (d.package_id<>d.id) AND d.id IS DISTINCT FROM d.parent_draft_id AND d.id IS DISTINCT FROM d.predecessor_revision_id,false) THEN RAISE EXCEPTION 'A04_DRAFT_INPUT';END IF;
 cx:=m5dev.q_lock_context(d.inquiry_id,d.costing_id,d.calculation_id,d.assessment_id,d.costing_generation,decision);
 wx:=m5dev.q_lock_witnesses(cx->'context',d.technical_witness_id,d.seller_quote_profile_id,d.terms_version_id,d.display_version_id,actor_ref,decision);
 -- Final common native time after all selected P/C/L/M and Q row locks.
 current_time_value:=clock_timestamp();
 IF current_time_value>=d.expires_at THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A04_QUOTE_EXPIRED';END IF;
 cx:=m5dev.q_lock_context(d.inquiry_id,d.costing_id,d.calculation_id,d.assessment_id,d.costing_generation,current_time_value);
 wx:=m5dev.q_lock_witnesses(cx->'context',d.technical_witness_id,d.seller_quote_profile_id,d.terms_version_id,d.display_version_id,actor_ref,current_time_value);
 original_witness:=jsonb_build_object('technicalWitness',v->'technicalWitness','sellerProfile',v->'sellerProfile','termsWitness',v->'termsWitness','displayWitness',v->'displayWitness');
 IF NOT COALESCE(v->'context'=cx->'context' AND v->'marginInput'=cx->'marginInput' AND d.costing_draft_id::text=cx#>>'{context,draftVersionRef}' AND original_witness=wx
 AND (v#>>'{technicalWitness,confirmedAt}')::timestamptz<=d.created_at AND (v#>>'{sellerProfile,confirmedAt}')::timestamptz<=d.created_at AND (v#>>'{termsWitness,confirmedAt}')::timestamptz<=d.created_at AND (v#>>'{displayWitness,confirmedAt}')::timestamptz<=d.created_at AND (v#>>'{marginInput,assessedAt}')::timestamptz<=d.created_at,false) THEN RAISE EXCEPTION 'A04_PRIVATE_CONTEXT_MISMATCH';END IF;
 RETURN cx;
END $$;
CREATE FUNCTION m5dev.q_guard_package() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.q_draft_version%ROWTYPE;v m5dev.q_revision%ROWTYPE;
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.version<>1 OR NEW.latest_approved_revision_id IS NOT NULL OR NEW.created_at NOT BETWEEN transaction_timestamp() AND clock_timestamp() THEN RAISE EXCEPTION 'A04_ROOT_INITIAL';END IF;
  RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-ARRAY['version','current_draft_id','latest_approved_revision_id']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','current_draft_id','latest_approved_revision_id']) OR NEW.version::bigint<>OLD.version::bigint+1 THEN RAISE EXCEPTION 'A04_ROOT_CAS';END IF;
 IF NEW.current_draft_id IS DISTINCT FROM OLD.current_draft_id THEN
  SELECT * INTO STRICT d FROM m5dev.q_draft_version z WHERE z.id=NEW.current_draft_id AND z.package_id=OLD.id;
  IF NEW.latest_approved_revision_id IS DISTINCT FROM OLD.latest_approved_revision_id OR d.parent_draft_id IS DISTINCT FROM OLD.current_draft_id OR d.root_generation<>NEW.version THEN RAISE EXCEPTION 'A04_ROOT_DRAFT_CAS';END IF;
 ELSE
  SELECT * INTO STRICT v FROM m5dev.q_revision z WHERE z.id=NEW.latest_approved_revision_id AND z.package_id=OLD.id AND z.draft_id=OLD.current_draft_id;
  IF v.root_generation<>NEW.version OR v.predecessor_revision_id IS DISTINCT FROM OLD.latest_approved_revision_id THEN RAISE EXCEPTION 'A04_ROOT_APPROVAL_CAS';END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_q_package BEFORE INSERT OR UPDATE ON m5dev.q_package FOR EACH ROW EXECUTE FUNCTION m5dev.q_guard_package();
CREATE FUNCTION m5dev.q_guard_draft() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE r m5dev.q_package%ROWTYPE;prev m5dev.q_draft_version%ROWTYPE;action text;lr m5dev.l_calculation_result%ROWTYPE;expected jsonb;
BEGIN
 SELECT * INTO STRICT r FROM m5dev.q_package z WHERE z.id=NEW.package_id AND z.inquiry_id=NEW.inquiry_id FOR UPDATE;
 IF NEW.no=1 THEN
  IF r.version<>1 OR r.current_draft_id<>NEW.id OR r.latest_approved_revision_id IS NOT NULL OR r.created_by<>NEW.created_by OR r.created_at<>NEW.created_at OR NEW.root_generation<>1 THEN RAISE EXCEPTION 'A04_CREATE_ROOT';END IF;
  action:='CREATE';
 ELSE
  SELECT * INTO STRICT prev FROM m5dev.q_draft_version z WHERE z.id=r.current_draft_id AND z.package_id=r.id;
  IF NEW.parent_draft_id IS DISTINCT FROM prev.id OR NEW.no::bigint<>prev.no::bigint+1 OR NEW.root_generation::bigint<>r.version::bigint+1 OR NEW.created_at<prev.created_at THEN RAISE EXCEPTION 'A04_SUCCESSOR_ROOT';END IF;
  IF EXISTS(SELECT 1 FROM m5dev.q_revision z WHERE z.draft_id=prev.id AND z.id=r.latest_approved_revision_id) THEN
   action:='NEW_REVISION';
   IF NEW.predecessor_revision_id IS DISTINCT FROM r.latest_approved_revision_id THEN RAISE EXCEPTION 'A04_PREDECESSOR';END IF;
  ELSE
   action:='SUCCESSOR';
   IF NEW.predecessor_revision_id IS DISTINCT FROM prev.predecessor_revision_id OR NEW.predecessor_revision_id IS DISTINCT FROM r.latest_approved_revision_id THEN RAISE EXCEPTION 'A04_PREDECESSOR';END IF;
  END IF;
 END IF;
 PERFORM m5dev.q_validate_current(NEW,NEW.created_at,NEW.created_by,action,true);
 SELECT * INTO STRICT lr FROM m5dev.l_calculation_result z WHERE z.calculation_id=NEW.calculation_id;
 expected:=m5dev.q_expected_projection(NEW.input_snapshot,NEW.input_snapshot->'displayRefs',NULL,lr.result_snapshot);
 IF NEW.projection_snapshot IS DISTINCT FROM expected OR NEW.projection_digest IS DISTINCT FROM m5dev.c_digest(expected) OR NEW.draft_digest IS DISTINCT FROM m5dev.c_digest(jsonb_build_object('algorithmVersion',NEW.algorithm_version,'draft',NEW.input_snapshot,'projectionDigest',NEW.projection_digest)) THEN RAISE EXCEPTION 'A04_DRAFT_PROJECTION';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_q_draft BEFORE INSERT ON m5dev.q_draft_version FOR EACH ROW EXECUTE FUNCTION m5dev.q_guard_draft();
CREATE FUNCTION m5dev.q_guard_revision() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE r m5dev.q_package%ROWTYPE;d m5dev.q_draft_version%ROWTYPE;v jsonb:=NEW.approval_intent_snapshot;approval jsonb;lr m5dev.l_calculation_result%ROWTYPE;expected jsonb;next_no bigint;
BEGIN
 SELECT * INTO STRICT r FROM m5dev.q_package z WHERE z.id=NEW.package_id AND z.inquiry_id=NEW.inquiry_id FOR UPDATE;
 SELECT * INTO STRICT d FROM m5dev.q_draft_version z WHERE z.id=r.current_draft_id AND z.package_id=r.id;
 SELECT COALESCE(max(revision_no)::bigint,0)+1 INTO next_no FROM m5dev.q_revision z WHERE z.package_id=r.id;
 IF NOT COALESCE(NEW.draft_id=d.id AND NEW.root_generation::bigint=r.version::bigint+1 AND NEW.revision_no=next_no AND NEW.predecessor_revision_id IS NOT DISTINCT FROM r.latest_approved_revision_id AND NEW.predecessor_revision_id IS NOT DISTINCT FROM d.predecessor_revision_id AND NEW.approved_by=d.created_by AND NEW.draft_digest=d.draft_digest
 AND m5dev.a02_object(v,ARRAY['kind','expectedDraftDigest','approvalRef','revisionNo','approvedBy','approvedAt','currentContext','displayRefs']) AND v->>'kind'='A04_PRIVATE_QUOTE_APPROVAL_WITNESS_V1' AND v->'expectedDraftDigest'=to_jsonb(d.draft_digest) AND v->'approvalRef'=to_jsonb(NEW.id) AND v->'revisionNo'=to_jsonb(NEW.revision_no) AND v->'approvedBy'=to_jsonb(NEW.approved_by) AND m5dev.a02_stamp(v->'approvedAt',NEW.approved_at) AND v->'currentContext'=d.input_snapshot->'context'
 AND NOT EXISTS(SELECT 1 FROM m5dev.q_json_strings(d.input_snapshot) x WHERE x=to_jsonb(NEW.id)),false) THEN RAISE EXCEPTION 'A04_APPROVAL_CONTEXT';END IF;
 PERFORM m5dev.q_validate_current(d,NEW.approved_at,NEW.approved_by,'APPROVE',true);
 PERFORM m5dev.q_expected_maps(d.input_snapshot,v->'displayRefs',jsonb_build_object('approvalRef',NEW.id,'priorDisplayRefs',d.input_snapshot->'displayRefs'));
 SELECT * INTO STRICT lr FROM m5dev.l_calculation_result z WHERE z.calculation_id=d.calculation_id;
 expected:=m5dev.q_expected_projection(d.input_snapshot,v->'displayRefs',NEW.revision_no,lr.result_snapshot);
 approval:=v||jsonb_build_object('draft',d.input_snapshot);
 IF NEW.projection_snapshot IS DISTINCT FROM expected OR NEW.projection_digest IS DISTINCT FROM m5dev.c_digest(expected) OR NEW.approval_digest IS DISTINCT FROM m5dev.c_digest(jsonb_build_object('algorithmVersion',NEW.algorithm_version,'approval',approval,'projectionDigest',NEW.projection_digest)) THEN RAISE EXCEPTION 'A04_APPROVAL_PROJECTION';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_q_revision BEFORE INSERT ON m5dev.q_revision FOR EACH ROW EXECUTE FUNCTION m5dev.q_guard_revision();

CREATE FUNCTION m5dev.q_project_children() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.q_draft_version%ROWTYPE;rv uuid;refs jsonb;maps jsonb;projection jsonb;p jsonb;x jsonb;n integer:=0;i integer;
BEGIN
 IF TG_TABLE_NAME='q_draft_version' THEN
  d:=NEW;rv:=NULL;refs:=d.input_snapshot->'displayRefs';maps:=m5dev.q_expected_maps(d.input_snapshot,refs);projection:=d.projection_snapshot;
 ELSE
  SELECT * INTO STRICT d FROM m5dev.q_draft_version z WHERE z.id=NEW.draft_id;
  rv:=NEW.id;refs:=NEW.approval_intent_snapshot->'displayRefs';maps:=m5dev.q_expected_maps(d.input_snapshot,refs,jsonb_build_object('approvalRef',rv,'priorDisplayRefs',d.input_snapshot->'displayRefs'));projection:=NEW.projection_snapshot;
 END IF;
 INSERT INTO m5dev.q_display_map(display_ref,package_id,draft_id,revision_id,display_kind,ordinal,private_ref)
 SELECT (a.x->>'displayRef')::uuid,d.package_id,d.id,rv,a.x->>'displayKind',(a.x->>'ordinal')::integer,(a.x->>'privateRef')::uuid FROM jsonb_array_elements(maps)a(x);
 FOR p IN SELECT value FROM jsonb_array_elements(d.input_snapshot#>'{intent,parts}') LOOP
  n:=n+1;i:=0;
  IF rv IS NULL THEN
   INSERT INTO m5dev.q_draft_part VALUES(d.id,(p->>'partRef')::uuid,n,(m5dev.q_map_ref(refs,'PART',p->'partRef')#>>'{}')::uuid,projection->'parts'->(n-1)->'money');
   FOR x IN SELECT value FROM jsonb_array_elements(p->'sectionRefs') LOOP i:=i+1;INSERT INTO m5dev.q_draft_part_section VALUES(d.id,(p->>'partRef')::uuid,i,(x#>>'{}')::uuid);END LOOP;
  ELSE
   INSERT INTO m5dev.q_revision_part VALUES(rv,(p->>'partRef')::uuid,n,(m5dev.q_map_ref(refs,'PART',p->'partRef')#>>'{}')::uuid,projection->'parts'->(n-1)->'money');
   FOR x IN SELECT value FROM jsonb_array_elements(p->'sectionRefs') LOOP i:=i+1;INSERT INTO m5dev.q_revision_part_section VALUES(rv,(p->>'partRef')::uuid,i,(x#>>'{}')::uuid);END LOOP;
  END IF;
 END LOOP;
 RETURN NULL;
END $$;
CREATE TRIGGER project_q_draft AFTER INSERT ON m5dev.q_draft_version FOR EACH ROW EXECUTE FUNCTION m5dev.q_project_children();
CREATE TRIGGER project_q_revision AFTER INSERT ON m5dev.q_revision FOR EACH ROW EXECUTE FUNCTION m5dev.q_project_children();
CREATE FUNCTION m5dev.q_children_complete(did uuid,rid uuid) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.q_draft_version%ROWTYPE;r m5dev.q_revision%ROWTYPE;refs jsonb;projection jsonb;maps jsonb;actual_maps jsonb;actual_parts jsonb;expected_parts jsonb:='[]';expected_sections jsonb:='[]';actual_sections jsonb;p jsonb;x jsonb;n integer:=0;i integer;
BEGIN
 SELECT * INTO STRICT d FROM m5dev.q_draft_version z WHERE z.id=did;
 IF rid IS NULL THEN refs:=d.input_snapshot->'displayRefs';projection:=d.projection_snapshot;
 ELSE SELECT * INTO STRICT r FROM m5dev.q_revision z WHERE z.id=rid AND z.draft_id=did;refs:=r.approval_intent_snapshot->'displayRefs';projection:=r.projection_snapshot;END IF;
 maps:=m5dev.q_expected_maps(d.input_snapshot,refs);
 SELECT COALESCE(jsonb_agg(jsonb_build_object('displayKind',display_kind,'ordinal',ordinal,'privateRef',private_ref,'displayRef',display_ref) ORDER BY CASE display_kind WHEN 'QUOTE' THEN 0 WHEN 'PART' THEN 1 WHEN 'SECTION' THEN 2 ELSE 3 END,ordinal),'[]') INTO actual_maps FROM m5dev.q_display_map z WHERE z.package_id=d.package_id AND z.draft_id=did AND z.revision_id IS NOT DISTINCT FROM rid;
 IF actual_maps IS DISTINCT FROM maps THEN RETURN false;END IF;
 FOR p IN SELECT value FROM jsonb_array_elements(d.input_snapshot#>'{intent,parts}') LOOP n:=n+1;i:=0;
  expected_parts:=expected_parts||jsonb_build_array(jsonb_build_object('partRef',p->'partRef','ordinal',n,'displayRef',m5dev.q_map_ref(refs,'PART',p->'partRef'),'money',projection->'parts'->(n-1)->'money'));
  FOR x IN SELECT value FROM jsonb_array_elements(p->'sectionRefs') LOOP i:=i+1;expected_sections:=expected_sections||jsonb_build_array(jsonb_build_object('partRef',p->'partRef','ordinal',i,'sectionRef',x));END LOOP;
 END LOOP;
 IF rid IS NULL THEN
  SELECT COALESCE(jsonb_agg(jsonb_build_object('partRef',part_ref,'ordinal',ordinal,'displayRef',display_ref,'money',money_snapshot) ORDER BY ordinal),'[]') INTO actual_parts FROM m5dev.q_draft_part WHERE draft_id=did;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('partRef',s.part_ref,'ordinal',s.ordinal,'sectionRef',s.section_ref) ORDER BY partrow.ordinal,s.ordinal),'[]') INTO actual_sections FROM m5dev.q_draft_part_section s JOIN m5dev.q_draft_part partrow USING(draft_id,part_ref) WHERE s.draft_id=did;
 ELSE
  SELECT COALESCE(jsonb_agg(jsonb_build_object('partRef',part_ref,'ordinal',ordinal,'displayRef',display_ref,'money',money_snapshot) ORDER BY ordinal),'[]') INTO actual_parts FROM m5dev.q_revision_part WHERE revision_id=rid;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('partRef',s.part_ref,'ordinal',s.ordinal,'sectionRef',s.section_ref) ORDER BY partrow.ordinal,s.ordinal),'[]') INTO actual_sections FROM m5dev.q_revision_part_section s JOIN m5dev.q_revision_part partrow USING(revision_id,part_ref) WHERE s.revision_id=rid;
 END IF;
 RETURN actual_parts=expected_parts AND actual_sections=expected_sections;
END $$;

CREATE TABLE m5dev.q_command_receipt(
 actor_id uuid NOT NULL REFERENCES public.staff_user(id),scope_kind text NOT NULL CHECK(scope_kind IN('INQUIRY','QUOTE')),scope_id uuid NOT NULL,key uuid NOT NULL,action text NOT NULL CHECK(action IN('CREATE','SUCCESSOR','NEW_REVISION','APPROVE')),request_digest text NOT NULL CHECK(m5dev.digest_text(request_digest)),result_package_id uuid NOT NULL,result_version integer NOT NULL CHECK(result_version BETWEEN 1 AND 2147483647),result_draft_id uuid NOT NULL,result_revision_id uuid NULL,result_status text NOT NULL CHECK(result_status IN('DRAFT','APPROVED_PRIVATE')),created_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(created_at)),
 PRIMARY KEY(actor_id,scope_kind,scope_id,key),UNIQUE(result_package_id,result_version),UNIQUE(result_revision_id),
 CHECK((action='CREATE')=(scope_kind='INQUIRY')),CHECK((action='APPROVE')=(result_revision_id IS NOT NULL)),CHECK((action='APPROVE')=(result_status='APPROVED_PRIVATE')),CHECK((scope_kind='QUOTE' AND scope_id=result_package_id) OR scope_kind='INQUIRY'),FOREIGN KEY(result_package_id) REFERENCES m5dev.q_package(id),FOREIGN KEY(result_draft_id) REFERENCES m5dev.q_draft_version(id),FOREIGN KEY(result_revision_id) REFERENCES m5dev.q_revision(id));
CREATE FUNCTION m5dev.q_action_for_draft(d m5dev.q_draft_version) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT CASE WHEN d.no=1 THEN 'CREATE' WHEN EXISTS(SELECT 1 FROM m5dev.q_revision q WHERE q.draft_id=d.parent_draft_id AND q.id=d.predecessor_revision_id) THEN 'NEW_REVISION' ELSE 'SUCCESSOR' END
$$;
CREATE FUNCTION m5dev.q_guard_command() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE r m5dev.q_package%ROWTYPE;d m5dev.q_draft_version%ROWTYPE;v m5dev.q_revision%ROWTYPE;
BEGIN
 SELECT * INTO STRICT r FROM m5dev.q_package z WHERE z.id=NEW.result_package_id FOR UPDATE;
 SELECT * INTO STRICT d FROM m5dev.q_draft_version z WHERE z.id=NEW.result_draft_id AND z.package_id=r.id AND z.inquiry_id=r.inquiry_id;
 IF r.version<>NEW.result_version OR r.current_draft_id<>d.id OR (NEW.scope_kind='INQUIRY' AND NEW.scope_id<>r.inquiry_id) THEN RAISE EXCEPTION 'A04_COMMAND_ROOT';END IF;
 IF NEW.action='APPROVE' THEN
  SELECT * INTO STRICT v FROM m5dev.q_revision z WHERE z.id=NEW.result_revision_id AND z.package_id=r.id AND z.draft_id=d.id;
  IF r.latest_approved_revision_id<>v.id OR v.root_generation<>r.version OR v.approved_by<>NEW.actor_id OR v.approved_at<>NEW.created_at OR NOT m5dev.q_children_complete(d.id,v.id) THEN RAISE EXCEPTION 'A04_COMMAND_APPROVAL';END IF;
 ELSE
  IF NEW.action<>m5dev.q_action_for_draft(d) OR d.root_generation<>r.version OR d.created_by<>NEW.actor_id OR d.created_at<>NEW.created_at OR r.latest_approved_revision_id IS DISTINCT FROM d.predecessor_revision_id OR EXISTS(SELECT 1 FROM m5dev.q_revision z WHERE z.draft_id=d.id) THEN RAISE EXCEPTION 'A04_COMMAND_DRAFT';END IF;
 END IF;
 IF NOT m5dev.q_children_complete(d.id,NULL) THEN RAISE EXCEPTION 'A04_COMMAND_CHILDREN';END IF;
 PERFORM m5dev.q_validate_current(d,NEW.created_at,NEW.actor_id,NEW.action,true);
 RETURN NEW;
END $$;
CREATE TRIGGER exact_q_command BEFORE INSERT ON m5dev.q_command_receipt FOR EACH ROW EXECUTE FUNCTION m5dev.q_guard_command();

CREATE FUNCTION m5dev.q_audit_action(a text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE a WHEN 'CREATE' THEN 'm5.quote.created' WHEN 'SUCCESSOR' THEN 'm5.quote.draft.saved' WHEN 'NEW_REVISION' THEN 'm5.quote.revision.draft.created' WHEN 'APPROVE' THEN 'm5.quote.approved' END
$$;
CREATE FUNCTION m5dev.q_audit_reason(a text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE a WHEN 'CREATE' THEN 'QUOTE_DRAFT_CREATED' WHEN 'SUCCESSOR' THEN 'QUOTE_DRAFT_SAVED' WHEN 'NEW_REVISION' THEN 'QUOTE_REVISION_DRAFT_CREATED' WHEN 'APPROVE' THEN 'QUOTE_PRIVATE_APPROVED' END
$$;
CREATE FUNCTION m5dev.q_audit_changes(d m5dev.q_draft_version,c m5dev.q_command_receipt) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT jsonb_build_object('inquiryId',d.inquiry_id,'draftVersionId',d.id,'version',c.result_version,'partCount',jsonb_array_length(d.projection_snapshot->'parts'),'sectionCount',jsonb_array_length(d.projection_snapshot->'sections')) ||
 CASE WHEN c.action='NEW_REVISION' THEN jsonb_build_object('predecessorRevisionId',d.predecessor_revision_id) WHEN c.action='APPROVE' THEN jsonb_build_object('revisionId',c.result_revision_id) ELSE '{}'::jsonb END
$$;
CREATE FUNCTION m5dev.audit_q_valid(p_actor_kind text,p_actor uuid,p_operator text,p_action text,p_entity text,p_entity_id uuid,p_outcome text,p_reason text,p_changes jsonb,p_source_hash bytea) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE v bigint;np bigint;ns bigint;keys text[]:=ARRAY['inquiryId','draftVersionId','version','partCount','sectionCount'];
BEGIN
 IF NOT COALESCE(p_action IN('m5.quote.created','m5.quote.draft.saved','m5.quote.revision.draft.created','m5.quote.approved') AND p_actor_kind='STAFF' AND p_actor IS NOT NULL AND p_operator IS NULL AND p_source_hash IS NULL AND jsonb_typeof(p_changes)='object',false) THEN RETURN false;END IF;
 IF p_outcome='DENIED' THEN RETURN COALESCE(p_entity IS NULL AND p_entity_id IS NULL AND p_changes='{}' AND p_reason IN('AUTH_REQUIRED','FORBIDDEN','PASSWORD_CHANGE_REQUIRED','NOT_FOUND','VALIDATION_ERROR','VERSION_CONFLICT','IDEMPOTENCY_KEY_REUSED','INVALID_STATE_TRANSITION','DEPENDENCY_UNAVAILABLE'),false);END IF;
 IF NOT COALESCE(p_outcome='SUCCESS' AND p_entity='QuotePackage' AND p_entity_id IS NOT NULL AND m5dev.a02_uuid(p_changes->'inquiryId') AND m5dev.a02_uuid(p_changes->'draftVersionId') AND jsonb_typeof(p_changes->'version')='number' AND p_changes->>'version'~'^[1-9][0-9]{0,9}$' AND jsonb_typeof(p_changes->'partCount')='number' AND p_changes->>'partCount'~'^[1-9][0-9]?$' AND jsonb_typeof(p_changes->'sectionCount')='number' AND p_changes->>'sectionCount'~'^[1-9][0-9]?$',false) THEN RETURN false;END IF;
 v:=(p_changes->>'version')::bigint;np:=(p_changes->>'partCount')::bigint;ns:=(p_changes->>'sectionCount')::bigint;
 IF v NOT BETWEEN 1 AND 2147483647 OR ns NOT BETWEEN 1 AND 32 OR np NOT BETWEEN 1 AND ns THEN RETURN false;END IF;
 IF p_action='m5.quote.created' THEN RETURN COALESCE(v=1 AND p_reason='QUOTE_DRAFT_CREATED' AND m5dev.a02_object(p_changes,keys),false);
 ELSIF p_action='m5.quote.draft.saved' THEN RETURN COALESCE(v>=2 AND p_reason='QUOTE_DRAFT_SAVED' AND m5dev.a02_object(p_changes,keys),false);
 ELSIF p_action='m5.quote.revision.draft.created' THEN RETURN COALESCE(v>=3 AND p_reason='QUOTE_REVISION_DRAFT_CREATED' AND m5dev.a02_object(p_changes,keys||'predecessorRevisionId'::text) AND m5dev.a02_uuid(p_changes->'predecessorRevisionId'),false);
 ELSE RETURN COALESCE(v>=2 AND p_reason='QUOTE_PRIVATE_APPROVED' AND m5dev.a02_object(p_changes,keys||'revisionId'::text) AND m5dev.a02_uuid(p_changes->'revisionId'),false);END IF;
END $$;

-- Private ledger completeness. An absent matching prior audit witness fails
-- closed; no public audit registration is installed by this section.
CREATE FUNCTION m5dev.q_generation_complete(package_ref uuid,generation integer,draft_ref uuid,rev_ref uuid) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE c m5dev.q_command_receipt%ROWTYPE;d m5dev.q_draft_version%ROWTYPE;
BEGIN
 SELECT * INTO c FROM m5dev.q_command_receipt q WHERE q.result_package_id=package_ref AND q.result_version=generation AND q.result_draft_id=draft_ref AND q.result_revision_id IS NOT DISTINCT FROM rev_ref;
 IF c.result_package_id IS NULL THEN RETURN false;END IF;
 SELECT * INTO STRICT d FROM m5dev.q_draft_version q WHERE q.id=draft_ref AND q.package_id=package_ref;
 RETURN m5dev.q_children_complete(d.id,NULL) AND (rev_ref IS NULL OR m5dev.q_children_complete(d.id,rev_ref))
 AND (SELECT count(*) FROM public.audit_event a WHERE a.actor_kind='STAFF' AND a.actor_user_id=c.actor_id AND a.entity_type='QuotePackage' AND a.entity_id=c.result_package_id AND a.outcome='SUCCESS' AND a.action=m5dev.q_audit_action(c.action) AND a.reason_code=m5dev.q_audit_reason(c.action) AND a.changes=m5dev.q_audit_changes(d,c))=1;
END $$;
CREATE FUNCTION m5dev.q_complete_package() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE rev uuid;
BEGIN
 IF TG_OP='UPDATE' AND NEW.current_draft_id IS NOT DISTINCT FROM OLD.current_draft_id THEN rev:=NEW.latest_approved_revision_id; ELSE rev:=NULL; END IF;
 IF NOT m5dev.q_generation_complete(NEW.id,NEW.version,NEW.current_draft_id,rev) THEN RAISE EXCEPTION 'A04_PACKAGE_INCOMPLETE';END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER complete_q_package AFTER INSERT OR UPDATE ON m5dev.q_package DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION m5dev.q_complete_package();
CREATE FUNCTION m5dev.q_complete_draft() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM m5dev.q_package r WHERE r.id=NEW.package_id AND r.version=NEW.root_generation AND r.current_draft_id=NEW.id) OR NOT m5dev.q_generation_complete(NEW.package_id,NEW.root_generation,NEW.id,NULL) THEN RAISE EXCEPTION 'A04_DRAFT_INCOMPLETE';END IF;RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER complete_q_draft AFTER INSERT ON m5dev.q_draft_version DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION m5dev.q_complete_draft();
CREATE FUNCTION m5dev.q_complete_revision() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM m5dev.q_package r WHERE r.id=NEW.package_id AND r.version=NEW.root_generation AND r.current_draft_id=NEW.draft_id AND r.latest_approved_revision_id=NEW.id) OR NOT m5dev.q_generation_complete(NEW.package_id,NEW.root_generation,NEW.draft_id,NEW.id) THEN RAISE EXCEPTION 'A04_REVISION_INCOMPLETE';END IF;RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER complete_q_revision AFTER INSERT ON m5dev.q_revision DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION m5dev.q_complete_revision();

-- New Q objects only. Existing 06 privileges and audit registry are
-- deliberately not changed by this local WIP section.
DO $grants$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['fixture_q_technical_version','fixture_q_legal_version','fixture_q_bank_version','fixture_q_seller_profile_version','fixture_q_terms_version','fixture_q_display_version'] LOOP
 EXECUTE format('CREATE TRIGGER q_no_truncate BEFORE TRUNCATE ON m5dev.%I FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation()',t);
 EXECUTE format('REVOKE ALL ON m5dev.%I FROM PUBLIC,stdu_runtime,m5dev_fixture',t);
 EXECUTE format('GRANT SELECT ON m5dev.%I TO stdu_runtime,m5dev_fixture',t);
 EXECUTE format('GRANT INSERT,UPDATE(is_current) ON m5dev.%I TO m5dev_fixture',t);
 EXECUTE format('GRANT UPDATE(id) ON m5dev.%I TO stdu_runtime',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['fixture_q_technical_member','fixture_q_display_section','fixture_q_display_line','q_draft_version','q_revision','q_draft_part','q_draft_part_section','q_revision_part','q_revision_part_section','q_display_map','q_command_receipt'] LOOP
 EXECUTE format('CREATE TRIGGER q_history_immutable BEFORE UPDATE OR DELETE ON m5dev.%I FOR EACH ROW EXECUTE FUNCTION m5dev.reject_mutation()',t);
 EXECUTE format('CREATE TRIGGER q_history_no_truncate BEFORE TRUNCATE ON m5dev.%I FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation()',t);
 EXECUTE format('REVOKE ALL ON m5dev.%I FROM PUBLIC,stdu_runtime,m5dev_fixture',t);
 EXECUTE format('GRANT SELECT ON m5dev.%I TO stdu_runtime',t);
 IF t IN('fixture_q_technical_member','fixture_q_display_section','fixture_q_display_line') THEN EXECUTE format('GRANT SELECT ON m5dev.%I TO m5dev_fixture',t);END IF;
 END LOOP;
END $grants$;
CREATE TRIGGER q_package_no_delete BEFORE DELETE ON m5dev.q_package FOR EACH ROW EXECUTE FUNCTION m5dev.reject_mutation();
CREATE TRIGGER q_package_no_truncate BEFORE TRUNCATE ON m5dev.q_package FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation();
REVOKE ALL ON m5dev.q_package FROM PUBLIC,stdu_runtime,m5dev_fixture;
GRANT SELECT,INSERT,UPDATE(version,current_draft_id,latest_approved_revision_id) ON m5dev.q_package TO stdu_runtime;
GRANT INSERT ON m5dev.q_draft_version,m5dev.q_revision,m5dev.q_command_receipt TO stdu_runtime;
-- Explicitly restrict newly defined functions to the two isolated roles.
DO $$ DECLARE f record;BEGIN
 FOR f IN SELECT p.oid::regprocedure::text AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='m5dev' AND (left(p.proname,2)='q_' OR p.proname='audit_q_valid') LOOP
 EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC',f.signature);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION m5dev.q_label(jsonb),m5dev.q_evidence(jsonb,timestamptz,timestamptz),m5dev.q_basis_occurrences(uuid),m5dev.q_technical_complete(uuid),m5dev.q_display_complete(uuid) TO stdu_runtime,m5dev_fixture;
GRANT EXECUTE ON FUNCTION m5dev.q_lock_context(uuid,uuid,uuid,uuid,int,timestamptz),m5dev.q_lock_witnesses(jsonb,uuid,uuid,uuid,uuid,uuid,timestamptz),m5dev.q_actor_allowed(uuid,uuid,text,uuid),m5dev.q_json_strings(jsonb),m5dev.q_map_ref(jsonb,text,jsonb),m5dev.q_expected_maps(jsonb,jsonb,jsonb),m5dev.q_expected_projection(jsonb,jsonb,integer,jsonb),m5dev.q_validate_current(m5dev.q_draft_version,timestamptz,uuid,text,boolean),m5dev.q_children_complete(uuid,uuid),m5dev.q_action_for_draft(m5dev.q_draft_version),m5dev.q_audit_action(text),m5dev.q_audit_reason(text),m5dev.q_audit_changes(m5dev.q_draft_version,m5dev.q_command_receipt),m5dev.audit_q_valid(text,uuid,text,text,text,uuid,text,text,jsonb,bytea),m5dev.q_generation_complete(uuid,integer,uuid,uuid) TO stdu_runtime;

-- Add four strictly isolated 07 audit actions, retaining the exact previously
-- installed check expression for every other action. These statements belong
-- only to the independently preflighted fresh owned test database profile.
DO $audit$ DECLARE c text;old_expr text;BEGIN
 FOREACH c IN ARRAY ARRAY['audit_event_entity_type_check','audit_event_registry_check'] LOOP
 SELECT pg_get_expr(conbin,conrelid) INTO STRICT old_expr FROM pg_constraint WHERE conrelid='public.audit_event'::regclass AND conname=c;
 EXECUTE format('ALTER TABLE public.audit_event DROP CONSTRAINT %I',c);
 EXECUTE format('ALTER TABLE public.audit_event ADD CONSTRAINT %I CHECK(CASE WHEN action IN(''m5.quote.created'',''m5.quote.draft.saved'',''m5.quote.revision.draft.created'',''m5.quote.approved'') THEN COALESCE(m5dev.audit_q_valid(actor_kind,actor_user_id,operator_label,action,entity_type,entity_id,outcome,reason_code,changes,source_hash),false) ELSE (%s) END)',c,old_expr);
 END LOOP;
END $audit$;
CREATE UNIQUE INDEX q_success_once ON public.audit_event(entity_id,((changes->>'version'))) WHERE outcome='SUCCESS' AND action IN('m5.quote.created','m5.quote.draft.saved','m5.quote.revision.draft.created','m5.quote.approved');
CREATE FUNCTION m5dev.q_guard_audit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE c m5dev.q_command_receipt%ROWTYPE;d m5dev.q_draft_version%ROWTYPE;
BEGIN
 IF NEW.outcome<>'SUCCESS' OR NEW.action NOT IN('m5.quote.created','m5.quote.draft.saved','m5.quote.revision.draft.created','m5.quote.approved') THEN RETURN NEW;END IF;
 SELECT * INTO STRICT c FROM m5dev.q_command_receipt q WHERE q.result_package_id=NEW.entity_id AND q.result_version=(NEW.changes->>'version')::integer;
 SELECT * INTO STRICT d FROM m5dev.q_draft_version q WHERE q.id=c.result_draft_id AND q.package_id=c.result_package_id;
 IF NEW.actor_user_id IS DISTINCT FROM c.actor_id OR NEW.action IS DISTINCT FROM m5dev.q_audit_action(c.action) OR NEW.reason_code IS DISTINCT FROM m5dev.q_audit_reason(c.action) OR NEW.changes IS DISTINCT FROM m5dev.q_audit_changes(d,c) THEN RAISE EXCEPTION 'A04_AUDIT_LINK';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER q_linked_success BEFORE INSERT ON public.audit_event FOR EACH ROW EXECUTE FUNCTION m5dev.q_guard_audit();
REVOKE EXECUTE ON FUNCTION m5dev.q_guard_audit() FROM PUBLIC;

-- The quote-only disposable test profile disables old costing mutation.
-- Old row content, historical reads, source lock privileges and prior schema
-- source definitions remain unchanged. No production roles are targeted:
-- stdu_runtime here is the newly created owned sandbox cluster role.
REVOKE INSERT ON m5dev.costing_root,m5dev.draft_version,m5dev.occurrence,m5dev.choice_receipt,m5dev.choice_binding,m5dev.command_receipt,m5dev.a02_choice_receipt,m5dev.a02_choice_binding,m5dev.calculation_version,m5dev.calculation_line,m5dev.calculation_scope,m5dev.calculation_command_receipt,m5dev.c_draft_input,m5dev.c_calculation_result,m5dev.l_draft_input,m5dev.l_calculation_result,m5dev.m_draft_input,m5dev.m_calculation_result,m5dev.m_decision,m5dev.m_assessment,m5dev.m_decision_command_receipt FROM stdu_runtime;
REVOKE UPDATE(version,current_draft_id,current_calculation_id,current_margin_assessment_id) ON m5dev.costing_root FROM stdu_runtime;
-- Row-lock-only id grant; immutable existing guard_root rejects ordinary UPDATE.
GRANT UPDATE(id) ON m5dev.costing_root TO stdu_runtime;
