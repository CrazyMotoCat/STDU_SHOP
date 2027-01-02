-- A02-C actual narrow, synthetic cost+sellable coverage only. Install directly
-- on genuine 03 via exact owner preimage. Never a deploy migration/production,
-- actual M3/M4, commercial sale price, tax, margin, approval or readiness.
DO $guard$
DECLARE r jsonb:=current_setting('m5dev.a02_c_install',true)::jsonb;
BEGIN
 IF current_user<>'postgres' OR session_user<>'postgres' OR current_database()<>'stdu_m5_a01_test' OR current_setting('server_version_num')::integer<>180006 OR pg_is_in_recovery()
 OR NOT COALESCE(r->>'profile'='a02-c-v1' AND r->>'preimage'='a6ce2e73ea05d6f5310debf66a9a2fa46d19a204e3863041bc776af9f31eaec7' AND r->>'cDigest' ~ '^[0-9a-f]{64}$',false)
 OR to_regclass('m5dev.a02_c_marker') IS NOT NULL OR to_regclass('m5dev.structure_marker') IS NOT NULL
 OR EXISTS(SELECT 1 FROM pg_stat_activity WHERE datid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND pid<>pg_backend_pid() AND backend_type='client backend')
 OR NOT EXISTS(SELECT 1 FROM m5dev.instance_marker m JOIN m5dev.a02_marker p ON p.singleton WHERE m.singleton AND p.profile='a02-v1' AND p.parent_digest=m.marker_digest AND p.a02_digest=r->>'a02Digest' AND m.marker_digest=r->>'parentDigest'
   AND m.run_id::text=r->>'runId' AND p.run_id=m.run_id AND m.system_identifier=(SELECT system_identifier::text FROM pg_control_system()) AND m.system_identifier=r->>'systemIdentifier' AND p.system_identifier=m.system_identifier
   AND m.database_oid=(SELECT oid::text FROM pg_database WHERE datname=current_database() AND pg_get_userbyid(datdba)='postgres') AND m.database_oid=r->>'databaseOid' AND p.database_oid=m.database_oid
   AND m.database_name=current_database() AND m.database_name=r->>'databaseName' AND p.database_name=m.database_name AND m.owner_role='postgres' AND m.runtime_role='stdu_runtime' AND m.fixture_role='m5dev_fixture'
   AND m.server_host=host(inet_server_addr()) AND m.server_host='127.0.0.1' AND m.server_host=r->>'host' AND p.server_host=m.server_host
   AND m.server_port=inet_server_port() AND m.server_port::text=r->>'port' AND p.server_port=m.server_port
   AND m.postmaster_started_at=to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AND m.postmaster_started_at=r->>'postmasterStartedAt' AND p.postmaster_started_at=m.postmaster_started_at)
 THEN RAISE EXCEPTION 'A02_C_OWNER_MARKER_MISMATCH'; END IF;
END $guard$;
CREATE TABLE m5dev.a02_c_marker(
 singleton boolean PRIMARY KEY CHECK(singleton),profile text NOT NULL CHECK(profile='a02-c-v1'),parent_digest text NOT NULL CHECK(m5dev.digest_text(parent_digest)),c_digest text NOT NULL CHECK(m5dev.digest_text(c_digest)),run_id uuid NOT NULL,system_identifier text NOT NULL,database_oid text NOT NULL,database_name text NOT NULL CHECK(database_name='stdu_m5_a01_test'),server_host text NOT NULL CHECK(server_host='127.0.0.1'),server_port integer NOT NULL CHECK(server_port BETWEEN 1025 AND 65535),postmaster_started_at text NOT NULL,CHECK(parent_digest<>c_digest));
INSERT INTO m5dev.a02_c_marker SELECT true,'a02-c-v1',a02_digest,current_setting('m5dev.a02_c_install')::jsonb->>'cDigest',run_id,system_identifier,database_oid,database_name,server_host,server_port,postmaster_started_at FROM m5dev.a02_marker WHERE singleton;
CREATE TRIGGER c_marker_immutable BEFORE UPDATE OR DELETE ON m5dev.a02_c_marker FOR EACH ROW EXECUTE FUNCTION m5dev.reject_mutation();
CREATE TRIGGER c_marker_no_truncate BEFORE TRUNCATE ON m5dev.a02_c_marker FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation();
REVOKE ALL ON m5dev.a02_c_marker FROM PUBLIC,stdu_runtime,m5dev_fixture;
GRANT SELECT ON m5dev.a02_c_marker TO stdu_runtime,m5dev_fixture;
REVOKE ALL ON m5dev.instance_marker,m5dev.a02_marker FROM PUBLIC,stdu_runtime,m5dev_fixture;
ALTER TABLE m5dev.draft_version ADD COLUMN composition_profile text NULL CHECK(composition_profile='A02_C_V1');
ALTER TABLE m5dev.calculation_version ADD COLUMN composition_profile text NULL CHECK(composition_profile='A02_C_V1');
CREATE FUNCTION m5dev.c_require_profile() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$ BEGIN IF NEW.composition_profile IS DISTINCT FROM 'A02_C_V1' THEN RAISE EXCEPTION 'A02_C_LEGACY_WRITE_DENIED'; END IF; RETURN NEW; END $$;
CREATE TRIGGER c_profile_required BEFORE INSERT ON m5dev.draft_version FOR EACH ROW EXECUTE FUNCTION m5dev.c_require_profile();
CREATE TRIGGER c_profile_required BEFORE INSERT ON m5dev.calculation_version FOR EACH ROW EXECUTE FUNCTION m5dev.c_require_profile();

