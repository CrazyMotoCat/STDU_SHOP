-- A03 actual 06: bounded explicit mandatory margin control and separate decision.
-- Direct owner-only isolated upgrade on genuine 05, never ordinary deploy.
DO $guard$
DECLARE r jsonb:=current_setting('m5dev.a03_install',true)::jsonb;
BEGIN
 IF current_user<>'postgres' OR session_user<>'postgres' OR current_database()<>'stdu_m5_a01_test' OR current_setting('server_version_num')::integer<>180006 OR pg_is_in_recovery()
 OR NOT COALESCE(r->>'profile'='a03-margin-v1' AND r->>'preimage'='2300cdd1b2520e828fd08367f8ab6a55b399f2e053ece6d0c60d2f38e9b0d0ac' AND r->>'marginDigest' ~ '^[0-9a-f]{64}$',false)
 OR to_regclass('m5dev.a03_marker') IS NOT NULL OR to_regclass('m5dev.structure_marker') IS NOT NULL
 OR EXISTS(SELECT 1 FROM pg_stat_activity WHERE datid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND pid<>pg_backend_pid() AND backend_type='client backend')
 OR NOT EXISTS(SELECT 1 FROM m5dev.instance_marker m JOIN m5dev.a02_marker p ON p.singleton JOIN m5dev.a02_c_marker c ON c.singleton JOIN m5dev.a02_l_marker l ON l.singleton
   WHERE m.singleton AND p.profile='a02-v1' AND c.profile='a02-c-v1' AND p.parent_digest=m.marker_digest AND c.parent_digest=p.a02_digest AND l.profile='a02-l-v1' AND l.parent_digest=c.c_digest AND l.l_digest=r->>'lDigest'
   AND m.marker_digest=r->>'parentDigest' AND p.a02_digest=r->>'a02Digest' AND c.c_digest=r->>'cDigest'
   AND m.run_id::text=r->>'runId' AND p.run_id=m.run_id AND c.run_id=m.run_id AND l.run_id=m.run_id
   AND m.system_identifier=(SELECT system_identifier::text FROM pg_control_system()) AND m.system_identifier=r->>'systemIdentifier' AND p.system_identifier=m.system_identifier AND c.system_identifier=m.system_identifier AND l.system_identifier=m.system_identifier
   AND m.database_oid=(SELECT oid::text FROM pg_database WHERE datname=current_database() AND pg_get_userbyid(datdba)='postgres') AND m.database_oid=r->>'databaseOid' AND p.database_oid=m.database_oid AND c.database_oid=m.database_oid AND l.database_oid=m.database_oid
   AND m.database_name=current_database() AND m.database_name=r->>'databaseName' AND p.database_name=m.database_name AND c.database_name=m.database_name AND l.database_name=m.database_name
   AND m.owner_role='postgres' AND m.runtime_role='stdu_runtime' AND m.fixture_role='m5dev_fixture'
   AND m.server_host=host(inet_server_addr()) AND m.server_host='127.0.0.1' AND m.server_host=r->>'host' AND p.server_host=m.server_host AND c.server_host=m.server_host AND l.server_host=m.server_host
   AND m.server_port=inet_server_port() AND m.server_port::text=r->>'port' AND p.server_port=m.server_port AND c.server_port=m.server_port AND l.server_port=m.server_port
   AND m.postmaster_started_at=to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AND m.postmaster_started_at=r->>'postmasterStartedAt' AND p.postmaster_started_at=m.postmaster_started_at AND c.postmaster_started_at=m.postmaster_started_at AND l.postmaster_started_at=m.postmaster_started_at)
 THEN RAISE EXCEPTION 'A03_OWNER_MARKER_MISMATCH'; END IF;
END $guard$;
CREATE TABLE m5dev.a03_marker(singleton boolean PRIMARY KEY CHECK(singleton),profile text NOT NULL CHECK(profile='a03-margin-v1'),parent_digest text NOT NULL CHECK(m5dev.digest_text(parent_digest)),margin_digest text NOT NULL CHECK(m5dev.digest_text(margin_digest)),run_id uuid NOT NULL,system_identifier text NOT NULL,database_oid text NOT NULL,database_name text NOT NULL CHECK(database_name='stdu_m5_a01_test'),server_host text NOT NULL CHECK(server_host='127.0.0.1'),server_port integer NOT NULL CHECK(server_port BETWEEN 1025 AND 65535),postmaster_started_at text NOT NULL,CHECK(parent_digest<>margin_digest));
INSERT INTO m5dev.a03_marker SELECT true,'a03-margin-v1',l_digest,current_setting('m5dev.a03_install')::jsonb->>'marginDigest',run_id,system_identifier,database_oid,database_name,server_host,server_port,postmaster_started_at FROM m5dev.a02_l_marker WHERE singleton;
CREATE TRIGGER m_marker_immutable BEFORE UPDATE OR DELETE ON m5dev.a03_marker FOR EACH ROW EXECUTE FUNCTION m5dev.reject_mutation();
CREATE TRIGGER m_marker_no_truncate BEFORE TRUNCATE ON m5dev.a03_marker FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation();
REVOKE ALL ON m5dev.a03_marker FROM PUBLIC,stdu_runtime,m5dev_fixture;
GRANT SELECT ON m5dev.a03_marker TO stdu_runtime,m5dev_fixture;
REVOKE ALL ON m5dev.instance_marker,m5dev.a02_marker,m5dev.a02_c_marker,m5dev.a02_l_marker FROM PUBLIC,stdu_runtime,m5dev_fixture;
ALTER TABLE m5dev.draft_version ADD COLUMN margin_profile text NULL CHECK(margin_profile='A03_MARGIN_V1');
ALTER TABLE m5dev.calculation_version ADD COLUMN margin_profile text NULL CHECK(margin_profile='A03_MARGIN_V1');
CREATE FUNCTION m5dev.m_require_profile() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$ BEGIN
 IF NEW.margin_profile IS DISTINCT FROM 'A03_MARGIN_V1' OR NEW.sales_profile IS DISTINCT FROM 'A02_L_V1' OR NEW.composition_profile IS DISTINCT FROM 'A02_C_V1' THEN RAISE EXCEPTION 'A03_LEGACY_WRITE_DENIED';END IF;RETURN NEW;END $$;
CREATE TRIGGER m_profile_required BEFORE INSERT ON m5dev.draft_version FOR EACH ROW EXECUTE FUNCTION m5dev.m_require_profile();
CREATE TRIGGER m_profile_required BEFORE INSERT ON m5dev.calculation_version FOR EACH ROW EXECUTE FUNCTION m5dev.m_require_profile();
DO $$ BEGIN IF EXISTS(SELECT 1 FROM public.permission WHERE code='pricing.margin.decide' OR id='a0300000-0000-4000-8000-000000000001') THEN RAISE EXCEPTION 'A03_PERMISSION_PREIMAGE_MISMATCH';END IF;END $$;
INSERT INTO public.permission(id,code,description) VALUES('a0300000-0000-4000-8000-000000000001','pricing.margin.decide','Decide scoped synthetic A03 margin exception only.');

-- Signed rational output only. Exact integer gcd/div; no decimal approximation.
CREATE FUNCTION m5dev.m_pair(n numeric,d numeric) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE g numeric;BEGIN
 IF n IS NULL OR d IS NULL OR n<>trunc(n) OR d<>trunc(d) OR d<=0 THEN RAISE EXCEPTION 'A03_ARITHMETIC_INVARIANT';END IF;
 g:=gcd(abs(n),d);n:=div(n,g);d:=div(d,g);
 IF length(abs(n)::text)>4096 OR length(d::text)>4096 THEN RAISE EXCEPTION 'A03_ARITHMETIC_LIMIT';END IF;
 RETURN jsonb_build_object('numerator',n::text,'denominator',d::text);
END $$;
CREATE FUNCTION m5dev.m_signed_valid(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE n text;d text;BEGIN
 IF NOT COALESCE(m5dev.a02_object(v,ARRAY['numerator','denominator']) AND jsonb_typeof(v->'numerator')='string' AND jsonb_typeof(v->'denominator')='string',false) THEN RETURN false;END IF;
 n:=v->>'numerator';d:=v->>'denominator';
 RETURN length(regexp_replace(n,'^-','')) BETWEEN 1 AND 4096 AND length(d) BETWEEN 1 AND 4096 AND n~'^(0|-?[1-9][0-9]*)$' AND n!~'[^0-9-]' AND d~'^[1-9][0-9]*$' AND d!~'[^0-9]' AND CASE WHEN n~'^(0|-?[1-9][0-9]*)$' AND d~'^[1-9][0-9]*$' AND length(n)<=4097 AND length(d)<=4096 THEN gcd(abs(n::numeric),d::numeric)=1 ELSE false END;
END $$;
CREATE FUNCTION m5dev.m_op(a jsonb,b jsonb,op text) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE an numeric;ad numeric;bn numeric;bd numeric;BEGIN
 IF NOT COALESCE(m5dev.m_signed_valid(a) AND m5dev.m_signed_valid(b),false) THEN RAISE EXCEPTION 'A03_ARITHMETIC_INVARIANT';END IF;
 an:=(a->>'numerator')::numeric;ad:=(a->>'denominator')::numeric;bn:=(b->>'numerator')::numeric;bd:=(b->>'denominator')::numeric;
 IF op='+' THEN RETURN m5dev.m_pair(an*bd+bn*ad,ad*bd);ELSIF op='-' THEN RETURN m5dev.m_pair(an*bd-bn*ad,ad*bd);ELSIF op='/' AND bn>0 THEN RETURN m5dev.m_pair(an*bd,ad*bn);ELSE RAISE EXCEPTION 'A03_ARITHMETIC_INVARIANT';END IF;
END $$;
CREATE FUNCTION m5dev.m_cmp(a jsonb,b jsonb) RETURNS integer LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE delta numeric;BEGIN IF NOT COALESCE(m5dev.m_signed_valid(a) AND m5dev.m_signed_valid(b),false) THEN RAISE EXCEPTION 'A03_ARITHMETIC_INVARIANT';END IF;
 delta:=(a->>'numerator')::numeric*(b->>'denominator')::numeric-(b->>'numerator')::numeric*(a->>'denominator')::numeric;RETURN CASE WHEN delta<0 THEN -1 WHEN delta>0 THEN 1 ELSE 0 END;END $$;

-- Independently sealed mandatory scopes, not a manager-selected subset.
CREATE TABLE m5dev.fixture_m_scope_set_version(
 id uuid PRIMARY KEY,root_ref uuid NOT NULL,version_no integer NOT NULL CHECK(version_no BETWEEN 1 AND 2147483647),technical_basis_id uuid NOT NULL REFERENCES m5dev.fixture_basis(id),seller_ref uuid NOT NULL,seller_profile_version_id uuid NOT NULL REFERENCES m5dev.fixture_l_seller_profile_version(profile_version_ref),cost_basis_policy_version_id uuid NOT NULL REFERENCES m5dev.fixture_a02_policy(id),composition_plan_id uuid NOT NULL REFERENCES m5dev.fixture_c_plan_version(id),pricing_plan_id uuid NOT NULL REFERENCES m5dev.fixture_l_pricing_plan_version(id),
 valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until)),is_current boolean NOT NULL,
 scope_snapshot jsonb NOT NULL CHECK(jsonb_typeof(scope_snapshot)='object' AND octet_length(scope_snapshot::text)<=524288),scope_digest text NOT NULL CHECK(m5dev.digest_text(scope_digest)),CHECK(valid_from<valid_until),UNIQUE(root_ref,version_no));
CREATE UNIQUE INDEX fixture_m_one_current_scope_set ON m5dev.fixture_m_scope_set_version(technical_basis_id,seller_profile_version_id,cost_basis_policy_version_id,composition_plan_id,pricing_plan_id) WHERE is_current;
CREATE TABLE m5dev.fixture_m_required_scope(scope_set_id uuid NOT NULL REFERENCES m5dev.fixture_m_scope_set_version(id),ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 65),scope_kind text NOT NULL CHECK(scope_kind IN('LINE','SECTION','WHOLE')),scope_ref uuid NOT NULL,sales_line_refs uuid[] NOT NULL CHECK(cardinality(sales_line_refs) BETWEEN 1 AND 32),scope_snapshot jsonb NOT NULL CHECK(jsonb_typeof(scope_snapshot)='object'),PRIMARY KEY(scope_set_id,scope_kind,scope_ref),UNIQUE(scope_set_id,ordinal));
CREATE TABLE m5dev.fixture_m_required_scope_member(scope_set_id uuid NOT NULL,scope_kind text NOT NULL,scope_ref uuid NOT NULL,ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 32),sales_line_ref uuid NOT NULL,PRIMARY KEY(scope_set_id,scope_kind,scope_ref,ordinal),UNIQUE(scope_set_id,scope_kind,scope_ref,sales_line_ref),FOREIGN KEY(scope_set_id,scope_kind,scope_ref) REFERENCES m5dev.fixture_m_required_scope(scope_set_id,scope_kind,scope_ref));
CREATE TABLE m5dev.fixture_m_policy_version(
 id uuid PRIMARY KEY,root_ref uuid NOT NULL,version_no integer NOT NULL CHECK(version_no BETWEEN 1 AND 2147483647),scope_set_id uuid NOT NULL,scope_kind text NOT NULL,scope_ref uuid NOT NULL,
 valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until)),is_current boolean NOT NULL,
 policy_snapshot jsonb NOT NULL CHECK(jsonb_typeof(policy_snapshot)='object' AND octet_length(policy_snapshot::text)<=32768),policy_digest text NOT NULL CHECK(m5dev.digest_text(policy_digest)),CHECK(valid_from<valid_until),UNIQUE(root_ref,version_no),UNIQUE(scope_set_id,scope_kind,scope_ref,id),FOREIGN KEY(scope_set_id,scope_kind,scope_ref) REFERENCES m5dev.fixture_m_required_scope(scope_set_id,scope_kind,scope_ref));
CREATE UNIQUE INDEX fixture_m_one_current_policy ON m5dev.fixture_m_policy_version(scope_set_id,scope_kind,scope_ref) WHERE is_current;
CREATE FUNCTION m5dev.m_scope_key(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$ SELECT COALESCE(v->'scopeKind' IN ('"LINE"','"SECTION"','"WHOLE"') AND m5dev.a02_uuid(v->'scopeRef'),false) $$;
CREATE FUNCTION m5dev.m_source_evidence(v jsonb,vf timestamptz,vu timestamptz) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$ SELECT COALESCE(m5dev.a02_uuid(v->'evidenceRef') AND m5dev.a02_uuid(v->'confirmedBy') AND m5dev.c_stamp(v->'confirmedAt') AND m5dev.a02_stamp(v->'validFrom',vf) AND m5dev.a02_stamp(v->'validUntil',vu) AND vf<vu,false) $$;
CREATE FUNCTION m5dev.m_guard_scope_set() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE ss jsonb:=NEW.scope_snapshot;c m5dev.fixture_c_plan_version%ROWTYPE;l m5dev.fixture_l_pricing_plan_version%ROWTYPE;p m5dev.fixture_l_seller_profile_version%ROWTYPE;s jsonb;all_refs jsonb;expected jsonb;keys jsonb:='[]';whole_count int:=0;prior m5dev.fixture_m_scope_set_version%ROWTYPE;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('A03-SCOPE:'||NEW.root_ref::text,0));
 SELECT * INTO prior FROM m5dev.fixture_m_scope_set_version WHERE root_ref=NEW.root_ref ORDER BY version_no DESC LIMIT 1;
 IF (prior.id IS NULL AND NEW.version_no<>1) OR (prior.id IS NOT NULL AND (NEW.version_no::bigint<>prior.version_no::bigint+1 OR (NEW.technical_basis_id,NEW.seller_ref,NEW.seller_profile_version_id,NEW.cost_basis_policy_version_id,NEW.composition_plan_id,NEW.pricing_plan_id) IS DISTINCT FROM (prior.technical_basis_id,prior.seller_ref,prior.seller_profile_version_id,prior.cost_basis_policy_version_id,prior.composition_plan_id,prior.pricing_plan_id))) THEN RAISE EXCEPTION 'A03_SCOPE_SET_CHAIN';END IF;
 SELECT * INTO STRICT c FROM m5dev.fixture_c_plan_version WHERE id=NEW.composition_plan_id;
 SELECT * INTO STRICT l FROM m5dev.fixture_l_pricing_plan_version WHERE id=NEW.pricing_plan_id;
 SELECT * INTO STRICT p FROM m5dev.fixture_l_seller_profile_version WHERE profile_version_ref=NEW.seller_profile_version_id;
 IF NOT COALESCE(m5dev.a02_object(ss,ARRAY['scopeSetVersionRef','technicalBasisRef','sellerRef','profileVersionRef','costBasisPolicyVersionRef','currency','evidenceRef','confirmedBy','confirmedAt','validFrom','validUntil','requiredScopes']) AND m5dev.m_source_evidence(ss,NEW.valid_from,NEW.valid_until) AND ss->'scopeSetVersionRef'=to_jsonb(NEW.id) AND ss->'technicalBasisRef'=to_jsonb(NEW.technical_basis_id) AND ss->'sellerRef'=to_jsonb(NEW.seller_ref) AND ss->'profileVersionRef'=to_jsonb(NEW.seller_profile_version_id) AND ss->'costBasisPolicyVersionRef'=to_jsonb(NEW.cost_basis_policy_version_id) AND ss->'currency'='"DST"' AND m5dev.c_array(ss->'requiredScopes',1,65) AND NEW.scope_digest=m5dev.c_digest(ss) AND c.template#>>'{coverage,kind}'='EXPLICIT' AND (c.technical_basis_id,c.seller_profile_version_id,c.cost_basis_policy_version_id)=(NEW.technical_basis_id,NEW.seller_profile_version_id,NEW.cost_basis_policy_version_id) AND (l.profile_version_ref,l.composition_plan_id)=(NEW.seller_profile_version_id,NEW.composition_plan_id) AND p.seller_ref=NEW.seller_ref AND p.cost_basis_policy_version_ref=NEW.cost_basis_policy_version_id,false) THEN RAISE EXCEPTION 'A03_SCOPE_SET_SNAPSHOT';END IF;
 SELECT jsonb_agg(x->'salesLineRef' ORDER BY ord) INTO all_refs FROM jsonb_array_elements(c.template#>'{coverage,salesLines}')WITH ORDINALITY a(x,ord);
 FOR s IN SELECT x FROM jsonb_array_elements(ss->'requiredScopes')a(x) LOOP
  IF NOT COALESCE(m5dev.a02_object(s,ARRAY['scopeKind','scopeRef','salesLineRefs']) AND m5dev.m_scope_key(s) AND m5dev.c_refs(s->'salesLineRefs',1,32) AND NOT keys @> jsonb_build_array(jsonb_build_array(s->'scopeKind',s->'scopeRef')),false) THEN RAISE EXCEPTION 'A03_REQUIRED_SCOPE';END IF;
  keys:=keys||jsonb_build_array(jsonb_build_array(s->'scopeKind',s->'scopeRef'));
  IF s->>'scopeKind'='LINE' THEN expected:=CASE WHEN all_refs @> jsonb_build_array(s->'scopeRef') THEN jsonb_build_array(s->'scopeRef') ELSE NULL END;
  ELSIF s->>'scopeKind'='SECTION' THEN SELECT x->'salesLineRefs' INTO expected FROM jsonb_array_elements(c.template#>'{coverage,sections}')a(x) WHERE x->'sectionRef'=s->'scopeRef';
  ELSE whole_count:=whole_count+1;expected:=CASE WHEN whole_count=1 AND NOT all_refs @> jsonb_build_array(s->'scopeRef') AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(c.template#>'{coverage,sections}')a(x) WHERE x->'sectionRef'=s->'scopeRef') THEN all_refs ELSE NULL END;END IF;
  IF expected IS NULL OR s->'salesLineRefs' IS DISTINCT FROM expected THEN RAISE EXCEPTION 'A03_REQUIRED_SCOPE_MEMBERS';END IF;
 END LOOP;RETURN NEW;END $$;
CREATE TRIGGER exact_m_scope_set BEFORE INSERT ON m5dev.fixture_m_scope_set_version FOR EACH ROW EXECUTE FUNCTION m5dev.m_guard_scope_set();
CREATE FUNCTION m5dev.m_project_scope_set() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,m5dev AS $$
BEGIN
 INSERT INTO m5dev.fixture_m_required_scope SELECT NEW.id,ord::int,x->>'scopeKind',(x->>'scopeRef')::uuid,ARRAY(SELECT v::uuid FROM jsonb_array_elements_text(x->'salesLineRefs') WITH ORDINALITY b(v,n) ORDER BY n),x FROM jsonb_array_elements(NEW.scope_snapshot->'requiredScopes') WITH ORDINALITY a(x,ord);
 INSERT INTO m5dev.fixture_m_required_scope_member SELECT q.scope_set_id,q.scope_kind,q.scope_ref,ord::int,v FROM m5dev.fixture_m_required_scope q CROSS JOIN LATERAL unnest(q.sales_line_refs)WITH ORDINALITY a(v,ord) WHERE q.scope_set_id=NEW.id;
 RETURN NEW;END $$;
CREATE TRIGGER m_project_scope_set AFTER INSERT ON m5dev.fixture_m_scope_set_version FOR EACH ROW EXECUTE FUNCTION m5dev.m_project_scope_set();
CREATE FUNCTION m5dev.m_guard_policy() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE v jsonb:=NEW.policy_snapshot;prior m5dev.fixture_m_policy_version%ROWTYPE;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('A03-POLICY:'||NEW.root_ref::text,0));
 SELECT * INTO prior FROM m5dev.fixture_m_policy_version WHERE root_ref=NEW.root_ref ORDER BY version_no DESC LIMIT 1;
 IF (prior.id IS NULL AND NEW.version_no<>1) OR (prior.id IS NOT NULL AND (NEW.version_no::bigint<>prior.version_no::bigint+1 OR (NEW.scope_set_id,NEW.scope_kind,NEW.scope_ref) IS DISTINCT FROM (prior.scope_set_id,prior.scope_kind,prior.scope_ref))) THEN RAISE EXCEPTION 'A03_POLICY_CHAIN';END IF;
 IF NOT COALESCE(m5dev.a02_object(v,ARRAY['scopeKind','scopeRef','policyVersionRef','scopeSetVersionRef','minimumMarginFraction','evidenceRef','confirmedBy','confirmedAt','validFrom','validUntil']) AND m5dev.m_scope_key(v) AND m5dev.m_source_evidence(v,NEW.valid_from,NEW.valid_until) AND v->'scopeKind'=to_jsonb(NEW.scope_kind) AND v->'scopeRef'=to_jsonb(NEW.scope_ref) AND v->'policyVersionRef'=to_jsonb(NEW.id) AND v->'scopeSetVersionRef'=to_jsonb(NEW.scope_set_id) AND m5dev.a02_pair(v->'minimumMarginFraction',true) AND m5dev.a02_pair_cmp(v->'minimumMarginFraction','{"numerator":"1","denominator":"1"}')<0 AND NEW.policy_digest=m5dev.c_digest(v),false) THEN RAISE EXCEPTION 'A03_POLICY_SNAPSHOT';END IF;RETURN NEW;END $$;
CREATE TRIGGER exact_m_policy BEFORE INSERT ON m5dev.fixture_m_policy_version FOR EACH ROW EXECUTE FUNCTION m5dev.m_guard_policy();
CREATE FUNCTION m5dev.m_fixture_mutation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$ BEGIN
 IF current_user='stdu_runtime' OR (to_jsonb(NEW)-'is_current') IS DISTINCT FROM (to_jsonb(OLD)-'is_current') THEN RAISE EXCEPTION 'A03_FIXTURE_IMMUTABLE';END IF;
 IF NOT OLD.is_current AND NEW.is_current THEN RAISE EXCEPTION 'A03_FIXTURE_RETIRED';END IF;RETURN NEW;END $$;
CREATE FUNCTION m5dev.m_scope_projection_complete(ref uuid) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE s jsonb;n int;members int;BEGIN
 SELECT scope_snapshot INTO s FROM m5dev.fixture_m_scope_set_version WHERE id=ref;
 IF s IS NULL THEN RETURN false;END IF;
 n:=jsonb_array_length(s->'requiredScopes');
 SELECT sum(jsonb_array_length(x->'salesLineRefs'))::int INTO members FROM jsonb_array_elements(s->'requiredScopes')a(x);
 RETURN (SELECT count(*) FROM m5dev.fixture_m_required_scope WHERE scope_set_id=ref)=n AND (SELECT count(*) FROM m5dev.fixture_m_required_scope_member WHERE scope_set_id=ref)=members
 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(s->'requiredScopes')WITH ORDINALITY a(x,ord) WHERE NOT EXISTS(SELECT 1 FROM m5dev.fixture_m_required_scope q WHERE q.scope_set_id=ref AND q.ordinal=ord AND q.scope_kind=x->>'scopeKind' AND q.scope_ref::text=x->>'scopeRef' AND q.scope_snapshot=x AND to_jsonb(q.sales_line_refs)=x->'salesLineRefs'))
 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(s->'requiredScopes')a(x) CROSS JOIN LATERAL jsonb_array_elements_text(x->'salesLineRefs')WITH ORDINALITY b(v,ord) WHERE NOT EXISTS(SELECT 1 FROM m5dev.fixture_m_required_scope_member q WHERE q.scope_set_id=ref AND q.scope_kind=x->>'scopeKind' AND q.scope_ref::text=x->>'scopeRef' AND q.ordinal=ord AND q.sales_line_ref::text=v));
END $$;
CREATE TABLE m5dev.m_draft_input(
 draft_id uuid PRIMARY KEY,costing_id uuid NOT NULL,scope_set_id uuid NULL REFERENCES m5dev.fixture_m_scope_set_version(id),
 selection_snapshot jsonb NOT NULL CHECK(jsonb_typeof(selection_snapshot)='object' AND octet_length(selection_snapshot::text)<=2097152),selection_digest text NOT NULL CHECK(m5dev.digest_text(selection_digest)),
 actor_id uuid NOT NULL REFERENCES public.staff_user(id),created_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(created_at)),reason text NOT NULL CHECK(m5dev.reason_text(reason)),
 CHECK((scope_set_id IS NULL AND selection_snapshot->>'kind'='UNKNOWN') OR (scope_set_id IS NOT NULL AND selection_snapshot->>'kind'='SELECTED')),
 UNIQUE(costing_id,draft_id),FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.l_draft_input(costing_id,draft_id));