-- Closed JSON utilities and exact nonnegative rationals. No approximate math.
CREATE FUNCTION m5dev.c_array(v jsonb,lo integer,hi integer) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT CASE WHEN jsonb_typeof(v)='array' THEN jsonb_array_length(v) BETWEEN lo AND hi ELSE false END $$;
CREATE FUNCTION m5dev.c_refs(v jsonb,lo integer,hi integer) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
BEGIN IF NOT m5dev.c_array(v,lo,hi) THEN RETURN false;END IF; RETURN NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v) e(x) WHERE NOT m5dev.a02_uuid(x)) AND (SELECT count(DISTINCT x) FROM jsonb_array_elements(v)e(x))=jsonb_array_length(v); END $$;
CREATE FUNCTION m5dev.c_same_set(a jsonb,b jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT CASE WHEN jsonb_typeof(a)='array' AND jsonb_typeof(b)='array' THEN jsonb_array_length(a)=jsonb_array_length(b) AND (SELECT count(DISTINCT x) FROM jsonb_array_elements(a)t(x))=jsonb_array_length(a) AND (SELECT count(DISTINCT x) FROM jsonb_array_elements(b)t(x))=jsonb_array_length(b) AND a @> b AND b @> a ELSE false END $$;
CREATE FUNCTION m5dev.c_digest(v jsonb) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$ SELECT encode(sha256(convert_to(m5dev.a02_canonical(v),'UTF8')),'hex') $$;
CREATE FUNCTION m5dev.c_unit(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$ SELECT COALESCE(m5dev.a02_uuid(v) OR (jsonb_typeof(v)='string' AND length(v#>>'{}') BETWEEN 1 AND 32 AND v#>>'{}' ~ '^[A-Z][A-Z0-9_]*$' AND v#>>'{}' !~ '[^A-Z0-9_]'),false) $$;
CREATE FUNCTION m5dev.c_reason(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$ SELECT COALESCE(jsonb_typeof(v)='string' AND m5dev.reason_text(v#>>'{}'),false) $$;
CREATE FUNCTION m5dev.c_stamp(v jsonb) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
BEGIN IF jsonb_typeof(v) IS DISTINCT FROM 'string' OR length(v#>>'{}')<>27 THEN RETURN false;END IF; RETURN m5dev.a02_stamp(v,(v#>>'{}')::timestamptz); EXCEPTION WHEN data_exception THEN RETURN false;END $$;
CREATE FUNCTION m5dev.c_pair(n numeric,d numeric) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE g numeric;BEGIN IF n IS NULL OR d IS NULL OR n<0 OR d<=0 THEN RAISE EXCEPTION 'A02_C_ARITHMETIC_INVARIANT';END IF;g:=gcd(n,d);n:=div(n,g);d:=div(d,g);IF length(n::text)>4096 OR length(d::text)>4096 THEN RAISE EXCEPTION 'A02_C_ARITHMETIC_LIMIT';END IF;RETURN jsonb_build_object('numerator',n::text,'denominator',d::text);END $$;
CREATE FUNCTION m5dev.c_op(a jsonb,b jsonb,op text) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE an numeric:=(a->>'numerator')::numeric;ad numeric:=(a->>'denominator')::numeric;bn numeric:=(b->>'numerator')::numeric;bd numeric:=(b->>'denominator')::numeric;
BEGIN IF op='+' THEN RETURN m5dev.c_pair(an*bd+bn*ad,ad*bd);ELSIF op='*' THEN RETURN m5dev.c_pair(an*bn,ad*bd);ELSE RAISE EXCEPTION 'A02_C_ARITHMETIC_INVARIANT';END IF;END $$;
CREATE FUNCTION m5dev.c_scope(d m5dev.draft_version) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$ SELECT jsonb_build_object('costingRef',d.costing_id,'draftVersionRef',d.id,'technicalBasisRef',d.technical_basis_ref,'sellerFinancialProfileVersionRef',d.seller_profile_ref,'costBasisPolicyVersionRef',d.cost_basis_policy_ref,'currency','DST') $$;

CREATE TABLE m5dev.fixture_c_economic_basis_version(
 id uuid PRIMARY KEY,technical_basis_id uuid NOT NULL REFERENCES m5dev.fixture_basis(id) ON UPDATE RESTRICT ON DELETE RESTRICT,seller_profile_version_id uuid NOT NULL,cost_basis_policy_version_id uuid NOT NULL,is_current boolean NOT NULL,
 valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until)),basis_snapshot jsonb NOT NULL CHECK(jsonb_typeof(basis_snapshot)='object' AND octet_length(basis_snapshot::text)<=4194304),CHECK(valid_from<valid_until),
 FOREIGN KEY(cost_basis_policy_version_id,seller_profile_version_id) REFERENCES m5dev.fixture_a02_policy(id,seller_profile_ref) ON UPDATE RESTRICT ON DELETE RESTRICT,UNIQUE(id,technical_basis_id,seller_profile_version_id,cost_basis_policy_version_id));
CREATE TABLE m5dev.fixture_c_sellable_basis_version(
 id uuid PRIMARY KEY,technical_basis_id uuid NOT NULL REFERENCES m5dev.fixture_basis(id) ON UPDATE RESTRICT ON DELETE RESTRICT,seller_profile_version_id uuid NOT NULL,cost_basis_policy_version_id uuid NOT NULL,is_current boolean NOT NULL,
 valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until)),basis_snapshot jsonb NOT NULL CHECK(jsonb_typeof(basis_snapshot)='object' AND octet_length(basis_snapshot::text)<=4194304),CHECK(valid_from<valid_until),
 FOREIGN KEY(cost_basis_policy_version_id,seller_profile_version_id) REFERENCES m5dev.fixture_a02_policy(id,seller_profile_ref) ON UPDATE RESTRICT ON DELETE RESTRICT,UNIQUE(id,technical_basis_id,seller_profile_version_id,cost_basis_policy_version_id));
CREATE TABLE m5dev.fixture_c_plan_version(
 id uuid PRIMARY KEY,technical_basis_id uuid NOT NULL,seller_profile_version_id uuid NOT NULL,cost_basis_policy_version_id uuid NOT NULL,economic_basis_version_id uuid NOT NULL,sellable_basis_version_id uuid NOT NULL,is_current boolean NOT NULL,
 valid_from timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_from)),valid_until timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(valid_until)),template jsonb NOT NULL CHECK(jsonb_typeof(template)='object' AND octet_length(template::text)<=4194304),confirmation_slots jsonb NOT NULL CHECK(m5dev.c_array(confirmation_slots,1,256)),template_digest text NOT NULL CHECK(m5dev.digest_text(template_digest)),CHECK(valid_from<valid_until),
 FOREIGN KEY(economic_basis_version_id,technical_basis_id,seller_profile_version_id,cost_basis_policy_version_id) REFERENCES m5dev.fixture_c_economic_basis_version(id,technical_basis_id,seller_profile_version_id,cost_basis_policy_version_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(sellable_basis_version_id,technical_basis_id,seller_profile_version_id,cost_basis_policy_version_id) REFERENCES m5dev.fixture_c_sellable_basis_version(id,technical_basis_id,seller_profile_version_id,cost_basis_policy_version_id) ON UPDATE RESTRICT ON DELETE RESTRICT);
CREATE FUNCTION m5dev.c_guard_economic_basis() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE e jsonb;seen jsonb:='[]';expected jsonb;actual jsonb:='[]';BEGIN
 IF NOT m5dev.a02_object(NEW.basis_snapshot,ARRAY['economicContributions']) OR NOT m5dev.c_array(NEW.basis_snapshot->'economicContributions',1,32) THEN RAISE EXCEPTION 'A02_C_ECONOMIC_BASIS_SHAPE';END IF;
 FOR e IN SELECT x FROM jsonb_array_elements(NEW.basis_snapshot->'economicContributions')a(x) LOOP
  IF NOT COALESCE(m5dev.a02_object(e,ARRAY['economicContributionRef','kind','sourceOccurrenceRefs']) AND m5dev.a02_uuid(e->'economicContributionRef') AND e->>'kind' IN ('PROCUREMENT','WORK','SERVICE','OVERHEAD','LOGISTICS') AND m5dev.c_refs(e->'sourceOccurrenceRefs',1,32) AND NOT seen @> jsonb_build_array(e->'economicContributionRef'),false) THEN RAISE EXCEPTION 'A02_C_ECONOMIC_BASIS_SHAPE';END IF;
  seen:=seen||jsonb_build_array(e->'economicContributionRef');
  IF e->>'kind'='PROCUREMENT' THEN IF e->'sourceOccurrenceRefs' IS DISTINCT FROM jsonb_build_array(e->'economicContributionRef') THEN RAISE EXCEPTION 'A02_C_ECONOMIC_SOURCE';END IF;actual:=actual||jsonb_build_array(e->'economicContributionRef');END IF;
 END LOOP;
 SELECT COALESCE(jsonb_agg(to_jsonb(occurrence_ref) ORDER BY ordinal),'[]') INTO expected FROM m5dev.fixture_occurrence WHERE basis_id=NEW.technical_basis_id;
 IF NOT m5dev.c_same_set(actual,expected) OR jsonb_array_length(expected)<1 THEN RAISE EXCEPTION 'A02_C_ECONOMIC_SOURCE';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_fixture_c_economic BEFORE INSERT ON m5dev.fixture_c_economic_basis_version FOR EACH ROW EXECUTE FUNCTION m5dev.c_guard_economic_basis();
CREATE FUNCTION m5dev.c_portion_shape(v jsonb,confirmed boolean) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE k text[]:=ARRAY['portionRef','contributionRef','exactQuantity','confirmedUnit','treatment','salesLineRef','coverageEvidenceRef','confirmedBy','confirmedAt'];c jsonb;BEGIN
 IF confirmed THEN k:=k||ARRAY['startQuantity'];END IF;IF v?'conversion' THEN k:=k||ARRAY['conversion'];END IF;
 IF NOT COALESCE(m5dev.a02_object(v,k) AND m5dev.a02_uuid(v->'portionRef') AND m5dev.a02_uuid(v->'contributionRef') AND m5dev.a02_uuid(v->'salesLineRef') AND m5dev.a02_uuid(v->'coverageEvidenceRef') AND m5dev.a02_uuid(v->'confirmedBy') AND m5dev.c_stamp(v->'confirmedAt') AND m5dev.a02_pair(v->'exactQuantity',false) AND m5dev.c_unit(v->'confirmedUnit') AND v->>'treatment' IN ('DIRECT_PRICED','INCLUDED_IN_BUNDLE'),false) THEN RETURN false;END IF;
 IF confirmed AND NOT m5dev.a02_pair(v->'startQuantity',true) THEN RETURN false;END IF;
 IF v?'conversion' THEN c:=v->'conversion';IF NOT COALESCE(v->>'treatment'='DIRECT_PRICED' AND m5dev.a02_object(c,ARRAY['coverageEvidenceRef','confirmedBy','confirmedAt','saleUnit','saleUnitsPerConfirmedUnit']) AND m5dev.a02_uuid(c->'coverageEvidenceRef') AND m5dev.a02_uuid(c->'confirmedBy') AND m5dev.c_stamp(c->'confirmedAt') AND m5dev.c_unit(c->'saleUnit') AND m5dev.a02_pair(c->'saleUnitsPerConfirmedUnit',false),false) THEN RETURN false;END IF;END IF;
 RETURN true;END $$;
CREATE FUNCTION m5dev.c_guard_sellable_basis() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE b jsonb:=NEW.basis_snapshot;c jsonb;p jsonb;o jsonb;seen jsonb:='[]';economic jsonb:='[]';portion_ids jsonb:='[]';origin_ids jsonb:='[]';ref jsonb;BEGIN
 IF b->>'kind'='UNKNOWN' THEN IF NOT COALESCE(m5dev.a02_object(b,ARRAY['kind','reason','evidenceRef']) AND m5dev.c_reason(b->'reason') AND m5dev.a02_uuid(b->'evidenceRef'),false) THEN RAISE EXCEPTION 'A02_C_SELLABLE_BASIS_SHAPE';END IF;RETURN NEW;END IF;
 IF NOT COALESCE(b->>'kind'='EXPLICIT' AND m5dev.a02_object(b,ARRAY['kind','technicalOccurrences','contributions']) AND m5dev.c_array(b->'technicalOccurrences',1,64) AND m5dev.c_array(b->'contributions',1,64),false) THEN RAISE EXCEPTION 'A02_C_SELLABLE_BASIS_SHAPE';END IF;
 FOR o IN SELECT x FROM jsonb_array_elements(b->'technicalOccurrences')a(x) LOOP
  IF NOT COALESCE(m5dev.a02_object(o,ARRAY['occurrenceRef','sellableContributionRefs']) AND m5dev.a02_uuid(o->'occurrenceRef') AND m5dev.c_refs(o->'sellableContributionRefs',1,64) AND NOT origin_ids @> jsonb_build_array(o->'occurrenceRef'),false) THEN RAISE EXCEPTION 'A02_C_SELLABLE_BASIS_SHAPE';END IF;origin_ids:=origin_ids||jsonb_build_array(o->'occurrenceRef');
 END LOOP;
 FOR c IN SELECT x FROM jsonb_array_elements(b->'contributions')a(x) LOOP
  IF NOT COALESCE(m5dev.a02_object(c,ARRAY['sellableContributionRef','economicOccurrenceRef','kind','sourceOccurrenceRefs','exactQuantity','confirmedUnit','confirmedPortions','costOrigin']) AND m5dev.a02_uuid(c->'sellableContributionRef') AND m5dev.a02_uuid(c->'economicOccurrenceRef') AND c->>'kind' IN ('MATERIAL','FINISHED_PRODUCT','WORK','SERVICE') AND m5dev.c_refs(c->'sourceOccurrenceRefs',1,64) AND m5dev.a02_pair(c->'exactQuantity',false) AND m5dev.c_unit(c->'confirmedUnit') AND m5dev.c_array(c->'confirmedPortions',1,128) AND NOT seen @> jsonb_build_array(c->'sellableContributionRef') AND NOT economic @> jsonb_build_array(c->'economicOccurrenceRef') AND origin_ids @> (c->'sourceOccurrenceRefs'),false) THEN RAISE EXCEPTION 'A02_C_SELLABLE_BASIS_SHAPE';END IF;
  seen:=seen||jsonb_build_array(c->'sellableContributionRef');economic:=economic||jsonb_build_array(c->'economicOccurrenceRef');o:=c->'costOrigin';
  IF c->>'kind'='FINISHED_PRODUCT' THEN IF NOT COALESCE(m5dev.a02_object(o,ARRAY['kind','evidenceRef','confirmedBy','confirmedAt','reason']) AND o->>'kind'='CONFIRMED_FINISHED_PRODUCT' AND m5dev.a02_uuid(o->'evidenceRef') AND m5dev.a02_uuid(o->'confirmedBy') AND m5dev.c_stamp(o->'confirmedAt') AND m5dev.c_reason(o->'reason'),false) THEN RAISE EXCEPTION 'A02_C_FINISHED_SOURCE';END IF;
  ELSE IF NOT COALESCE(m5dev.a02_object(o,ARRAY['kind','costOccurrenceRef']) AND o->>'kind'='COST_OWNED' AND m5dev.a02_uuid(o->'costOccurrenceRef'),false) THEN RAISE EXCEPTION 'A02_C_SELLABLE_ORIGIN';END IF;END IF;
  FOR p IN SELECT x FROM jsonb_array_elements(c->'confirmedPortions')a(x) LOOP IF NOT COALESCE(m5dev.c_portion_shape(p,true) AND p->'contributionRef'=c->'sellableContributionRef' AND p->'confirmedUnit'=c->'confirmedUnit' AND NOT portion_ids @> jsonb_build_array(p->'portionRef'),false) THEN RAISE EXCEPTION 'A02_C_PORTION_SHAPE';END IF;portion_ids:=portion_ids||jsonb_build_array(p->'portionRef');END LOOP;
 END LOOP;
 IF jsonb_array_length(portion_ids)>128 THEN RAISE EXCEPTION 'A02_C_PORTION_BOUND';END IF;
 FOR o IN SELECT x FROM jsonb_array_elements(b->'technicalOccurrences')a(x) LOOP
  SELECT COALESCE(jsonb_agg(c2->'sellableContributionRef'),'[]') INTO ref FROM jsonb_array_elements(b->'contributions')a(c2) WHERE c2->'sourceOccurrenceRefs' @> jsonb_build_array(o->'occurrenceRef');
  IF NOT m5dev.c_same_set(ref,o->'sellableContributionRefs') THEN RAISE EXCEPTION 'A02_C_SELLABLE_ORIGIN';END IF;
 END LOOP;
 RETURN NEW;END $$;
CREATE TRIGGER exact_fixture_c_sellable BEFORE INSERT ON m5dev.fixture_c_sellable_basis_version FOR EACH ROW EXECUTE FUNCTION m5dev.c_guard_sellable_basis();
CREATE FUNCTION m5dev.c_cost_template_shape(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE k text[]:=ARRAY['kind','costOccurrenceRef','coveredEconomicContributionRefs','basisOccurrenceRefs'];kind text:=v->>'kind';b jsonb;seen jsonb:='[]';authority jsonb;BEGIN
 IF NOT COALESCE(m5dev.a02_uuid(v->'costOccurrenceRef') AND m5dev.c_refs(v->'coveredEconomicContributionRefs',1,32) AND m5dev.c_array(v->'basisOccurrenceRefs',0,32),false) THEN RETURN false;END IF;
 FOR b IN SELECT x FROM jsonb_array_elements(v->'basisOccurrenceRefs')a(x) LOOP IF NOT COALESCE(m5dev.a02_object(b,ARRAY['costOccurrenceRef']) AND m5dev.a02_uuid(b->'costOccurrenceRef') AND NOT seen @> jsonb_build_array(b->'costOccurrenceRef'),false) THEN RETURN false;END IF;seen:=seen||jsonb_build_array(b->'costOccurrenceRef');END LOOP;
 IF kind<>'FIXED_SERVICE' AND jsonb_array_length(v->'coveredEconomicContributionRefs')<>1 THEN RETURN false;END IF;
 IF kind='PROCUREMENT' THEN RETURN COALESCE(m5dev.a02_object(v,k||ARRAY['procurementOccurrenceRef']) AND m5dev.a02_uuid(v->'procurementOccurrenceRef') AND v->'coveredEconomicContributionRefs'=jsonb_build_array(v->'procurementOccurrenceRef') AND seen='[]',false);END IF;
 IF NOT m5dev.a02_uuid(v->'confirmationEvidenceRef') THEN RETURN false;END IF;k:=k||ARRAY['confirmationEvidenceRef'];
 IF kind='LABOR' THEN RETURN COALESCE(m5dev.a02_object(v,k||ARRAY['normVersionRef','rateVersionRef','quantityMode','normQuantity','normUnitRef','quantityUnitRef','normHoursPerUnit','complexityFactor','hourRate']) AND m5dev.a02_uuid(v->'normVersionRef') AND m5dev.a02_uuid(v->'rateVersionRef') AND m5dev.a02_uuid(v->'normUnitRef') AND v->'normUnitRef'=v->'quantityUnitRef' AND v->>'quantityMode' IN ('COUNT_OF_OPERATIONS','MEASURED_BASIS') AND m5dev.a02_decimal(v->'normQuantity',false) AND (v->>'quantityMode'<>'COUNT_OF_OPERATIONS' OR v->>'normQuantity' ~ '^[1-9][0-9]*$') AND m5dev.a02_decimal(v->'normHoursPerUnit',true) AND m5dev.a02_pair(v->'complexityFactor',false) AND m5dev.a02_decimal(v->'hourRate',true) AND seen='[]',false);END IF;
 IF kind='FIXED_SERVICE' THEN authority:=v->'rateAuthority';k:=k||ARRAY['priceBasis','amount','rateAuthority'];IF v->>'priceBasis'='PER_CONFIRMED_UNIT' THEN k:=k||ARRAY['quantity','unitRef'];IF NOT m5dev.a02_decimal(v->'quantity',false) OR NOT m5dev.a02_uuid(v->'unitRef') THEN RETURN false;END IF;ELSIF v->>'priceBasis' IS DISTINCT FROM 'LINE_TOTAL' THEN RETURN false;END IF;RETURN COALESCE(m5dev.a02_object(v,k) AND m5dev.a02_decimal(v->'amount',true) AND seen='[]' AND ((authority->>'kind'='MANUAL_CONFIRMED' AND m5dev.a02_object(authority,ARRAY['kind'])) OR (authority->>'kind'='VERSIONED_RATE' AND m5dev.a02_object(authority,ARRAY['kind','rateVersionRef']) AND m5dev.a02_uuid(authority->'rateVersionRef'))),false);END IF;
 IF kind='OVERHEAD' THEN k:=k||ARRAY['method','policyVersionRef'];IF NOT m5dev.a02_uuid(v->'policyVersionRef') THEN RETURN false;END IF;IF v->>'method'='EXPLICIT_AMOUNT' THEN RETURN COALESCE(m5dev.a02_object(v,k||ARRAY['amount']) AND m5dev.a02_decimal(v->'amount',true) AND seen='[]',false);ELSIF v->>'method'='EXPLICIT_RATE' THEN RETURN COALESCE(m5dev.a02_object(v,k||ARRAY['rateFraction']) AND m5dev.a02_pair(v->'rateFraction',true) AND seen<>'[]',false);END IF;RETURN false;END IF;
 IF kind='LOGISTICS' THEN RETURN COALESCE(m5dev.a02_object(v,k||ARRAY['logisticsKind','amount','conditionVersionRef']) AND v->>'logisticsKind' IN ('DELIVERY','PACKAGING','ADDITIONAL') AND m5dev.a02_decimal(v->'amount',true) AND m5dev.a02_uuid(v->'conditionVersionRef') AND seen='[]',false);END IF;
 RETURN false;END $$;
CREATE FUNCTION m5dev.c_slots(template jsonb,sellable jsonb,sellable_id uuid) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 WITH slots AS (
  SELECT 'COMPONENT' kind,x->>'costOccurrenceRef' subject,x->>'confirmationEvidenceRef' evidence FROM jsonb_array_elements(template->'costInputs')a(x) WHERE x->>'kind'<>'PROCUREMENT'
  UNION ALL SELECT 'ALLOCATION',x->>'allocationRef',x->>'evidenceRef' FROM jsonb_array_elements(template->'allocations')a(x)
  UNION ALL SELECT 'LOGISTICS',x->>'costOccurrenceRef',x->>'evidenceRef' FROM jsonb_array_elements(template->'logisticsPlans')a(x)
  UNION ALL SELECT 'PORTION',x->>'portionRef',x->>'coverageEvidenceRef' FROM jsonb_array_elements(COALESCE(template#>'{coverage,portions}','[]'))a(x)
  UNION ALL SELECT 'CONVERSION',x->>'portionRef',x#>>'{conversion,coverageEvidenceRef}' FROM jsonb_array_elements(COALESCE(template#>'{coverage,portions}','[]'))a(x) WHERE x?'conversion'
  UNION ALL SELECT 'FINISHED_ANCHOR',x->>'sellableContributionRef',x#>>'{costOrigin,evidenceRef}' FROM jsonb_array_elements(COALESCE(sellable->'contributions','[]'))a(x) WHERE x->>'kind'='FINISHED_PRODUCT'
  UNION ALL SELECT 'COVERAGE_UNKNOWN',sellable_id::text,template#>>'{coverage,evidenceRef}' WHERE template#>>'{coverage,kind}'='UNKNOWN')
 SELECT COALESCE(jsonb_agg(jsonb_build_object('kind',kind,'subjectRef',subject,'evidenceRef',evidence) ORDER BY kind COLLATE "C",subject COLLATE "C"),'[]') FROM slots
$$;
CREATE FUNCTION m5dev.c_guard_plan() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE t jsonb:=NEW.template;e jsonb;s jsonb;c jsonb;a jsonb;l jsonb;b jsonb;v jsonb;p jsonb;expected jsonb;owned jsonb:='[]';cost_ids jsonb:='[]';recipient_ids jsonb:='[]';allocation_ids jsonb:='[]';allocation_pairs text[]:='{}';logistics_ids jsonb:='[]';slot_pairs text[]:='{}';key text;BEGIN
 SELECT basis_snapshot INTO STRICT e FROM m5dev.fixture_c_economic_basis_version WHERE id=NEW.economic_basis_version_id;
 SELECT basis_snapshot INTO STRICT s FROM m5dev.fixture_c_sellable_basis_version WHERE id=NEW.sellable_basis_version_id;
 IF NOT COALESCE(m5dev.a02_object(t,ARRAY['kind','allocationRecipients','costInputs','allocations','logisticsPlans','coverage']) AND t->>'kind'='A02_C_PLAN_V1' AND m5dev.c_array(t->'allocationRecipients',1,32) AND m5dev.c_array(t->'costInputs',1,32) AND m5dev.c_array(t->'allocations',1,128) AND m5dev.c_array(t->'logisticsPlans',0,32),false) THEN RAISE EXCEPTION 'A02_C_PLAN_SHAPE';END IF;
 FOR c IN SELECT x FROM jsonb_array_elements(t->'costInputs')a(x) LOOP
  IF NOT COALESCE(m5dev.c_cost_template_shape(c) AND NOT cost_ids @> jsonb_build_array(c->'costOccurrenceRef'),false) THEN RAISE EXCEPTION 'A02_C_COST_TEMPLATE';END IF;cost_ids:=cost_ids||jsonb_build_array(c->'costOccurrenceRef');
  FOR v IN SELECT x FROM jsonb_array_elements(c->'coveredEconomicContributionRefs')a(x) LOOP
   SELECT x INTO b FROM jsonb_array_elements(e->'economicContributions')a(x) WHERE x->'economicContributionRef'=v;
   IF b IS NULL OR owned @> jsonb_build_array(v) OR NOT COALESCE(CASE c->>'kind' WHEN 'PROCUREMENT' THEN b->>'kind'='PROCUREMENT' WHEN 'LABOR' THEN b->>'kind'='WORK' WHEN 'FIXED_SERVICE' THEN b->>'kind' IN ('WORK','SERVICE') WHEN 'OVERHEAD' THEN b->>'kind'='OVERHEAD' WHEN 'LOGISTICS' THEN b->>'kind'='LOGISTICS' ELSE false END,false) THEN RAISE EXCEPTION 'A02_C_COST_COVERAGE';END IF;owned:=owned||jsonb_build_array(v);
  END LOOP;
 END LOOP;
 SELECT jsonb_agg(x->'economicContributionRef') INTO expected FROM jsonb_array_elements(e->'economicContributions')a(x);IF NOT m5dev.c_same_set(owned,expected) THEN RAISE EXCEPTION 'A02_C_COST_COVERAGE';END IF;
 FOR c IN SELECT x FROM jsonb_array_elements(t->'costInputs')a(x) LOOP FOR v IN SELECT x FROM jsonb_array_elements(c->'basisOccurrenceRefs')a(x) LOOP IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(t->'costInputs')a(x) WHERE x->'costOccurrenceRef'=v->'costOccurrenceRef' AND x->>'kind'<>'OVERHEAD') THEN RAISE EXCEPTION 'A02_C_OVERHEAD_BASIS';END IF;END LOOP;END LOOP;
 FOR v IN SELECT x FROM jsonb_array_elements(t->'allocationRecipients')a(x) LOOP IF NOT COALESCE(m5dev.a02_object(v,ARRAY['salesLineRef','kind']) AND m5dev.a02_uuid(v->'salesLineRef') AND v->>'kind' IN ('STANDARD','DELIVERY') AND NOT recipient_ids @> jsonb_build_array(v->'salesLineRef'),false) THEN RAISE EXCEPTION 'A02_C_RECIPIENT_SHAPE';END IF;recipient_ids:=recipient_ids||jsonb_build_array(v->'salesLineRef');END LOOP;
 FOR a IN SELECT x FROM jsonb_array_elements(t->'allocations')q(x) LOOP
  key:=COALESCE(a->>'costOccurrenceRef','')||':'||COALESCE(a->>'salesLineRef','');
  IF NOT COALESCE(m5dev.a02_object(a,ARRAY['allocationRef','costOccurrenceRef','salesLineRef','amount','evidenceRef']) AND m5dev.a02_uuid(a->'allocationRef') AND m5dev.a02_uuid(a->'costOccurrenceRef') AND m5dev.a02_uuid(a->'salesLineRef') AND m5dev.a02_uuid(a->'evidenceRef') AND m5dev.a02_pair(a->'amount',true) AND cost_ids @> jsonb_build_array(a->'costOccurrenceRef') AND recipient_ids @> jsonb_build_array(a->'salesLineRef') AND NOT allocation_ids @> jsonb_build_array(a->'allocationRef') AND NOT key=ANY(allocation_pairs),false) THEN RAISE EXCEPTION 'A02_C_ALLOCATION_TEMPLATE';END IF;allocation_ids:=allocation_ids||jsonb_build_array(a->'allocationRef');allocation_pairs:=array_append(allocation_pairs,key);
 END LOOP;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(cost_ids)q(x) WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(t->'allocations')a(y) WHERE y->'costOccurrenceRef'=x)) OR EXISTS(SELECT 1 FROM jsonb_array_elements(recipient_ids)q(x) WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(t->'allocations')a(y) WHERE y->'salesLineRef'=x)) THEN RAISE EXCEPTION 'A02_C_ALLOCATION_COVERAGE';END IF;
 FOR l IN SELECT x FROM jsonb_array_elements(t->'logisticsPlans')q(x) LOOP
  IF NOT COALESCE(m5dev.a02_object(l,ARRAY['costOccurrenceRef','mode','evidenceRef','salesLineRefs']) AND m5dev.a02_uuid(l->'costOccurrenceRef') AND m5dev.a02_uuid(l->'evidenceRef') AND l->>'mode' IN ('SELF_PICKUP','SEPARATE_LINE','INCLUDED_ALLOCATIONS') AND m5dev.c_refs(l->'salesLineRefs',1,32) AND recipient_ids @> (l->'salesLineRefs') AND NOT logistics_ids @> jsonb_build_array(l->'costOccurrenceRef'),false) THEN RAISE EXCEPTION 'A02_C_LOGISTICS_TEMPLATE';END IF;logistics_ids:=logistics_ids||jsonb_build_array(l->'costOccurrenceRef');
  SELECT x INTO c FROM jsonb_array_elements(t->'costInputs')a(x) WHERE x->'costOccurrenceRef'=l->'costOccurrenceRef';
  SELECT jsonb_agg(x->'salesLineRef') INTO expected FROM jsonb_array_elements(t->'allocations')a(x) WHERE x->'costOccurrenceRef'=l->'costOccurrenceRef';
  IF c IS NULL OR c->>'kind'<>'LOGISTICS' OR NOT m5dev.c_same_set(expected,l->'salesLineRefs') THEN RAISE EXCEPTION 'A02_C_LOGISTICS_TEMPLATE';END IF;
 END LOOP;
 SELECT COALESCE(jsonb_agg(x->'costOccurrenceRef'),'[]') INTO expected FROM jsonb_array_elements(t->'costInputs')a(x) WHERE x->>'kind'='LOGISTICS';IF NOT m5dev.c_same_set(logistics_ids,expected) THEN RAISE EXCEPTION 'A02_C_LOGISTICS_COVERAGE';END IF;
 p:=t->'coverage';IF p->>'kind'='UNKNOWN' THEN IF NOT COALESCE(m5dev.a02_object(p,ARRAY['kind','reason','evidenceRef']) AND p=s AND m5dev.c_reason(p->'reason') AND m5dev.a02_uuid(p->'evidenceRef'),false) THEN RAISE EXCEPTION 'A02_C_COVERAGE_UNKNOWN';END IF;
 ELSE
  IF NOT COALESCE(p->>'kind'='EXPLICIT' AND s->>'kind'='EXPLICIT' AND m5dev.a02_object(p,ARRAY['kind','portions','salesLines','sections','quoteGroups','projections']) AND m5dev.c_array(p->'portions',1,128) AND m5dev.c_array(p->'salesLines',1,32) AND m5dev.c_array(p->'sections',1,32) AND m5dev.c_array(p->'quoteGroups',1,32) AND m5dev.c_array(p->'projections',0,32),false) THEN RAISE EXCEPTION 'A02_C_COVERAGE_SHAPE';END IF;
  FOR v IN SELECT x FROM jsonb_array_elements(p->'portions')a(x) LOOP IF NOT m5dev.c_portion_shape(v,false) THEN RAISE EXCEPTION 'A02_C_PORTION_TEMPLATE';END IF;END LOOP;
  FOR v IN SELECT x FROM jsonb_array_elements(p->'salesLines')a(x) LOOP IF NOT COALESCE(m5dev.a02_object(v,ARRAY['salesLineRef','sectionRef','sourceOccurrenceRefs','saleQuantity','saleUnit','kind']) AND m5dev.a02_uuid(v->'salesLineRef') AND m5dev.a02_uuid(v->'sectionRef') AND m5dev.c_refs(v->'sourceOccurrenceRefs',1,64) AND m5dev.a02_decimal(v->'saleQuantity',false) AND m5dev.c_unit(v->'saleUnit') AND v->>'kind' IN ('DIRECT','BUNDLE'),false) THEN RAISE EXCEPTION 'A02_C_LINE_TEMPLATE';END IF;END LOOP;
  FOR v IN SELECT x FROM jsonb_array_elements(p->'sections')a(x) LOOP IF NOT COALESCE(m5dev.a02_object(v,ARRAY['sectionRef','salesLineRefs']) AND m5dev.a02_uuid(v->'sectionRef') AND m5dev.c_refs(v->'salesLineRefs',1,32),false) THEN RAISE EXCEPTION 'A02_C_SECTION_TEMPLATE';END IF;END LOOP;
  FOR v IN SELECT x FROM jsonb_array_elements(p->'quoteGroups')a(x) LOOP IF NOT COALESCE(m5dev.a02_object(v,ARRAY['quoteGroupRef','sectionRefs']) AND m5dev.a02_uuid(v->'quoteGroupRef') AND m5dev.c_refs(v->'sectionRefs',1,32),false) THEN RAISE EXCEPTION 'A02_C_GROUP_TEMPLATE';END IF;END LOOP;
  FOR v IN SELECT x FROM jsonb_array_elements(p->'projections')a(x) LOOP IF NOT COALESCE(m5dev.a02_object(v,ARRAY['projectionRef','salesLineRefs']) AND m5dev.a02_uuid(v->'projectionRef') AND m5dev.c_refs(v->'salesLineRefs',1,32),false) THEN RAISE EXCEPTION 'A02_C_PROJECTION_TEMPLATE';END IF;END LOOP;
 END IF;
 expected:=m5dev.c_slots(t,s,NEW.sellable_basis_version_id);IF NOT m5dev.c_array(expected,1,256) OR NEW.confirmation_slots IS DISTINCT FROM expected OR NEW.template_digest IS DISTINCT FROM m5dev.c_digest(t) THEN RAISE EXCEPTION 'A02_C_CONFIRMATION_SLOTS';END IF;
 FOR v IN SELECT x FROM jsonb_array_elements(expected)a(x) LOOP key:=(v->>'kind')||':'||(v->>'subjectRef');IF NOT COALESCE(m5dev.a02_uuid(v->'subjectRef') AND m5dev.a02_uuid(v->'evidenceRef') AND NOT key=ANY(slot_pairs),false) THEN RAISE EXCEPTION 'A02_C_CONFIRMATION_SLOTS';END IF;slot_pairs:=array_append(slot_pairs,key);END LOOP;
 RETURN NEW;END $$;
CREATE TRIGGER exact_fixture_c_plan BEFORE INSERT ON m5dev.fixture_c_plan_version FOR EACH ROW EXECUTE FUNCTION m5dev.c_guard_plan();
-- One actual native instant after all source/plan row locks, also sampled at
-- final common command seal; recorded decision is not a stale time override.
CREATE FUNCTION m5dev.c_locked_plan(d m5dev.draft_version,plan_ref uuid,decision timestamptz) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE p m5dev.fixture_c_plan_version%ROWTYPE;e m5dev.fixture_c_economic_basis_version%ROWTYPE;s m5dev.fixture_c_sellable_basis_version%ROWTYPE;actual_now timestamptz;w jsonb;BEGIN
 PERFORM 1 FROM m5dev.fixture_basis WHERE id=d.technical_basis_ref FOR SHARE;
 PERFORM 1 FROM m5dev.fixture_seller_profile WHERE id=d.seller_profile_ref FOR SHARE;
 PERFORM 1 FROM m5dev.fixture_a02_policy WHERE id=d.cost_basis_policy_ref FOR SHARE;
 PERFORM 1 FROM m5dev.fixture_a02_offer_revision f WHERE f.revision_ref IN(SELECT cr.offer_revision_ref FROM m5dev.a02_choice_binding b JOIN m5dev.a02_choice_receipt cr ON cr.id=b.receipt_id WHERE b.draft_id=d.id) ORDER BY f.revision_ref FOR SHARE;
 IF plan_ref IS NOT NULL THEN
  SELECT * INTO STRICT p FROM m5dev.fixture_c_plan_version WHERE id=plan_ref;
  SELECT * INTO STRICT e FROM m5dev.fixture_c_economic_basis_version WHERE id=p.economic_basis_version_id FOR SHARE;
  SELECT * INTO STRICT s FROM m5dev.fixture_c_sellable_basis_version WHERE id=p.sellable_basis_version_id FOR SHARE;
  SELECT * INTO STRICT p FROM m5dev.fixture_c_plan_version WHERE id=plan_ref FOR SHARE;
 END IF;
 actual_now:=clock_timestamp();
 IF decision NOT BETWEEN transaction_timestamp() AND actual_now OR NOT EXISTS(SELECT 1 FROM m5dev.fixture_basis b JOIN m5dev.fixture_seller_profile sp ON sp.id=d.seller_profile_ref JOIN m5dev.fixture_a02_policy cp ON cp.id=d.cost_basis_policy_ref AND cp.seller_profile_ref=sp.id JOIN m5dev.costing_root r ON r.id=d.costing_id WHERE b.id=d.technical_basis_ref AND b.inquiry_id=r.inquiry_id AND b.digest=d.technical_basis_digest AND b.is_current AND sp.seller_ref=d.seller_ref AND sp.currency=d.currency AND sp.is_current AND cp.is_current)
 OR EXISTS(SELECT 1 FROM m5dev.fixture_a02_offer_revision f WHERE f.revision_ref IN(SELECT cr.offer_revision_ref FROM m5dev.a02_choice_binding b JOIN m5dev.a02_choice_receipt cr ON cr.id=b.receipt_id WHERE b.draft_id=d.id) AND (NOT m5dev.a02_offer_current(f,decision) OR NOT m5dev.a02_offer_current(f,actual_now))) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_C_SOURCE_STALE';END IF;
 IF plan_ref IS NULL THEN RETURN NULL;END IF;
 IF (p.technical_basis_id,p.seller_profile_version_id,p.cost_basis_policy_version_id) IS DISTINCT FROM (d.technical_basis_ref,d.seller_profile_ref,d.cost_basis_policy_ref) OR NOT p.is_current OR NOT e.is_current OR NOT s.is_current OR decision<p.valid_from OR decision>=p.valid_until OR actual_now<p.valid_from OR actual_now>=p.valid_until OR decision<e.valid_from OR decision>=e.valid_until OR actual_now<e.valid_from OR actual_now>=e.valid_until OR decision<s.valid_from OR decision>=s.valid_until OR actual_now<s.valid_from OR actual_now>=s.valid_until THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_C_PLAN_STALE';END IF;
 -- Original fixture witness and adoption are distinct facts. Future original
 -- portion/conversion/finished confirmations cannot authorize today's plan.
 FOR w IN SELECT q FROM jsonb_path_query(s.basis_snapshot,'$.contributions[*].confirmedPortions[*].confirmedAt')a(q)
 UNION ALL SELECT q FROM jsonb_path_query(s.basis_snapshot,'$.contributions[*].confirmedPortions[*].conversion.confirmedAt')a(q)
 UNION ALL SELECT q FROM jsonb_path_query(s.basis_snapshot,'$.contributions[*].costOrigin.confirmedAt')a(q)
 UNION ALL SELECT q FROM jsonb_path_query(p.template,'$.coverage.portions[*].confirmedAt')a(q)
 UNION ALL SELECT q FROM jsonb_path_query(p.template,'$.coverage.portions[*].conversion.confirmedAt')a(q)
 LOOP IF NOT m5dev.c_stamp(w) OR (w#>>'{}')::timestamptz>decision OR (w#>>'{}')::timestamptz>actual_now THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_C_FUTURE_CONFIRMATION';END IF;END LOOP;
 RETURN jsonb_build_object('planId',p.id,'economicBasisId',e.id,'sellableBasisId',s.id,'economicBasis',e.basis_snapshot,'sellableBasis',s.basis_snapshot,'template',p.template,'confirmationSlots',p.confirmation_slots,'planValidFrom',m5dev.utc_text(p.valid_from),'planValidUntil',m5dev.utc_text(p.valid_until),'economicValidFrom',m5dev.utc_text(e.valid_from),'economicValidUntil',m5dev.utc_text(e.valid_until),'sellableValidFrom',m5dev.utc_text(s.valid_from),'sellableValidUntil',m5dev.utc_text(s.valid_until),'templateDigest',p.template_digest);
END $$;
CREATE FUNCTION m5dev.c_proc_input(d m5dev.draft_version) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE rows_json jsonb;expected_count bigint;BEGIN
 SELECT jsonb_agg(jsonb_build_object('occurrenceRef',o.occurrence_ref,'ordinal',o.ordinal,'productRef',o.product_ref,'productVersionRef',o.product_version_ref,'quantity',o.quantity,'requestedUnit',o.unit,'bindingRef',b.id,
 'choice',CASE WHEN b.mode='UNKNOWN' THEN jsonb_build_object('kind','UNKNOWN') WHEN b.mode='NEW_CHOICE' THEN jsonb_build_object('kind','A02_CHOICE','mode','NEW_CHOICE','receipt',cr.receipt_snapshot) ELSE jsonb_build_object('kind','A02_CHOICE','mode','REBIND','receipt',cr.receipt_snapshot,'parentBindingRef',b.parent_binding_id) END) ORDER BY o.ordinal),count(*) INTO rows_json,expected_count FROM m5dev.occurrence o JOIN m5dev.a02_choice_binding b ON b.draft_id=o.draft_id AND b.occurrence_ref=o.occurrence_ref AND b.costing_id=o.costing_id LEFT JOIN m5dev.a02_choice_receipt cr ON cr.id=b.receipt_id WHERE o.draft_id=d.id;
 IF expected_count NOT BETWEEN 1 AND 32 OR expected_count<>(SELECT count(*) FROM m5dev.occurrence WHERE draft_id=d.id) THEN RAISE EXCEPTION 'A02_C_PROCUREMENT_COVERAGE';END IF;
 RETURN jsonb_build_object('kind','A02_PROCUREMENT_ONLY_V1','costingRef',d.costing_id,'draftVersionRef',d.id,'technicalBasisRef',d.technical_basis_ref,'sellerFinancialProfileVersionRef',d.seller_profile_ref,'calculationCurrency',d.currency,'costBasisPolicyVersionRef',d.cost_basis_policy_ref,'occurrences',rows_json);END $$;
CREATE FUNCTION m5dev.c_version_ref(receipt jsonb,stable_ref jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT x->'costVersionRef' FROM jsonb_array_elements(receipt->'costVersions')a(x) WHERE x->'costOccurrenceRef'=stable_ref $$;
CREATE FUNCTION m5dev.c_slot_receipt(receipt jsonb,slot_kind text,subject jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT x->'receiptRef' FROM jsonb_array_elements(receipt->'confirmations')a(x) WHERE x->>'kind'=slot_kind AND x->'subjectRef'=subject $$;
CREATE FUNCTION m5dev.c_materialized_input(d m5dev.draft_version,ps jsonb,receipt jsonb,actor uuid,at timestamptz,reason_text text) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE t jsonb:=ps->'template';sc jsonb:=m5dev.c_scope(d);proc jsonb:=m5dev.c_proc_input(d);c jsonb;b jsonb;v jsonb;links jsonb;costs jsonb:='[]';allocation_rows jsonb:='[]';logistics_rows jsonb:='[]';sellable_rows jsonb:='[]';cov jsonb:=t->'coverage';origin jsonb;receipt_id jsonb;cost_version jsonb;BEGIN
 IF NOT m5dev.c_same_set((SELECT jsonb_agg(x->'economicContributionRef') FROM jsonb_array_elements(ps#>'{economicBasis,economicContributions}')a(x) WHERE x->>'kind'='PROCUREMENT'),(SELECT jsonb_agg(x->'occurrenceRef') FROM jsonb_array_elements(proc->'occurrences')a(x))) THEN RAISE EXCEPTION 'A02_C_PROCUREMENT_COVERAGE';END IF;
 FOR c IN SELECT x FROM jsonb_array_elements(t->'costInputs')a(x) LOOP
  cost_version:=m5dev.c_version_ref(receipt,c->'costOccurrenceRef');IF cost_version IS NULL THEN RAISE EXCEPTION 'A02_C_VERSION_SET';END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('costOccurrenceRef',x->'costOccurrenceRef','costVersionRef',m5dev.c_version_ref(receipt,x->'costOccurrenceRef')) ORDER BY ord),'[]') INTO links FROM jsonb_array_elements(c->'basisOccurrenceRefs')WITH ORDINALITY a(x,ord);
  v:=(c-'confirmationEvidenceRef')||jsonb_build_object('costVersionRef',cost_version,'basisPolicyVersionRef',d.cost_basis_policy_ref,'currency','DST','basisOccurrenceRefs',links);
  IF c->>'kind'='PROCUREMENT' THEN
   SELECT x INTO STRICT b FROM jsonb_array_elements(proc->'occurrences')a(x) WHERE x->'occurrenceRef'=c->'procurementOccurrenceRef';
   receipt_id:=CASE WHEN b#>>'{choice,kind}'='UNKNOWN' THEN 'null'::jsonb ELSE b#>'{choice,receipt,receiptRef}' END;
   v:=v||jsonb_build_object('procurementBindingRef',b->'bindingRef','procurementReceiptRef',receipt_id);
  ELSE
   receipt_id:=m5dev.c_slot_receipt(receipt,'COMPONENT',c->'costOccurrenceRef');IF receipt_id IS NULL THEN RAISE EXCEPTION 'A02_C_CONFIRMATION_SLOTS';END IF;
   v:=v||jsonb_build_object('confirmation',sc||jsonb_build_object('costOccurrenceRef',c->'costOccurrenceRef','costVersionRef',cost_version,'receiptRef',receipt_id,'evidenceRef',c->'confirmationEvidenceRef','confirmedBy',actor,'confirmedAt',m5dev.utc_text(at),'reason',reason_text));
  END IF;
  costs:=costs||jsonb_build_array(v);
 END LOOP;
 FOR c IN SELECT x FROM jsonb_array_elements(t->'allocations')a(x) LOOP allocation_rows:=allocation_rows||jsonb_build_array(c||jsonb_build_object('costVersionRef',m5dev.c_version_ref(receipt,c->'costOccurrenceRef'),'currency','DST','basisPolicyVersionRef',d.cost_basis_policy_ref));END LOOP;
 FOR c IN SELECT x FROM jsonb_array_elements(t->'logisticsPlans')a(x) LOOP logistics_rows:=logistics_rows||jsonb_build_array(c||jsonb_build_object('costVersionRef',m5dev.c_version_ref(receipt,c->'costOccurrenceRef')));END LOOP;
 IF cov->>'kind'='UNKNOWN' THEN cov:=cov||jsonb_build_object('scope',sc);
 ELSE
  FOR c IN SELECT x FROM jsonb_array_elements(ps#>'{sellableBasis,contributions}')a(x) LOOP
   origin:=c->'costOrigin';IF origin->>'kind'='COST_OWNED' THEN origin:=origin||jsonb_build_object('costVersionRef',m5dev.c_version_ref(receipt,origin->'costOccurrenceRef'));END IF;
   sellable_rows:=sellable_rows||jsonb_build_array(c||jsonb_build_object('costOrigin',origin));
  END LOOP;
  cov:=(cov-'portions')||jsonb_build_object('basis',sc||jsonb_build_object('technicalOccurrences',ps#>'{sellableBasis,technicalOccurrences}','contributions',sellable_rows),'commercialCoveragePlan',sc||jsonb_build_object('portions',cov->'portions'));
 END IF;
 RETURN jsonb_build_object('kind','A02_COST_AND_SELLABLE_COVERAGE_V1','costing',jsonb_build_object('kind','A02_COST_ALLOCATION_ONLY_V1','procurement',proc,'basis',sc||(ps->'economicBasis')||jsonb_build_object('allocationRecipients',t->'allocationRecipients'),'costInputs',costs,'allocations',allocation_rows,'logisticsPlans',logistics_rows),'coverage',cov);
END $$;
CREATE TABLE m5dev.c_draft_input(
 draft_id uuid PRIMARY KEY,costing_id uuid NOT NULL,kind text NOT NULL CHECK(kind IN ('UNKNOWN','SELECT_PLAN')),plan_id uuid NULL REFERENCES m5dev.fixture_c_plan_version(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 plan_snapshot jsonb NULL CHECK(plan_snapshot IS NULL OR (jsonb_typeof(plan_snapshot)='object' AND octet_length(plan_snapshot::text)<=8388608)),confirmation_receipt jsonb NULL CHECK(confirmation_receipt IS NULL OR (jsonb_typeof(confirmation_receipt)='object' AND octet_length(confirmation_receipt::text)<=262144)),
 actor_id uuid NOT NULL REFERENCES public.staff_user(id) ON UPDATE RESTRICT ON DELETE RESTRICT,created_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(created_at)),reason text NOT NULL CHECK(m5dev.reason_text(reason)),
 input_snapshot jsonb NULL CHECK(input_snapshot IS NULL OR (jsonb_typeof(input_snapshot)='object' AND octet_length(input_snapshot::text)<=4194304)),input_digest text NULL CHECK(input_digest IS NULL OR m5dev.digest_text(input_digest)),
 CHECK((kind='UNKNOWN' AND plan_id IS NULL AND plan_snapshot IS NULL AND confirmation_receipt IS NULL AND input_snapshot IS NULL AND input_digest IS NULL) OR (kind='SELECT_PLAN' AND plan_id IS NOT NULL AND plan_snapshot IS NOT NULL AND confirmation_receipt IS NOT NULL AND input_snapshot IS NOT NULL AND input_digest IS NOT NULL)),
 UNIQUE(costing_id,draft_id),FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.draft_version(costing_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT);
CREATE UNIQUE INDEX c_plan_adoption_once ON m5dev.c_draft_input((confirmation_receipt->>'planAdoptionRef')) WHERE kind='SELECT_PLAN';
CREATE FUNCTION m5dev.c_guard_draft_input() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.draft_version%ROWTYPE;expected jsonb;receipt jsonb:=NEW.confirmation_receipt;slot jsonb;v jsonb;refs jsonb:='[]';versions jsonb:='[]';ids jsonb:='[]';BEGIN
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=NEW.draft_id AND costing_id=NEW.costing_id;PERFORM 1 FROM m5dev.costing_root WHERE id=NEW.costing_id FOR UPDATE;
 IF d.composition_profile IS DISTINCT FROM 'A02_C_V1' OR NEW.actor_id IS DISTINCT FROM d.created_by OR NEW.created_at IS DISTINCT FROM d.created_at OR EXISTS(SELECT 1 FROM m5dev.command_receipt WHERE result_draft_id=d.id) OR NOT EXISTS(SELECT 1 FROM m5dev.costing_root r WHERE r.id=d.costing_id AND ((d.no=1 AND r.version=1 AND r.current_draft_id=d.id) OR (d.no>1 AND r.version::bigint+1=d.effective_root_version AND r.current_draft_id=d.parent_draft_id))) THEN RAISE EXCEPTION 'A02_C_DRAFT_INTENT_CONFLICT';END IF;
 IF NEW.kind='UNKNOWN' THEN IF d.no=1 AND NEW.reason<>'NOT_SELECTED' THEN RAISE EXCEPTION 'A02_C_INITIAL_INTENT';END IF;PERFORM m5dev.c_locked_plan(d,NULL,NEW.created_at);RETURN NEW;END IF;
 IF d.no=1 THEN RAISE EXCEPTION 'A02_C_INITIAL_INTENT';END IF;
 expected:=m5dev.c_locked_plan(d,NEW.plan_id,NEW.created_at);IF NEW.plan_snapshot IS DISTINCT FROM expected THEN RAISE EXCEPTION 'A02_C_PLAN_SNAPSHOT';END IF;
 IF NOT COALESCE(m5dev.a02_object(receipt,ARRAY['planAdoptionRef','confirmations','costVersions']) AND m5dev.a02_uuid(receipt->'planAdoptionRef') AND m5dev.c_array(receipt->'confirmations',1,256) AND m5dev.c_array(receipt->'costVersions',1,32),false) THEN RAISE EXCEPTION 'A02_C_CONFIRMATION_RECEIPT';END IF;
 refs:=jsonb_build_array(receipt->'planAdoptionRef');
 FOR slot IN SELECT x FROM jsonb_array_elements(receipt->'confirmations')a(x) LOOP IF NOT COALESCE(m5dev.a02_object(slot,ARRAY['kind','subjectRef','evidenceRef','receiptRef']) AND m5dev.a02_uuid(slot->'receiptRef') AND NOT refs @> jsonb_build_array(slot->'receiptRef'),false) THEN RAISE EXCEPTION 'A02_C_CONFIRMATION_RECEIPT';END IF;refs:=refs||jsonb_build_array(slot->'receiptRef');END LOOP;
 IF (SELECT jsonb_agg(x-'receiptRef' ORDER BY ord) FROM jsonb_array_elements(receipt->'confirmations')WITH ORDINALITY a(x,ord)) IS DISTINCT FROM expected->'confirmationSlots' THEN RAISE EXCEPTION 'A02_C_CONFIRMATION_SLOTS';END IF;
 FOR v IN SELECT x FROM jsonb_array_elements(receipt->'costVersions')a(x) LOOP IF NOT COALESCE(m5dev.a02_object(v,ARRAY['costOccurrenceRef','costVersionRef']) AND m5dev.a02_uuid(v->'costOccurrenceRef') AND m5dev.a02_uuid(v->'costVersionRef') AND NOT versions @> jsonb_build_array(v->'costVersionRef') AND NOT ids @> jsonb_build_array(v->'costOccurrenceRef'),false) THEN RAISE EXCEPTION 'A02_C_VERSION_SET';END IF;versions:=versions||jsonb_build_array(v->'costVersionRef');ids:=ids||jsonb_build_array(v->'costOccurrenceRef');END LOOP;
 IF ids IS DISTINCT FROM (SELECT jsonb_agg(x->'costOccurrenceRef' ORDER BY (x->>'costOccurrenceRef') COLLATE "C") FROM jsonb_array_elements(expected#>'{template,costInputs}')a(x)) THEN RAISE EXCEPTION 'A02_C_VERSION_SET';END IF;
 v:=m5dev.c_materialized_input(d,expected,receipt,NEW.actor_id,NEW.created_at,NEW.reason);IF NEW.input_snapshot IS DISTINCT FROM v OR NEW.input_digest IS DISTINCT FROM m5dev.c_digest(v) THEN RAISE EXCEPTION 'A02_C_INPUT_SNAPSHOT';END IF;
 RETURN NEW;END $$;
CREATE TRIGGER exact_c_draft_input BEFORE INSERT ON m5dev.c_draft_input FOR EACH ROW EXECUTE FUNCTION m5dev.c_guard_draft_input();

-- Exact independent native cost arithmetic. Typed fixture template and immutable
-- procurement proof are authoritative; no values from claimant result are used.
CREATE FUNCTION m5dev.c_expected_cost_result(i jsonb,pr jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE b jsonb:=i->'basis';costs jsonb:=i->'costInputs';als jsonb:=i->'allocations';plans jsonb:=i->'logisticsPlans';c jsonb;p jsonb;l jsonb;v jsonb;a jsonb;e jsonb;r jsonb;expected jsonb;values_json jsonb:='{}';issues jsonb:='[]';lines jsonb:='[]';recipients jsonb:='[]';z constant jsonb:='{"numerator":"0","denominator":"1"}';total jsonb:=z;sum_value jsonb;recipient_total jsonb:=z;unknown boolean;zero_basis boolean;ref text;BEGIN
 FOR c IN SELECT x FROM jsonb_array_elements(costs)a(x) LOOP
  ref:=c->>'costOccurrenceRef';v:=NULL;
  CASE c->>'kind'
   WHEN 'PROCUREMENT' THEN
    SELECT x INTO STRICT p FROM jsonb_array_elements(pr->'lines')a(x) WHERE x->'occurrenceRef'=c->'procurementOccurrenceRef';
    IF p->'bindingRef' IS DISTINCT FROM c->'procurementBindingRef' OR p->'receiptRef' IS DISTINCT FROM c->'procurementReceiptRef' THEN RAISE EXCEPTION 'A02_C_PROCUREMENT_LINK';END IF;
    IF p->>'state'='CALCULATED' THEN
     e:=p#>'{result,contribution}';v:=e->'exactCost';
     IF NOT COALESCE(e->'economicContributionRef'=c->'procurementOccurrenceRef' AND e->'contributionRef'=c->'procurementBindingRef' AND e->'basisPolicyRef'=b->'costBasisPolicyVersionRef' AND e#>>'{currency,code}'='DST' AND m5dev.a02_pair(v,true),false) THEN RAISE EXCEPTION 'A02_C_PROCUREMENT_LINK';END IF;
    ELSE issues:=issues||jsonb_build_array(jsonb_build_object('code','COST_INPUT_UNRESOLVED','affectedRef',ref));END IF;
   WHEN 'LABOR' THEN v:=m5dev.c_op(m5dev.c_op(m5dev.c_op(m5dev.a02_decimal_pair(c->>'normQuantity'),m5dev.a02_decimal_pair(c->>'normHoursPerUnit'),'*'),c->'complexityFactor','*'),m5dev.a02_decimal_pair(c->>'hourRate'),'*');
   WHEN 'FIXED_SERVICE' THEN v:=m5dev.a02_decimal_pair(c->>'amount');IF c->>'priceBasis'='PER_CONFIRMED_UNIT' THEN v:=m5dev.c_op(m5dev.a02_decimal_pair(c->>'quantity'),v,'*');END IF;
   WHEN 'LOGISTICS' THEN v:=m5dev.a02_decimal_pair(c->>'amount');
   WHEN 'OVERHEAD' THEN IF c->>'method'='EXPLICIT_RATE' THEN CONTINUE;END IF;v:=m5dev.a02_decimal_pair(c->>'amount');
   ELSE RAISE EXCEPTION 'A02_C_COST_KIND';
  END CASE;
  values_json:=values_json||jsonb_build_object(ref,v);
 END LOOP;
 FOR c IN SELECT x FROM jsonb_array_elements(costs)a(x) WHERE x->>'kind'='OVERHEAD' AND x->>'method'='EXPLICIT_RATE' LOOP
  ref:=c->>'costOccurrenceRef';sum_value:=z;unknown:=false;
  FOR l IN SELECT x FROM jsonb_array_elements(c->'basisOccurrenceRefs')a(x) LOOP v:=values_json->(l->>'costOccurrenceRef');IF v IS NULL OR v='null' THEN unknown:=true;ELSE sum_value:=m5dev.c_op(sum_value,v,'+');END IF;END LOOP;
  IF unknown THEN v:=NULL;issues:=issues||jsonb_build_array(jsonb_build_object('code','COST_INPUT_UNRESOLVED','affectedRef',ref));ELSE v:=m5dev.c_op(sum_value,c->'rateFraction','*');END IF;values_json:=values_json||jsonb_build_object(ref,v);
 END LOOP;
 IF pr->>'state'='INCOMPLETE' AND issues='[]' THEN RAISE EXCEPTION 'A02_C_UNSUPPORTED_PROCUREMENT_INCOMPLETE';END IF;
 FOR c IN SELECT x FROM jsonb_array_elements(costs)a(x) LOOP
  ref:=c->>'costOccurrenceRef';v:=values_json->ref;sum_value:=z;
  IF v IS NULL THEN RAISE EXCEPTION 'A02_C_ALLOCATION_CONSERVATION';END IF;
  IF v<>'null' THEN FOR a IN SELECT x FROM jsonb_array_elements(als)a(x) WHERE x->>'costOccurrenceRef'=ref LOOP sum_value:=m5dev.c_op(sum_value,a->'amount','+');END LOOP;IF sum_value IS DISTINCT FROM v THEN RAISE EXCEPTION 'A02_C_ALLOCATION_CONSERVATION';END IF;END IF;
  lines:=lines||jsonb_build_array((c-ARRAY['currency','basisPolicyVersionRef','procurementOccurrenceRef','procurementBindingRef','procurementReceiptRef','confirmation','normVersionRef','rateVersionRef','quantityMode','normQuantity','normUnitRef','quantityUnitRef','normHoursPerUnit','complexityFactor','hourRate','priceBasis','amount','rateAuthority','quantity','unitRef','policyVersionRef','method','rateFraction','logisticsKind','conditionVersionRef'])||jsonb_build_object('exactCost',v));
  IF issues='[]' THEN total:=m5dev.c_op(total,v,'+');END IF;
 END LOOP;
 FOR l IN SELECT x FROM jsonb_array_elements(plans)a(x) LOOP
  SELECT x INTO STRICT c FROM jsonb_array_elements(costs)a(x) WHERE x->'costOccurrenceRef'=l->'costOccurrenceRef';
  IF l->>'mode'='SEPARATE_LINE' THEN
   IF c->>'logisticsKind'<>'DELIVERY' OR jsonb_array_length(l->'salesLineRefs')<>1 OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(b->'allocationRecipients')a(x) WHERE x->>'kind'='DELIVERY' AND x->'salesLineRef'=l#>'{salesLineRefs,0}') THEN RAISE EXCEPTION 'A02_C_LOGISTICS_MODE';END IF;
  ELSE
   IF l->>'mode'='SELF_PICKUP' AND (c->>'logisticsKind'<>'DELIVERY' OR c->>'amount'<>'0') THEN RAISE EXCEPTION 'A02_C_LOGISTICS_MODE';END IF;
   IF EXISTS(SELECT 1 FROM jsonb_array_elements(b->'allocationRecipients')a(x) WHERE l->'salesLineRefs' @> jsonb_build_array(x->'salesLineRef') AND x->>'kind'<>'STANDARD') THEN RAISE EXCEPTION 'A02_C_LOGISTICS_MODE';END IF;
  END IF;
 END LOOP;
 FOR r IN SELECT x FROM jsonb_array_elements(b->'allocationRecipients')a(x) LOOP
  sum_value:=z;zero_basis:=false;
  SELECT EXISTS(SELECT 1 FROM jsonb_array_elements(als)a(x) WHERE x->'salesLineRef'=r->'salesLineRef' AND (values_json->(x->>'costOccurrenceRef') IS NULL OR values_json->(x->>'costOccurrenceRef')='null')) INTO unknown;
  FOR a IN SELECT x FROM jsonb_array_elements(als)a(x) WHERE x->'salesLineRef'=r->'salesLineRef' LOOP
   v:=values_json->(a->>'costOccurrenceRef');
   IF NOT unknown THEN IF v=z THEN zero_basis:=true;END IF;sum_value:=m5dev.c_op(sum_value,a->'amount','+');END IF;
   IF r->>'kind'='DELIVERY' AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(plans)q(x) WHERE x->>'mode'='SEPARATE_LINE' AND x->'costOccurrenceRef'=a->'costOccurrenceRef' AND x->'salesLineRefs'=jsonb_build_array(r->'salesLineRef')) THEN RAISE EXCEPTION 'A02_C_LOGISTICS_MODE';END IF;
  END LOOP;
  IF NOT unknown AND sum_value=z AND NOT zero_basis THEN RAISE EXCEPTION 'A02_C_IMPLICIT_ZERO';END IF;
  recipients:=recipients||jsonb_build_array(jsonb_build_object('salesLineRef',r->'salesLineRef','exactCost',CASE WHEN unknown THEN NULL ELSE sum_value END));
  IF issues='[]' THEN IF unknown THEN RAISE EXCEPTION 'A02_C_ALLOCATION_CONSERVATION';END IF;recipient_total:=m5dev.c_op(recipient_total,sum_value,'+');END IF;
 END LOOP;
 IF issues='[]' AND total IS DISTINCT FROM recipient_total THEN RAISE EXCEPTION 'A02_C_ALLOCATION_CONSERVATION';END IF;
 RETURN jsonb_build_object('kind','A02_COST_ALLOCATION_ONLY_V1','algorithmVersion','A02_COST_ALLOCATION_RATIONAL_V1','state',CASE WHEN issues='[]' THEN 'CALCULATED' ELSE 'INCOMPLETE' END,'costingRef',b->'costingRef','draftVersionRef',b->'draftVersionRef','technicalBasisRef',b->'technicalBasisRef','sellerFinancialProfileVersionRef',b->'sellerFinancialProfileVersionRef','costLines',lines,'recipientCosts',recipients,'scope',jsonb_build_object('kind','COST_ALLOCATION_ONLY','currency','DST','costBasisPolicyVersionRef',b->'costBasisPolicyVersionRef','exactCost',CASE WHEN issues='[]' THEN total ELSE NULL END),'issues',issues);
END $$;
CREATE FUNCTION m5dev.c_view_cost(recipients jsonb,refs jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE r jsonb;x jsonb;v jsonb:='{"numerator":"0","denominator":"1"}';unknown boolean:=false;BEGIN
 IF NOT m5dev.c_refs(refs,1,32) THEN RAISE EXCEPTION 'A02_C_VIEW_MEMBERS';END IF;
 FOR r IN SELECT q FROM jsonb_array_elements(refs)a(q) LOOP SELECT q->'exactCost' INTO STRICT x FROM jsonb_array_elements(recipients)a(q) WHERE q->'salesLineRef'=r;IF x='null' THEN unknown:=true;ELSE v:=m5dev.c_op(v,x,'+');END IF;END LOOP;
 IF unknown THEN RETURN NULL;END IF;RETURN v;END $$;
CREATE FUNCTION m5dev.c_expected_combined(i jsonb,pr jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE ci jsonb:=i->'costing';cv jsonb:=i->'coverage';cc jsonb:=m5dev.c_expected_cost_result(ci,pr);b jsonb:=cv->'basis';contrib jsonb:=b->'contributions';ls jsonb:=cv->'salesLines';req jsonb:=cv#>'{commercialCoveragePlan,portions}';rs jsonb:=cc->'recipientCosts';c jsonb;p jsonb;t jsonb;l jsonb;r jsonb;e jsonb;o jsonb;v jsonb;s jsonb;g jsonb;scope jsonb;end_q jsonb;count_q integer;section_refs jsonb:='[]';assigned_lines jsonb:='[]';group_refs jsonb:='[]';assigned_sections jsonb:='[]';projection_refs jsonb:='[]';materials jsonb:='[]';consumed jsonb:='[]';delivery jsonb:='[]';bound jsonb:='[]';sections jsonb:='[]';groups jsonb:='[]';projections jsonb:='[]';all_line_refs jsonb;all_contrib_refs jsonb;all_sources jsonb;known_sources jsonb;line_origins jsonb;ids jsonb;z constant jsonb:='{"numerator":"0","denominator":"1"}';BEGIN
 scope:=jsonb_build_object('kind','COST_AND_SELLABLE_COVERAGE_ONLY','currency','DST','costBasisPolicyVersionRef',cc#>'{scope,costBasisPolicyVersionRef}','exactCost',cc#>'{scope,exactCost}');
 IF cv->>'kind'='UNKNOWN' THEN RETURN jsonb_build_object('kind','A02_COST_AND_SELLABLE_COVERAGE_V1','algorithmVersion','A02_COST_AND_SELLABLE_COVERAGE_RATIONAL_V1','state','INCOMPLETE','costResult',cc,'coverageState','UNKNOWN','coverage',NULL,'scope',scope||jsonb_build_object('exactCost',NULL),'issues',(cc->'issues')||jsonb_build_array(jsonb_build_object('code','SALES_LINE_COVERAGE_MISMATCH','affectedRef',cc->'draftVersionRef')));END IF;
 SELECT jsonb_agg(x->'salesLineRef' ORDER BY ord) INTO all_line_refs FROM jsonb_array_elements(ls)WITH ORDINALITY a(x,ord);
 SELECT jsonb_agg(x->'sellableContributionRef' ORDER BY ord) INTO all_contrib_refs FROM jsonb_array_elements(contrib)WITH ORDINALITY a(x,ord);
 IF NOT m5dev.c_same_set(all_line_refs,(SELECT jsonb_agg(x->'salesLineRef') FROM jsonb_array_elements(rs)a(x))) THEN RAISE EXCEPTION 'A02_C_SALES_RECIPIENT_SET';END IF;
 SELECT jsonb_agg(DISTINCT source) INTO known_sources FROM jsonb_array_elements(ci#>'{basis,economicContributions}')a(x) CROSS JOIN LATERAL jsonb_array_elements(x->'sourceOccurrenceRefs')q(source);
 FOR c IN SELECT x FROM jsonb_array_elements(contrib)a(x) LOOP
  o:=c->'costOrigin';
  IF o->>'kind'='CONFIRMED_FINISHED_PRODUCT' THEN
   IF c->>'kind'<>'FINISHED_PRODUCT' OR NOT known_sources @> (c->'sourceOccurrenceRefs') OR EXISTS(SELECT 1 FROM jsonb_array_elements(ci#>'{basis,economicContributions}')a(x) WHERE x->'economicContributionRef'=c->'economicOccurrenceRef') THEN RAISE EXCEPTION 'A02_C_SELLABLE_ORIGIN';END IF;
  ELSE
   SELECT x INTO STRICT e FROM jsonb_array_elements(ci#>'{basis,economicContributions}')a(x) WHERE x->'economicContributionRef'=c->'economicOccurrenceRef';
   SELECT x INTO STRICT v FROM jsonb_array_elements(cc->'costLines')a(x) WHERE x->'coveredEconomicContributionRefs' @> jsonb_build_array(c->'economicOccurrenceRef');
   IF v->'costVersionRef' IS DISTINCT FROM o->'costVersionRef' OR v->'costOccurrenceRef' IS DISTINCT FROM o->'costOccurrenceRef' OR NOT m5dev.c_same_set(c->'sourceOccurrenceRefs',e->'sourceOccurrenceRefs') THEN RAISE EXCEPTION 'A02_C_SELLABLE_ORIGIN';END IF;
   IF c->>'kind'='MATERIAL' THEN
    SELECT x INTO STRICT p FROM jsonb_array_elements(ci#>'{procurement,occurrences}')a(x) WHERE x->'occurrenceRef'=c->'economicOccurrenceRef';
    IF e->>'kind'<>'PROCUREMENT' OR v->>'kind'<>'PROCUREMENT' OR c->'confirmedUnit' IS DISTINCT FROM p->'requestedUnit' OR c->'exactQuantity' IS DISTINCT FROM m5dev.a02_decimal_pair(p->>'quantity') OR materials @> jsonb_build_array(c->'economicOccurrenceRef') THEN RAISE EXCEPTION 'A02_C_MATERIAL_QUANTITY';END IF;
    materials:=materials||jsonb_build_array(c->'economicOccurrenceRef');
   ELSIF c->>'kind'='WORK' THEN IF e->>'kind'<>'WORK' OR v->>'kind' NOT IN ('LABOR','FIXED_SERVICE') THEN RAISE EXCEPTION 'A02_C_SELLABLE_ORIGIN';END IF;
   ELSIF c->>'kind'='SERVICE' THEN
    IF e->>'kind'='SERVICE' THEN IF v->>'kind'<>'FIXED_SERVICE' THEN RAISE EXCEPTION 'A02_C_SELLABLE_ORIGIN';END IF;
    ELSIF e->>'kind'='LOGISTICS' THEN IF v->>'kind'<>'LOGISTICS' OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(ci->'logisticsPlans')a(x) WHERE x->'costOccurrenceRef'=v->'costOccurrenceRef' AND x->'costVersionRef'=v->'costVersionRef' AND x->>'mode'='SEPARATE_LINE' AND jsonb_array_length(x->'salesLineRefs')=1) THEN RAISE EXCEPTION 'A02_C_SELLABLE_ORIGIN';END IF;
    ELSE RAISE EXCEPTION 'A02_C_SELLABLE_ORIGIN';END IF;
   ELSE RAISE EXCEPTION 'A02_C_SELLABLE_ORIGIN';END IF;
  END IF;
  end_q:=z;count_q:=jsonb_array_length(c->'confirmedPortions');
  FOR n IN 1..count_q LOOP
   SELECT count(*),min(x::text)::jsonb INTO count_q,t FROM jsonb_array_elements(c->'confirmedPortions')a(x) WHERE x->'startQuantity'=end_q;
   IF count_q<>1 THEN RAISE EXCEPTION 'A02_C_PORTION_PARTITION';END IF;
   end_q:=m5dev.c_op(end_q,t->'exactQuantity','+');
   IF m5dev.a02_pair_cmp(end_q,c->'exactQuantity')>0 THEN RAISE EXCEPTION 'A02_C_PORTION_PARTITION';END IF;
  END LOOP;
  IF end_q IS DISTINCT FROM c->'exactQuantity' THEN RAISE EXCEPTION 'A02_C_PORTION_PARTITION';END IF;
 END LOOP;
 IF NOT m5dev.c_same_set(materials,(SELECT jsonb_agg(x->'occurrenceRef') FROM jsonb_array_elements(ci#>'{procurement,occurrences}')a(x))) THEN RAISE EXCEPTION 'A02_C_MATERIAL_COVERAGE';END IF;
 FOR p IN SELECT x FROM jsonb_array_elements(req)a(x) LOOP
  SELECT x INTO STRICT c FROM jsonb_array_elements(contrib)a(x) WHERE x->'sellableContributionRef'=p->'contributionRef';
  SELECT x INTO STRICT t FROM jsonb_array_elements(c->'confirmedPortions')a(x) WHERE x->'portionRef'=p->'portionRef';
  SELECT x INTO STRICT l FROM jsonb_array_elements(ls)a(x) WHERE x->'salesLineRef'=p->'salesLineRef';
  SELECT x INTO STRICT r FROM jsonb_array_elements(ci#>'{basis,allocationRecipients}')a(x) WHERE x->'salesLineRef'=p->'salesLineRef';
  IF consumed @> jsonb_build_array(p->'portionRef') OR t-'startQuantity' IS DISTINCT FROM p THEN RAISE EXCEPTION 'A02_C_PORTION_WITNESS';END IF;consumed:=consumed||jsonb_build_array(p->'portionRef');o:=c->'costOrigin';
  IF p->>'treatment'='DIRECT_PRICED' THEN
   v:=p->'exactQuantity';
   IF l->>'kind'='BUNDLE' AND c->>'kind' NOT IN ('FINISHED_PRODUCT','SERVICE') THEN RAISE EXCEPTION 'A02_C_BUNDLE_ANCHOR';END IF;
   IF l->'saleUnit'=p->'confirmedUnit' THEN IF p?'conversion' THEN RAISE EXCEPTION 'A02_C_SALE_CONVERSION';END IF;
   ELSE IF p#>'{conversion,saleUnit}' IS DISTINCT FROM l->'saleUnit' THEN RAISE EXCEPTION 'A02_C_SALE_CONVERSION';END IF;v:=m5dev.c_op(v,p#>'{conversion,saleUnitsPerConfirmedUnit}','*');END IF;
   IF v IS DISTINCT FROM m5dev.a02_decimal_pair(l->>'saleQuantity') THEN RAISE EXCEPTION 'A02_C_SALE_QUANTITY';END IF;
  ELSIF l->>'kind'<>'BUNDLE' THEN RAISE EXCEPTION 'A02_C_BUNDLE_ANCHOR';END IF;
  IF o->>'kind'='CONFIRMED_FINISHED_PRODUCT' THEN
   IF p->>'treatment'<>'DIRECT_PRICED' OR l->>'kind'<>'BUNDLE' OR r->>'kind'<>'STANDARD' THEN RAISE EXCEPTION 'A02_C_BUNDLE_ANCHOR';END IF;
  ELSE
   SELECT x INTO STRICT e FROM jsonb_array_elements(ci#>'{basis,economicContributions}')a(x) WHERE x->'economicContributionRef'=c->'economicOccurrenceRef';
   IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(ci->'allocations')a(x) WHERE x->'costOccurrenceRef'=o->'costOccurrenceRef' AND x->'salesLineRef'=p->'salesLineRef') THEN RAISE EXCEPTION 'A02_C_PORTION_ALLOCATION';END IF;
   IF e->>'kind'='LOGISTICS' THEN
    IF c->>'kind'<>'SERVICE' OR p->>'treatment'<>'DIRECT_PRICED' OR l->>'kind'<>'DIRECT' OR r->>'kind'<>'DELIVERY' OR delivery @> jsonb_build_array(l->'salesLineRef') OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(ci->'logisticsPlans')a(x) WHERE x->'costOccurrenceRef'=o->'costOccurrenceRef' AND x->>'mode'='SEPARATE_LINE' AND x->'salesLineRefs'=jsonb_build_array(l->'salesLineRef')) THEN RAISE EXCEPTION 'A02_C_DELIVERY_ANCHOR';END IF;
    delivery:=delivery||jsonb_build_array(l->'salesLineRef');
   ELSIF r->>'kind'='DELIVERY' THEN RAISE EXCEPTION 'A02_C_DELIVERY_ANCHOR';END IF;
  END IF;
  bound:=bound||jsonb_build_array(t||jsonb_build_object('economicOccurrenceRef',c->'economicOccurrenceRef','costOrigin',o));
 END LOOP;
 IF NOT m5dev.c_same_set(consumed,(SELECT jsonb_agg(y->'portionRef') FROM jsonb_array_elements(contrib)a(x) CROSS JOIN LATERAL jsonb_array_elements(x->'confirmedPortions')q(y))) OR NOT m5dev.c_same_set(delivery,(SELECT COALESCE(jsonb_agg(x->'salesLineRef'),'[]') FROM jsonb_array_elements(ci#>'{basis,allocationRecipients}')a(x) WHERE x->>'kind'='DELIVERY')) THEN RAISE EXCEPTION 'A02_C_PORTION_COVERAGE';END IF;
 FOR l IN SELECT x FROM jsonb_array_elements(ls)a(x) LOOP
  IF (SELECT count(*) FROM jsonb_array_elements(req)a(x) WHERE x->'salesLineRef'=l->'salesLineRef' AND x->>'treatment'='DIRECT_PRICED')<>1 OR (l->>'kind'='BUNDLE' AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(req)a(x) WHERE x->'salesLineRef'=l->'salesLineRef' AND x->>'treatment'='INCLUDED_IN_BUNDLE')) THEN RAISE EXCEPTION 'A02_C_LINE_COVERAGE';END IF;
  SELECT jsonb_agg(DISTINCT src) INTO line_origins FROM jsonb_array_elements(req)a(x) JOIN LATERAL jsonb_array_elements(contrib)q(y) ON y->'sellableContributionRef'=x->'contributionRef' CROSS JOIN LATERAL jsonb_array_elements(y->'sourceOccurrenceRefs')u(src) WHERE x->'salesLineRef'=l->'salesLineRef';
  IF NOT m5dev.c_same_set(line_origins,l->'sourceOccurrenceRefs') THEN RAISE EXCEPTION 'A02_C_LINE_ORIGIN';END IF;
 END LOOP;
 FOR s IN SELECT x FROM jsonb_array_elements(cv->'sections')a(x) LOOP
  IF section_refs @> jsonb_build_array(s->'sectionRef') THEN RAISE EXCEPTION 'A02_C_SECTION_COVERAGE';END IF;section_refs:=section_refs||jsonb_build_array(s->'sectionRef');
  FOR v IN SELECT x FROM jsonb_array_elements(s->'salesLineRefs')a(x) LOOP
   IF assigned_lines @> jsonb_build_array(v) OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(ls)a(x) WHERE x->'salesLineRef'=v AND x->'sectionRef'=s->'sectionRef') THEN RAISE EXCEPTION 'A02_C_SECTION_COVERAGE';END IF;assigned_lines:=assigned_lines||jsonb_build_array(v);
  END LOOP;
  sections:=sections||jsonb_build_array(s||jsonb_build_object('exactCost',m5dev.c_view_cost(rs,s->'salesLineRefs')));
 END LOOP;
 IF NOT m5dev.c_same_set(assigned_lines,all_line_refs) THEN RAISE EXCEPTION 'A02_C_SECTION_COVERAGE';END IF;
 FOR g IN SELECT x FROM jsonb_array_elements(cv->'quoteGroups')a(x) LOOP
  IF group_refs @> jsonb_build_array(g->'quoteGroupRef') THEN RAISE EXCEPTION 'A02_C_GROUP_COVERAGE';END IF;group_refs:=group_refs||jsonb_build_array(g->'quoteGroupRef');ids:='[]';
  FOR v IN SELECT x FROM jsonb_array_elements(g->'sectionRefs')a(x) LOOP
   IF assigned_sections @> jsonb_build_array(v) THEN RAISE EXCEPTION 'A02_C_GROUP_COVERAGE';END IF;assigned_sections:=assigned_sections||jsonb_build_array(v);
   SELECT x INTO STRICT s FROM jsonb_array_elements(cv->'sections')a(x) WHERE x->'sectionRef'=v;ids:=ids||(s->'salesLineRefs');
  END LOOP;
  groups:=groups||jsonb_build_array(jsonb_build_object('quoteGroupRef',g->'quoteGroupRef','salesLineRefs',ids,'exactCost',m5dev.c_view_cost(rs,ids)));
 END LOOP;
 IF NOT m5dev.c_same_set(section_refs,assigned_sections) THEN RAISE EXCEPTION 'A02_C_GROUP_COVERAGE';END IF;
 FOR p IN SELECT x FROM jsonb_array_elements(cv->'projections')a(x) LOOP
  IF projection_refs @> jsonb_build_array(p->'projectionRef') OR NOT all_line_refs @> (p->'salesLineRefs') THEN RAISE EXCEPTION 'A02_C_PROJECTION_COVERAGE';END IF;projection_refs:=projection_refs||jsonb_build_array(p->'projectionRef');
  projections:=projections||jsonb_build_array(p||jsonb_build_object('kind','NON_ADDITIVE','exactCost',m5dev.c_view_cost(rs,p->'salesLineRefs')));
 END LOOP;
 IF cc->>'state'='CALCULATED' THEN
  IF m5dev.c_view_cost(rs,all_line_refs) IS DISTINCT FROM cc#>'{scope,exactCost}' THEN RAISE EXCEPTION 'A02_C_VIEW_LINE_CONSERVATION';END IF;
  end_q:=z;FOR v IN SELECT x FROM jsonb_array_elements(sections)a(x) LOOP end_q:=m5dev.c_op(end_q,v->'exactCost','+');END LOOP;IF end_q IS DISTINCT FROM cc#>'{scope,exactCost}' THEN RAISE EXCEPTION 'A02_C_VIEW_SECTION_CONSERVATION';END IF;
  end_q:=z;FOR v IN SELECT x FROM jsonb_array_elements(groups)a(x) LOOP end_q:=m5dev.c_op(end_q,v->'exactCost','+');END LOOP;IF end_q IS DISTINCT FROM cc#>'{scope,exactCost}' THEN RAISE EXCEPTION 'A02_C_VIEW_GROUP_CONSERVATION';END IF;
 END IF;
 RETURN jsonb_build_object('kind','A02_COST_AND_SELLABLE_COVERAGE_V1','algorithmVersion','A02_COST_AND_SELLABLE_COVERAGE_RATIONAL_V1','state',cc->'state','costResult',cc,'coverageState','VALIDATED','coverage',jsonb_build_object('coveredContributionRefs',all_contrib_refs,'additiveSalesLineRefs',all_line_refs,'portions',bound,'sections',sections,'quoteGroups',groups,'projections',projections),'scope',scope,'issues',cc->'issues');
END $$;

-- Relational immutable provenance; only fixed projection triggers can populate
-- these children after the parent snapshot is checked against sealed inputs.
CREATE TABLE m5dev.c_confirmation_identity(draft_id uuid NOT NULL REFERENCES m5dev.c_draft_input(draft_id),receipt_ref uuid PRIMARY KEY);
CREATE TABLE m5dev.c_confirmation_slot(draft_id uuid NOT NULL REFERENCES m5dev.c_draft_input(draft_id),receipt_ref uuid PRIMARY KEY REFERENCES m5dev.c_confirmation_identity(receipt_ref),kind text NOT NULL,subject_ref uuid NOT NULL,evidence_ref uuid NOT NULL,UNIQUE(draft_id,kind,subject_ref));
CREATE TABLE m5dev.c_cost_occurrence_version(draft_id uuid NOT NULL,costing_id uuid NOT NULL,cost_occurrence_ref uuid NOT NULL,cost_version_ref uuid NOT NULL UNIQUE,kind text NOT NULL,cost_snapshot jsonb NOT NULL,PRIMARY KEY(draft_id,cost_occurrence_ref),UNIQUE(draft_id,costing_id,cost_occurrence_ref,cost_version_ref),FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.c_draft_input(costing_id,draft_id));
CREATE TABLE m5dev.c_economic_coverage(draft_id uuid NOT NULL,costing_id uuid NOT NULL,economic_contribution_ref uuid NOT NULL,cost_occurrence_ref uuid NOT NULL,cost_version_ref uuid NOT NULL,PRIMARY KEY(draft_id,economic_contribution_ref),FOREIGN KEY(draft_id,costing_id,cost_occurrence_ref,cost_version_ref) REFERENCES m5dev.c_cost_occurrence_version(draft_id,costing_id,cost_occurrence_ref,cost_version_ref));
CREATE TABLE m5dev.c_cost_basis_link(draft_id uuid NOT NULL,costing_id uuid NOT NULL,cost_occurrence_ref uuid NOT NULL,cost_version_ref uuid NOT NULL,base_occurrence_ref uuid NOT NULL,base_version_ref uuid NOT NULL,PRIMARY KEY(draft_id,cost_occurrence_ref,base_occurrence_ref),FOREIGN KEY(draft_id,costing_id,cost_occurrence_ref,cost_version_ref) REFERENCES m5dev.c_cost_occurrence_version(draft_id,costing_id,cost_occurrence_ref,cost_version_ref),FOREIGN KEY(draft_id,costing_id,base_occurrence_ref,base_version_ref) REFERENCES m5dev.c_cost_occurrence_version(draft_id,costing_id,cost_occurrence_ref,cost_version_ref));
CREATE TABLE m5dev.c_sales_line_version(draft_id uuid NOT NULL,costing_id uuid NOT NULL,sales_line_ref uuid NOT NULL,recipient_kind text NOT NULL CHECK(recipient_kind IN ('STANDARD','DELIVERY')),line_snapshot jsonb NULL,PRIMARY KEY(draft_id,sales_line_ref),UNIQUE(draft_id,costing_id,sales_line_ref),FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.c_draft_input(costing_id,draft_id));
CREATE TABLE m5dev.c_allocation_intent(draft_id uuid NOT NULL,costing_id uuid NOT NULL,allocation_ref uuid NOT NULL,cost_occurrence_ref uuid NOT NULL,cost_version_ref uuid NOT NULL,sales_line_ref uuid NOT NULL,allocation_snapshot jsonb NOT NULL,PRIMARY KEY(draft_id,allocation_ref),UNIQUE(draft_id,cost_occurrence_ref,sales_line_ref),FOREIGN KEY(draft_id,costing_id,cost_occurrence_ref,cost_version_ref) REFERENCES m5dev.c_cost_occurrence_version(draft_id,costing_id,cost_occurrence_ref,cost_version_ref),FOREIGN KEY(draft_id,costing_id,sales_line_ref) REFERENCES m5dev.c_sales_line_version(draft_id,costing_id,sales_line_ref));
CREATE TABLE m5dev.c_logistics_plan(draft_id uuid NOT NULL,costing_id uuid NOT NULL,cost_occurrence_ref uuid NOT NULL,cost_version_ref uuid NOT NULL,plan_snapshot jsonb NOT NULL,PRIMARY KEY(draft_id,cost_occurrence_ref),FOREIGN KEY(draft_id,costing_id,cost_occurrence_ref,cost_version_ref) REFERENCES m5dev.c_cost_occurrence_version(draft_id,costing_id,cost_occurrence_ref,cost_version_ref));
CREATE TABLE m5dev.c_sellable_binding(draft_id uuid NOT NULL,costing_id uuid NOT NULL,sellable_contribution_ref uuid NOT NULL,economic_occurrence_ref uuid NOT NULL,cost_occurrence_ref uuid NULL,cost_version_ref uuid NULL,contribution_snapshot jsonb NOT NULL,PRIMARY KEY(draft_id,sellable_contribution_ref),UNIQUE(draft_id,economic_occurrence_ref),UNIQUE(draft_id,costing_id,sellable_contribution_ref),CHECK((cost_occurrence_ref IS NULL)=(cost_version_ref IS NULL)),FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.c_draft_input(costing_id,draft_id),FOREIGN KEY(draft_id,costing_id,cost_occurrence_ref,cost_version_ref) REFERENCES m5dev.c_cost_occurrence_version(draft_id,costing_id,cost_occurrence_ref,cost_version_ref));
CREATE TABLE m5dev.c_coverage_portion(draft_id uuid NOT NULL,costing_id uuid NOT NULL,portion_ref uuid NOT NULL,sellable_contribution_ref uuid NOT NULL,sales_line_ref uuid NOT NULL,portion_snapshot jsonb NOT NULL,PRIMARY KEY(draft_id,portion_ref),UNIQUE(draft_id,costing_id,portion_ref),FOREIGN KEY(draft_id,costing_id,sellable_contribution_ref) REFERENCES m5dev.c_sellable_binding(draft_id,costing_id,sellable_contribution_ref),FOREIGN KEY(draft_id,costing_id,sales_line_ref) REFERENCES m5dev.c_sales_line_version(draft_id,costing_id,sales_line_ref));
CREATE TABLE m5dev.c_view_version(draft_id uuid NOT NULL,costing_id uuid NOT NULL,kind text NOT NULL CHECK(kind IN('SECTION','GROUP','PROJECTION')),view_ref uuid NOT NULL,view_snapshot jsonb NOT NULL,PRIMARY KEY(draft_id,kind,view_ref),UNIQUE(draft_id,costing_id,kind,view_ref),FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.c_draft_input(costing_id,draft_id));
CREATE FUNCTION m5dev.c_project_draft() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,m5dev AS $$
DECLARE i jsonb:=NEW.input_snapshot;ci jsonb:=i->'costing';cv jsonb:=i->'coverage';v jsonb;c jsonb;k text;key text;BEGIN
 IF NEW.kind='UNKNOWN' THEN RETURN NEW;END IF;
 INSERT INTO m5dev.c_confirmation_identity VALUES(NEW.draft_id,(NEW.confirmation_receipt->>'planAdoptionRef')::uuid);
 FOR v IN SELECT x FROM jsonb_array_elements(NEW.confirmation_receipt->'confirmations')a(x) LOOP
  INSERT INTO m5dev.c_confirmation_identity VALUES(NEW.draft_id,(v->>'receiptRef')::uuid);
  INSERT INTO m5dev.c_confirmation_slot VALUES(NEW.draft_id,(v->>'receiptRef')::uuid,v->>'kind',(v->>'subjectRef')::uuid,(v->>'evidenceRef')::uuid);
 END LOOP;
 FOR c IN SELECT x FROM jsonb_array_elements(ci->'costInputs')a(x) LOOP INSERT INTO m5dev.c_cost_occurrence_version VALUES(NEW.draft_id,NEW.costing_id,(c->>'costOccurrenceRef')::uuid,(c->>'costVersionRef')::uuid,c->>'kind',c);END LOOP;
 FOR c IN SELECT x FROM jsonb_array_elements(ci->'costInputs')a(x) LOOP
  FOR v IN SELECT x FROM jsonb_array_elements(c->'coveredEconomicContributionRefs')a(x) LOOP INSERT INTO m5dev.c_economic_coverage VALUES(NEW.draft_id,NEW.costing_id,(v#>>'{}')::uuid,(c->>'costOccurrenceRef')::uuid,(c->>'costVersionRef')::uuid);END LOOP;
  FOR v IN SELECT x FROM jsonb_array_elements(c->'basisOccurrenceRefs')a(x) LOOP INSERT INTO m5dev.c_cost_basis_link VALUES(NEW.draft_id,NEW.costing_id,(c->>'costOccurrenceRef')::uuid,(c->>'costVersionRef')::uuid,(v->>'costOccurrenceRef')::uuid,(v->>'costVersionRef')::uuid);END LOOP;
 END LOOP;
 FOR c IN SELECT x FROM jsonb_array_elements(ci#>'{basis,allocationRecipients}')a(x) LOOP
  SELECT x INTO v FROM jsonb_array_elements(COALESCE(cv->'salesLines','[]'))a(x) WHERE x->'salesLineRef'=c->'salesLineRef';
  INSERT INTO m5dev.c_sales_line_version VALUES(NEW.draft_id,NEW.costing_id,(c->>'salesLineRef')::uuid,c->>'kind',v);
 END LOOP;
 FOR v IN SELECT x FROM jsonb_array_elements(ci->'allocations')a(x) LOOP INSERT INTO m5dev.c_allocation_intent VALUES(NEW.draft_id,NEW.costing_id,(v->>'allocationRef')::uuid,(v->>'costOccurrenceRef')::uuid,(v->>'costVersionRef')::uuid,(v->>'salesLineRef')::uuid,v);END LOOP;
 FOR v IN SELECT x FROM jsonb_array_elements(ci->'logisticsPlans')a(x) LOOP INSERT INTO m5dev.c_logistics_plan VALUES(NEW.draft_id,NEW.costing_id,(v->>'costOccurrenceRef')::uuid,(v->>'costVersionRef')::uuid,v);END LOOP;
 IF cv->>'kind'='EXPLICIT' THEN
  FOR c IN SELECT x FROM jsonb_array_elements(cv#>'{basis,contributions}')a(x) LOOP INSERT INTO m5dev.c_sellable_binding VALUES(NEW.draft_id,NEW.costing_id,(c->>'sellableContributionRef')::uuid,(c->>'economicOccurrenceRef')::uuid,(c#>>'{costOrigin,costOccurrenceRef}')::uuid,(c#>>'{costOrigin,costVersionRef}')::uuid,c);END LOOP;
  FOR v IN SELECT x FROM jsonb_array_elements(cv#>'{commercialCoveragePlan,portions}')a(x) LOOP INSERT INTO m5dev.c_coverage_portion VALUES(NEW.draft_id,NEW.costing_id,(v->>'portionRef')::uuid,(v->>'contributionRef')::uuid,(v->>'salesLineRef')::uuid,v);END LOOP;
  FOR k,key IN VALUES('SECTION','sections'),('GROUP','quoteGroups'),('PROJECTION','projections') LOOP
   FOR v IN SELECT x FROM jsonb_array_elements(cv->key)a(x) LOOP INSERT INTO m5dev.c_view_version VALUES(NEW.draft_id,NEW.costing_id,k,(v->>CASE k WHEN 'SECTION' THEN 'sectionRef' WHEN 'GROUP' THEN 'quoteGroupRef' ELSE 'projectionRef' END)::uuid,v);END LOOP;
  END LOOP;
 END IF;
 RETURN NEW;END $$;
CREATE TRIGGER c_project_draft AFTER INSERT ON m5dev.c_draft_input FOR EACH ROW EXECUTE FUNCTION m5dev.c_project_draft();
CREATE TABLE m5dev.c_calculation_result(calculation_id uuid PRIMARY KEY,costing_id uuid NOT NULL,draft_id uuid NOT NULL,algorithm_version text NOT NULL CHECK(algorithm_version='A02_COST_AND_SELLABLE_COVERAGE_RATIONAL_V1'),input_digest text NOT NULL CHECK(m5dev.digest_text(input_digest)),input_snapshot jsonb NOT NULL CHECK(jsonb_typeof(input_snapshot)='object' AND octet_length(input_snapshot::text)<=4194304),result_snapshot jsonb NOT NULL CHECK(jsonb_typeof(result_snapshot)='object' AND octet_length(result_snapshot::text)<=8388608),state text NOT NULL CHECK(state IN ('CALCULATED','INCOMPLETE')),coverage_state text NOT NULL CHECK(coverage_state IN ('VALIDATED','UNKNOWN')),plan_id uuid NOT NULL REFERENCES m5dev.fixture_c_plan_version(id),UNIQUE(calculation_id,costing_id,draft_id),FOREIGN KEY(costing_id,draft_id,calculation_id) REFERENCES m5dev.calculation_version(costing_id,draft_id,id),FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.c_draft_input(costing_id,draft_id));
CREATE FUNCTION m5dev.c_guard_calculation_result() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE c m5dev.calculation_version%ROWTYPE;d m5dev.draft_version%ROWTYPE;di m5dev.c_draft_input%ROWTYPE;expected jsonb;BEGIN
 SELECT * INTO STRICT c FROM m5dev.calculation_version WHERE id=NEW.calculation_id AND costing_id=NEW.costing_id AND draft_id=NEW.draft_id;
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=c.draft_id AND costing_id=c.costing_id;
 SELECT * INTO STRICT di FROM m5dev.c_draft_input WHERE draft_id=c.draft_id AND costing_id=c.costing_id;PERFORM 1 FROM m5dev.costing_root WHERE id=c.costing_id FOR UPDATE;
 IF c.composition_profile IS DISTINCT FROM 'A02_C_V1' OR d.composition_profile IS DISTINCT FROM 'A02_C_V1' OR di.kind<>'SELECT_PLAN' OR di.plan_id IS DISTINCT FROM NEW.plan_id OR NEW.input_snapshot IS DISTINCT FROM di.input_snapshot OR NEW.input_digest IS DISTINCT FROM di.input_digest OR c.input_snapshot IS DISTINCT FROM NEW.input_snapshot#>'{costing,procurement}' OR NOT EXISTS(SELECT 1 FROM m5dev.costing_root r WHERE r.id=c.costing_id AND r.version::bigint+1=c.root_generation AND r.current_draft_id=d.id) OR NOT EXISTS(SELECT 1 FROM m5dev.calculation_scope WHERE calculation_id=c.id AND scope_snapshot=m5dev.a02_scope_expected(c.id)) THEN RAISE EXCEPTION 'A02_C_CALCULATION_LINK';END IF;
 IF m5dev.c_locked_plan(d,di.plan_id,c.created_at) IS DISTINCT FROM di.plan_snapshot THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_C_PLAN_STALE';END IF;
 expected:=m5dev.c_expected_combined(NEW.input_snapshot,c.result_snapshot);
 IF NEW.result_snapshot IS DISTINCT FROM expected OR NEW.state IS DISTINCT FROM expected->>'state' OR NEW.coverage_state IS DISTINCT FROM expected->>'coverageState' THEN RAISE EXCEPTION 'A02_C_RESULT_MISMATCH';END IF;RETURN NEW;
END $$;
CREATE TRIGGER exact_c_calculation_result BEFORE INSERT ON m5dev.c_calculation_result FOR EACH ROW EXECUTE FUNCTION m5dev.c_guard_calculation_result();
CREATE TABLE m5dev.c_calculation_cost_result(calculation_id uuid NOT NULL,costing_id uuid NOT NULL,draft_id uuid NOT NULL,cost_occurrence_ref uuid NOT NULL,cost_version_ref uuid NOT NULL,line_snapshot jsonb NOT NULL,PRIMARY KEY(calculation_id,cost_occurrence_ref),FOREIGN KEY(calculation_id,costing_id,draft_id) REFERENCES m5dev.c_calculation_result(calculation_id,costing_id,draft_id),FOREIGN KEY(draft_id,costing_id,cost_occurrence_ref,cost_version_ref) REFERENCES m5dev.c_cost_occurrence_version(draft_id,costing_id,cost_occurrence_ref,cost_version_ref));
CREATE TABLE m5dev.c_calculation_recipient_result(calculation_id uuid NOT NULL,costing_id uuid NOT NULL,draft_id uuid NOT NULL,sales_line_ref uuid NOT NULL,line_snapshot jsonb NOT NULL,PRIMARY KEY(calculation_id,sales_line_ref),FOREIGN KEY(calculation_id,costing_id,draft_id) REFERENCES m5dev.c_calculation_result(calculation_id,costing_id,draft_id),FOREIGN KEY(draft_id,costing_id,sales_line_ref) REFERENCES m5dev.c_sales_line_version(draft_id,costing_id,sales_line_ref));
CREATE TABLE m5dev.c_calculation_scope(calculation_id uuid PRIMARY KEY,costing_id uuid NOT NULL,draft_id uuid NOT NULL,scope_snapshot jsonb NOT NULL,FOREIGN KEY(calculation_id,costing_id,draft_id) REFERENCES m5dev.c_calculation_result(calculation_id,costing_id,draft_id));
CREATE TABLE m5dev.c_calculation_coverage(calculation_id uuid NOT NULL,costing_id uuid NOT NULL,draft_id uuid NOT NULL,portion_ref uuid NOT NULL,portion_snapshot jsonb NOT NULL,PRIMARY KEY(calculation_id,portion_ref),FOREIGN KEY(calculation_id,costing_id,draft_id) REFERENCES m5dev.c_calculation_result(calculation_id,costing_id,draft_id),FOREIGN KEY(draft_id,costing_id,portion_ref) REFERENCES m5dev.c_coverage_portion(draft_id,costing_id,portion_ref));
CREATE TABLE m5dev.c_calculation_view(calculation_id uuid NOT NULL,costing_id uuid NOT NULL,draft_id uuid NOT NULL,kind text NOT NULL,view_ref uuid NOT NULL,view_snapshot jsonb NOT NULL,PRIMARY KEY(calculation_id,kind,view_ref),FOREIGN KEY(calculation_id,costing_id,draft_id) REFERENCES m5dev.c_calculation_result(calculation_id,costing_id,draft_id),FOREIGN KEY(draft_id,costing_id,kind,view_ref) REFERENCES m5dev.c_view_version(draft_id,costing_id,kind,view_ref));
CREATE FUNCTION m5dev.c_project_calculation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,m5dev AS $$
DECLARE rs jsonb:=NEW.result_snapshot;v jsonb;k text;key text;BEGIN
 FOR v IN SELECT x FROM jsonb_array_elements(rs#>'{costResult,costLines}')a(x) LOOP INSERT INTO m5dev.c_calculation_cost_result VALUES(NEW.calculation_id,NEW.costing_id,NEW.draft_id,(v->>'costOccurrenceRef')::uuid,(v->>'costVersionRef')::uuid,v);END LOOP;
 FOR v IN SELECT x FROM jsonb_array_elements(rs#>'{costResult,recipientCosts}')a(x) LOOP INSERT INTO m5dev.c_calculation_recipient_result VALUES(NEW.calculation_id,NEW.costing_id,NEW.draft_id,(v->>'salesLineRef')::uuid,v);END LOOP;
 INSERT INTO m5dev.c_calculation_scope VALUES(NEW.calculation_id,NEW.costing_id,NEW.draft_id,jsonb_build_object('costScope',rs#>'{costResult,scope}','combinedScope',rs->'scope','coverageState',rs->'coverageState'));
 IF NEW.coverage_state='VALIDATED' THEN
  FOR v IN SELECT x FROM jsonb_array_elements(rs#>'{coverage,portions}')a(x) LOOP INSERT INTO m5dev.c_calculation_coverage VALUES(NEW.calculation_id,NEW.costing_id,NEW.draft_id,(v->>'portionRef')::uuid,v);END LOOP;
  FOR k,key IN VALUES('SECTION','sections'),('GROUP','quoteGroups'),('PROJECTION','projections') LOOP FOR v IN SELECT x FROM jsonb_array_elements(rs#>ARRAY['coverage',key])a(x) LOOP INSERT INTO m5dev.c_calculation_view VALUES(NEW.calculation_id,NEW.costing_id,NEW.draft_id,k,(v->>CASE k WHEN 'SECTION' THEN 'sectionRef' WHEN 'GROUP' THEN 'quoteGroupRef' ELSE 'projectionRef' END)::uuid,v);END LOOP;END LOOP;
 END IF;
 RETURN NEW;END $$;
CREATE TRIGGER c_project_calculation AFTER INSERT ON m5dev.c_calculation_result FOR EACH ROW EXECUTE FUNCTION m5dev.c_project_calculation();

-- Independently verify the normalized sealed records before command/root and
-- deferred finalization. A missing projection is never a successful version.
CREATE FUNCTION m5dev.c_draft_projection_complete(ref uuid) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE di m5dev.c_draft_input%ROWTYPE;i jsonb;ci jsonb;cv jsonb;expected bigint;
BEGIN
 SELECT * INTO di FROM m5dev.c_draft_input WHERE draft_id=ref;IF NOT FOUND THEN RETURN false;END IF;
 i:=di.input_snapshot;ci:=i->'costing';cv:=i->'coverage';
 IF di.kind='UNKNOWN' THEN
  RETURN NOT EXISTS(SELECT 1 FROM m5dev.c_confirmation_identity WHERE draft_id=ref)
  AND NOT EXISTS(SELECT 1 FROM m5dev.c_confirmation_slot WHERE draft_id=ref)
  AND NOT EXISTS(SELECT 1 FROM m5dev.c_cost_occurrence_version WHERE draft_id=ref)
  AND NOT EXISTS(SELECT 1 FROM m5dev.c_economic_coverage WHERE draft_id=ref)
  AND NOT EXISTS(SELECT 1 FROM m5dev.c_cost_basis_link WHERE draft_id=ref)
  AND NOT EXISTS(SELECT 1 FROM m5dev.c_sales_line_version WHERE draft_id=ref)
  AND NOT EXISTS(SELECT 1 FROM m5dev.c_allocation_intent WHERE draft_id=ref)
  AND NOT EXISTS(SELECT 1 FROM m5dev.c_logistics_plan WHERE draft_id=ref)
  AND NOT EXISTS(SELECT 1 FROM m5dev.c_sellable_binding WHERE draft_id=ref)
  AND NOT EXISTS(SELECT 1 FROM m5dev.c_coverage_portion WHERE draft_id=ref)
  AND NOT EXISTS(SELECT 1 FROM m5dev.c_view_version WHERE draft_id=ref);
 END IF;
 IF (SELECT count(*) FROM m5dev.c_confirmation_identity WHERE draft_id=ref)<>1+jsonb_array_length(di.confirmation_receipt->'confirmations')
 OR NOT EXISTS(SELECT 1 FROM m5dev.c_confirmation_identity WHERE draft_id=ref AND receipt_ref::text=di.confirmation_receipt->>'planAdoptionRef')
 OR (SELECT count(*) FROM m5dev.c_confirmation_slot WHERE draft_id=ref)<>jsonb_array_length(di.confirmation_receipt->'confirmations')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(di.confirmation_receipt->'confirmations')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.c_confirmation_slot q WHERE q.draft_id=ref AND q.receipt_ref::text=x->>'receiptRef' AND q.kind=x->>'kind' AND q.subject_ref::text=x->>'subjectRef' AND q.evidence_ref::text=x->>'evidenceRef'))
 OR (SELECT count(*) FROM m5dev.c_cost_occurrence_version WHERE draft_id=ref)<>jsonb_array_length(ci->'costInputs')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(ci->'costInputs')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.c_cost_occurrence_version q WHERE q.draft_id=ref AND q.cost_occurrence_ref::text=x->>'costOccurrenceRef' AND q.cost_version_ref::text=x->>'costVersionRef' AND q.kind=x->>'kind' AND q.cost_snapshot=x))
 OR (SELECT count(*) FROM m5dev.c_economic_coverage WHERE draft_id=ref)<>jsonb_array_length(ci#>'{basis,economicContributions}')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(ci->'costInputs')a(x) CROSS JOIN LATERAL jsonb_array_elements(x->'coveredEconomicContributionRefs')b(y) WHERE NOT EXISTS(SELECT 1 FROM m5dev.c_economic_coverage q WHERE q.draft_id=ref AND q.cost_occurrence_ref::text=x->>'costOccurrenceRef' AND q.cost_version_ref::text=x->>'costVersionRef' AND q.economic_contribution_ref::text=y#>>'{}'))
 OR (SELECT count(*) FROM m5dev.c_cost_basis_link WHERE draft_id=ref)<>(SELECT COALESCE(sum(jsonb_array_length(x->'basisOccurrenceRefs')),0) FROM jsonb_array_elements(ci->'costInputs')a(x))
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(ci->'costInputs')a(x) CROSS JOIN LATERAL jsonb_array_elements(x->'basisOccurrenceRefs')b(y) WHERE NOT EXISTS(SELECT 1 FROM m5dev.c_cost_basis_link q WHERE q.draft_id=ref AND q.cost_occurrence_ref::text=x->>'costOccurrenceRef' AND q.cost_version_ref::text=x->>'costVersionRef' AND q.base_occurrence_ref::text=y->>'costOccurrenceRef' AND q.base_version_ref::text=y->>'costVersionRef'))
 OR (SELECT count(*) FROM m5dev.c_sales_line_version WHERE draft_id=ref)<>jsonb_array_length(ci#>'{basis,allocationRecipients}')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(ci#>'{basis,allocationRecipients}')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.c_sales_line_version q WHERE q.draft_id=ref AND q.sales_line_ref::text=x->>'salesLineRef' AND q.recipient_kind=x->>'kind' AND q.line_snapshot IS NOT DISTINCT FROM (SELECT z FROM jsonb_array_elements(COALESCE(cv->'salesLines','[]'))b(z) WHERE z->'salesLineRef'=x->'salesLineRef')))
 OR (SELECT count(*) FROM m5dev.c_allocation_intent WHERE draft_id=ref)<>jsonb_array_length(ci->'allocations')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(ci->'allocations')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.c_allocation_intent q WHERE q.draft_id=ref AND q.allocation_ref::text=x->>'allocationRef' AND q.allocation_snapshot=x AND q.cost_occurrence_ref::text=x->>'costOccurrenceRef' AND q.cost_version_ref::text=x->>'costVersionRef' AND q.sales_line_ref::text=x->>'salesLineRef'))
 OR (SELECT count(*) FROM m5dev.c_logistics_plan WHERE draft_id=ref)<>jsonb_array_length(ci->'logisticsPlans')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(ci->'logisticsPlans')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.c_logistics_plan q WHERE q.draft_id=ref AND q.cost_occurrence_ref::text=x->>'costOccurrenceRef' AND q.cost_version_ref::text=x->>'costVersionRef' AND q.plan_snapshot=x))
 THEN RETURN false;END IF;
 IF cv->>'kind'='UNKNOWN' THEN RETURN NOT EXISTS(SELECT 1 FROM m5dev.c_sellable_binding WHERE draft_id=ref) AND NOT EXISTS(SELECT 1 FROM m5dev.c_coverage_portion WHERE draft_id=ref) AND NOT EXISTS(SELECT 1 FROM m5dev.c_view_version WHERE draft_id=ref);END IF;
 expected:=jsonb_array_length(cv->'sections')+jsonb_array_length(cv->'quoteGroups')+jsonb_array_length(cv->'projections');
 RETURN (SELECT count(*) FROM m5dev.c_sellable_binding WHERE draft_id=ref)=jsonb_array_length(cv#>'{basis,contributions}')
 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(cv#>'{basis,contributions}')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.c_sellable_binding q WHERE q.draft_id=ref AND q.sellable_contribution_ref::text=x->>'sellableContributionRef' AND q.economic_occurrence_ref::text=x->>'economicOccurrenceRef' AND q.cost_occurrence_ref::text IS NOT DISTINCT FROM x#>>'{costOrigin,costOccurrenceRef}' AND q.cost_version_ref::text IS NOT DISTINCT FROM x#>>'{costOrigin,costVersionRef}' AND q.contribution_snapshot=x))
 AND (SELECT count(*) FROM m5dev.c_coverage_portion WHERE draft_id=ref)=jsonb_array_length(cv#>'{commercialCoveragePlan,portions}')
 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(cv#>'{commercialCoveragePlan,portions}')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.c_coverage_portion q WHERE q.draft_id=ref AND q.portion_ref::text=x->>'portionRef' AND q.sellable_contribution_ref::text=x->>'contributionRef' AND q.sales_line_ref::text=x->>'salesLineRef' AND q.portion_snapshot=x))
 AND (SELECT count(*) FROM m5dev.c_view_version WHERE draft_id=ref)=expected
 AND NOT EXISTS(SELECT 1 FROM (SELECT 'SECTION' kind,x->>'sectionRef' ref,x FROM jsonb_array_elements(cv->'sections')a(x) UNION ALL SELECT 'GROUP',x->>'quoteGroupRef',x FROM jsonb_array_elements(cv->'quoteGroups')a(x) UNION ALL SELECT 'PROJECTION',x->>'projectionRef',x FROM jsonb_array_elements(cv->'projections')a(x))v WHERE NOT EXISTS(SELECT 1 FROM m5dev.c_view_version q WHERE q.draft_id=di.draft_id AND q.kind=v.kind AND q.view_ref::text=v.ref AND q.view_snapshot=v.x));
END $$;
CREATE FUNCTION m5dev.c_calc_projection_complete(ref uuid) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE cr m5dev.c_calculation_result%ROWTYPE;rs jsonb;cv jsonb;expected bigint;BEGIN
 SELECT * INTO cr FROM m5dev.c_calculation_result WHERE calculation_id=ref;IF NOT FOUND THEN RETURN false;END IF;rs:=cr.result_snapshot;cv:=rs->'coverage';
 IF (SELECT count(*) FROM m5dev.c_calculation_cost_result WHERE calculation_id=ref)<>jsonb_array_length(rs#>'{costResult,costLines}')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(rs#>'{costResult,costLines}')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.c_calculation_cost_result q WHERE q.calculation_id=ref AND q.cost_occurrence_ref::text=x->>'costOccurrenceRef' AND q.cost_version_ref::text=x->>'costVersionRef' AND q.line_snapshot=x))
 OR (SELECT count(*) FROM m5dev.c_calculation_recipient_result WHERE calculation_id=ref)<>jsonb_array_length(rs#>'{costResult,recipientCosts}')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(rs#>'{costResult,recipientCosts}')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.c_calculation_recipient_result q WHERE q.calculation_id=ref AND q.sales_line_ref::text=x->>'salesLineRef' AND q.line_snapshot=x))
 OR NOT EXISTS(SELECT 1 FROM m5dev.c_calculation_scope q WHERE q.calculation_id=ref AND q.scope_snapshot=jsonb_build_object('costScope',rs#>'{costResult,scope}','combinedScope',rs->'scope','coverageState',rs->'coverageState'))
 THEN RETURN false;END IF;
 IF cr.coverage_state='UNKNOWN' THEN RETURN NOT EXISTS(SELECT 1 FROM m5dev.c_calculation_coverage WHERE calculation_id=ref) AND NOT EXISTS(SELECT 1 FROM m5dev.c_calculation_view WHERE calculation_id=ref);END IF;
 expected:=jsonb_array_length(cv->'sections')+jsonb_array_length(cv->'quoteGroups')+jsonb_array_length(cv->'projections');
 RETURN (SELECT count(*) FROM m5dev.c_calculation_coverage WHERE calculation_id=ref)=jsonb_array_length(cv->'portions')
 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(cv->'portions')a(x) WHERE NOT EXISTS(SELECT 1 FROM m5dev.c_calculation_coverage q WHERE q.calculation_id=ref AND q.portion_ref::text=x->>'portionRef' AND q.portion_snapshot=x))
 AND (SELECT count(*) FROM m5dev.c_calculation_view WHERE calculation_id=ref)=expected
 AND NOT EXISTS(SELECT 1 FROM (SELECT 'SECTION' kind,x->>'sectionRef' vref,x FROM jsonb_array_elements(cv->'sections')a(x) UNION ALL SELECT 'GROUP',x->>'quoteGroupRef',x FROM jsonb_array_elements(cv->'quoteGroups')a(x) UNION ALL SELECT 'PROJECTION',x->>'projectionRef',x FROM jsonb_array_elements(cv->'projections')a(x))v WHERE NOT EXISTS(SELECT 1 FROM m5dev.c_calculation_view q WHERE q.calculation_id=cr.calculation_id AND q.kind=v.kind AND q.view_ref::text=v.vref AND q.view_snapshot=v.x));
END $$;

-- Composition must participate in the same root-generation command, not a
-- side ledger or late append. Final source check after all native locks.
CREATE FUNCTION m5dev.c_guard_root() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.current_draft_id IS DISTINCT FROM OLD.current_draft_id AND NOT m5dev.c_draft_projection_complete(NEW.current_draft_id) THEN RAISE EXCEPTION 'A02_C_DRAFT_INTENT_REQUIRED';END IF;
 IF TG_OP='UPDATE' AND NEW.current_draft_id=OLD.current_draft_id AND NOT m5dev.c_calc_projection_complete(NEW.current_calculation_id) THEN RAISE EXCEPTION 'A02_C_CALCULATION_REQUIRED';END IF;
 RETURN NEW;END $$;
CREATE TRIGGER c_root_complete BEFORE UPDATE ON m5dev.costing_root FOR EACH ROW EXECUTE FUNCTION m5dev.c_guard_root();
CREATE FUNCTION m5dev.c_guard_draft_command() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.draft_version%ROWTYPE;ci m5dev.c_draft_input%ROWTYPE;BEGIN
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=NEW.result_draft_id AND costing_id=NEW.result_id;
 SELECT * INTO STRICT ci FROM m5dev.c_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
 IF NOT m5dev.c_draft_projection_complete(d.id) THEN RAISE EXCEPTION 'A02_C_DRAFT_INTENT_REQUIRED';END IF;
 IF m5dev.c_locked_plan(d,ci.plan_id,NEW.created_at) IS DISTINCT FROM ci.plan_snapshot THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_C_PLAN_STALE';END IF;
 RETURN NEW;END $$;
CREATE TRIGGER c_draft_command_seal BEFORE INSERT ON m5dev.command_receipt FOR EACH ROW EXECUTE FUNCTION m5dev.c_guard_draft_command();
CREATE FUNCTION m5dev.c_guard_calc_command() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.draft_version%ROWTYPE;ci m5dev.c_draft_input%ROWTYPE;BEGIN
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=NEW.result_draft_id AND costing_id=NEW.result_id;
 SELECT * INTO STRICT ci FROM m5dev.c_draft_input WHERE draft_id=d.id AND costing_id=d.costing_id;
 IF NOT m5dev.c_calc_projection_complete(NEW.result_calculation_id) THEN RAISE EXCEPTION 'A02_C_CALCULATION_REQUIRED';END IF;
 IF m5dev.c_locked_plan(d,ci.plan_id,NEW.created_at) IS DISTINCT FROM ci.plan_snapshot THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_C_PLAN_STALE';END IF;
 RETURN NEW;END $$;
CREATE TRIGGER c_calc_command_seal BEFORE INSERT ON m5dev.calculation_command_receipt FOR EACH ROW EXECUTE FUNCTION m5dev.c_guard_calc_command();
CREATE FUNCTION m5dev.c_complete_draft() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$ BEGIN
 IF NEW.composition_profile='A02_C_V1' AND NOT m5dev.c_draft_projection_complete(NEW.id) THEN RAISE EXCEPTION 'A02_C_DRAFT_INTENT_REQUIRED';END IF; RETURN NULL;END $$;
CREATE CONSTRAINT TRIGGER c_complete_draft AFTER INSERT ON m5dev.draft_version DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION m5dev.c_complete_draft();

CREATE FUNCTION m5dev.audit_c_valid(p_actor_kind text,p_actor uuid,p_operator text,p_action text,p_entity text,p_entity_id uuid,p_outcome text,p_reason text,p_changes jsonb,p_source_hash bytea) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE k text; v bigint;n bigint;c bigint;r bigint;p bigint;
BEGIN
 IF NOT COALESCE(p_action='m5.costing.composition.calculated' AND p_actor_kind='STAFF' AND p_actor IS NOT NULL AND p_operator IS NULL AND p_source_hash IS NULL AND jsonb_typeof(p_changes)='object',false) THEN RETURN false;END IF;
 IF p_outcome='DENIED' THEN RETURN COALESCE(p_entity IS NULL AND p_entity_id IS NULL AND p_changes='{}'::jsonb AND p_reason IN ('AUTH_REQUIRED','FORBIDDEN','PASSWORD_CHANGE_REQUIRED','NOT_FOUND','VALIDATION_ERROR','VERSION_CONFLICT','IDEMPOTENCY_KEY_REUSED','INVALID_STATE_TRANSITION','DEPENDENCY_UNAVAILABLE'),false);END IF;
 IF NOT COALESCE(p_outcome='SUCCESS' AND p_reason='COST_COMPOSITION_CALCULATED' AND p_entity='Costing' AND p_entity_id IS NOT NULL AND m5dev.a02_object(p_changes,ARRAY['inquiryId','draftVersionId','calculationVersionId','version','procurementOccurrenceCount','costOccurrenceCount','allocatedRecipientCount','coveragePortionCount','coverageState','state']) AND p_changes->'state' IN ('"CALCULATED"'::jsonb,'"INCOMPLETE"'::jsonb) AND p_changes->'coverageState' IN ('"VALIDATED"'::jsonb,'"UNKNOWN"'::jsonb),false) THEN RETURN false;END IF;
 FOREACH k IN ARRAY ARRAY['inquiryId','draftVersionId','calculationVersionId'] LOOP IF NOT m5dev.a02_uuid(p_changes->k) THEN RETURN false; END IF;END LOOP;
 FOREACH k IN ARRAY ARRAY['version','procurementOccurrenceCount','costOccurrenceCount','allocatedRecipientCount','coveragePortionCount'] LOOP IF NOT COALESCE(jsonb_typeof(p_changes->k)='number' AND (p_changes->>k) ~ '^(0|[1-9][0-9]{0,9})$',false) THEN RETURN false;END IF;END LOOP;
 v:=(p_changes->>'version')::bigint;n:=(p_changes->>'procurementOccurrenceCount')::bigint;c:=(p_changes->>'costOccurrenceCount')::bigint;r:=(p_changes->>'allocatedRecipientCount')::bigint;p:=(p_changes->>'coveragePortionCount')::bigint;
 RETURN COALESCE(v BETWEEN 2 AND 2147483647 AND n BETWEEN 1 AND 32 AND c BETWEEN n AND 32 AND r BETWEEN 1 AND 32 AND ((p_changes->>'coverageState'='VALIDATED' AND p BETWEEN 1 AND 128) OR (p_changes->>'coverageState'='UNKNOWN' AND p=0 AND p_changes->>'state'='INCOMPLETE')),false);
END $$;
DO $audit$ DECLARE c text;old_expr text;BEGIN
 FOREACH c IN ARRAY ARRAY['audit_event_entity_type_check','audit_event_registry_check'] LOOP
 SELECT pg_get_expr(conbin,conrelid) INTO STRICT old_expr FROM pg_constraint WHERE conrelid='public.audit_event'::regclass AND conname=c;
 EXECUTE format('ALTER TABLE public.audit_event DROP CONSTRAINT %I',c);
 EXECUTE format('ALTER TABLE public.audit_event ADD CONSTRAINT %I CHECK(CASE WHEN action=''m5.costing.composition.calculated'' THEN COALESCE(m5dev.audit_c_valid(actor_kind,actor_user_id,operator_label,action,entity_type,entity_id,outcome,reason_code,changes,source_hash),false) ELSE (%s) END)',c,old_expr);
 END LOOP;
END $audit$;
CREATE FUNCTION m5dev.c_calc_audit_changes(c m5dev.calculation_version,r m5dev.costing_root) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT jsonb_build_object('inquiryId',r.inquiry_id,'draftVersionId',c.draft_id,'calculationVersionId',c.id,'version',c.root_generation,
 'procurementOccurrenceCount',(SELECT count(*) FROM m5dev.calculation_line WHERE calculation_id=c.id),
 'costOccurrenceCount',(SELECT count(*) FROM m5dev.c_calculation_cost_result WHERE calculation_id=c.id),
 'allocatedRecipientCount',(SELECT count(*) FROM m5dev.c_calculation_recipient_result WHERE calculation_id=c.id),
 'coveragePortionCount',(SELECT count(*) FROM m5dev.c_calculation_coverage WHERE calculation_id=c.id),'coverageState',cr.coverage_state,'state',cr.state)
 FROM m5dev.c_calculation_result cr WHERE cr.calculation_id=c.id
$$;
CREATE UNIQUE INDEX c_success_calc_once ON public.audit_event((changes->>'calculationVersionId')) WHERE outcome='SUCCESS' AND action='m5.costing.composition.calculated';
CREATE FUNCTION m5dev.c_guard_success_audit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$ BEGIN
 IF NEW.action='m5.costing.calculated' THEN
  IF EXISTS(SELECT 1 FROM m5dev.calculation_version WHERE composition_profile='A02_C_V1' AND id::text=NEW.changes->>'calculationVersionId') THEN RAISE EXCEPTION 'A02_C_WRONG_AUDIT_ACTION';END IF;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM m5dev.calculation_version c JOIN m5dev.costing_root r ON r.id=c.costing_id JOIN m5dev.calculation_command_receipt q ON q.result_calculation_id=c.id JOIN m5dev.c_calculation_result cr ON cr.calculation_id=c.id
   WHERE c.composition_profile='A02_C_V1' AND r.current_draft_id=c.draft_id AND r.current_calculation_id=c.id AND r.version=c.root_generation AND NEW.actor_kind='STAFF' AND NEW.actor_user_id=c.created_by AND NEW.entity_type='Costing' AND NEW.entity_id=r.id AND NEW.changes=m5dev.c_calc_audit_changes(c,r)) THEN RAISE EXCEPTION 'A02_C_AUDIT_CONFLICT';END IF;
 END IF;RETURN NEW;END $$;
CREATE TRIGGER c_exact_success_audit BEFORE INSERT ON public.audit_event FOR EACH ROW WHEN(NEW.outcome='SUCCESS' AND NEW.action IN('m5.costing.calculated','m5.costing.composition.calculated')) EXECUTE FUNCTION m5dev.c_guard_success_audit();
CREATE OR REPLACE FUNCTION m5dev.a02_guard_complete_calc() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM m5dev.costing_root r WHERE r.id=NEW.costing_id AND r.version=NEW.root_generation AND r.current_draft_id=NEW.draft_id AND r.current_calculation_id=NEW.id)
 OR NOT EXISTS(SELECT 1 FROM m5dev.calculation_scope s WHERE s.calculation_id=NEW.id AND s.scope_snapshot=m5dev.a02_scope_expected(NEW.id))
 OR NOT EXISTS(SELECT 1 FROM m5dev.calculation_command_receipt q WHERE q.result_calculation_id=NEW.id)
 THEN RAISE EXCEPTION 'A02_CALCULATION_INCOMPLETE';END IF;
 IF NEW.composition_profile='A02_C_V1' THEN
  IF NOT m5dev.c_calc_projection_complete(NEW.id)
  OR (SELECT count(*) FROM public.audit_event a JOIN m5dev.costing_root r ON r.id=NEW.costing_id WHERE a.actor_kind='STAFF' AND a.actor_user_id=NEW.created_by AND a.entity_type='Costing' AND a.entity_id=NEW.costing_id AND a.outcome='SUCCESS' AND a.action='m5.costing.composition.calculated' AND a.reason_code='COST_COMPOSITION_CALCULATED' AND a.changes=m5dev.c_calc_audit_changes(NEW,r))<>1 THEN RAISE EXCEPTION 'A02_C_CALCULATION_INCOMPLETE';END IF;
 ELSE
  IF (SELECT count(*) FROM public.audit_event a JOIN m5dev.costing_root r ON r.id=NEW.costing_id WHERE a.actor_kind='STAFF' AND a.actor_user_id=NEW.created_by AND a.entity_type='Costing' AND a.entity_id=NEW.costing_id AND a.outcome='SUCCESS' AND a.action='m5.costing.calculated' AND a.reason_code='PROCUREMENT_CALCULATED' AND a.changes=m5dev.a02_calc_audit_changes(NEW,r))<>1 THEN RAISE EXCEPTION 'A02_CALCULATION_INCOMPLETE';END IF;
 END IF;RETURN NULL;
END $$;

DO $grants$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['fixture_c_economic_basis_version','fixture_c_sellable_basis_version','fixture_c_plan_version'] LOOP
 EXECUTE format('CREATE TRIGGER fixture_runtime_immutable BEFORE UPDATE ON m5dev.%I FOR EACH ROW EXECUTE FUNCTION m5dev.fixture_mutation_guard()',t);
 EXECUTE format('CREATE TRIGGER fixture_no_delete BEFORE DELETE ON m5dev.%I FOR EACH ROW EXECUTE FUNCTION m5dev.reject_mutation()',t);
 EXECUTE format('CREATE TRIGGER fixture_no_truncate BEFORE TRUNCATE ON m5dev.%I FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation()',t);
 EXECUTE format('REVOKE ALL ON m5dev.%I FROM PUBLIC,stdu_runtime,m5dev_fixture',t);
 EXECUTE format('GRANT SELECT ON m5dev.%I TO stdu_runtime,m5dev_fixture',t);
 EXECUTE format('GRANT UPDATE(id) ON m5dev.%I TO stdu_runtime',t);
 EXECUTE format('GRANT INSERT,UPDATE(is_current) ON m5dev.%I TO m5dev_fixture',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['c_draft_input','c_confirmation_identity','c_confirmation_slot','c_cost_occurrence_version','c_economic_coverage','c_cost_basis_link','c_sales_line_version','c_allocation_intent','c_logistics_plan','c_sellable_binding','c_coverage_portion','c_view_version','c_calculation_result','c_calculation_cost_result','c_calculation_recipient_result','c_calculation_scope','c_calculation_coverage','c_calculation_view'] LOOP
 EXECUTE format('CREATE TRIGGER history_immutable BEFORE UPDATE OR DELETE ON m5dev.%I FOR EACH ROW EXECUTE FUNCTION m5dev.reject_mutation()',t);
 EXECUTE format('CREATE TRIGGER history_no_truncate BEFORE TRUNCATE ON m5dev.%I FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation()',t);
 EXECUTE format('REVOKE ALL ON m5dev.%I FROM PUBLIC,stdu_runtime,m5dev_fixture',t);
 EXECUTE format('GRANT SELECT ON m5dev.%I TO stdu_runtime',t);
 END LOOP;
END $grants$;
GRANT INSERT ON m5dev.c_draft_input,m5dev.c_calculation_result TO stdu_runtime;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA m5dev FROM PUBLIC;
GRANT EXECUTE ON FUNCTION m5dev.c_array(jsonb,integer,integer),m5dev.c_refs(jsonb,integer,integer),m5dev.c_same_set(jsonb,jsonb),m5dev.c_digest(jsonb),m5dev.c_unit(jsonb),m5dev.c_reason(jsonb),m5dev.c_stamp(jsonb),m5dev.c_portion_shape(jsonb,boolean),m5dev.c_cost_template_shape(jsonb),m5dev.c_slots(jsonb,jsonb,uuid),m5dev.a02_canonical(jsonb) TO stdu_runtime,m5dev_fixture;
GRANT EXECUTE ON FUNCTION m5dev.c_draft_projection_complete(uuid),m5dev.c_calc_projection_complete(uuid),m5dev.c_scope(m5dev.draft_version),m5dev.c_pair(numeric,numeric),m5dev.c_op(jsonb,jsonb,text),m5dev.c_locked_plan(m5dev.draft_version,uuid,timestamptz),m5dev.c_proc_input(m5dev.draft_version),m5dev.c_version_ref(jsonb,jsonb),m5dev.c_slot_receipt(jsonb,text,jsonb),m5dev.c_materialized_input(m5dev.draft_version,jsonb,jsonb,uuid,timestamptz,text),m5dev.c_expected_cost_result(jsonb,jsonb),m5dev.c_view_cost(jsonb,jsonb),m5dev.c_expected_combined(jsonb,jsonb),m5dev.audit_c_valid(text,uuid,text,text,text,uuid,text,text,jsonb,bytea),m5dev.c_calc_audit_changes(m5dev.calculation_version,m5dev.costing_root) TO stdu_runtime;