CREATE UNIQUE INDEX m_unknown_evidence_once ON m5dev.m_draft_input((selection_snapshot->>'evidenceRef')) WHERE scope_set_id IS NULL;
CREATE TABLE m5dev.m_draft_binding(
 draft_id uuid NOT NULL,costing_id uuid NOT NULL,scope_kind text NOT NULL CHECK(scope_kind IN('LINE','SECTION','WHOLE')),scope_ref uuid NOT NULL,policy_version_ref uuid NOT NULL REFERENCES m5dev.fixture_m_policy_version(id),receipt_ref uuid PRIMARY KEY,
 binding_snapshot jsonb NOT NULL CHECK(jsonb_typeof(binding_snapshot)='object' AND octet_length(binding_snapshot::text)<=4096),UNIQUE(draft_id,scope_kind,scope_ref),UNIQUE(draft_id,costing_id,scope_kind,scope_ref,policy_version_ref,receipt_ref),FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.m_draft_input(costing_id,draft_id));
-- Previous P/C/L source authority is rechecked after all margin source locks.
-- The stored selection is not itself current authority. No alternate source.
CREATE FUNCTION m5dev.m_lock_selection(d m5dev.draft_version,set_ref uuid,sel jsonb,decision timestamptz) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE ci m5dev.c_draft_input%ROWTYPE;li m5dev.l_draft_input%ROWTYPE;ss m5dev.fixture_m_scope_set_version%ROWTYPE;p m5dev.fixture_m_policy_version%ROWTYPE;scope_row m5dev.fixture_m_required_scope%ROWTYPE;actual_now timestamptz;policies jsonb:='[]';expected jsonb;binding jsonb;ids jsonb:='[]';i integer:=0;locked_count bigint;BEGIN
 SELECT * INTO STRICT ci FROM m5dev.c_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
 SELECT * INTO STRICT li FROM m5dev.l_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
 IF m5dev.l_locked_pricing(d,ci,li.pricing_plan_id,decision,li.adoption_receipt) IS DISTINCT FROM li.plan_snapshot THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A03_EARLIER_SOURCE_STALE';END IF;
 IF set_ref IS NULL THEN
  IF NOT COALESCE(m5dev.a02_object(sel,ARRAY['kind','reason','evidenceRef']) AND sel->>'kind'='UNKNOWN' AND m5dev.c_reason(sel->'reason') AND m5dev.a02_uuid(sel->'evidenceRef'),false) THEN RAISE EXCEPTION 'A03_UNKNOWN_SELECTION';END IF;RETURN;
 END IF;
 SELECT * INTO STRICT ss FROM m5dev.fixture_m_scope_set_version WHERE id=set_ref FOR SHARE;
 -- Lock the exact selected immutable IDs, not an earlier scan of current
 -- policy rows that could admit a phantom replacement before the final clock.
 IF NOT COALESCE(m5dev.a02_object(sel,ARRAY['kind','scopeSet','policies','bindings']) AND sel->>'kind'='SELECTED' AND m5dev.c_array(sel->'policies',1,65) AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(sel->'policies')a(x) WHERE NOT m5dev.a02_uuid(x->'policyVersionRef')) AND (SELECT count(DISTINCT x->'policyVersionRef') FROM jsonb_array_elements(sel->'policies')a(x))=jsonb_array_length(sel->'policies'),false) THEN RAISE EXCEPTION 'A03_POLICY_SET_MISMATCH';END IF;
 PERFORM 1 FROM m5dev.fixture_m_policy_version WHERE scope_set_id=set_ref AND id IN(SELECT (x->>'policyVersionRef')::uuid FROM jsonb_array_elements(sel->'policies')a(x)) ORDER BY id FOR SHARE;
 GET DIAGNOSTICS locked_count=ROW_COUNT;
 IF locked_count<>jsonb_array_length(sel->'policies') THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A03_POLICY_STALE';END IF;
 -- Common post-lock instant. Recheck all earlier sources again under their
 -- retained locks, then conservatively validate M at the later native clock.
 actual_now:=clock_timestamp();
 IF m5dev.l_locked_pricing(d,ci,li.pricing_plan_id,decision,li.adoption_receipt) IS DISTINCT FROM li.plan_snapshot THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A03_EARLIER_SOURCE_STALE';END IF;
 actual_now:=clock_timestamp();
 IF decision NOT BETWEEN transaction_timestamp() AND actual_now OR decision<d.created_at OR li.kind<>'SELECT_PRICING' OR ci.kind<>'SELECT_PLAN' OR ci.input_snapshot#>>'{coverage,kind}'<>'EXPLICIT' OR (ss.technical_basis_id,ss.seller_ref,ss.seller_profile_version_id,ss.cost_basis_policy_version_id,ss.composition_plan_id,ss.pricing_plan_id) IS DISTINCT FROM (d.technical_basis_ref,d.seller_ref,d.seller_profile_ref,d.cost_basis_policy_ref,ci.plan_id,li.pricing_plan_id) OR NOT ss.is_current OR d.created_at<ss.valid_from OR decision>=ss.valid_until OR actual_now>=ss.valid_until OR (ss.scope_snapshot->>'confirmedAt')::timestamptz>d.created_at THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A03_SCOPE_SET_STALE';END IF;
 IF NOT m5dev.m_scope_projection_complete(set_ref) OR NOT COALESCE(m5dev.a02_object(sel,ARRAY['kind','scopeSet','policies','bindings']) AND sel->>'kind'='SELECTED' AND sel->'scopeSet'=ss.scope_snapshot AND m5dev.c_array(sel->'policies',1,65) AND m5dev.c_array(sel->'bindings',1,65) AND jsonb_array_length(sel->'bindings')=jsonb_array_length(ss.scope_snapshot->'requiredScopes'),false) THEN RAISE EXCEPTION 'A03_SELECTION_SCOPE';END IF;
 FOR scope_row IN SELECT * FROM m5dev.fixture_m_required_scope WHERE scope_set_id=set_ref ORDER BY ordinal LOOP
  SELECT * INTO p FROM m5dev.fixture_m_policy_version WHERE id=(sel->'policies'->i->>'policyVersionRef')::uuid AND scope_set_id=set_ref AND scope_kind=scope_row.scope_kind AND scope_ref=scope_row.scope_ref AND is_current;
  IF p.id IS NULL OR d.created_at<p.valid_from OR decision>=p.valid_until OR actual_now>=p.valid_until OR (p.policy_snapshot->>'confirmedAt')::timestamptz>d.created_at THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A03_POLICY_STALE';END IF;
  binding:=sel->'bindings'->i;
  IF NOT COALESCE(m5dev.a02_object(binding,ARRAY['scopeKind','scopeRef','policyVersionRef','draftVersionRef','receiptRef','evidenceRef','confirmedBy','confirmedAt','reason']) AND m5dev.a02_uuid(binding->'receiptRef') AND m5dev.c_reason(binding->'reason') AND binding->'scopeKind'=to_jsonb(scope_row.scope_kind) AND binding->'scopeRef'=to_jsonb(scope_row.scope_ref) AND binding->'policyVersionRef'=to_jsonb(p.id) AND binding->'draftVersionRef'=to_jsonb(d.id) AND binding->'evidenceRef'=p.policy_snapshot->'evidenceRef' AND binding->'confirmedBy'=to_jsonb(d.created_by) AND m5dev.a02_stamp(binding->'confirmedAt',d.created_at) AND NOT ids @> jsonb_build_array(binding->'receiptRef'),false) THEN RAISE EXCEPTION 'A03_BINDING_SNAPSHOT';END IF;
  ids:=ids||jsonb_build_array(binding->'receiptRef');policies:=policies||jsonb_build_array(p.policy_snapshot);i:=i+1;
 END LOOP;
 IF sel->'policies' IS DISTINCT FROM policies THEN RAISE EXCEPTION 'A03_POLICY_SET_MISMATCH';END IF;
END $$;
CREATE FUNCTION m5dev.m_guard_draft_input() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.draft_version%ROWTYPE;BEGIN
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=NEW.draft_id AND costing_id=NEW.costing_id;
 PERFORM 1 FROM m5dev.costing_root WHERE id=NEW.costing_id FOR UPDATE;
 IF d.margin_profile IS DISTINCT FROM 'A03_MARGIN_V1' OR NEW.actor_id IS DISTINCT FROM d.created_by OR NEW.created_at IS DISTINCT FROM d.created_at OR NEW.selection_digest IS DISTINCT FROM m5dev.c_digest(NEW.selection_snapshot) OR EXISTS(SELECT 1 FROM m5dev.command_receipt WHERE result_draft_id=d.id) OR NOT EXISTS(SELECT 1 FROM m5dev.costing_root r WHERE r.id=d.costing_id AND ((d.no=1 AND r.version=1 AND r.current_draft_id=d.id) OR (d.no>1 AND r.version::bigint+1=d.effective_root_version AND r.current_draft_id=d.parent_draft_id))) THEN RAISE EXCEPTION 'A03_DRAFT_INTENT_CONFLICT';END IF;
 IF (d.no=1 AND (NEW.scope_set_id IS NOT NULL OR NEW.reason<>'NOT_SELECTED')) OR (NEW.scope_set_id IS NULL AND NEW.selection_snapshot->>'reason' IS DISTINCT FROM NEW.reason) THEN RAISE EXCEPTION 'A03_INITIAL_INTENT';END IF;
 PERFORM m5dev.m_lock_selection(d,NEW.scope_set_id,NEW.selection_snapshot,NEW.created_at);RETURN NEW;END $$;
CREATE TRIGGER exact_m_draft_input BEFORE INSERT ON m5dev.m_draft_input FOR EACH ROW EXECUTE FUNCTION m5dev.m_guard_draft_input();
CREATE FUNCTION m5dev.m_project_draft() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,m5dev AS $$ BEGIN
 IF NEW.scope_set_id IS NOT NULL THEN INSERT INTO m5dev.m_draft_binding SELECT NEW.draft_id,NEW.costing_id,x->>'scopeKind',(x->>'scopeRef')::uuid,(x->>'policyVersionRef')::uuid,(x->>'receiptRef')::uuid,x FROM jsonb_array_elements(NEW.selection_snapshot->'bindings')a(x);END IF;RETURN NEW;END $$;
CREATE TRIGGER m_project_draft AFTER INSERT ON m5dev.m_draft_input FOR EACH ROW EXECUTE FUNCTION m5dev.m_project_draft();
CREATE FUNCTION m5dev.m_draft_projection_complete(ref uuid) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE di m5dev.m_draft_input%ROWTYPE;BEGIN
 SELECT * INTO di FROM m5dev.m_draft_input WHERE draft_id=ref;
 IF di.draft_id IS NULL THEN RETURN false;END IF;
 IF di.scope_set_id IS NULL THEN RETURN (SELECT count(*) FROM m5dev.m_draft_binding WHERE draft_id=ref)=0;END IF;
 RETURN m5dev.m_scope_projection_complete(di.scope_set_id) AND (SELECT count(*) FROM m5dev.m_draft_binding WHERE draft_id=ref)=jsonb_array_length(di.selection_snapshot->'bindings') AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(di.selection_snapshot->'bindings')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.m_draft_binding q WHERE q.draft_id=ref AND q.costing_id=di.costing_id AND q.scope_kind=x->>'scopeKind' AND q.scope_ref::text=x->>'scopeRef' AND q.policy_version_ref::text=x->>'policyVersionRef' AND q.receipt_ref::text=x->>'receiptRef' AND q.binding_snapshot=x));
END $$;
-- A03 arithmetic is independently checked from native already verified
-- allocated C and rounded L baseMinor. No new pricing or rounding.
CREATE FUNCTION m5dev.m_expected_checks(c m5dev.calculation_version,lr m5dev.l_calculation_result,mi m5dev.m_draft_input,check_refs jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE s jsonb;v jsonb;b jsonb;cr jsonb;i int:=0;ids jsonb:='[]';line_ref text;line jsonb;cost jsonb;n jsonb;profit jsonb;actual_margin jsonb;actual_markup jsonb;minor numeric;scale int;aggregate jsonb;state text;snapshot jsonb;checks jsonb:='[]';BEGIN
 IF mi.scope_set_id IS NULL OR lr.state<>'CALCULATED' THEN IF check_refs IS DISTINCT FROM '[]'::jsonb THEN RAISE EXCEPTION 'A03_CHECKS_INCOMPLETE';END IF;RETURN checks;END IF;
 IF NOT COALESCE(m5dev.c_array(check_refs,1,65) AND jsonb_array_length(check_refs)=jsonb_array_length(mi.selection_snapshot#>'{scopeSet,requiredScopes}'),false) THEN RAISE EXCEPTION 'A03_CHECK_SCOPE_SET';END IF;
 scale:=(lr.result_snapshot#>>'{scope,moneyScale}')::int;
 IF scale IS NULL OR scale NOT BETWEEN 0 AND 64 THEN RAISE EXCEPTION 'A03_MONEY_SCALE';END IF;
 FOR s IN SELECT x FROM jsonb_array_elements(mi.selection_snapshot#>'{scopeSet,requiredScopes}')a(x) LOOP
  v:=mi.selection_snapshot->'policies'->i;b:=mi.selection_snapshot->'bindings'->i;cr:=check_refs->i;
  IF NOT COALESCE(m5dev.a02_object(cr,ARRAY['scopeKind','scopeRef','checkRef']) AND m5dev.a02_uuid(cr->'checkRef') AND cr->'scopeKind'=s->'scopeKind' AND cr->'scopeRef'=s->'scopeRef' AND NOT ids @> jsonb_build_array(cr->'checkRef'),false) THEN RAISE EXCEPTION 'A03_CHECK_SCOPE_SET';END IF;
  ids:=ids||jsonb_build_array(cr->'checkRef');cost:='{"numerator":"0","denominator":"1"}'::jsonb;minor:=0;
  FOR line_ref IN SELECT value FROM jsonb_array_elements_text(s->'salesLineRefs') LOOP
   SELECT line_snapshot INTO STRICT line FROM m5dev.l_calculation_line WHERE calculation_id=c.id AND costing_id=c.costing_id AND draft_id=c.draft_id AND sales_line_ref=line_ref::uuid;
   IF NOT COALESCE(line->>'state'='CALCULATED' AND m5dev.a02_pair(line->'exactCost',true) AND jsonb_typeof(line#>'{pricing,money,baseMinor}')='string' AND line#>>'{pricing,money,baseMinor}'~'^(0|[1-9][0-9]*)$' AND length(line#>>'{pricing,money,baseMinor}')<=4096,false) THEN RAISE EXCEPTION 'A03_LINE_NOT_CALCULATED';END IF;
   cost:=m5dev.m_op(cost,line->'exactCost','+');minor:=minor+(line#>>'{pricing,money,baseMinor}')::numeric;
   IF length(minor::text)>4096 THEN RAISE EXCEPTION 'A03_ARITHMETIC_LIMIT';END IF;
  END LOOP;
  IF s->>'scopeKind'='WHOLE' THEN aggregate:=lr.result_snapshot->'scope';
  ELSIF s->>'scopeKind'='SECTION' THEN SELECT view_snapshot INTO STRICT aggregate FROM m5dev.l_calculation_view WHERE calculation_id=c.id AND kind='SECTION' AND view_ref=(s->>'scopeRef')::uuid;
  ELSE aggregate:=NULL;END IF;
  IF s->>'scopeKind'<>'LINE' AND (aggregate IS NULL OR aggregate->'exactCost' IS DISTINCT FROM cost OR aggregate#>>'{money,baseMinor}' IS DISTINCT FROM minor::text) THEN RAISE EXCEPTION 'A03_SCOPE_TOTAL_MISMATCH';END IF;
  n:=m5dev.m_pair(minor,('1'||repeat('0',scale))::numeric);profit:=m5dev.m_op(n,cost,'-');actual_margin:=CASE WHEN n->>'numerator'='0' THEN NULL ELSE m5dev.m_op(profit,n,'/') END;actual_markup:=CASE WHEN cost->>'numerator'='0' THEN NULL ELSE m5dev.m_op(profit,cost,'/') END;
  state:=CASE WHEN actual_margin IS NULL THEN 'UNDEFINED' WHEN m5dev.m_cmp(actual_margin,v->'minimumMarginFraction')>=0 THEN 'PASS' ELSE 'BELOW_THRESHOLD' END;
  snapshot:=jsonb_build_object('checkRef',cr->'checkRef','calculationVersionRef',c.id,'algorithmVersion','A03_MARGIN_CONTROL_RATIONAL_V1','calculatedAt',m5dev.utc_text(c.created_at),'salesInputDigest',lr.input_digest,'policySelectionDigest',mi.selection_digest,'scopeSetVersionRef',mi.scope_set_id,'scopeKind',s->'scopeKind','scopeRef',s->'scopeRef','salesLineRefs',s->'salesLineRefs','policyVersionRef',v->'policyVersionRef','bindingReceiptRef',b->'receiptRef','currency','DST','costBasisPolicyVersionRef',lr.result_snapshot#>'{scope,costBasisPolicyVersionRef}','profileVersionRef',lr.result_snapshot#>'{scope,profileVersionRef}','moneyScale',scale,'cost',cost,'netRevenue',n,'profit',profit,'actualMargin',actual_margin,'actualMarkup',actual_markup,'minimumMarginFraction',v->'minimumMarginFraction','state',state);
  checks:=checks||jsonb_build_array(snapshot||jsonb_build_object('checkDigest',m5dev.c_digest(snapshot)));i:=i+1;
 END LOOP;RETURN checks;END $$;
-- Only valid immutable native decisions can enter this expected projection.
-- Stale or conflicting observations are fail-closed read overlays; never a
-- persisted successful new decision. Exact pure check/state order preserved.
CREATE FUNCTION m5dev.m_expected_assessment(calc_ref uuid,l_result jsonb,sel jsonb,checks jsonb,decisions jsonb,at_time timestamptz) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE issues jsonb:=l_result->'issues';applicable jsonb:='[]';c jsonb;d jsonb;state text;undef boolean:=false;below boolean:=false;BEGIN
 IF NOT m5dev.c_array(checks,0,65) OR NOT m5dev.c_array(decisions,0,65) OR NOT m5dev.c_array(issues,0,65536) THEN RAISE EXCEPTION 'A03_ASSESSMENT_SHAPE';END IF;
 IF sel->>'kind'='UNKNOWN' THEN issues:=issues||jsonb_build_array(jsonb_build_object('code','MARGIN_POLICY_UNRESOLVED','affectedRef',calc_ref));END IF;
 FOR c IN SELECT x FROM jsonb_array_elements(checks)a(x) LOOP
  SELECT x INTO d FROM jsonb_array_elements(decisions)a(x) WHERE x->'checkRef'=c->'checkRef';
  IF d IS NOT NULL THEN applicable:=applicable||jsonb_build_array(d->'decisionRef');END IF;
  IF c->>'state'='UNDEFINED' THEN undef:=true;issues:=issues||jsonb_build_array(jsonb_build_object('code','MARGIN_UNDEFINED','affectedRef',c->'checkRef'));
  ELSIF c->>'state'='BELOW_THRESHOLD' AND (d IS NULL OR d->>'outcome'<>'APPROVE') THEN below:=true;issues:=issues||jsonb_build_array(jsonb_build_object('code','MARGIN_EXCEPTION_REQUIRED','affectedRef',c->'checkRef'));END IF;
 END LOOP;
 IF jsonb_array_length(applicable)<>jsonb_array_length(decisions) THEN RAISE EXCEPTION 'A03_DECISION_PROJECTION_CONFLICT';END IF;
 state:=CASE WHEN l_result->>'state'<>'CALCULATED' THEN 'INCOMPLETE' WHEN sel->>'kind'='UNKNOWN' THEN 'MARGIN_POLICY_UNRESOLVED' WHEN undef THEN 'MARGIN_UNDEFINED' WHEN below THEN 'NEEDS_MARGIN_DECISION' ELSE 'MARGIN_CONTROL_SATISFIED' END;
 RETURN jsonb_build_object('assessedAt',m5dev.utc_text(at_time),'state',state,'marginControlSatisfied',state='MARGIN_CONTROL_SATISFIED','applicableDecisionRefs',applicable,'issues',issues);
END $$;
CREATE TABLE m5dev.m_calculation_result(
 calculation_id uuid PRIMARY KEY,costing_id uuid NOT NULL,draft_id uuid NOT NULL,algorithm_version text NOT NULL CHECK(algorithm_version='A03_MARGIN_CONTROL_RATIONAL_V1'),selection_digest text NOT NULL CHECK(m5dev.digest_text(selection_digest)),
 initial_input_digest text NOT NULL CHECK(m5dev.digest_text(initial_input_digest)),initial_input_snapshot jsonb NOT NULL CHECK(jsonb_typeof(initial_input_snapshot)='object' AND octet_length(initial_input_snapshot::text)<=8388608),initial_result_snapshot jsonb NOT NULL CHECK(jsonb_typeof(initial_result_snapshot)='object' AND octet_length(initial_result_snapshot::text)<=8388608),
 UNIQUE(calculation_id,costing_id,draft_id),FOREIGN KEY(calculation_id,costing_id,draft_id) REFERENCES m5dev.l_calculation_result(calculation_id,costing_id,draft_id),FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.m_draft_input(costing_id,draft_id));
CREATE TABLE m5dev.m_check(
 id uuid PRIMARY KEY,calculation_id uuid NOT NULL,costing_id uuid NOT NULL,draft_id uuid NOT NULL,scope_kind text NOT NULL CHECK(scope_kind IN('LINE','SECTION','WHOLE')),scope_ref uuid NOT NULL,policy_version_ref uuid NOT NULL,binding_receipt_ref uuid NOT NULL,check_digest text NOT NULL CHECK(m5dev.digest_text(check_digest)),check_snapshot jsonb NOT NULL CHECK(jsonb_typeof(check_snapshot)='object' AND octet_length(check_snapshot::text)<=131072),
 UNIQUE(calculation_id,scope_kind,scope_ref),UNIQUE(calculation_id,costing_id,draft_id,id,policy_version_ref,check_digest),FOREIGN KEY(calculation_id,costing_id,draft_id) REFERENCES m5dev.m_calculation_result(calculation_id,costing_id,draft_id),FOREIGN KEY(draft_id,costing_id,scope_kind,scope_ref,policy_version_ref,binding_receipt_ref) REFERENCES m5dev.m_draft_binding(draft_id,costing_id,scope_kind,scope_ref,policy_version_ref,receipt_ref));
CREATE FUNCTION m5dev.m_guard_calculation_result() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE c m5dev.calculation_version%ROWTYPE;d m5dev.draft_version%ROWTYPE;mi m5dev.m_draft_input%ROWTYPE;lr m5dev.l_calculation_result%ROWTYPE;check_refs jsonb;expected_input jsonb;checks jsonb;assessment jsonb;expected_result jsonb;BEGIN
 SELECT * INTO STRICT c FROM m5dev.calculation_version WHERE id=NEW.calculation_id AND costing_id=NEW.costing_id AND draft_id=NEW.draft_id;
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=c.draft_id AND costing_id=c.costing_id;
 SELECT * INTO STRICT mi FROM m5dev.m_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
 SELECT * INTO STRICT lr FROM m5dev.l_calculation_result WHERE calculation_id=c.id AND costing_id=c.costing_id AND draft_id=c.draft_id;
 PERFORM 1 FROM m5dev.costing_root WHERE id=c.costing_id FOR UPDATE;
 IF c.margin_profile IS DISTINCT FROM 'A03_MARGIN_V1' OR d.margin_profile IS DISTINCT FROM 'A03_MARGIN_V1' OR NEW.selection_digest IS DISTINCT FROM mi.selection_digest OR NOT m5dev.m_draft_projection_complete(d.id) OR NOT m5dev.l_calc_projection_complete(c.id) OR NOT EXISTS(SELECT 1 FROM m5dev.costing_root r WHERE r.id=c.costing_id AND r.version::bigint+1=c.root_generation AND r.current_draft_id=d.id) THEN RAISE EXCEPTION 'A03_CALCULATION_LINK';END IF;
 PERFORM m5dev.m_lock_selection(d,mi.scope_set_id,mi.selection_snapshot,c.created_at);
 check_refs:=NEW.initial_input_snapshot->'checkRefs';
 expected_input:=jsonb_build_object('kind','A03_MARGIN_CONTROL_ONLY_V1','calculationVersionRef',c.id,'calculatedAt',m5dev.utc_text(c.created_at),'assessedAt',m5dev.utc_text(c.created_at),'sales',lr.input_snapshot,'policySelection',mi.selection_snapshot,'checkRefs',check_refs,'decisions','[]'::jsonb);
 IF NEW.initial_input_snapshot IS DISTINCT FROM expected_input OR NEW.initial_input_digest IS DISTINCT FROM m5dev.c_digest(expected_input) OR lr.input_digest IS DISTINCT FROM m5dev.c_digest(lr.input_snapshot) THEN RAISE EXCEPTION 'A03_CALCULATION_INPUT';END IF;
 checks:=m5dev.m_expected_checks(c,lr,mi,check_refs);
 assessment:=m5dev.m_expected_assessment(c.id,lr.result_snapshot,mi.selection_snapshot,checks,'[]'::jsonb,c.created_at);
 expected_result:=jsonb_build_object('kind','A03_MARGIN_CONTROL_ONLY_V1','algorithmVersion','A03_MARGIN_CONTROL_RATIONAL_V1','calculationVersionRef',c.id,'salesResult',lr.result_snapshot,'policySelection',mi.selection_snapshot,'checks',checks,'decisions','[]'::jsonb,'assessment',assessment);
 IF NEW.initial_result_snapshot IS DISTINCT FROM expected_result THEN RAISE EXCEPTION 'A03_CALCULATION_RESULT_MISMATCH';END IF;RETURN NEW;END $$;
CREATE TRIGGER exact_m_calculation_result BEFORE INSERT ON m5dev.m_calculation_result FOR EACH ROW EXECUTE FUNCTION m5dev.m_guard_calculation_result();
CREATE FUNCTION m5dev.m_project_checks() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,m5dev AS $$ BEGIN
 INSERT INTO m5dev.m_check SELECT (x->>'checkRef')::uuid,NEW.calculation_id,NEW.costing_id,NEW.draft_id,x->>'scopeKind',(x->>'scopeRef')::uuid,(x->>'policyVersionRef')::uuid,(x->>'bindingReceiptRef')::uuid,x->>'checkDigest',x FROM jsonb_array_elements(NEW.initial_result_snapshot->'checks')a(x);RETURN NEW;END $$;
CREATE TRIGGER m_project_checks AFTER INSERT ON m5dev.m_calculation_result FOR EACH ROW EXECUTE FUNCTION m5dev.m_project_checks();
CREATE FUNCTION m5dev.m_calc_projection_complete(ref uuid) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE mr m5dev.m_calculation_result%ROWTYPE;BEGIN SELECT * INTO mr FROM m5dev.m_calculation_result WHERE calculation_id=ref;IF mr.calculation_id IS NULL THEN RETURN false;END IF;
 RETURN m5dev.m_draft_projection_complete(mr.draft_id) AND (SELECT count(*) FROM m5dev.m_check WHERE calculation_id=ref)=jsonb_array_length(mr.initial_result_snapshot->'checks') AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(mr.initial_result_snapshot->'checks')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.m_check q WHERE q.calculation_id=ref AND q.costing_id=mr.costing_id AND q.draft_id=mr.draft_id AND q.id::text=x->>'checkRef' AND q.scope_kind=x->>'scopeKind' AND q.scope_ref::text=x->>'scopeRef' AND q.policy_version_ref::text=x->>'policyVersionRef' AND q.binding_receipt_ref::text=x->>'bindingReceiptRef' AND q.check_digest=x->>'checkDigest' AND q.check_snapshot=x));
END $$;
-- Separate immutable exception and compact assessment histories. No repeated
-- L money snapshot in a decision history row; no decision modifies a calc.
CREATE TABLE m5dev.m_decision(
 id uuid PRIMARY KEY,costing_id uuid NOT NULL,draft_id uuid NOT NULL,calculation_id uuid NOT NULL,check_id uuid NOT NULL UNIQUE,policy_version_ref uuid NOT NULL,check_digest text NOT NULL CHECK(m5dev.digest_text(check_digest)),
 root_generation integer NOT NULL CHECK(root_generation BETWEEN 3 AND 2147483647),previous_assessment_id uuid NOT NULL,outcome text NOT NULL CHECK(outcome IN('APPROVE','REJECT')),reason text NOT NULL CHECK(m5dev.reason_text(reason)),decided_by uuid NOT NULL REFERENCES public.staff_user(id),decided_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(decided_at)),
 UNIQUE(costing_id,root_generation),UNIQUE(id,costing_id,draft_id,calculation_id,root_generation),UNIQUE(id,costing_id,draft_id,calculation_id,check_id,root_generation),FOREIGN KEY(calculation_id,costing_id,draft_id,check_id,policy_version_ref,check_digest) REFERENCES m5dev.m_check(calculation_id,costing_id,draft_id,id,policy_version_ref,check_digest));
CREATE TABLE m5dev.m_assessment(
 id uuid PRIMARY KEY,costing_id uuid NOT NULL,draft_id uuid NOT NULL,calculation_id uuid NOT NULL,ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 66),parent_assessment_id uuid NULL,root_generation integer NOT NULL CHECK(root_generation BETWEEN 2 AND 2147483647),trigger_decision_id uuid NULL UNIQUE,assessed_by uuid NOT NULL REFERENCES public.staff_user(id),assessed_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(assessed_at)),
 decision_refs uuid[] NOT NULL CHECK(cardinality(decision_refs)=ordinal-1 AND array_position(decision_refs,NULL) IS NULL),assessment_input_digest text NOT NULL CHECK(m5dev.digest_text(assessment_input_digest)),assessment_snapshot jsonb NOT NULL CHECK(jsonb_typeof(assessment_snapshot)='object' AND octet_length(assessment_snapshot::text)<=2097152),
 CHECK((ordinal=1)=(parent_assessment_id IS NULL) AND (ordinal=1)=(trigger_decision_id IS NULL)),UNIQUE(calculation_id,ordinal),UNIQUE(costing_id,root_generation),UNIQUE(calculation_id,costing_id,draft_id,id),UNIQUE(costing_id,draft_id,calculation_id,id,root_generation),
 FOREIGN KEY(calculation_id,costing_id,draft_id) REFERENCES m5dev.m_calculation_result(calculation_id,costing_id,draft_id),FOREIGN KEY(calculation_id,costing_id,draft_id,parent_assessment_id) REFERENCES m5dev.m_assessment(calculation_id,costing_id,draft_id,id),FOREIGN KEY(trigger_decision_id,costing_id,draft_id,calculation_id,root_generation) REFERENCES m5dev.m_decision(id,costing_id,draft_id,calculation_id,root_generation));
ALTER TABLE m5dev.m_decision ADD CONSTRAINT m_decision_parent_assessment FOREIGN KEY(calculation_id,costing_id,draft_id,previous_assessment_id) REFERENCES m5dev.m_assessment(calculation_id,costing_id,draft_id,id);
-- Old immutable calc.root_generation remains provenance; a distinct exact
-- assessment pointer now controls current decision-generation OCC.
ALTER TABLE m5dev.costing_root DROP CONSTRAINT a02_root_exact_calculation_pointer;
ALTER TABLE m5dev.costing_root ADD CONSTRAINT m_root_exact_calculation_pointer FOREIGN KEY(id,current_draft_id,current_calculation_id) REFERENCES m5dev.calculation_version(costing_id,draft_id,id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE m5dev.costing_root ADD COLUMN current_margin_assessment_id uuid NULL;
ALTER TABLE m5dev.costing_root ADD CONSTRAINT m_root_exact_assessment_pointer FOREIGN KEY(id,current_draft_id,current_calculation_id,current_margin_assessment_id,version) REFERENCES m5dev.m_assessment(costing_id,draft_id,calculation_id,id,root_generation) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE m5dev.costing_root ADD CHECK(current_margin_assessment_id IS NULL OR current_calculation_id IS NOT NULL);
CREATE FUNCTION m5dev.m_decision_snapshot(v m5dev.m_decision) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$ SELECT jsonb_build_object('decisionRef',v.id,'checkRef',v.check_id,'calculationVersionRef',v.calculation_id,'policyVersionRef',v.policy_version_ref,'checkDigest',v.check_digest,'outcome',v.outcome,'reason',v.reason,'decidedBy',v.decided_by,'decidedAt',m5dev.utc_text(v.decided_at)) $$;
-- Native defense in depth: a persisted actor may not be an arbitrary staff
-- UUID. Actual session/authVersion/CSRF authentication is still the service's
-- responsibility, not inferable from a database role. Keep native auth lock
-- order before root, fail rather than deadlock with a concurrent auth writer.
CREATE FUNCTION m5dev.m_decider_allowed(actor_ref uuid,root_ref uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE inquiry_ref uuid;codes text[];BEGIN
 SELECT inquiry_id INTO STRICT inquiry_ref FROM m5dev.costing_root WHERE id=root_ref;
 PERFORM 1 FROM public.staff_user WHERE id=actor_ref FOR SHARE NOWAIT;
 PERFORM 1 FROM public.role r JOIN public.user_role u ON u.role_id=r.id AND u.staff_user_id=actor_ref ORDER BY r.id FOR SHARE OF r NOWAIT;
 PERFORM 1 FROM public.inquiry WHERE id=inquiry_ref FOR SHARE NOWAIT;
 IF NOT EXISTS(SELECT 1 FROM public.staff_user WHERE id=actor_ref AND state='ACTIVE' AND NOT password_change_required) THEN RAISE EXCEPTION 'A03_DECIDER_FORBIDDEN';END IF;
 SELECT COALESCE(array_agg(DISTINCT p.code::text),'{}'::text[]) INTO codes FROM public.user_role u JOIN public.role r ON r.id=u.role_id AND r.state='ACTIVE' JOIN public.role_permission q ON q.role_id=r.id JOIN public.permission p ON p.id=q.permission_id WHERE u.staff_user_id=actor_ref;
 IF NOT codes @> ARRAY['pricing.margin.decide','pricing.costings.read','suppliers.read','suppliers.offers.read','catalog.products.read','catalog.references.read','sellers.read']::text[] OR NOT EXISTS(SELECT 1 FROM public.inquiry i WHERE i.id=inquiry_ref AND ('inquiries.read_all'=ANY(codes) OR ('inquiries.read_assigned'=ANY(codes) AND (i.assigned_manager_user_id=actor_ref OR i.assigned_engineer_user_id=actor_ref)))) THEN RAISE EXCEPTION 'A03_DECIDER_FORBIDDEN';END IF;
 EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A03_DECIDER_AUTHORITY_CONFLICT';END $$;
CREATE FUNCTION m5dev.m_guard_decision() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE r m5dev.costing_root%ROWTYPE;c m5dev.calculation_version%ROWTYPE;d m5dev.draft_version%ROWTYPE;mi m5dev.m_draft_input%ROWTYPE;k m5dev.m_check%ROWTYPE;a m5dev.m_assessment%ROWTYPE;BEGIN
 PERFORM m5dev.m_decider_allowed(NEW.decided_by,NEW.costing_id);
 SELECT * INTO STRICT r FROM m5dev.costing_root WHERE id=NEW.costing_id FOR UPDATE;
 SELECT * INTO STRICT c FROM m5dev.calculation_version WHERE id=NEW.calculation_id AND costing_id=r.id AND draft_id=NEW.draft_id;
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=c.draft_id AND costing_id=r.id;
 SELECT * INTO STRICT mi FROM m5dev.m_draft_input WHERE draft_id=d.id AND costing_id=r.id;
 SELECT * INTO STRICT k FROM m5dev.m_check WHERE id=NEW.check_id AND calculation_id=c.id AND costing_id=r.id AND draft_id=d.id;
 SELECT * INTO STRICT a FROM m5dev.m_assessment WHERE id=NEW.previous_assessment_id AND calculation_id=c.id AND costing_id=r.id AND draft_id=d.id;
 IF c.margin_profile IS DISTINCT FROM 'A03_MARGIN_V1' OR k.check_snapshot->>'state'<>'BELOW_THRESHOLD' OR NEW.policy_version_ref IS DISTINCT FROM k.policy_version_ref OR NEW.check_digest IS DISTINCT FROM k.check_digest OR r.current_draft_id IS DISTINCT FROM d.id OR r.current_calculation_id IS DISTINCT FROM c.id OR r.current_margin_assessment_id IS DISTINCT FROM a.id OR r.version IS DISTINCT FROM a.root_generation OR NEW.root_generation::bigint<>r.version::bigint+1 OR NEW.decided_at<c.created_at OR NEW.decided_at<a.assessed_at OR NOT m5dev.m_calc_projection_complete(c.id) OR EXISTS(SELECT 1 FROM m5dev.m_decision WHERE check_id=k.id) THEN RAISE EXCEPTION 'A03_DECISION_CONFLICT';END IF;
 PERFORM m5dev.m_lock_selection(d,mi.scope_set_id,mi.selection_snapshot,NEW.decided_at);RETURN NEW;END $$;
CREATE TRIGGER exact_m_decision BEFORE INSERT ON m5dev.m_decision FOR EACH ROW EXECUTE FUNCTION m5dev.m_guard_decision();
CREATE FUNCTION m5dev.m_guard_assessment() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE r m5dev.costing_root%ROWTYPE;c m5dev.calculation_version%ROWTYPE;d m5dev.draft_version%ROWTYPE;mi m5dev.m_draft_input%ROWTYPE;mr m5dev.m_calculation_result%ROWTYPE;prev m5dev.m_assessment%ROWTYPE;dec m5dev.m_decision%ROWTYPE;decisions jsonb;refs uuid[];expected_input jsonb;expected_assessment jsonb;BEGIN
 SELECT * INTO STRICT r FROM m5dev.costing_root WHERE id=NEW.costing_id FOR UPDATE;
 SELECT * INTO STRICT c FROM m5dev.calculation_version WHERE id=NEW.calculation_id AND costing_id=r.id AND draft_id=NEW.draft_id;
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=c.draft_id AND costing_id=r.id;
 SELECT * INTO STRICT mi FROM m5dev.m_draft_input WHERE draft_id=d.id AND costing_id=r.id;
 SELECT * INTO STRICT mr FROM m5dev.m_calculation_result WHERE calculation_id=c.id AND costing_id=r.id AND draft_id=d.id;
 IF c.margin_profile IS DISTINCT FROM 'A03_MARGIN_V1' OR r.current_draft_id IS DISTINCT FROM d.id OR NEW.root_generation::bigint<>r.version::bigint+1 OR NOT m5dev.m_calc_projection_complete(c.id) THEN RAISE EXCEPTION 'A03_ASSESSMENT_LINK';END IF;
 IF NEW.ordinal=1 THEN
  IF c.root_generation IS DISTINCT FROM NEW.root_generation OR r.current_calculation_id IS NOT DISTINCT FROM c.id OR NEW.assessed_by IS DISTINCT FROM c.created_by OR NEW.assessed_at IS DISTINCT FROM c.created_at THEN RAISE EXCEPTION 'A03_INITIAL_ASSESSMENT';END IF;
 ELSE
  SELECT * INTO STRICT prev FROM m5dev.m_assessment WHERE id=NEW.parent_assessment_id AND calculation_id=c.id AND costing_id=r.id AND draft_id=d.id;
  SELECT * INTO STRICT dec FROM m5dev.m_decision WHERE id=NEW.trigger_decision_id AND calculation_id=c.id AND costing_id=r.id AND draft_id=d.id;
  IF r.current_calculation_id IS DISTINCT FROM c.id OR r.current_margin_assessment_id IS DISTINCT FROM prev.id OR r.version IS DISTINCT FROM prev.root_generation OR NEW.ordinal<>prev.ordinal+1 OR dec.previous_assessment_id IS DISTINCT FROM prev.id OR dec.root_generation IS DISTINCT FROM NEW.root_generation OR NEW.assessed_by IS DISTINCT FROM dec.decided_by OR NEW.assessed_at IS DISTINCT FROM dec.decided_at THEN RAISE EXCEPTION 'A03_ASSESSMENT_CHAIN';END IF;
 END IF;
 SELECT COALESCE(jsonb_agg(m5dev.m_decision_snapshot(q) ORDER BY q.root_generation),'[]'),COALESCE(array_agg(q.id ORDER BY q.root_generation),'{}'::uuid[]) INTO decisions,refs FROM m5dev.m_decision q WHERE q.calculation_id=c.id;
 IF NEW.decision_refs IS DISTINCT FROM refs OR cardinality(refs)<>NEW.ordinal-1 OR (NEW.ordinal>1 AND (refs[cardinality(refs)] IS DISTINCT FROM dec.id OR refs[1:cardinality(refs)-1] IS DISTINCT FROM prev.decision_refs)) THEN RAISE EXCEPTION 'A03_ASSESSMENT_DECISIONS';END IF;
 PERFORM m5dev.m_lock_selection(d,mi.scope_set_id,mi.selection_snapshot,NEW.assessed_at);
 expected_input:=mr.initial_input_snapshot||jsonb_build_object('assessedAt',m5dev.utc_text(NEW.assessed_at),'decisions',decisions);
 expected_assessment:=m5dev.m_expected_assessment(c.id,mr.initial_result_snapshot->'salesResult',mi.selection_snapshot,mr.initial_result_snapshot->'checks',decisions,NEW.assessed_at);
 IF NEW.assessment_input_digest IS DISTINCT FROM m5dev.c_digest(expected_input) OR NEW.assessment_snapshot IS DISTINCT FROM expected_assessment OR (NEW.ordinal=1 AND (NEW.assessment_input_digest IS DISTINCT FROM mr.initial_input_digest OR NEW.assessment_snapshot IS DISTINCT FROM mr.initial_result_snapshot->'assessment')) THEN RAISE EXCEPTION 'A03_ASSESSMENT_MISMATCH';END IF;
 RETURN NEW;END $$;
CREATE TRIGGER exact_m_assessment BEFORE INSERT ON m5dev.m_assessment FOR EACH ROW EXECUTE FUNCTION m5dev.m_guard_assessment();
CREATE TABLE m5dev.m_decision_command_receipt(
 actor_id uuid NOT NULL REFERENCES public.staff_user(id),action text NOT NULL CHECK(action='MARGIN_DECIDE'),scope_id uuid NOT NULL,key uuid NOT NULL,request_digest text NOT NULL CHECK(m5dev.digest_text(request_digest)),result_id uuid NOT NULL,result_version integer NOT NULL CHECK(result_version BETWEEN 3 AND 2147483647),result_draft_id uuid NOT NULL,result_calculation_id uuid NOT NULL,result_check_id uuid NOT NULL,result_decision_id uuid NOT NULL UNIQUE,result_assessment_id uuid NOT NULL UNIQUE,created_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(created_at)),
 PRIMARY KEY(actor_id,action,scope_id,key),CHECK(scope_id=result_id),FOREIGN KEY(result_decision_id,result_id,result_draft_id,result_calculation_id,result_check_id,result_version) REFERENCES m5dev.m_decision(id,costing_id,draft_id,calculation_id,check_id,root_generation),FOREIGN KEY(result_id,result_draft_id,result_calculation_id,result_assessment_id,result_version) REFERENCES m5dev.m_assessment(costing_id,draft_id,calculation_id,id,root_generation));
-- Root can make exactly one of CREATE, full SUCCESSOR, fresh CALCULATE,
-- or DECIDE on the very same immutable calculation. Previous guards and
-- history receipts keep their original generation, never a backfill.
CREATE OR REPLACE FUNCTION m5dev.guard_root() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.draft_version%ROWTYPE;mi m5dev.m_draft_input%ROWTYPE;a m5dev.m_assessment%ROWTYPE;actual_now timestamptz;BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.version<>1 OR NEW.current_calculation_id IS NOT NULL OR NEW.current_margin_assessment_id IS NOT NULL THEN RAISE EXCEPTION 'A02_ROOT_INITIAL_CONFLICT';END IF;RETURN NEW;
 END IF;
 IF (NEW.id,NEW.inquiry_id,NEW.created_by,NEW.created_at) IS DISTINCT FROM (OLD.id,OLD.inquiry_id,OLD.created_by,OLD.created_at) OR NEW.version::bigint<>OLD.version::bigint+1 THEN RAISE EXCEPTION 'A02_ROOT_CAS_CONFLICT';END IF;
 IF NEW.current_draft_id=OLD.current_draft_id THEN
  IF NEW.current_calculation_id IS NULL OR NEW.current_margin_assessment_id IS NULL OR NOT m5dev.m_calc_projection_complete(NEW.current_calculation_id) THEN RAISE EXCEPTION 'A03_ROOT_CALCULATION_CONFLICT';END IF;
  SELECT * INTO STRICT a FROM m5dev.m_assessment WHERE id=NEW.current_margin_assessment_id AND costing_id=OLD.id AND draft_id=OLD.current_draft_id AND calculation_id=NEW.current_calculation_id AND root_generation=NEW.version;
  IF NEW.current_calculation_id IS NOT DISTINCT FROM OLD.current_calculation_id THEN
   IF OLD.current_margin_assessment_id IS NULL OR a.parent_assessment_id IS DISTINCT FROM OLD.current_margin_assessment_id OR a.trigger_decision_id IS NULL OR NOT EXISTS(SELECT 1 FROM m5dev.m_decision v WHERE v.id=a.trigger_decision_id AND v.root_generation=NEW.version AND v.previous_assessment_id=OLD.current_margin_assessment_id AND v.calculation_id=NEW.current_calculation_id) THEN RAISE EXCEPTION 'A03_ROOT_DECISION_CONFLICT';END IF;
  ELSE
   IF a.ordinal<>1 OR NOT EXISTS(SELECT 1 FROM m5dev.calculation_version c JOIN m5dev.calculation_scope s ON s.calculation_id=c.id WHERE c.id=NEW.current_calculation_id AND c.costing_id=OLD.id AND c.draft_id=OLD.current_draft_id AND c.root_generation=NEW.version AND c.margin_profile='A03_MARGIN_V1') THEN RAISE EXCEPTION 'A02_ROOT_CALCULATION_CONFLICT';END IF;
  END IF;
  SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=OLD.current_draft_id AND costing_id=OLD.id;
  SELECT * INTO STRICT mi FROM m5dev.m_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
  PERFORM m5dev.m_lock_selection(d,mi.scope_set_id,mi.selection_snapshot,a.assessed_at);
 ELSE
  IF NEW.current_calculation_id IS NOT NULL OR NEW.current_margin_assessment_id IS NOT NULL OR NOT EXISTS(SELECT 1 FROM m5dev.draft_version nd JOIN m5dev.draft_version pd ON pd.id=OLD.current_draft_id AND pd.costing_id=OLD.id WHERE nd.id=NEW.current_draft_id AND nd.costing_id=OLD.id AND nd.parent_draft_id=pd.id AND nd.no::bigint=pd.no::bigint+1 AND nd.root_version_at_creation=NEW.version AND nd.cost_basis_policy_ref IS NOT NULL AND nd.margin_profile='A03_MARGIN_V1') OR NOT m5dev.m_draft_projection_complete(NEW.current_draft_id) THEN RAISE EXCEPTION 'A02_ROOT_DRAFT_CONFLICT';END IF;
  -- Original successor source lock and currentness plus exact M seal.
  PERFORM 1 FROM m5dev.fixture_a02_offer_revision f WHERE f.revision_ref IN(SELECT cr.offer_revision_ref FROM m5dev.a02_choice_binding b JOIN m5dev.a02_choice_receipt cr ON cr.id=b.receipt_id WHERE b.draft_id=NEW.current_draft_id) ORDER BY f.revision_ref FOR SHARE;
  actual_now:=clock_timestamp();
  IF EXISTS(SELECT 1 FROM m5dev.fixture_a02_offer_revision f WHERE f.revision_ref IN(SELECT cr.offer_revision_ref FROM m5dev.a02_choice_binding b JOIN m5dev.a02_choice_receipt cr ON cr.id=b.receipt_id WHERE b.draft_id=NEW.current_draft_id) AND NOT m5dev.a02_offer_current(f,actual_now)) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_SOURCE_STALE';END IF;
  SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=NEW.current_draft_id AND costing_id=OLD.id;
  SELECT * INTO STRICT mi FROM m5dev.m_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
  PERFORM m5dev.m_lock_selection(d,mi.scope_set_id,mi.selection_snapshot,d.created_at);
 END IF;RETURN NEW;END $$;
GRANT UPDATE(current_margin_assessment_id) ON m5dev.costing_root TO stdu_runtime;
-- Final command seals after root CAS. All previous source/receipt guards
-- remain independently active; call M revalidation at the last native seal.
CREATE FUNCTION m5dev.m_guard_draft_command() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.draft_version%ROWTYPE;mi m5dev.m_draft_input%ROWTYPE;BEGIN
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=NEW.result_draft_id AND costing_id=NEW.result_id;
 SELECT * INTO STRICT mi FROM m5dev.m_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
 IF d.margin_profile IS DISTINCT FROM 'A03_MARGIN_V1' OR NOT m5dev.m_draft_projection_complete(d.id) OR NOT EXISTS(SELECT 1 FROM m5dev.costing_root r WHERE r.id=d.costing_id AND r.current_draft_id=d.id AND r.version=NEW.result_version AND r.current_calculation_id IS NULL AND r.current_margin_assessment_id IS NULL) THEN RAISE EXCEPTION 'A03_DRAFT_COMMAND_CONFLICT';END IF;
 PERFORM m5dev.m_lock_selection(d,mi.scope_set_id,mi.selection_snapshot,NEW.created_at);RETURN NEW;END $$;
CREATE TRIGGER m_draft_command_seal BEFORE INSERT ON m5dev.command_receipt FOR EACH ROW EXECUTE FUNCTION m5dev.m_guard_draft_command();
CREATE FUNCTION m5dev.m_guard_calc_command() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.draft_version%ROWTYPE;mi m5dev.m_draft_input%ROWTYPE;BEGIN
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=NEW.result_draft_id AND costing_id=NEW.result_id;
 SELECT * INTO STRICT mi FROM m5dev.m_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
 IF NOT m5dev.m_calc_projection_complete(NEW.result_calculation_id) OR NOT EXISTS(SELECT 1 FROM m5dev.costing_root r JOIN m5dev.m_assessment a ON a.id=r.current_margin_assessment_id AND a.costing_id=r.id AND a.draft_id=d.id AND a.calculation_id=NEW.result_calculation_id AND a.root_generation=r.version WHERE r.id=d.costing_id AND r.current_draft_id=d.id AND r.current_calculation_id=NEW.result_calculation_id AND r.version=NEW.result_version AND a.ordinal=1 AND a.assessed_by=NEW.actor_id AND a.assessed_at=NEW.created_at) THEN RAISE EXCEPTION 'A03_CALCULATION_COMMAND_CONFLICT';END IF;
 PERFORM m5dev.m_lock_selection(d,mi.scope_set_id,mi.selection_snapshot,NEW.created_at);RETURN NEW;END $$;
CREATE TRIGGER m_calc_command_seal BEFORE INSERT ON m5dev.calculation_command_receipt FOR EACH ROW EXECUTE FUNCTION m5dev.m_guard_calc_command();
CREATE FUNCTION m5dev.m_guard_decision_command() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.draft_version%ROWTYPE;mi m5dev.m_draft_input%ROWTYPE;BEGIN
 PERFORM m5dev.m_decider_allowed(NEW.actor_id,NEW.result_id);
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=NEW.result_draft_id AND costing_id=NEW.result_id;
 SELECT * INTO STRICT mi FROM m5dev.m_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
 IF NOT m5dev.m_calc_projection_complete(NEW.result_calculation_id) OR NOT EXISTS(SELECT 1 FROM m5dev.costing_root r JOIN m5dev.m_assessment a ON a.id=r.current_margin_assessment_id JOIN m5dev.m_decision v ON v.id=a.trigger_decision_id WHERE r.id=NEW.result_id AND r.version=NEW.result_version AND r.current_draft_id=d.id AND r.current_calculation_id=NEW.result_calculation_id AND a.id=NEW.result_assessment_id AND a.root_generation=r.version AND a.calculation_id=r.current_calculation_id AND a.assessed_by=NEW.actor_id AND a.assessed_at=NEW.created_at AND v.id=NEW.result_decision_id AND v.check_id=NEW.result_check_id AND v.decided_by=NEW.actor_id AND v.decided_at=NEW.created_at AND v.root_generation=r.version AND v.calculation_id=r.current_calculation_id) THEN RAISE EXCEPTION 'A03_DECISION_COMMAND_CONFLICT';END IF;
 PERFORM m5dev.m_lock_selection(d,mi.scope_set_id,mi.selection_snapshot,NEW.created_at);RETURN NEW;END $$;
CREATE TRIGGER m_decision_command_seal BEFORE INSERT ON m5dev.m_decision_command_receipt FOR EACH ROW EXECUTE FUNCTION m5dev.m_guard_decision_command();
CREATE FUNCTION m5dev.m_complete_draft() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$ BEGIN
 IF NEW.margin_profile='A03_MARGIN_V1' AND NOT m5dev.m_draft_projection_complete(NEW.id) THEN RAISE EXCEPTION 'A03_DRAFT_INTENT_REQUIRED';END IF;RETURN NULL;END $$;
CREATE CONSTRAINT TRIGGER m_complete_draft AFTER INSERT ON m5dev.draft_version DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION m5dev.m_complete_draft();

-- Only the two exact A03 audit actions extend the isolated previous CASE
-- constraints; no changes to any old global validator or projection.
CREATE FUNCTION m5dev.audit_m_valid(p_actor_kind text,p_actor uuid,p_operator text,p_action text,p_entity text,p_entity_id uuid,p_outcome text,p_reason text,p_changes jsonb,p_source_hash bytea) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE k text;v bigint;n bigint;BEGIN
 IF NOT COALESCE(p_action IN('m5.costing.margin.calculated','m5.costing.margin.decided') AND p_actor_kind='STAFF' AND p_actor IS NOT NULL AND p_operator IS NULL AND p_source_hash IS NULL AND jsonb_typeof(p_changes)='object',false) THEN RETURN false;END IF;
 IF p_outcome='DENIED' THEN RETURN COALESCE(p_entity IS NULL AND p_entity_id IS NULL AND p_changes='{}'::jsonb AND p_reason IN('AUTH_REQUIRED','FORBIDDEN','PASSWORD_CHANGE_REQUIRED','NOT_FOUND','VALIDATION_ERROR','VERSION_CONFLICT','IDEMPOTENCY_KEY_REUSED','INVALID_STATE_TRANSITION','DEPENDENCY_UNAVAILABLE'),false);END IF;
 IF NOT COALESCE(p_outcome='SUCCESS' AND p_entity='Costing' AND p_entity_id IS NOT NULL AND jsonb_typeof(p_changes->'version')='number' AND (p_changes->>'version')~'^[1-9][0-9]{0,9}$',false) THEN RETURN false;END IF;
 FOREACH k IN ARRAY ARRAY['inquiryId','draftVersionId','calculationVersionId','assessmentVersionId'] LOOP IF NOT m5dev.a02_uuid(p_changes->k) THEN RETURN false;END IF;END LOOP;
 v:=(p_changes->>'version')::bigint;IF v NOT BETWEEN 2 AND 2147483647 THEN RETURN false;END IF;
 IF p_action='m5.costing.margin.calculated' THEN
  IF NOT COALESCE(p_reason='MARGIN_CONTROL_CALCULATED' AND m5dev.a02_object(p_changes,ARRAY['inquiryId','draftVersionId','calculationVersionId','assessmentVersionId','version','checkCount']) AND jsonb_typeof(p_changes->'checkCount')='number' AND p_changes->>'checkCount'~'^(0|[1-9][0-9]?)$',false) THEN RETURN false;END IF;
  n:=(p_changes->>'checkCount')::bigint;RETURN n BETWEEN 0 AND 65;
 END IF;
 RETURN COALESCE(p_reason='MARGIN_DECISION_RECORDED' AND v>=3 AND m5dev.a02_object(p_changes,ARRAY['inquiryId','draftVersionId','calculationVersionId','checkId','decisionId','assessmentVersionId','version','outcome']) AND m5dev.a02_uuid(p_changes->'checkId') AND m5dev.a02_uuid(p_changes->'decisionId') AND p_changes->'outcome' IN('"APPROVE"','"REJECT"'),false);
END $$;
DO $audit$ DECLARE c text;old_expr text;BEGIN
 FOREACH c IN ARRAY ARRAY['audit_event_entity_type_check','audit_event_registry_check'] LOOP
 SELECT pg_get_expr(conbin,conrelid) INTO STRICT old_expr FROM pg_constraint WHERE conrelid='public.audit_event'::regclass AND conname=c;
 EXECUTE format('ALTER TABLE public.audit_event DROP CONSTRAINT %I',c);
 EXECUTE format('ALTER TABLE public.audit_event ADD CONSTRAINT %I CHECK(CASE WHEN action IN(''m5.costing.margin.calculated'',''m5.costing.margin.decided'') THEN COALESCE(m5dev.audit_m_valid(actor_kind,actor_user_id,operator_label,action,entity_type,entity_id,outcome,reason_code,changes,source_hash),false) ELSE (%s) END)',c,old_expr);
 END LOOP;
END $audit$;
CREATE FUNCTION m5dev.m_calc_audit_changes(c m5dev.calculation_version,r m5dev.costing_root) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$ SELECT jsonb_build_object('inquiryId',r.inquiry_id,'draftVersionId',c.draft_id,'calculationVersionId',c.id,'assessmentVersionId',a.id,'version',c.root_generation,'checkCount',(SELECT count(*) FROM m5dev.m_check WHERE calculation_id=c.id)) FROM m5dev.m_assessment a WHERE a.calculation_id=c.id AND a.ordinal=1 $$;
CREATE FUNCTION m5dev.m_decision_audit_changes(v m5dev.m_decision,r m5dev.costing_root) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$ SELECT jsonb_build_object('inquiryId',r.inquiry_id,'draftVersionId',v.draft_id,'calculationVersionId',v.calculation_id,'checkId',v.check_id,'decisionId',v.id,'assessmentVersionId',a.id,'version',v.root_generation,'outcome',v.outcome) FROM m5dev.m_assessment a WHERE a.trigger_decision_id=v.id $$;
CREATE UNIQUE INDEX m_success_calc_once ON public.audit_event((changes->>'calculationVersionId')) WHERE outcome='SUCCESS' AND action='m5.costing.margin.calculated';
CREATE UNIQUE INDEX m_success_decision_once ON public.audit_event((changes->>'decisionId')) WHERE outcome='SUCCESS' AND action='m5.costing.margin.decided';
CREATE FUNCTION m5dev.m_guard_success_audit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$ BEGIN
 IF NEW.action IN('m5.costing.calculated','m5.costing.composition.calculated','m5.costing.sales.calculated') THEN
  IF EXISTS(SELECT 1 FROM m5dev.calculation_version WHERE margin_profile='A03_MARGIN_V1' AND id::text=NEW.changes->>'calculationVersionId') THEN RAISE EXCEPTION 'A03_WRONG_AUDIT_ACTION';END IF;
 ELSIF NEW.action='m5.costing.margin.calculated' THEN
  IF NOT EXISTS(SELECT 1 FROM m5dev.calculation_version c JOIN m5dev.costing_root r ON r.id=c.costing_id JOIN m5dev.calculation_command_receipt q ON q.result_calculation_id=c.id JOIN m5dev.m_assessment a ON a.calculation_id=c.id AND a.ordinal=1 WHERE c.margin_profile='A03_MARGIN_V1' AND r.current_draft_id=c.draft_id AND r.current_calculation_id=c.id AND r.current_margin_assessment_id=a.id AND r.version=c.root_generation AND NEW.actor_kind='STAFF' AND NEW.actor_user_id=c.created_by AND NEW.entity_type='Costing' AND NEW.entity_id=r.id AND NEW.changes=m5dev.m_calc_audit_changes(c,r)) THEN RAISE EXCEPTION 'A03_CALC_AUDIT_CONFLICT';END IF;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM m5dev.m_decision v JOIN m5dev.costing_root r ON r.id=v.costing_id JOIN m5dev.m_decision_command_receipt q ON q.result_decision_id=v.id JOIN m5dev.m_assessment a ON a.trigger_decision_id=v.id WHERE r.current_draft_id=v.draft_id AND r.current_calculation_id=v.calculation_id AND r.current_margin_assessment_id=a.id AND r.version=v.root_generation AND NEW.actor_kind='STAFF' AND NEW.actor_user_id=v.decided_by AND NEW.entity_type='Costing' AND NEW.entity_id=r.id AND NEW.changes=m5dev.m_decision_audit_changes(v,r)) THEN RAISE EXCEPTION 'A03_DECISION_AUDIT_CONFLICT';END IF;
 END IF;RETURN NEW;END $$;
CREATE TRIGGER m_exact_success_audit BEFORE INSERT ON public.audit_event FOR EACH ROW WHEN(NEW.outcome='SUCCESS' AND NEW.action IN('m5.costing.calculated','m5.costing.composition.calculated','m5.costing.sales.calculated','m5.costing.margin.calculated','m5.costing.margin.decided')) EXECUTE FUNCTION m5dev.m_guard_success_audit();
CREATE OR REPLACE FUNCTION m5dev.a02_guard_complete_calc() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM m5dev.costing_root r WHERE r.id=NEW.costing_id AND r.version=NEW.root_generation AND r.current_draft_id=NEW.draft_id AND r.current_calculation_id=NEW.id)
 OR NOT EXISTS(SELECT 1 FROM m5dev.calculation_scope s WHERE s.calculation_id=NEW.id AND s.scope_snapshot=m5dev.a02_scope_expected(NEW.id))
 OR NOT EXISTS(SELECT 1 FROM m5dev.calculation_command_receipt q WHERE q.result_calculation_id=NEW.id)
 THEN RAISE EXCEPTION 'A02_CALCULATION_INCOMPLETE';END IF;
 IF NEW.margin_profile='A03_MARGIN_V1' THEN
  IF NOT m5dev.c_calc_projection_complete(NEW.id) OR NOT m5dev.l_calc_projection_complete(NEW.id) OR NOT m5dev.m_calc_projection_complete(NEW.id)
  OR NOT EXISTS(SELECT 1 FROM m5dev.costing_root r JOIN m5dev.m_assessment a ON a.id=r.current_margin_assessment_id WHERE r.id=NEW.costing_id AND a.calculation_id=NEW.id AND a.ordinal=1 AND a.root_generation=NEW.root_generation)
  OR (SELECT count(*) FROM public.audit_event a JOIN m5dev.costing_root r ON r.id=NEW.costing_id WHERE a.actor_kind='STAFF' AND a.actor_user_id=NEW.created_by AND a.entity_type='Costing' AND a.entity_id=NEW.costing_id AND a.outcome='SUCCESS' AND a.action='m5.costing.margin.calculated' AND a.reason_code='MARGIN_CONTROL_CALCULATED' AND a.changes=m5dev.m_calc_audit_changes(NEW,r))<>1 THEN RAISE EXCEPTION 'A03_CALCULATION_INCOMPLETE';END IF;
 ELSIF NEW.sales_profile='A02_L_V1' THEN
  IF NOT m5dev.c_calc_projection_complete(NEW.id) OR NOT m5dev.l_calc_projection_complete(NEW.id)
  OR (SELECT count(*) FROM public.audit_event a JOIN m5dev.costing_root r ON r.id=NEW.costing_id WHERE a.actor_kind='STAFF' AND a.actor_user_id=NEW.created_by AND a.entity_type='Costing' AND a.entity_id=NEW.costing_id AND a.outcome='SUCCESS' AND a.action='m5.costing.sales.calculated' AND a.reason_code='SALES_ARITHMETIC_CALCULATED' AND a.changes=m5dev.l_calc_audit_changes(NEW,r))<>1 THEN RAISE EXCEPTION 'A02_L_CALCULATION_INCOMPLETE';END IF;
 ELSIF NEW.composition_profile='A02_C_V1' THEN
  IF NOT m5dev.c_calc_projection_complete(NEW.id)
  OR (SELECT count(*) FROM public.audit_event a JOIN m5dev.costing_root r ON r.id=NEW.costing_id WHERE a.actor_kind='STAFF' AND a.actor_user_id=NEW.created_by AND a.entity_type='Costing' AND a.entity_id=NEW.costing_id AND a.outcome='SUCCESS' AND a.action='m5.costing.composition.calculated' AND a.reason_code='COST_COMPOSITION_CALCULATED' AND a.changes=m5dev.c_calc_audit_changes(NEW,r))<>1 THEN RAISE EXCEPTION 'A02_C_CALCULATION_INCOMPLETE';END IF;
 ELSE
  IF (SELECT count(*) FROM public.audit_event a JOIN m5dev.costing_root r ON r.id=NEW.costing_id WHERE a.actor_kind='STAFF' AND a.actor_user_id=NEW.created_by AND a.entity_type='Costing' AND a.entity_id=NEW.costing_id AND a.outcome='SUCCESS' AND a.action='m5.costing.calculated' AND a.reason_code='PROCUREMENT_CALCULATED' AND a.changes=m5dev.a02_calc_audit_changes(NEW,r))<>1 THEN RAISE EXCEPTION 'A02_CALCULATION_INCOMPLETE';END IF;
 END IF;RETURN NULL;
END $$;

CREATE FUNCTION m5dev.m_complete_decision() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM m5dev.costing_root r JOIN m5dev.m_assessment a ON a.id=r.current_margin_assessment_id JOIN m5dev.m_decision_command_receipt q ON q.result_decision_id=NEW.id WHERE r.id=NEW.costing_id AND r.version=NEW.root_generation AND r.current_draft_id=NEW.draft_id AND r.current_calculation_id=NEW.calculation_id AND a.trigger_decision_id=NEW.id AND a.root_generation=NEW.root_generation AND q.result_assessment_id=a.id)
 OR (SELECT count(*) FROM public.audit_event a JOIN m5dev.costing_root r ON r.id=NEW.costing_id WHERE a.actor_kind='STAFF' AND a.actor_user_id=NEW.decided_by AND a.entity_type='Costing' AND a.entity_id=NEW.costing_id AND a.outcome='SUCCESS' AND a.action='m5.costing.margin.decided' AND a.reason_code='MARGIN_DECISION_RECORDED' AND a.changes=m5dev.m_decision_audit_changes(NEW,r))<>1 THEN RAISE EXCEPTION 'A03_DECISION_INCOMPLETE';END IF;RETURN NULL;END $$;
CREATE CONSTRAINT TRIGGER m_complete_decision AFTER INSERT ON m5dev.m_decision DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION m5dev.m_complete_decision();
CREATE FUNCTION m5dev.m_complete_assessment() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM m5dev.costing_root r WHERE r.id=NEW.costing_id AND r.current_draft_id=NEW.draft_id AND r.current_calculation_id=NEW.calculation_id AND r.current_margin_assessment_id=NEW.id AND r.version=NEW.root_generation)
 OR (NEW.ordinal=1 AND NOT EXISTS(SELECT 1 FROM m5dev.calculation_command_receipt q WHERE q.result_calculation_id=NEW.calculation_id AND q.result_version=NEW.root_generation))
 OR (NEW.ordinal>1 AND NOT EXISTS(SELECT 1 FROM m5dev.m_decision_command_receipt q WHERE q.result_decision_id=NEW.trigger_decision_id AND q.result_assessment_id=NEW.id AND q.result_version=NEW.root_generation)) THEN RAISE EXCEPTION 'A03_ASSESSMENT_INCOMPLETE';END IF;RETURN NULL;END $$;
CREATE CONSTRAINT TRIGGER m_complete_assessment AFTER INSERT ON m5dev.m_assessment DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION m5dev.m_complete_assessment();

DO $grants$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['fixture_m_scope_set_version','fixture_m_policy_version'] LOOP
 EXECUTE format('CREATE TRIGGER fixture_raw_immutable BEFORE UPDATE ON m5dev.%I FOR EACH ROW EXECUTE FUNCTION m5dev.m_fixture_mutation_guard()',t);
 EXECUTE format('CREATE TRIGGER fixture_no_delete BEFORE DELETE ON m5dev.%I FOR EACH ROW EXECUTE FUNCTION m5dev.reject_mutation()',t);
 EXECUTE format('CREATE TRIGGER fixture_no_truncate BEFORE TRUNCATE ON m5dev.%I FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation()',t);
 EXECUTE format('REVOKE ALL ON m5dev.%I FROM PUBLIC,stdu_runtime,m5dev_fixture',t);
 EXECUTE format('GRANT SELECT ON m5dev.%I TO stdu_runtime,m5dev_fixture',t);
 EXECUTE format('GRANT INSERT,UPDATE(is_current) ON m5dev.%I TO m5dev_fixture',t);
 EXECUTE format('GRANT UPDATE(id) ON m5dev.%I TO stdu_runtime',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['fixture_m_required_scope','fixture_m_required_scope_member','m_draft_input','m_draft_binding','m_calculation_result','m_check','m_decision','m_assessment','m_decision_command_receipt'] LOOP
 EXECUTE format('CREATE TRIGGER history_immutable BEFORE UPDATE OR DELETE ON m5dev.%I FOR EACH ROW EXECUTE FUNCTION m5dev.reject_mutation()',t);
 EXECUTE format('CREATE TRIGGER history_no_truncate BEFORE TRUNCATE ON m5dev.%I FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation()',t);
 EXECUTE format('REVOKE ALL ON m5dev.%I FROM PUBLIC,stdu_runtime,m5dev_fixture',t);
 EXECUTE format('GRANT SELECT ON m5dev.%I TO stdu_runtime',t);
 IF t IN('fixture_m_required_scope','fixture_m_required_scope_member') THEN EXECUTE format('GRANT SELECT ON m5dev.%I TO m5dev_fixture',t);END IF;
 END LOOP;
END $grants$;
GRANT INSERT ON m5dev.m_draft_input,m5dev.m_calculation_result,m5dev.m_decision,m5dev.m_assessment,m5dev.m_decision_command_receipt TO stdu_runtime;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA m5dev FROM PUBLIC;
GRANT EXECUTE ON FUNCTION m5dev.m_scope_key(jsonb),m5dev.m_source_evidence(jsonb,timestamptz,timestamptz),m5dev.m_scope_projection_complete(uuid) TO stdu_runtime,m5dev_fixture;
GRANT EXECUTE ON FUNCTION m5dev.m_pair(numeric,numeric),m5dev.m_signed_valid(jsonb),m5dev.m_op(jsonb,jsonb,text),m5dev.m_cmp(jsonb,jsonb),m5dev.m_lock_selection(m5dev.draft_version,uuid,jsonb,timestamptz),m5dev.m_draft_projection_complete(uuid),m5dev.m_expected_checks(m5dev.calculation_version,m5dev.l_calculation_result,m5dev.m_draft_input,jsonb),m5dev.m_expected_assessment(uuid,jsonb,jsonb,jsonb,jsonb,timestamptz),m5dev.m_calc_projection_complete(uuid),m5dev.m_decision_snapshot(m5dev.m_decision),m5dev.m_decider_allowed(uuid,uuid),m5dev.audit_m_valid(text,uuid,text,text,text,uuid,text,text,jsonb,bytea),m5dev.m_calc_audit_changes(m5dev.calculation_version,m5dev.costing_root),m5dev.m_decision_audit_changes(m5dev.m_decision,m5dev.costing_root) TO stdu_runtime;
