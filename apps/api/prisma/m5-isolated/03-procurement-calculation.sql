-- A02-P actual isolated procurement-only fixture profile. Never a deploy
-- migration, actual M3/M4 adapter, sales pricing or quote readiness. The owner
-- verifier pins exact 00/01 bytes and actual A01 catalog preimage twice under
-- the same transaction before this additive DDL. Old writer must be stopped.
DO $guard$
DECLARE r jsonb:=current_setting('m5dev.a02_install',true)::jsonb;
BEGIN
 IF current_user<>'postgres' OR session_user<>'postgres' OR current_database()<>'stdu_m5_a01_test'
 OR current_setting('server_version_num')::integer<>180006 OR pg_is_in_recovery()
 OR NOT COALESCE(r->>'profile'='a02-v1' AND r->>'preimage'='6a8852dd0ecfedc8d7d1491795a62f8affbc97892dedd688f906165fbd9db413' AND r->>'a02Digest' ~ '^[0-9a-f]{64}$',false)
 OR to_regclass('m5dev.a02_marker') IS NOT NULL OR to_regclass('m5dev.structure_marker') IS NOT NULL
 OR EXISTS(SELECT 1 FROM pg_stat_activity WHERE datid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND pid<>pg_backend_pid() AND backend_type='client backend')
 OR NOT EXISTS(SELECT 1 FROM m5dev.instance_marker m WHERE m.singleton
   AND m.run_id::text=r->>'runId' AND m.marker_digest=r->>'parentDigest'
   AND m.system_identifier=(SELECT system_identifier::text FROM pg_control_system()) AND m.system_identifier=r->>'systemIdentifier'
   AND m.database_oid=(SELECT oid::text FROM pg_database WHERE datname=current_database() AND pg_get_userbyid(datdba)='postgres') AND m.database_oid=r->>'databaseOid'
   AND m.database_name=current_database() AND m.database_name=r->>'databaseName' AND m.owner_role='postgres' AND m.runtime_role='stdu_runtime' AND m.fixture_role='m5dev_fixture'
   AND m.server_host=host(inet_server_addr()) AND m.server_host='127.0.0.1' AND m.server_host=r->>'host'
   AND m.server_port=inet_server_port() AND m.server_port::text=r->>'port'
   AND m.postmaster_started_at=to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AND m.postmaster_started_at=r->>'postmasterStartedAt')
 THEN RAISE EXCEPTION 'A02_OWNER_MARKER_MISMATCH'; END IF;
END $guard$;

CREATE TABLE m5dev.a02_marker (
 singleton boolean PRIMARY KEY CHECK(singleton),profile text NOT NULL CHECK(profile='a02-v1'),
 parent_digest text NOT NULL CHECK(m5dev.digest_text(parent_digest)),a02_digest text NOT NULL CHECK(m5dev.digest_text(a02_digest)),
 run_id uuid NOT NULL,system_identifier text NOT NULL,database_oid text NOT NULL,database_name text NOT NULL CHECK(database_name='stdu_m5_a01_test'),
 server_host text NOT NULL CHECK(server_host='127.0.0.1'),server_port integer NOT NULL CHECK(server_port BETWEEN 1025 AND 65535),postmaster_started_at text NOT NULL,
 CHECK(parent_digest<>a02_digest)
);
INSERT INTO m5dev.a02_marker(singleton,profile,parent_digest,a02_digest,run_id,system_identifier,database_oid,database_name,server_host,server_port,postmaster_started_at)
SELECT true,'a02-v1',marker_digest,current_setting('m5dev.a02_install')::jsonb->>'a02Digest',run_id,system_identifier,database_oid,database_name,server_host,server_port,postmaster_started_at
FROM m5dev.instance_marker WHERE singleton;
CREATE TRIGGER a02_marker_immutable BEFORE UPDATE OR DELETE ON m5dev.a02_marker FOR EACH ROW EXECUTE FUNCTION m5dev.reject_mutation();
CREATE TRIGGER a02_marker_no_truncate BEFORE TRUNCATE ON m5dev.a02_marker FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation();
REVOKE ALL ON m5dev.a02_marker FROM PUBLIC,stdu_runtime,m5dev_fixture;
GRANT SELECT ON m5dev.a02_marker TO stdu_runtime,m5dev_fixture;
REVOKE ALL ON m5dev.instance_marker FROM PUBLIC,stdu_runtime,m5dev_fixture;

-- Keep every original draft.no and command receipt/result_version unchanged.
-- Historical rows get NULL explicit generation and an exact generated fallback;
-- no UPDATE/backfill. New A02 successors MUST state their actual generation.
ALTER TABLE m5dev.costing_root DROP CONSTRAINT costing_root_exact_current_pointer;
ALTER TABLE m5dev.draft_version ADD COLUMN root_version_at_creation integer NULL;
ALTER TABLE m5dev.draft_version ADD COLUMN effective_root_version integer GENERATED ALWAYS AS (COALESCE(root_version_at_creation,no)) STORED;
ALTER TABLE m5dev.draft_version ADD CONSTRAINT a02_root_version_bounds CHECK(root_version_at_creation IS NULL OR root_version_at_creation>=no);
ALTER TABLE m5dev.draft_version ADD CONSTRAINT a02_draft_generation_unique UNIQUE(costing_id,effective_root_version);
ALTER TABLE m5dev.draft_version ADD CONSTRAINT a02_draft_generation_key UNIQUE(costing_id,id,effective_root_version);
ALTER TABLE m5dev.costing_root ADD CONSTRAINT costing_root_exact_current_pointer
 FOREIGN KEY(id,current_draft_id) REFERENCES m5dev.draft_version(costing_id,id)
 ON UPDATE NO ACTION ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED;
-- Resolve the exact predecessor FK by its actual invariant rather than a
-- generated/truncated name. The catalog guard has pinned its entire definition.
DO $old_fk$
DECLARE fk text;
BEGIN
 SELECT conname INTO STRICT fk FROM pg_constraint WHERE conrelid='m5dev.command_receipt'::regclass AND contype='f' AND confrelid='m5dev.draft_version'::regclass;
 EXECUTE format('ALTER TABLE m5dev.command_receipt DROP CONSTRAINT %I',fk);
END $old_fk$;
ALTER TABLE m5dev.command_receipt ADD CONSTRAINT a02_command_generation_fk
 FOREIGN KEY(result_id,result_draft_id,result_version) REFERENCES m5dev.draft_version(costing_id,id,effective_root_version) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- One new isolated permission only. No ordinary role registry or staff grants.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.permission WHERE code='pricing.costings.calculate' OR id='a0200000-0000-4000-8000-000000000001')
 THEN RAISE EXCEPTION 'A02_PERMISSION_PREIMAGE_MISMATCH'; END IF;
END $$;
INSERT INTO public.permission(id,code,description) VALUES('a0200000-0000-4000-8000-000000000001','pricing.costings.calculate','Calculate scoped synthetic A02 procurement only.');

-- Fictional exact authoritative source. Source templates are typed immutable
-- evidence; every manager choice creates its own four distinct receipt IDs.
CREATE FUNCTION m5dev.a02_object(v jsonb,keys text[]) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN jsonb_typeof(v)='object' THEN v ?& keys AND (SELECT count(*) FROM jsonb_object_keys(v))=cardinality(keys) ELSE false END
$$;
CREATE FUNCTION m5dev.a02_uuid(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT COALESCE(jsonb_typeof(v)='string' AND length(v#>>'{}')=36 AND (v#>>'{}') ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$',false)
$$;
CREATE FUNCTION m5dev.a02_decimal(v jsonb,zero_ok boolean) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT COALESCE(jsonb_typeof(v)='string' AND (m5dev.positive_decimal(v#>>'{}') OR (zero_ok AND v#>>'{}'='0')),false)
$$;
CREATE FUNCTION m5dev.a02_pair(v jsonb,zero_ok boolean) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE n text; d text;
BEGIN
 IF NOT m5dev.a02_object(v,ARRAY['numerator','denominator']) OR jsonb_typeof(v->'numerator') IS DISTINCT FROM 'string' OR jsonb_typeof(v->'denominator') IS DISTINCT FROM 'string' THEN RETURN false; END IF;
 n:=v->>'numerator'; d:=v->>'denominator';
 IF length(n) NOT BETWEEN 1 AND 4096 OR length(d) NOT BETWEEN 1 AND 4096 OR n !~ '^(0|[1-9][0-9]*)$' OR d !~ '^[1-9][0-9]*$' OR n ~ '[^0-9]' OR d ~ '[^0-9]' OR (n='0' AND NOT zero_ok) THEN RETURN false; END IF;
 RETURN gcd(n::numeric,d::numeric)=1;
END $$;
CREATE FUNCTION m5dev.a02_stamp(v jsonb,t timestamptz) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT COALESCE(jsonb_typeof(v)='string' AND m5dev.canonical_time(t) AND v#>>'{}'=m5dev.utc_text(t),false)
$$;
-- Pure input has only closed ASCII property names, UUIDs, dates, canonical
-- decimal/ratio strings and bounded ordinals. Match existing canonical digest
-- (sorted keys, no insignificant whitespace; no floating or locale behavior).
CREATE FUNCTION m5dev.a02_canonical(v jsonb) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE out_text text;
BEGIN
 CASE jsonb_typeof(v)
 WHEN 'object' THEN SELECT '{'||COALESCE(string_agg(to_jsonb(k)::text||':'||m5dev.a02_canonical(x),',' ORDER BY k COLLATE "C"),'')||'}' INTO out_text FROM jsonb_each(v) e(k,x);
 WHEN 'array' THEN SELECT '['||COALESCE(string_agg(m5dev.a02_canonical(x),',' ORDER BY ord),'')||']' INTO out_text FROM jsonb_array_elements(v) WITH ORDINALITY a(x,ord);
 ELSE out_text:=v::text;
 END CASE;
 RETURN out_text;
END $$;

CREATE TABLE m5dev.fixture_a02_policy(
 id uuid PRIMARY KEY,seller_profile_ref uuid NOT NULL REFERENCES m5dev.fixture_seller_profile(id) ON UPDATE RESTRICT ON DELETE RESTRICT,is_current boolean NOT NULL,
 UNIQUE(id,seller_profile_ref)
);
CREATE UNIQUE INDEX fixture_a02_one_current_policy ON m5dev.fixture_a02_policy(seller_profile_ref) WHERE is_current;
ALTER TABLE m5dev.draft_version ADD COLUMN cost_basis_policy_ref uuid NULL;
ALTER TABLE m5dev.draft_version ADD CONSTRAINT a02_draft_policy_fk FOREIGN KEY(cost_basis_policy_ref,seller_profile_ref) REFERENCES m5dev.fixture_a02_policy(id,seller_profile_ref) ON UPDATE RESTRICT ON DELETE RESTRICT;
ALTER TABLE m5dev.draft_version ADD CONSTRAINT a02_draft_policy_generation CHECK((root_version_at_creation IS NULL)=(cost_basis_policy_ref IS NULL));

CREATE TABLE m5dev.fixture_a02_offer_revision(
 revision_ref uuid PRIMARY KEY,offer_ref uuid NOT NULL,seller_profile_ref uuid NOT NULL,cost_basis_policy_ref uuid NOT NULL,
 product_ref uuid NOT NULL,product_version_ref uuid NOT NULL,requested_unit text NOT NULL CHECK(requested_unit='PCS'),
 source_snapshot jsonb NOT NULL CHECK(jsonb_typeof(source_snapshot)='object' AND octet_length(source_snapshot::text)<=8192),
 unit_confirmation jsonb NOT NULL CHECK(octet_length(unit_confirmation::text)<=16384),
 billing_confirmation jsonb NOT NULL CHECK(octet_length(billing_confirmation::text)<=8192),
 amount_basis_confirmation jsonb NOT NULL CHECK(octet_length(amount_basis_confirmation::text)<=8192),
 fx_confirmation jsonb NOT NULL CHECK(octet_length(fx_confirmation::text)<=16384),
 source_observed_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(source_observed_at)),recorded_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(recorded_at)),
 expires_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(expires_at)),cutoff_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(cutoff_at)),
 fx_rate_observed_at timestamptz(6) NULL CHECK(fx_rate_observed_at IS NULL OR m5dev.canonical_time(fx_rate_observed_at)),
 fx_valid_until timestamptz(6) NULL CHECK(fx_valid_until IS NULL OR m5dev.canonical_time(fx_valid_until)),
 is_current boolean NOT NULL,supplier_active boolean NOT NULL,offer_active boolean NOT NULL,match_current boolean NOT NULL,
 CHECK(expires_at=cutoff_at AND expires_at>source_observed_at AND expires_at>recorded_at),
 CHECK(fx_valid_until IS NULL OR (fx_rate_observed_at IS NOT NULL AND fx_valid_until>fx_rate_observed_at)),
 FOREIGN KEY(cost_basis_policy_ref,seller_profile_ref) REFERENCES m5dev.fixture_a02_policy(id,seller_profile_ref) ON UPDATE RESTRICT ON DELETE RESTRICT,
 UNIQUE(offer_ref,revision_ref)
);
CREATE UNIQUE INDEX fixture_a02_offer_one_current ON m5dev.fixture_a02_offer_revision(offer_ref) WHERE is_current;
CREATE FUNCTION m5dev.a02_guard_fixture_offer() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE s jsonb:=NEW.source_snapshot; u jsonb:=NEW.unit_confirmation; b jsonb:=NEW.billing_confirmation; a jsonb:=NEW.amount_basis_confirmation; f jsonb:=NEW.fx_confirmation; k text; v jsonb;
BEGIN
 IF NOT m5dev.a02_object(s,ARRAY['offerRef','offerRevisionRef','supplierRef','supplierVersionRef','effectiveMatchRef','monetaryBasisRevisionRef','productRef','productVersionRef','quotedAmount','currency','priceUnit','sourceObservedAt','recordedAt','expiresAt','cutoffAt']) THEN RAISE EXCEPTION 'A02_SOURCE_SHAPE'; END IF;
 FOREACH k IN ARRAY ARRAY['offerRef','offerRevisionRef','supplierRef','supplierVersionRef','effectiveMatchRef','monetaryBasisRevisionRef','productRef','productVersionRef'] LOOP
  IF NOT m5dev.a02_uuid(s->k) THEN RAISE EXCEPTION 'A02_SOURCE_SHAPE'; END IF;
 END LOOP;
 IF NOT COALESCE(s->>'offerRef'=NEW.offer_ref::text AND s->>'offerRevisionRef'=NEW.revision_ref::text AND s->>'productRef'=NEW.product_ref::text AND s->>'productVersionRef'=NEW.product_version_ref::text
  AND m5dev.a02_decimal(s->'quotedAmount',false) AND s->'currency' IN ('"DST"'::jsonb,'"SRC"'::jsonb) AND s->'priceUnit' IN ('"PCS"'::jsonb,'"PACK"'::jsonb)
  AND m5dev.a02_stamp(s->'sourceObservedAt',NEW.source_observed_at) AND m5dev.a02_stamp(s->'recordedAt',NEW.recorded_at) AND m5dev.a02_stamp(s->'expiresAt',NEW.expires_at) AND m5dev.a02_stamp(s->'cutoffAt',NEW.cutoff_at),false) THEN RAISE EXCEPTION 'A02_SOURCE_FACTS'; END IF;
 IF NOT COALESCE(m5dev.a02_uuid(u->'evidenceRef') AND u->'requestedUnit'=to_jsonb(NEW.requested_unit) AND u->'priceUnit'=s->'priceUnit'
 AND ((u->'kind'='"IDENTICAL"'::jsonb AND m5dev.a02_object(u,ARRAY['kind','requestedUnit','priceUnit','evidenceRef']) AND u->'requestedUnit'=u->'priceUnit')
   OR (u->'kind'='"EXPLICIT_CONVERSION"'::jsonb AND m5dev.a02_object(u,ARRAY['kind','requestedUnit','priceUnit','evidenceRef','priceUnitsPerRequestedUnit']) AND u->'requestedUnit'<>u->'priceUnit' AND m5dev.a02_pair(u->'priceUnitsPerRequestedUnit',false))),false) THEN RAISE EXCEPTION 'A02_UNIT_FACTS'; END IF;
 IF NOT COALESCE(m5dev.a02_uuid(b->'evidenceRef') AND ((b->'kind'='"AS_CONVERTED"'::jsonb AND m5dev.a02_object(b,ARRAY['kind','evidenceRef'])) OR (b->'kind'='"MINIMUM_AND_MULTIPLE"'::jsonb AND m5dev.a02_object(b,ARRAY['kind','evidenceRef','minimumPriceUnits','multiplePriceUnits']) AND m5dev.a02_decimal(b->'minimumPriceUnits',true) AND m5dev.a02_decimal(b->'multiplePriceUnits',false))),false) THEN RAISE EXCEPTION 'A02_BILLING_FACTS'; END IF;
 IF NOT COALESCE(m5dev.a02_uuid(a->'evidenceRef') AND a->'costBasisPolicyVersionRef'=to_jsonb(NEW.cost_basis_policy_ref) AND a->'sourceBasis' IN ('"NET_AMOUNT"'::jsonb,'"GROSS_AMOUNT"'::jsonb,'"EXPLICIT_NO_COMPONENT"'::jsonb)
 AND ((a->'operation'='"WHOLE_QUOTED"'::jsonb AND m5dev.a02_object(a,ARRAY['sourceBasis','operation','evidenceRef','costBasisPolicyVersionRef'])) OR
   (a->'operation' IN ('"ADD_CONFIRMED_NONINCLUDED"'::jsonb,'"REMOVE_CONFIRMED_INCLUDED"'::jsonb) AND m5dev.a02_object(a,ARRAY['sourceBasis','operation','evidenceRef','costBasisPolicyVersionRef','componentPerPriceUnit','componentUnit','componentCurrency']) AND a->'componentUnit'=s->'priceUnit' AND a->'componentCurrency'=s->'currency' AND m5dev.a02_decimal(a->'componentPerPriceUnit',true)
   AND ((a->'operation'='"ADD_CONFIRMED_NONINCLUDED"'::jsonb) OR (a->'operation'='"REMOVE_CONFIRMED_INCLUDED"'::jsonb AND a->'sourceBasis'='"GROSS_AMOUNT"'::jsonb AND (a->>'componentPerPriceUnit')::numeric < (s->>'quotedAmount')::numeric)))),false) THEN RAISE EXCEPTION 'A02_BASIS_FACTS'; END IF;
 IF NOT COALESCE(m5dev.a02_uuid(f->'evidenceRef') AND f->'fromCurrency'=s->'currency' AND f->'toCurrency'='"DST"'::jsonb,false) THEN RAISE EXCEPTION 'A02_FX_FACTS'; END IF;
 IF f->'kind'='"IDENTICAL_CURRENCY"'::jsonb THEN
   IF NOT COALESCE(m5dev.a02_object(f,ARRAY['kind','evidenceRef','fromCurrency','toCurrency']) AND f->'fromCurrency'=f->'toCurrency' AND NEW.fx_rate_observed_at IS NULL AND NEW.fx_valid_until IS NULL,false) THEN RAISE EXCEPTION 'A02_FX_FACTS'; END IF;
 ELSIF f->'kind'='"EXPLICIT_FX"'::jsonb THEN
   v:=f->'validity';
   IF NOT COALESCE(m5dev.a02_object(f,ARRAY['kind','evidenceRef','fromCurrency','toCurrency','targetUnitsPerSourceUnit','sourceRef','rateObservedAt','validity']) AND f->'fromCurrency'<>f->'toCurrency' AND m5dev.a02_uuid(f->'sourceRef') AND m5dev.a02_pair(f->'targetUnitsPerSourceUnit',false) AND m5dev.a02_stamp(f->'rateObservedAt',NEW.fx_rate_observed_at) AND m5dev.a02_uuid(v->'policyVersionRef')
   AND ((v->'kind'='"EXPLICIT_UNTIL"'::jsonb AND m5dev.a02_object(v,ARRAY['kind','policyVersionRef','validUntil']) AND m5dev.a02_stamp(v->'validUntil',NEW.fx_valid_until) AND NEW.fx_valid_until>NEW.fx_rate_observed_at)
   OR (v->'kind'='"EXPLICIT_NO_EXPIRY_REQUIRED"'::jsonb AND m5dev.a02_object(v,ARRAY['kind','policyVersionRef']) AND NEW.fx_valid_until IS NULL)),false) THEN RAISE EXCEPTION 'A02_FX_FACTS'; END IF;
 ELSE RAISE EXCEPTION 'A02_FX_FACTS'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_fixture_a02_offer BEFORE INSERT ON m5dev.fixture_a02_offer_revision FOR EACH ROW EXECUTE FUNCTION m5dev.a02_guard_fixture_offer();
CREATE FUNCTION m5dev.a02_offer_current(f m5dev.fixture_a02_offer_revision,t timestamptz) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT COALESCE(f.is_current AND f.supplier_active AND f.offer_active AND f.match_current AND f.source_observed_at<=t AND f.recorded_at<=t AND f.expires_at>t AND f.cutoff_at>t AND (f.fx_rate_observed_at IS NULL OR f.fx_rate_observed_at<=t) AND (f.fx_valid_until IS NULL OR f.fx_valid_until>t),false)
$$;

CREATE TABLE m5dev.a02_choice_receipt(
 id uuid PRIMARY KEY,costing_id uuid NOT NULL,draft_id uuid NOT NULL,occurrence_ref uuid NOT NULL,
 offer_revision_ref uuid NOT NULL REFERENCES m5dev.fixture_a02_offer_revision(revision_ref) ON UPDATE RESTRICT ON DELETE RESTRICT,
 receipt_snapshot jsonb NOT NULL CHECK(jsonb_typeof(receipt_snapshot)='object' AND octet_length(receipt_snapshot::text)<=65536),
 selected_by uuid NOT NULL REFERENCES public.staff_user(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 selected_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(selected_at)),reason text NOT NULL CHECK(m5dev.reason_text(reason)),
 UNIQUE(costing_id,occurrence_ref,id), UNIQUE(draft_id,occurrence_ref),
 FOREIGN KEY(costing_id,draft_id,occurrence_ref) REFERENCES m5dev.occurrence(costing_id,draft_id,occurrence_ref) ON UPDATE RESTRICT ON DELETE RESTRICT
);
-- Physically immutable typed child receipt identities, one per exact original
-- selection; evidenceRef and source revision may legitimately be shared.
CREATE UNIQUE INDEX a02_unit_receipt_once ON m5dev.a02_choice_receipt((receipt_snapshot#>>'{unitConfirmation,receiptRef}'));
CREATE UNIQUE INDEX a02_billing_receipt_once ON m5dev.a02_choice_receipt((receipt_snapshot#>>'{billingConfirmation,receiptRef}'));
CREATE UNIQUE INDEX a02_basis_receipt_once ON m5dev.a02_choice_receipt((receipt_snapshot#>>'{amountBasisConfirmation,receiptRef}'));
CREATE UNIQUE INDEX a02_fx_receipt_once ON m5dev.a02_choice_receipt((receipt_snapshot#>>'{fxConfirmation,receiptRef}'));
CREATE TABLE m5dev.a02_choice_binding(
 id uuid PRIMARY KEY,costing_id uuid NOT NULL,draft_id uuid NOT NULL,occurrence_ref uuid NOT NULL,
 mode text NOT NULL CHECK(mode IN ('NEW_CHOICE','REBIND','UNKNOWN')),receipt_id uuid NULL,parent_binding_id uuid NULL,
 decided_by uuid NOT NULL REFERENCES public.staff_user(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 decided_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(decided_at)),reason text NOT NULL CHECK(m5dev.reason_text(reason)),
 UNIQUE(draft_id,occurrence_ref),UNIQUE(costing_id,occurrence_ref,id),UNIQUE(costing_id,draft_id,occurrence_ref,id),
 CHECK((mode='NEW_CHOICE' AND receipt_id IS NOT NULL AND parent_binding_id IS NULL) OR
       (mode='REBIND' AND receipt_id IS NOT NULL AND parent_binding_id IS NOT NULL) OR
       (mode='UNKNOWN' AND receipt_id IS NULL AND parent_binding_id IS NULL)),
 FOREIGN KEY(costing_id,draft_id,occurrence_ref) REFERENCES m5dev.occurrence(costing_id,draft_id,occurrence_ref) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(costing_id,occurrence_ref,receipt_id) REFERENCES m5dev.a02_choice_receipt(costing_id,occurrence_ref,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(costing_id,occurrence_ref,parent_binding_id) REFERENCES m5dev.a02_choice_binding(costing_id,occurrence_ref,id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE FUNCTION m5dev.a02_no_new_legacy() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$ BEGIN RAISE EXCEPTION 'A02_LEGACY_READ_ONLY'; END $$;
CREATE TRIGGER a02_old_receipt_read_only BEFORE INSERT ON m5dev.choice_receipt FOR EACH ROW EXECUTE FUNCTION m5dev.a02_no_new_legacy();
CREATE TRIGGER a02_old_binding_read_only BEFORE INSERT ON m5dev.choice_binding FOR EACH ROW EXECUTE FUNCTION m5dev.a02_no_new_legacy();
REVOKE INSERT ON m5dev.choice_receipt,m5dev.choice_binding FROM stdu_runtime;
REVOKE INSERT ON m5dev.fixture_offer_revision FROM m5dev_fixture;
REVOKE UPDATE(is_current,supplier_active,offer_active,match_current) ON m5dev.fixture_offer_revision FROM m5dev_fixture;

CREATE OR REPLACE FUNCTION m5dev.guard_draft() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF NEW.root_version_at_creation IS NULL OR NEW.cost_basis_policy_ref IS NULL THEN RAISE EXCEPTION 'A02_DRAFT_POLICY_REQUIRED'; END IF;
 PERFORM 1 FROM m5dev.costing_root WHERE id=NEW.costing_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'A02_DRAFT_BINDING_CONFLICT'; END IF;
 PERFORM 1 FROM m5dev.fixture_basis WHERE id=NEW.technical_basis_ref FOR SHARE;
 PERFORM 1 FROM m5dev.fixture_seller_profile WHERE id=NEW.seller_profile_ref FOR SHARE;
 PERFORM 1 FROM m5dev.fixture_a02_policy WHERE id=NEW.cost_basis_policy_ref FOR SHARE;
 IF NOT EXISTS(SELECT 1 FROM m5dev.costing_root r JOIN m5dev.fixture_basis b ON b.inquiry_id=r.inquiry_id
    JOIN m5dev.fixture_seller_profile p ON p.id=NEW.seller_profile_ref AND p.seller_ref=NEW.seller_ref AND p.currency=NEW.currency
    JOIN m5dev.fixture_a02_policy cp ON cp.id=NEW.cost_basis_policy_ref AND cp.seller_profile_ref=p.id AND cp.is_current
    WHERE r.id=NEW.costing_id AND b.id=NEW.technical_basis_ref AND b.digest=NEW.technical_basis_digest AND b.is_current AND p.is_current
    AND NEW.created_at BETWEEN transaction_timestamp() AND clock_timestamp()
    AND ((NEW.no=1 AND NEW.root_version_at_creation=1 AND r.version=1 AND r.current_draft_id=NEW.id AND r.current_calculation_id IS NULL AND NEW.created_by=r.created_by AND NEW.created_at=r.created_at)
        OR (NEW.no>1 AND NEW.root_version_at_creation::bigint=r.version::bigint+1 AND NEW.parent_draft_id=r.current_draft_id AND EXISTS(
          SELECT 1 FROM m5dev.draft_version parent WHERE parent.id=r.current_draft_id AND parent.costing_id=r.id AND NEW.no::bigint=parent.no::bigint+1
           AND NEW.technical_basis_ref=parent.technical_basis_ref AND NEW.technical_basis_digest=parent.technical_basis_digest
           AND NEW.seller_profile_ref=parent.seller_profile_ref AND NEW.seller_ref=parent.seller_ref AND NEW.currency=parent.currency
           AND NEW.created_at>=parent.created_at AND NOT EXISTS(SELECT 1 FROM m5dev.calculation_version old_calc WHERE old_calc.costing_id=r.id AND old_calc.created_at>NEW.created_at)))))
 THEN RAISE EXCEPTION 'A02_DRAFT_BINDING_CONFLICT'; END IF;
 RETURN NEW;
END $$;
-- Exact original receipt snapshots are built solely from locked native source
-- facts plus the four new typed IDs and the actual draft occurrence.
CREATE FUNCTION m5dev.a02_guard_receipt() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.draft_version%ROWTYPE;o m5dev.occurrence%ROWTYPE;f m5dev.fixture_a02_offer_revision%ROWTYPE;expected jsonb;k text;actual_now timestamptz;
BEGIN
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=NEW.draft_id AND costing_id=NEW.costing_id;
 SELECT * INTO STRICT o FROM m5dev.occurrence WHERE draft_id=d.id AND costing_id=d.costing_id AND occurrence_ref=NEW.occurrence_ref;
 PERFORM 1 FROM m5dev.costing_root WHERE id=d.costing_id FOR UPDATE;
 PERFORM 1 FROM m5dev.fixture_a02_policy WHERE id=d.cost_basis_policy_ref FOR SHARE;
 SELECT * INTO STRICT f FROM m5dev.fixture_a02_offer_revision WHERE revision_ref=NEW.offer_revision_ref FOR SHARE;
 actual_now:=clock_timestamp();
 IF d.cost_basis_policy_ref IS NULL OR d.no=1 OR EXISTS(SELECT 1 FROM m5dev.command_receipt WHERE result_draft_id=d.id)
    OR NOT EXISTS(SELECT 1 FROM m5dev.costing_root r WHERE r.id=d.costing_id AND r.version::bigint+1=d.root_version_at_creation AND r.current_draft_id=d.parent_draft_id)
    OR NOT EXISTS(SELECT 1 FROM m5dev.fixture_a02_policy p WHERE p.id=d.cost_basis_policy_ref AND p.seller_profile_ref=d.seller_profile_ref AND p.is_current)
    OR (f.seller_profile_ref,f.cost_basis_policy_ref,f.product_ref,f.product_version_ref,f.requested_unit) IS DISTINCT FROM (d.seller_profile_ref,d.cost_basis_policy_ref,o.product_ref,o.product_version_ref,o.unit)
    OR NEW.selected_by IS DISTINCT FROM d.created_by OR NEW.selected_at IS DISTINCT FROM d.created_at OR NEW.selected_at NOT BETWEEN transaction_timestamp() AND actual_now

 THEN RAISE EXCEPTION 'A02_SOURCE_RECEIPT_CONFLICT'; END IF;
 IF NOT m5dev.a02_offer_current(f,NEW.selected_at) OR NOT m5dev.a02_offer_current(f,actual_now) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_SOURCE_STALE'; END IF;
 FOREACH k IN ARRAY ARRAY['unitConfirmation','billingConfirmation','amountBasisConfirmation','fxConfirmation'] LOOP
   IF NOT m5dev.a02_uuid(NEW.receipt_snapshot->k->'receiptRef') THEN RAISE EXCEPTION 'A02_TYPED_RECEIPT_ID'; END IF;
 END LOOP;
 expected:=jsonb_build_object('receiptRef',NEW.id,'originalDraftVersionRef',d.id,'costingRef',d.costing_id,'technicalBasisRef',d.technical_basis_ref,'occurrenceRef',o.occurrence_ref,
  'sellerFinancialProfileVersionRef',d.seller_profile_ref,'costBasisPolicyVersionRef',d.cost_basis_policy_ref,'requestedQuantity',o.quantity,'requestedUnit',o.unit,'source',f.source_snapshot,
  'unitConfirmation',f.unit_confirmation||jsonb_build_object('receiptRef',NEW.receipt_snapshot#>'{unitConfirmation,receiptRef}'),
  'billingConfirmation',f.billing_confirmation||jsonb_build_object('receiptRef',NEW.receipt_snapshot#>'{billingConfirmation,receiptRef}'),
  'amountBasisConfirmation',f.amount_basis_confirmation||jsonb_build_object('receiptRef',NEW.receipt_snapshot#>'{amountBasisConfirmation,receiptRef}'),
  'fxConfirmation',f.fx_confirmation||jsonb_build_object('receiptRef',NEW.receipt_snapshot#>'{fxConfirmation,receiptRef}'));
 IF expected IS DISTINCT FROM NEW.receipt_snapshot THEN RAISE EXCEPTION 'A02_SOURCE_SNAPSHOT_CONFLICT'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_a02_receipt BEFORE INSERT ON m5dev.a02_choice_receipt FOR EACH ROW EXECUTE FUNCTION m5dev.a02_guard_receipt();

CREATE FUNCTION m5dev.a02_guard_binding() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.draft_version%ROWTYPE;o m5dev.occurrence%ROWTYPE;r m5dev.a02_choice_receipt%ROWTYPE;
 prior m5dev.a02_choice_binding%ROWTYPE;pd m5dev.draft_version%ROWTYPE;f m5dev.fixture_a02_offer_revision%ROWTYPE;actual_now timestamptz;
BEGIN
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=NEW.draft_id AND costing_id=NEW.costing_id;
 SELECT * INTO STRICT o FROM m5dev.occurrence WHERE draft_id=d.id AND costing_id=d.costing_id AND occurrence_ref=NEW.occurrence_ref;
 PERFORM 1 FROM m5dev.costing_root WHERE id=d.costing_id FOR UPDATE;
 IF d.cost_basis_policy_ref IS NULL OR EXISTS(SELECT 1 FROM m5dev.command_receipt WHERE result_draft_id=d.id)
  OR NOT EXISTS(SELECT 1 FROM m5dev.costing_root x WHERE x.id=d.costing_id AND ((d.no=1 AND x.version=1 AND x.current_draft_id=d.id AND x.current_calculation_id IS NULL) OR (d.no>1 AND x.version::bigint+1=d.root_version_at_creation AND x.current_draft_id=d.parent_draft_id)))
  OR NEW.decided_by IS DISTINCT FROM d.created_by OR NEW.decided_at IS DISTINCT FROM d.created_at
 THEN RAISE EXCEPTION 'A02_BINDING_ACTOR_CONFLICT'; END IF;
 IF NEW.mode='UNKNOWN' THEN
   IF d.no=1 AND NEW.reason<>'NOT_SELECTED' THEN RAISE EXCEPTION 'A02_INITIAL_BINDING_CONFLICT'; END IF;
   RETURN NEW;
 END IF;
 IF d.no=1 THEN RAISE EXCEPTION 'A02_INITIAL_BINDING_CONFLICT'; END IF;
 SELECT * INTO STRICT r FROM m5dev.a02_choice_receipt WHERE id=NEW.receipt_id AND costing_id=NEW.costing_id AND occurrence_ref=NEW.occurrence_ref;
 IF NEW.mode='NEW_CHOICE' THEN
   IF r.draft_id IS DISTINCT FROM NEW.draft_id OR r.selected_by IS DISTINCT FROM NEW.decided_by OR r.selected_at IS DISTINCT FROM NEW.decided_at OR r.reason IS DISTINCT FROM NEW.reason THEN RAISE EXCEPTION 'A02_NEW_BINDING_CONFLICT'; END IF;
 ELSE
   SELECT * INTO STRICT prior FROM m5dev.a02_choice_binding WHERE id=NEW.parent_binding_id AND costing_id=NEW.costing_id AND occurrence_ref=NEW.occurrence_ref;
   SELECT * INTO STRICT pd FROM m5dev.draft_version WHERE id=prior.draft_id AND costing_id=NEW.costing_id;
   IF prior.draft_id IS DISTINCT FROM d.parent_draft_id OR prior.receipt_id IS DISTINCT FROM NEW.receipt_id OR prior.mode='UNKNOWN'
     OR (pd.technical_basis_ref,pd.technical_basis_digest,pd.seller_profile_ref,pd.seller_ref,pd.currency,pd.cost_basis_policy_ref) IS DISTINCT FROM (d.technical_basis_ref,d.technical_basis_digest,d.seller_profile_ref,d.seller_ref,d.currency,d.cost_basis_policy_ref)
     OR NOT EXISTS(SELECT 1 FROM m5dev.occurrence old_o WHERE old_o.draft_id=pd.id AND old_o.occurrence_ref=NEW.occurrence_ref AND (old_o.product_ref,old_o.product_version_ref,old_o.quantity,old_o.unit)=(o.product_ref,o.product_version_ref,o.quantity,o.unit))
   THEN RAISE EXCEPTION 'A02_REBIND_CONFLICT'; END IF;
 END IF;
 SELECT * INTO STRICT f FROM m5dev.fixture_a02_offer_revision WHERE revision_ref=r.offer_revision_ref FOR SHARE;
 actual_now:=clock_timestamp();
 IF NEW.decided_at NOT BETWEEN transaction_timestamp() AND actual_now
 OR (f.seller_profile_ref,f.cost_basis_policy_ref,f.product_ref,f.product_version_ref,f.requested_unit) IS DISTINCT FROM (d.seller_profile_ref,d.cost_basis_policy_ref,o.product_ref,o.product_version_ref,o.unit)
 THEN RAISE EXCEPTION 'A02_REBIND_SOURCE_CONFLICT'; END IF;
 IF NOT m5dev.a02_offer_current(f,NEW.decided_at) OR NOT m5dev.a02_offer_current(f,actual_now) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_SOURCE_STALE'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_a02_binding BEFORE INSERT ON m5dev.a02_choice_binding FOR EACH ROW EXECUTE FUNCTION m5dev.a02_guard_binding();

CREATE TABLE m5dev.calculation_version(
 id uuid PRIMARY KEY,costing_id uuid NOT NULL,draft_id uuid NOT NULL,no integer NOT NULL CHECK(no BETWEEN 1 AND 2147483647),parent_calculation_id uuid NULL,
 parent_no integer GENERATED ALWAYS AS(CASE WHEN no>1 THEN no-1 ELSE NULL END) STORED,
 root_generation integer NOT NULL CHECK(root_generation BETWEEN 2 AND 2147483647),algorithm_version text NOT NULL CHECK(algorithm_version='A02_PROCUREMENT_RATIONAL_V1'),
 input_digest text NOT NULL CHECK(m5dev.digest_text(input_digest)),input_snapshot jsonb NOT NULL CHECK(jsonb_typeof(input_snapshot)='object' AND octet_length(input_snapshot::text)<=2097152),
 result_snapshot jsonb NOT NULL CHECK(jsonb_typeof(result_snapshot)='object' AND octet_length(result_snapshot::text)<=8388608),
 state text NOT NULL CHECK(state IN ('CALCULATED','INCOMPLETE')),created_by uuid NOT NULL REFERENCES public.staff_user(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 created_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(created_at)),
 CHECK((no=1)=(parent_calculation_id IS NULL)),
 UNIQUE(costing_id,no),UNIQUE(costing_id,id,no),UNIQUE(costing_id,draft_id,id),UNIQUE(costing_id,root_generation),UNIQUE(costing_id,draft_id,id,root_generation),
 FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.draft_version(costing_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(costing_id,parent_calculation_id,parent_no) REFERENCES m5dev.calculation_version(costing_id,id,no) ON UPDATE RESTRICT ON DELETE RESTRICT
);
ALTER TABLE m5dev.costing_root ADD COLUMN current_calculation_id uuid NULL;
ALTER TABLE m5dev.costing_root ADD CONSTRAINT a02_root_exact_calculation_pointer FOREIGN KEY(id,current_draft_id,current_calculation_id,version) REFERENCES m5dev.calculation_version(costing_id,draft_id,id,root_generation) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE m5dev.calculation_line(
 calculation_id uuid NOT NULL,costing_id uuid NOT NULL,draft_id uuid NOT NULL,occurrence_ref uuid NOT NULL,ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 32),
 binding_ref uuid NOT NULL,receipt_ref uuid NULL,line_snapshot jsonb NOT NULL CHECK(jsonb_typeof(line_snapshot)='object' AND octet_length(line_snapshot::text)<=2097152),
 PRIMARY KEY(calculation_id,occurrence_ref),UNIQUE(calculation_id,ordinal),
 FOREIGN KEY(costing_id,draft_id,calculation_id) REFERENCES m5dev.calculation_version(costing_id,draft_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(costing_id,draft_id,occurrence_ref,binding_ref) REFERENCES m5dev.a02_choice_binding(costing_id,draft_id,occurrence_ref,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(costing_id,occurrence_ref,receipt_ref) REFERENCES m5dev.a02_choice_receipt(costing_id,occurrence_ref,id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE TABLE m5dev.calculation_scope(
 calculation_id uuid PRIMARY KEY,costing_id uuid NOT NULL,draft_id uuid NOT NULL,kind text NOT NULL CHECK(kind='PROCUREMENT_ONLY'),currency text NOT NULL CHECK(currency='DST'),
 cost_basis_policy_ref uuid NOT NULL REFERENCES m5dev.fixture_a02_policy(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 exact_numerator text NULL,exact_denominator text NULL,scope_snapshot jsonb NOT NULL CHECK(jsonb_typeof(scope_snapshot)='object' AND octet_length(scope_snapshot::text)<=32768),
 CHECK((exact_numerator IS NULL AND exact_denominator IS NULL) OR (exact_numerator IS NOT NULL AND exact_denominator IS NOT NULL AND m5dev.a02_pair(jsonb_build_object('numerator',exact_numerator,'denominator',exact_denominator),false))),
 FOREIGN KEY(costing_id,draft_id,calculation_id) REFERENCES m5dev.calculation_version(costing_id,draft_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE TABLE m5dev.calculation_command_receipt(
 actor_id uuid NOT NULL REFERENCES public.staff_user(id) ON UPDATE RESTRICT ON DELETE RESTRICT,scope_id uuid NOT NULL,key uuid NOT NULL,
 request_digest text NOT NULL CHECK(m5dev.digest_text(request_digest)),result_id uuid NOT NULL,result_version integer NOT NULL CHECK(result_version BETWEEN 2 AND 2147483647),result_draft_id uuid NOT NULL,result_calculation_id uuid NOT NULL,
 created_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(created_at)),PRIMARY KEY(actor_id,scope_id,key),UNIQUE(result_calculation_id),CHECK(scope_id=result_id),
 FOREIGN KEY(result_id,result_draft_id,result_calculation_id,result_version) REFERENCES m5dev.calculation_version(costing_id,draft_id,id,root_generation) ON UPDATE RESTRICT ON DELETE RESTRICT
);
-- Independent exact structural checker for complete line math: bounded canonical
-- pairs, cross-multiplication, and exact integer billing multiple. PostgreSQL
-- numeric is arbitrary precision here; never use decimal division/rounding of a
-- monetary result. This corroborates the pure kernel, not a second sales engine.
CREATE FUNCTION m5dev.a02_decimal_pair(v text) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE n numeric;d numeric;g numeric;places integer;
BEGIN
 IF v='0' THEN RETURN '{"numerator":"0","denominator":"1"}'::jsonb; END IF;
 places:=CASE WHEN strpos(v,'.')=0 THEN 0 ELSE length(v)-strpos(v,'.') END;
 n:=replace(v,'.','')::numeric; d:=('1'||repeat('0',places))::numeric;g:=gcd(n,d);
 RETURN jsonb_build_object('numerator',div(n,g)::text,'denominator',div(d,g)::text);
END $$;
CREATE FUNCTION m5dev.a02_pair_eq_op(out_pair jsonb,a jsonb,b jsonb,op text) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE onum numeric:=(out_pair->>'numerator')::numeric;oden numeric:=(out_pair->>'denominator')::numeric;
 an numeric:=(a->>'numerator')::numeric;ad numeric:=(a->>'denominator')::numeric;bn numeric:=(b->>'numerator')::numeric;bd numeric:=(b->>'denominator')::numeric;
BEGIN
 RETURN COALESCE(CASE op WHEN '*' THEN onum*ad*bd=an*bn*oden WHEN '+' THEN onum*ad*bd=(an*bd+bn*ad)*oden WHEN '-' THEN onum*ad*bd=(an*bd-bn*ad)*oden ELSE false END,false);
END $$;
CREATE FUNCTION m5dev.a02_pair_cmp(a jsonb,b jsonb) RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT (a->>'numerator')::numeric*(b->>'denominator')::numeric-(b->>'numerator')::numeric*(a->>'denominator')::numeric
$$;
CREATE FUNCTION m5dev.a02_line_math(v jsonb,r jsonb,occ uuid,binding uuid) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE k text;u jsonb:=r->'unitConfirmation';b jsonb:=r->'billingConfirmation';a jsonb:=r->'amountBasisConfirmation';f jsonb:=r->'fxConfirmation';s jsonb:=r->'source';min_pair jsonb;multiple_pair jsonb;required_pair jsonb;bill_pair jsonb;target_pair jsonb;threshold jsonb;qn numeric;qd numeric;qg numeric;one_pair jsonb:='{"numerator":"1","denominator":"1"}'::jsonb;
BEGIN
 IF NOT m5dev.a02_object(v,ARRAY['occurrenceRef','offerFixtureRef','originalQuantity','requestedUnit','priceUnit','quotedUnitPrice','sourceCurrency','calculationCurrency','unitRatio','requiredPriceUnits','billedPriceUnits','extraBilledUnits','normalisedUnitCost','basisAdjustment','fxRatio','sourceExtension','targetExtension','contribution','unitReceiptRef','billingReceiptRef','basisReceiptRef','sourceBasis','normalisation','fxReceiptRef']) THEN RETURN false; END IF;
 FOREACH k IN ARRAY ARRAY['originalQuantity','quotedUnitPrice','unitRatio','requiredPriceUnits','billedPriceUnits','extraBilledUnits','normalisedUnitCost','fxRatio','sourceExtension','targetExtension'] LOOP
  IF NOT m5dev.a02_pair(v->k,k='extraBilledUnits') THEN RETURN false; END IF;
 END LOOP;
 IF v->'basisAdjustment'<>'null'::jsonb AND NOT m5dev.a02_pair(v->'basisAdjustment',true) THEN RETURN false; END IF;
 IF NOT COALESCE(v->'occurrenceRef'=to_jsonb(occ) AND v->'offerFixtureRef'=s->'offerRevisionRef' AND v->'requestedUnit'=r->'requestedUnit' AND v->'priceUnit'=s->'priceUnit' AND v->'sourceCurrency'=s->'currency' AND v->'calculationCurrency'='"DST"'::jsonb
   AND v->'unitReceiptRef'=u->'receiptRef' AND v->'billingReceiptRef'=b->'receiptRef' AND v->'basisReceiptRef'=a->'receiptRef' AND v->'fxReceiptRef'=f->'receiptRef' AND v->'sourceBasis'=a->'sourceBasis' AND v->'normalisation'=a->'operation'
   AND v->'originalQuantity'=m5dev.a02_decimal_pair(r->>'requestedQuantity') AND v->'quotedUnitPrice'=m5dev.a02_decimal_pair(s->>'quotedAmount')
   AND v->'unitRatio'=CASE WHEN u->>'kind'='IDENTICAL' THEN one_pair ELSE u->'priceUnitsPerRequestedUnit' END
   AND v->'fxRatio'=CASE WHEN f->>'kind'='IDENTICAL_CURRENCY' THEN one_pair ELSE f->'targetUnitsPerSourceUnit' END
   AND m5dev.a02_pair_eq_op(v->'requiredPriceUnits',v->'originalQuantity',v->'unitRatio','*')
   AND m5dev.a02_pair_eq_op(v->'extraBilledUnits',v->'billedPriceUnits',v->'requiredPriceUnits','-')
   AND m5dev.a02_pair_eq_op(v->'sourceExtension',v->'billedPriceUnits',v->'normalisedUnitCost','*') AND m5dev.a02_pair_eq_op(v->'targetExtension',v->'sourceExtension',v->'fxRatio','*')
   AND v->'contribution'=jsonb_build_object('contributionRef',binding,'kind','PROCUREMENT','economicContributionRef',occ,'exactCost',v->'targetExtension','currency',jsonb_build_object('kind','SYNTHETIC_KNOWN','code','DST'),'basisPolicyRef',r->'costBasisPolicyVersionRef'),false) THEN RETURN false; END IF;
 IF a->>'operation'='WHOLE_QUOTED' THEN
   IF v->'basisAdjustment' IS DISTINCT FROM 'null'::jsonb OR v->'normalisedUnitCost' IS DISTINCT FROM v->'quotedUnitPrice' THEN RETURN false; END IF;
 ELSE
   IF NOT COALESCE(v->'basisAdjustment'=m5dev.a02_decimal_pair(a->>'componentPerPriceUnit') AND m5dev.a02_pair_eq_op(v->'normalisedUnitCost',v->'quotedUnitPrice',v->'basisAdjustment',CASE WHEN a->>'operation'='ADD_CONFIRMED_NONINCLUDED' THEN '+' ELSE '-' END),false) THEN RETURN false; END IF;
 END IF;
 required_pair:=v->'requiredPriceUnits';bill_pair:=v->'billedPriceUnits';
 IF b->>'kind'='AS_CONVERTED' THEN RETURN bill_pair=required_pair; END IF;
 min_pair:=m5dev.a02_decimal_pair(b->>'minimumPriceUnits');multiple_pair:=m5dev.a02_decimal_pair(b->>'multiplePriceUnits');
 threshold:=CASE WHEN m5dev.a02_pair_cmp(required_pair,min_pair)>=0 THEN required_pair ELSE min_pair END;
 -- The pure kernel bounds the reduced quotient and its integer ceil before
 -- multiplication, even if all final returned pairs would otherwise fit.
 qn:=(threshold->>'numerator')::numeric*(multiple_pair->>'denominator')::numeric;
 qd:=(threshold->>'denominator')::numeric*(multiple_pair->>'numerator')::numeric;
 qg:=gcd(qn,qd);qn:=div(qn,qg);qd:=div(qd,qg);
 IF length(qn::text)>4096 OR length(qd::text)>4096 OR length(div(qn+qd-1,qd)::text)>4096 THEN RETURN false; END IF;
 -- bill is an integral multiple, at least threshold and strictly less than
 -- threshold+multiple => the unique least accepted billing amount.
 RETURN COALESCE(mod((bill_pair->>'numerator')::numeric*(multiple_pair->>'denominator')::numeric,(bill_pair->>'denominator')::numeric*(multiple_pair->>'numerator')::numeric)=0
  AND m5dev.a02_pair_cmp(bill_pair,threshold)>=0
  AND (bill_pair->>'numerator')::numeric*(threshold->>'denominator')::numeric*(multiple_pair->>'denominator')::numeric
     < ((threshold->>'numerator')::numeric*(multiple_pair->>'denominator')::numeric+(multiple_pair->>'numerator')::numeric*(threshold->>'denominator')::numeric)*(bill_pair->>'denominator')::numeric,false);
END $$;

CREATE FUNCTION m5dev.a02_guard_calculation() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.draft_version%ROWTYPE;r m5dev.costing_root%ROWTYPE;prior m5dev.calculation_version%ROWTYPE;f m5dev.fixture_a02_offer_revision%ROWTYPE;rows_json jsonb;expected jsonb;expected_count bigint;actual_now timestamptz;
BEGIN
 SELECT * INTO STRICT r FROM m5dev.costing_root WHERE id=NEW.costing_id FOR UPDATE;
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=NEW.draft_id AND costing_id=r.id;
 IF d.cost_basis_policy_ref IS NULL OR r.current_draft_id IS DISTINCT FROM d.id OR NEW.root_generation::bigint<>r.version::bigint+1 OR NEW.created_at<d.created_at THEN RAISE EXCEPTION 'A02_CALCULATION_DRAFT_CONFLICT'; END IF;
 SELECT * INTO prior FROM m5dev.calculation_version WHERE costing_id=r.id ORDER BY no DESC LIMIT 1;
 IF (prior.id IS NULL AND (NEW.no<>1 OR NEW.parent_calculation_id IS NOT NULL)) OR (prior.id IS NOT NULL AND (NEW.no::bigint<>prior.no::bigint+1 OR NEW.parent_calculation_id IS DISTINCT FROM prior.id OR NEW.created_at<prior.created_at)) THEN RAISE EXCEPTION 'A02_CALCULATION_CHAIN_CONFLICT'; END IF;
 PERFORM 1 FROM m5dev.fixture_basis WHERE id=d.technical_basis_ref FOR SHARE;
 PERFORM 1 FROM m5dev.fixture_seller_profile WHERE id=d.seller_profile_ref FOR SHARE;
 PERFORM 1 FROM m5dev.fixture_a02_policy WHERE id=d.cost_basis_policy_ref FOR SHARE;
 IF NOT EXISTS(SELECT 1 FROM m5dev.fixture_basis b JOIN m5dev.fixture_seller_profile p ON p.id=d.seller_profile_ref JOIN m5dev.fixture_a02_policy cp ON cp.id=d.cost_basis_policy_ref AND cp.seller_profile_ref=p.id
  WHERE b.id=d.technical_basis_ref AND b.inquiry_id=r.inquiry_id AND b.digest=d.technical_basis_digest AND b.is_current AND p.seller_ref=d.seller_ref AND p.currency=d.currency AND p.is_current AND cp.is_current) THEN RAISE EXCEPTION 'A02_CALCULATION_AUTHORITY_CONFLICT'; END IF;
 -- Lock distinct exact referenced source revisions in stable order. No lookup
 -- of a replacement/current price by offer root; only original receipt IDs.
 FOR f IN SELECT fr.* FROM m5dev.fixture_a02_offer_revision fr WHERE fr.revision_ref IN(SELECT cr.offer_revision_ref FROM m5dev.a02_choice_binding cb JOIN m5dev.a02_choice_receipt cr ON cr.id=cb.receipt_id WHERE cb.draft_id=d.id) ORDER BY fr.revision_ref FOR SHARE LOOP
   IF NOT m5dev.a02_offer_current(f,NEW.created_at) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_CALCULATION_SOURCE_STALE'; END IF;
 END LOOP;
 -- Independently sample actual native time only after all referenced source
 -- locks. A supplied transaction-start timestamp cannot authorize stale facts
 -- after waiting; conservatively reject expiry before DB persistence.
 actual_now:=clock_timestamp();
 IF NEW.created_at NOT BETWEEN transaction_timestamp() AND actual_now THEN RAISE EXCEPTION 'A02_CALCULATION_DECISION_TIME'; END IF;
 IF EXISTS(SELECT 1 FROM m5dev.fixture_a02_offer_revision fr WHERE fr.revision_ref IN(SELECT cr.offer_revision_ref FROM m5dev.a02_choice_binding cb JOIN m5dev.a02_choice_receipt cr ON cr.id=cb.receipt_id WHERE cb.draft_id=d.id) AND NOT m5dev.a02_offer_current(fr,actual_now)) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_CALCULATION_SOURCE_STALE'; END IF;
 IF EXISTS(SELECT 1 FROM m5dev.a02_choice_binding b JOIN m5dev.occurrence o ON o.draft_id=b.draft_id AND o.occurrence_ref=b.occurrence_ref JOIN m5dev.a02_choice_receipt a ON a.id=b.receipt_id JOIN m5dev.fixture_a02_offer_revision fr ON fr.revision_ref=a.offer_revision_ref
 WHERE b.draft_id=d.id AND ((fr.seller_profile_ref,fr.cost_basis_policy_ref,fr.product_ref,fr.product_version_ref,fr.requested_unit) IS DISTINCT FROM (d.seller_profile_ref,d.cost_basis_policy_ref,o.product_ref,o.product_version_ref,o.unit) OR a.receipt_snapshot->'source' IS DISTINCT FROM fr.source_snapshot)) THEN RAISE EXCEPTION 'A02_CALCULATION_RECEIPT_CONFLICT'; END IF;
 SELECT jsonb_agg(jsonb_build_object('occurrenceRef',o.occurrence_ref,'ordinal',o.ordinal,'productRef',o.product_ref,'productVersionRef',o.product_version_ref,'quantity',o.quantity,'requestedUnit',o.unit,'bindingRef',b.id,
   'choice',CASE WHEN b.mode='UNKNOWN' THEN jsonb_build_object('kind','UNKNOWN') WHEN b.mode='NEW_CHOICE' THEN jsonb_build_object('kind','A02_CHOICE','mode','NEW_CHOICE','receipt',cr.receipt_snapshot)
   ELSE jsonb_build_object('kind','A02_CHOICE','mode','REBIND','receipt',cr.receipt_snapshot,'parentBindingRef',b.parent_binding_id) END) ORDER BY o.ordinal),count(*) INTO rows_json,expected_count
 FROM m5dev.occurrence o JOIN m5dev.a02_choice_binding b ON b.draft_id=o.draft_id AND b.occurrence_ref=o.occurrence_ref AND b.costing_id=o.costing_id LEFT JOIN m5dev.a02_choice_receipt cr ON cr.id=b.receipt_id WHERE o.draft_id=d.id;
 expected:=jsonb_build_object('kind','A02_PROCUREMENT_ONLY_V1','costingRef',r.id,'draftVersionRef',d.id,'technicalBasisRef',d.technical_basis_ref,'sellerFinancialProfileVersionRef',d.seller_profile_ref,'calculationCurrency',d.currency,'costBasisPolicyVersionRef',d.cost_basis_policy_ref,'occurrences',rows_json);
 IF expected_count NOT BETWEEN 1 AND 32 OR expected_count<>(SELECT count(*) FROM m5dev.occurrence WHERE draft_id=d.id) OR NEW.input_snapshot IS DISTINCT FROM expected
  OR NEW.input_digest IS DISTINCT FROM encode(sha256(convert_to(m5dev.a02_canonical(expected),'UTF8')),'hex') THEN RAISE EXCEPTION 'A02_CALCULATION_INPUT_CONFLICT'; END IF;
 IF NOT m5dev.a02_object(NEW.result_snapshot,ARRAY['kind','costingRef','draftVersionRef','technicalBasisRef','sellerFinancialProfileVersionRef','calculationCurrency','costBasisPolicyVersionRef','algorithmVersion','state','lines','scope','issues'])
    OR (NEW.result_snapshot - ARRAY['algorithmVersion','state','lines','scope','issues']) IS DISTINCT FROM (expected-'occurrences')
    OR NEW.result_snapshot->'algorithmVersion' IS DISTINCT FROM to_jsonb(NEW.algorithm_version) OR NEW.result_snapshot->'state' IS DISTINCT FROM to_jsonb(NEW.state)
    OR jsonb_typeof(NEW.result_snapshot->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.result_snapshot->'lines')<>expected_count OR jsonb_typeof(NEW.result_snapshot->'issues') IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'A02_CALCULATION_RESULT_SHAPE'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_calculation BEFORE INSERT ON m5dev.calculation_version FOR EACH ROW EXECUTE FUNCTION m5dev.a02_guard_calculation();
CREATE FUNCTION m5dev.a02_guard_line() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE c m5dev.calculation_version%ROWTYPE;b m5dev.a02_choice_binding%ROWTYPE;a m5dev.a02_choice_receipt%ROWTYPE;actual_line jsonb;l jsonb:=NEW.line_snapshot;idx integer;expected_issue jsonb;
BEGIN
 SELECT * INTO STRICT c FROM m5dev.calculation_version WHERE id=NEW.calculation_id AND costing_id=NEW.costing_id AND draft_id=NEW.draft_id;
 SELECT * INTO STRICT b FROM m5dev.a02_choice_binding WHERE id=NEW.binding_ref AND costing_id=NEW.costing_id AND draft_id=NEW.draft_id AND occurrence_ref=NEW.occurrence_ref;
 PERFORM 1 FROM m5dev.costing_root WHERE id=NEW.costing_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM m5dev.calculation_command_receipt WHERE result_calculation_id=c.id) OR NOT EXISTS(SELECT 1 FROM m5dev.costing_root WHERE id=c.costing_id AND current_draft_id=c.draft_id AND version::bigint+1=c.root_generation)
  OR NEW.receipt_ref IS DISTINCT FROM b.receipt_id OR NOT EXISTS(SELECT 1 FROM m5dev.occurrence WHERE draft_id=c.draft_id AND occurrence_ref=NEW.occurrence_ref AND ordinal=NEW.ordinal) THEN RAISE EXCEPTION 'A02_CALCULATION_LINE_CONFLICT'; END IF;
 SELECT (ord-1)::integer,x INTO STRICT idx,actual_line FROM jsonb_array_elements(c.result_snapshot->'lines') WITH ORDINALITY AS j(x,ord) WHERE x->'occurrenceRef'=to_jsonb(NEW.occurrence_ref);
 IF l IS DISTINCT FROM actual_line OR NOT m5dev.a02_object(l,ARRAY['occurrenceRef','ordinal','bindingRef','receiptRef','state','result','issues'])
  OR (l-ARRAY['state','result','issues']) IS DISTINCT FROM jsonb_build_object('occurrenceRef',NEW.occurrence_ref,'ordinal',NEW.ordinal,'bindingRef',NEW.binding_ref,'receiptRef',NEW.receipt_ref) THEN RAISE EXCEPTION 'A02_CALCULATION_LINE_SNAPSHOT'; END IF;
 IF b.mode='UNKNOWN' THEN
   expected_issue:=jsonb_build_array(jsonb_build_object('code','PROCUREMENT_CHOICE_REQUIRED','stage','ARITHMETIC','affectedRef',NEW.occurrence_ref,'inputPath','occurrences['||idx||'].choice'));
   IF l->'state' IS DISTINCT FROM '"INCOMPLETE"'::jsonb OR l->'result' IS DISTINCT FROM 'null'::jsonb OR l->'issues' IS DISTINCT FROM expected_issue THEN RAISE EXCEPTION 'A02_UNKNOWN_LINE_CONFLICT'; END IF;
 ELSE
   SELECT * INTO STRICT a FROM m5dev.a02_choice_receipt WHERE id=b.receipt_id;
   IF l->'state'='"CALCULATED"'::jsonb THEN
      IF l->'issues' IS DISTINCT FROM '[]'::jsonb OR NOT m5dev.a02_line_math(l->'result',a.receipt_snapshot,NEW.occurrence_ref,b.id) THEN RAISE EXCEPTION 'A02_CALCULATION_LINE_MATH'; END IF;
   ELSE
      -- Actual narrow profile admits only explicit UNKNOWN incomplete rows.
      -- Any selected known line blocker/overflow conflicts, never fabricates
      -- an incomplete result. Broader pure adapter behavior is not activated.
      RAISE EXCEPTION 'A02_CALCULATION_LINE_INCOMPLETE';
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_calculation_line BEFORE INSERT ON m5dev.calculation_line FOR EACH ROW EXECUTE FUNCTION m5dev.a02_guard_line();

-- Native exact aggregate in ordinal order, reduction each step. No division at
-- implicit scale and no default zero subtotal. Corroborate the complete pure
-- total. Actual native profile refuses bounded arithmetic overflow; only an
-- explicit UNKNOWN line can produce durable INCOMPLETE.
CREATE FUNCTION m5dev.a02_scope_expected(calc uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE c m5dev.calculation_version%ROWTYPE;d m5dev.draft_version%ROWTYPE;line record;n numeric:=0;den numeric:=1;x numeric;y numeric;g numeric;overflowed boolean:=false;partial_found boolean:=false;issues jsonb:='[]';line_list jsonb;refs jsonb;exact jsonb:='null'::jsonb;
BEGIN
 SELECT * INTO STRICT c FROM m5dev.calculation_version WHERE id=calc;
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=c.draft_id;
 SELECT jsonb_agg(line_snapshot ORDER BY ordinal),jsonb_agg(to_jsonb(occurrence_ref) ORDER BY ordinal) INTO line_list,refs FROM m5dev.calculation_line WHERE calculation_id=calc;
 IF line_list IS NULL OR line_list IS DISTINCT FROM c.result_snapshot->'lines' OR jsonb_array_length(line_list)<>(SELECT count(*) FROM m5dev.occurrence WHERE draft_id=d.id) THEN RAISE EXCEPTION 'A02_CALCULATION_LINE_COVERAGE'; END IF;
 FOR line IN SELECT line_snapshot AS v FROM m5dev.calculation_line WHERE calculation_id=calc ORDER BY ordinal LOOP
    issues:=issues||(line.v->'issues');
    IF line.v->>'state'<>'CALCULATED' THEN partial_found:=true; END IF;
 END LOOP;
 IF NOT partial_found THEN
  FOR line IN SELECT line_snapshot AS v FROM m5dev.calculation_line WHERE calculation_id=calc ORDER BY ordinal LOOP
    x:=(line.v#>>'{result,targetExtension,numerator}')::numeric; y:=(line.v#>>'{result,targetExtension,denominator}')::numeric;
    g:=gcd(den,y); n:=n*div(y,g)+x*div(den,g); den:=den*div(y,g);g:=gcd(n,den);n:=div(n,g);den:=div(den,g);
    IF length(n::text)>4096 OR length(den::text)>4096 THEN overflowed:=true;EXIT;END IF;
  END LOOP;
  IF overflowed THEN RAISE EXCEPTION 'A02_CALCULATION_SCOPE_BOUNDED';
  ELSE exact:=jsonb_build_object('numerator',n::text,'denominator',den::text); END IF;
 END IF;
 IF c.result_snapshot->'issues' IS DISTINCT FROM issues OR c.state IS DISTINCT FROM (CASE WHEN exact='null'::jsonb THEN 'INCOMPLETE' ELSE 'CALCULATED' END) THEN RAISE EXCEPTION 'A02_CALCULATION_SCOPE_STATE'; END IF;
 RETURN jsonb_build_object('kind','PROCUREMENT_ONLY','currency',d.currency,'costBasisPolicyVersionRef',d.cost_basis_policy_ref,'occurrenceRefs',refs,'exactCost',exact);
END $$;
CREATE FUNCTION m5dev.a02_guard_scope() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE c m5dev.calculation_version%ROWTYPE;expected jsonb;
BEGIN
 SELECT * INTO STRICT c FROM m5dev.calculation_version WHERE id=NEW.calculation_id AND costing_id=NEW.costing_id AND draft_id=NEW.draft_id;
 PERFORM 1 FROM m5dev.costing_root WHERE id=c.costing_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM m5dev.calculation_command_receipt WHERE result_calculation_id=c.id) OR NOT EXISTS(SELECT 1 FROM m5dev.costing_root WHERE id=c.costing_id AND current_draft_id=c.draft_id AND version::bigint+1=c.root_generation) THEN RAISE EXCEPTION 'A02_SCOPE_SEALED'; END IF;
 expected:=m5dev.a02_scope_expected(c.id);
 IF expected IS DISTINCT FROM c.result_snapshot->'scope' OR expected IS DISTINCT FROM NEW.scope_snapshot OR NEW.kind IS DISTINCT FROM expected->>'kind' OR NEW.currency IS DISTINCT FROM expected->>'currency' OR NEW.cost_basis_policy_ref::text IS DISTINCT FROM expected->>'costBasisPolicyVersionRef'
  OR NEW.exact_numerator IS DISTINCT FROM expected#>>'{exactCost,numerator}' OR NEW.exact_denominator IS DISTINCT FROM expected#>>'{exactCost,denominator}' THEN RAISE EXCEPTION 'A02_CALCULATION_SCOPE_MATH'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_calculation_scope BEFORE INSERT ON m5dev.calculation_scope FOR EACH ROW EXECUTE FUNCTION m5dev.a02_guard_scope();

-- Root command generation independent from draft ordinal and calculation
-- ordinal. On draft successor clear the old current calculation pointer;
-- on new calculation keep exact same draft, increment generation once.
CREATE OR REPLACE FUNCTION m5dev.guard_root() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE actual_now timestamptz;
BEGIN
 IF TG_OP='INSERT' THEN
   IF NEW.version<>1 OR NEW.current_calculation_id IS NOT NULL THEN RAISE EXCEPTION 'A02_ROOT_INITIAL_CONFLICT'; END IF;
 ELSE
   IF (NEW.id,NEW.inquiry_id,NEW.created_by,NEW.created_at) IS DISTINCT FROM (OLD.id,OLD.inquiry_id,OLD.created_by,OLD.created_at) OR NEW.version::bigint<>OLD.version::bigint+1 THEN RAISE EXCEPTION 'A02_ROOT_CAS_CONFLICT'; END IF;
   IF NEW.current_draft_id=OLD.current_draft_id THEN
     IF NEW.current_calculation_id IS NULL OR NEW.current_calculation_id IS NOT DISTINCT FROM OLD.current_calculation_id OR NOT EXISTS(SELECT 1 FROM m5dev.calculation_version c JOIN m5dev.calculation_scope s ON s.calculation_id=c.id WHERE c.id=NEW.current_calculation_id AND c.costing_id=OLD.id AND c.draft_id=OLD.current_draft_id AND c.root_generation=NEW.version) THEN RAISE EXCEPTION 'A02_ROOT_CALCULATION_CONFLICT'; END IF;
   ELSE
     IF NEW.current_calculation_id IS NOT NULL OR NOT EXISTS(SELECT 1 FROM m5dev.draft_version d JOIN m5dev.draft_version p ON p.id=OLD.current_draft_id AND p.costing_id=OLD.id WHERE d.id=NEW.current_draft_id AND d.costing_id=OLD.id AND d.parent_draft_id=p.id AND d.no::bigint=p.no::bigint+1 AND d.root_version_at_creation=NEW.version AND d.cost_basis_policy_ref IS NOT NULL) THEN RAISE EXCEPTION 'A02_ROOT_DRAFT_CONFLICT'; END IF;
     -- At the actual successor seal, all referenced source locks are held.
     -- Earlier A may have expired while waiting for later B; do not seal a
     -- stale multi-occurrence successor using separate old decisions.
     PERFORM 1 FROM m5dev.fixture_a02_offer_revision f WHERE f.revision_ref IN(SELECT cr.offer_revision_ref FROM m5dev.a02_choice_binding b JOIN m5dev.a02_choice_receipt cr ON cr.id=b.receipt_id WHERE b.draft_id=NEW.current_draft_id) ORDER BY f.revision_ref FOR SHARE;
     actual_now:=clock_timestamp();
     IF EXISTS(SELECT 1 FROM m5dev.fixture_a02_offer_revision f WHERE f.revision_ref IN(SELECT cr.offer_revision_ref FROM m5dev.a02_choice_binding b JOIN m5dev.a02_choice_receipt cr ON cr.id=b.receipt_id WHERE b.draft_id=NEW.current_draft_id) AND NOT m5dev.a02_offer_current(f,actual_now)) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_SOURCE_STALE'; END IF;
   END IF;
 END IF;
 RETURN NEW;
END $$;
GRANT UPDATE(current_calculation_id) ON m5dev.costing_root TO stdu_runtime;
CREATE OR REPLACE FUNCTION m5dev.guard_command() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE actual_now timestamptz;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM m5dev.draft_version d JOIN m5dev.costing_root r ON r.id=d.costing_id
    WHERE d.id=NEW.result_draft_id AND d.costing_id=NEW.result_id AND d.root_version_at_creation=NEW.result_version AND d.cost_basis_policy_ref IS NOT NULL
      AND d.created_by=NEW.actor_id AND d.created_at=NEW.created_at AND r.current_draft_id=d.id AND r.version=d.effective_root_version AND r.current_calculation_id IS NULL
      AND ((NEW.action='CREATE' AND d.no=1 AND NEW.scope_id=r.inquiry_id) OR (NEW.action='SUCCESSOR' AND d.no>1 AND NEW.scope_id=r.id)))
 THEN RAISE EXCEPTION 'A02_DRAFT_COMMAND_CONFLICT'; END IF;
 IF (SELECT count(*) FROM m5dev.a02_choice_binding WHERE draft_id=NEW.result_draft_id)<>(SELECT count(*) FROM m5dev.occurrence WHERE draft_id=NEW.result_draft_id) THEN RAISE EXCEPTION 'A02_DRAFT_COMMAND_INCOMPLETE'; END IF;
 PERFORM 1 FROM m5dev.fixture_a02_offer_revision f WHERE f.revision_ref IN(SELECT cr.offer_revision_ref FROM m5dev.a02_choice_binding b JOIN m5dev.a02_choice_receipt cr ON cr.id=b.receipt_id WHERE b.draft_id=NEW.result_draft_id) ORDER BY f.revision_ref FOR SHARE;
 actual_now:=clock_timestamp();
 IF EXISTS(SELECT 1 FROM m5dev.fixture_a02_offer_revision f WHERE f.revision_ref IN(SELECT cr.offer_revision_ref FROM m5dev.a02_choice_binding b JOIN m5dev.a02_choice_receipt cr ON cr.id=b.receipt_id WHERE b.draft_id=NEW.result_draft_id) AND NOT m5dev.a02_offer_current(f,actual_now)) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_SOURCE_STALE'; END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION m5dev.a02_guard_calc_command() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE actual_now timestamptz;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM m5dev.calculation_version c JOIN m5dev.costing_root r ON r.id=c.costing_id JOIN m5dev.calculation_scope s ON s.calculation_id=c.id
    WHERE c.id=NEW.result_calculation_id AND c.costing_id=NEW.result_id AND c.draft_id=NEW.result_draft_id AND c.root_generation=NEW.result_version AND c.created_by=NEW.actor_id AND c.created_at=NEW.created_at AND r.version=c.root_generation AND r.current_draft_id=c.draft_id AND r.current_calculation_id=c.id)
 THEN RAISE EXCEPTION 'A02_CALCULATION_COMMAND_CONFLICT'; END IF;
 -- A calculation version validated after source locks, but native exact line
 -- and scope validation may take time. Seal only while the same sources are
 -- still current. No later repricing or mutation of accepted history.
 PERFORM 1 FROM m5dev.fixture_a02_offer_revision f WHERE f.revision_ref IN(SELECT cr.offer_revision_ref FROM m5dev.a02_choice_binding b JOIN m5dev.a02_choice_receipt cr ON cr.id=b.receipt_id WHERE b.draft_id=NEW.result_draft_id) ORDER BY f.revision_ref FOR SHARE;
 actual_now:=clock_timestamp();
 IF EXISTS(SELECT 1 FROM m5dev.fixture_a02_offer_revision f WHERE f.revision_ref IN(SELECT cr.offer_revision_ref FROM m5dev.a02_choice_binding b JOIN m5dev.a02_choice_receipt cr ON cr.id=b.receipt_id WHERE b.draft_id=NEW.result_draft_id) AND NOT m5dev.a02_offer_current(f,actual_now)) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A02_CALCULATION_SOURCE_STALE'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_calculation_command BEFORE INSERT ON m5dev.calculation_command_receipt FOR EACH ROW EXECUTE FUNCTION m5dev.a02_guard_calc_command();
-- A02 adds exactly one audit action. Preserve complete previous CHECK ELSE
-- predicates; existing old global audit validators and projection untouched.
CREATE FUNCTION m5dev.audit_a02_valid(p_actor_kind text,p_actor uuid,p_operator text,p_action text,p_entity text,p_entity_id uuid,p_outcome text,p_reason text,p_changes jsonb,p_source_hash bytea)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,m5dev AS $$
DECLARE v bigint;n bigint;ok bigint;missing bigint;k text;
BEGIN
 IF NOT COALESCE(p_action='m5.costing.calculated' AND p_actor_kind='STAFF' AND p_actor IS NOT NULL AND p_operator IS NULL AND p_source_hash IS NULL AND jsonb_typeof(p_changes)='object',false) THEN RETURN false; END IF;
 IF p_outcome='DENIED' THEN RETURN COALESCE(p_entity IS NULL AND p_entity_id IS NULL AND p_changes='{}'::jsonb AND p_reason IN ('AUTH_REQUIRED','FORBIDDEN','PASSWORD_CHANGE_REQUIRED','NOT_FOUND','VALIDATION_ERROR','VERSION_CONFLICT','IDEMPOTENCY_KEY_REUSED','INVALID_STATE_TRANSITION','DEPENDENCY_UNAVAILABLE'),false); END IF;
 IF NOT COALESCE(p_outcome='SUCCESS' AND p_reason='PROCUREMENT_CALCULATED' AND p_entity='Costing' AND p_entity_id IS NOT NULL AND m5dev.a02_object(p_changes,ARRAY['inquiryId','draftVersionId','calculationVersionId','version','occurrenceCount','calculatedCount','incompleteCount','state']) AND p_changes->'state' IN ('"CALCULATED"'::jsonb,'"INCOMPLETE"'::jsonb),false) THEN RETURN false; END IF;
 FOREACH k IN ARRAY ARRAY['inquiryId','draftVersionId','calculationVersionId'] LOOP IF NOT m5dev.a02_uuid(p_changes->k) THEN RETURN false; END IF; END LOOP;
 FOREACH k IN ARRAY ARRAY['version','occurrenceCount','calculatedCount','incompleteCount'] LOOP
 IF NOT COALESCE(jsonb_typeof(p_changes->k)='number' AND (p_changes->>k) ~ '^(0|[1-9][0-9]{0,9})$',false) THEN RETURN false; END IF;
 END LOOP;
 v:=(p_changes->>'version')::bigint;n:=(p_changes->>'occurrenceCount')::bigint;ok:=(p_changes->>'calculatedCount')::bigint;missing:=(p_changes->>'incompleteCount')::bigint;
 RETURN COALESCE(v BETWEEN 2 AND 2147483647 AND n BETWEEN 1 AND 32 AND ok<=n AND missing<=n AND ok+missing=n AND (p_changes->>'state'<>'CALCULATED' OR missing=0),false);
END $$;
DO $audit$ DECLARE c text;old_expr text; BEGIN
 FOREACH c IN ARRAY ARRAY['audit_event_entity_type_check','audit_event_registry_check'] LOOP
  SELECT pg_get_expr(conbin,conrelid) INTO STRICT old_expr FROM pg_constraint WHERE conrelid='public.audit_event'::regclass AND conname=c;
  EXECUTE format('ALTER TABLE public.audit_event DROP CONSTRAINT %I',c);
  EXECUTE format('ALTER TABLE public.audit_event ADD CONSTRAINT %I CHECK(CASE WHEN action=''m5.costing.calculated'' THEN COALESCE(m5dev.audit_a02_valid(actor_kind,actor_user_id,operator_label,action,entity_type,entity_id,outcome,reason_code,changes,source_hash),false) ELSE (%s) END)',c,old_expr);
 END LOOP;
END $audit$;
CREATE FUNCTION m5dev.a02_draft_audit_changes(d m5dev.draft_version,r m5dev.costing_root) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT jsonb_build_object('inquiryId',r.inquiry_id,'draftVersionId',d.id,'version',d.effective_root_version,
  'occurrenceCount',(SELECT count(*) FROM m5dev.occurrence WHERE draft_id=d.id),
  'newChoiceCount',(SELECT count(*) FROM m5dev.a02_choice_binding WHERE draft_id=d.id AND mode='NEW_CHOICE'),
  'rebindCount',(SELECT count(*) FROM m5dev.a02_choice_binding WHERE draft_id=d.id AND mode='REBIND'),
  'unknownCount',(SELECT count(*) FROM m5dev.a02_choice_binding WHERE draft_id=d.id AND mode='UNKNOWN'))
$$;
CREATE OR REPLACE FUNCTION m5dev.guard_success_audit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM m5dev.draft_version d JOIN m5dev.costing_root r ON r.id=d.costing_id JOIN m5dev.command_receipt c ON c.result_draft_id=d.id AND c.result_id=r.id AND c.result_version=d.effective_root_version
   WHERE d.cost_basis_policy_ref IS NOT NULL AND r.current_draft_id=d.id AND r.version=d.effective_root_version AND r.current_calculation_id IS NULL AND NEW.actor_kind='STAFF' AND NEW.actor_user_id=d.created_by AND NEW.entity_type='Costing' AND NEW.entity_id=r.id
   AND NEW.action=CASE WHEN d.no=1 THEN 'm5.costing.created' ELSE 'm5.costing.draft.saved' END AND NEW.changes=m5dev.a02_draft_audit_changes(d,r)) THEN RAISE EXCEPTION 'A02_DRAFT_AUDIT_CONFLICT'; END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION m5dev.guard_complete_draft() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE count_expected bigint;
BEGIN
 SELECT count(*) INTO count_expected FROM m5dev.fixture_occurrence WHERE basis_id=NEW.technical_basis_ref;
 IF NEW.cost_basis_policy_ref IS NULL OR count_expected NOT BETWEEN 1 AND 32
   OR count_expected<>(SELECT count(*) FROM m5dev.occurrence WHERE draft_id=NEW.id AND costing_id=NEW.costing_id)
   OR count_expected<>(SELECT count(*) FROM m5dev.a02_choice_binding WHERE draft_id=NEW.id AND costing_id=NEW.costing_id)
   OR EXISTS(SELECT 1 FROM m5dev.a02_choice_receipt r WHERE r.draft_id=NEW.id AND NOT EXISTS(SELECT 1 FROM m5dev.a02_choice_binding b WHERE b.draft_id=NEW.id AND b.occurrence_ref=r.occurrence_ref AND b.receipt_id=r.id AND b.mode='NEW_CHOICE'))
   OR NOT EXISTS(SELECT 1 FROM m5dev.costing_root r WHERE r.id=NEW.costing_id AND r.version=NEW.effective_root_version AND r.current_draft_id=NEW.id AND r.current_calculation_id IS NULL)
   OR NOT EXISTS(SELECT 1 FROM m5dev.command_receipt c WHERE c.result_id=NEW.costing_id AND c.result_version=NEW.effective_root_version AND c.result_draft_id=NEW.id)
   OR (SELECT count(*) FROM public.audit_event a JOIN m5dev.costing_root r ON r.id=NEW.costing_id WHERE a.actor_kind='STAFF' AND a.actor_user_id=NEW.created_by AND a.entity_type='Costing' AND a.entity_id=NEW.costing_id AND a.outcome='SUCCESS' AND a.action=CASE WHEN NEW.no=1 THEN 'm5.costing.created' ELSE 'm5.costing.draft.saved' END AND a.changes=m5dev.a02_draft_audit_changes(NEW,r))<>1 THEN RAISE EXCEPTION 'A02_DRAFT_INCOMPLETE'; END IF;
 RETURN NULL;
END $$;
CREATE FUNCTION m5dev.a02_calc_audit_changes(c m5dev.calculation_version,r m5dev.costing_root) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,m5dev AS $$
 SELECT jsonb_build_object('inquiryId',r.inquiry_id,'draftVersionId',c.draft_id,'calculationVersionId',c.id,'version',c.root_generation,'occurrenceCount',(SELECT count(*) FROM m5dev.calculation_line WHERE calculation_id=c.id),
 'calculatedCount',(SELECT count(*) FROM m5dev.calculation_line WHERE calculation_id=c.id AND line_snapshot->>'state'='CALCULATED'),
 'incompleteCount',(SELECT count(*) FROM m5dev.calculation_line WHERE calculation_id=c.id AND line_snapshot->>'state'='INCOMPLETE'),'state',c.state)
$$;
CREATE UNIQUE INDEX a02_success_calc_once ON public.audit_event((changes->>'calculationVersionId')) WHERE outcome='SUCCESS' AND action='m5.costing.calculated';
CREATE FUNCTION m5dev.a02_guard_success_calc_audit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM m5dev.calculation_version c JOIN m5dev.costing_root r ON r.id=c.costing_id JOIN m5dev.calculation_command_receipt q ON q.result_calculation_id=c.id JOIN m5dev.calculation_scope s ON s.calculation_id=c.id
   WHERE r.current_draft_id=c.draft_id AND r.current_calculation_id=c.id AND r.version=c.root_generation AND NEW.actor_kind='STAFF' AND NEW.actor_user_id=c.created_by AND NEW.entity_type='Costing' AND NEW.entity_id=r.id AND NEW.changes=m5dev.a02_calc_audit_changes(c,r)) THEN RAISE EXCEPTION 'A02_CALCULATION_AUDIT_CONFLICT'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_a02_success_calc_audit BEFORE INSERT ON public.audit_event FOR EACH ROW WHEN(NEW.outcome='SUCCESS' AND NEW.action='m5.costing.calculated') EXECUTE FUNCTION m5dev.a02_guard_success_calc_audit();
CREATE FUNCTION m5dev.a02_guard_complete_calc() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM m5dev.costing_root r WHERE r.id=NEW.costing_id AND r.version=NEW.root_generation AND r.current_draft_id=NEW.draft_id AND r.current_calculation_id=NEW.id)
 OR NOT EXISTS(SELECT 1 FROM m5dev.calculation_scope s WHERE s.calculation_id=NEW.id AND s.scope_snapshot=m5dev.a02_scope_expected(NEW.id))
 OR NOT EXISTS(SELECT 1 FROM m5dev.calculation_command_receipt q WHERE q.result_calculation_id=NEW.id)
 OR (SELECT count(*) FROM public.audit_event a JOIN m5dev.costing_root r ON r.id=NEW.costing_id WHERE a.actor_kind='STAFF' AND a.actor_user_id=NEW.created_by AND a.entity_type='Costing' AND a.entity_id=NEW.costing_id AND a.outcome='SUCCESS' AND a.action='m5.costing.calculated' AND a.reason_code='PROCUREMENT_CALCULATED' AND a.changes=m5dev.a02_calc_audit_changes(NEW,r))<>1
 THEN RAISE EXCEPTION 'A02_CALCULATION_INCOMPLETE'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER complete_calculation AFTER INSERT ON m5dev.calculation_version DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION m5dev.a02_guard_complete_calc();

-- Restricted roles: fixture only inserts immutable synthetic source facts and
-- toggles explicit currentness flags; runtime only reads/locks fixtures and
-- INSERTs immutable history. No ordinary policy grants/migrations touched.
DO $grants$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['fixture_a02_policy','fixture_a02_offer_revision'] LOOP
   EXECUTE format('CREATE TRIGGER fixture_runtime_immutable BEFORE UPDATE ON m5dev.%I FOR EACH ROW EXECUTE FUNCTION m5dev.fixture_mutation_guard()',t);
   EXECUTE format('REVOKE ALL ON m5dev.%I FROM PUBLIC,stdu_runtime,m5dev_fixture',t);
   EXECUTE format('GRANT SELECT ON m5dev.%I TO stdu_runtime,m5dev_fixture',t);
   EXECUTE format('GRANT INSERT ON m5dev.%I TO m5dev_fixture',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['a02_choice_receipt','a02_choice_binding','calculation_version','calculation_line','calculation_scope','calculation_command_receipt'] LOOP
   EXECUTE format('CREATE TRIGGER history_immutable BEFORE UPDATE OR DELETE ON m5dev.%I FOR EACH ROW EXECUTE FUNCTION m5dev.reject_mutation()',t);
   EXECUTE format('CREATE TRIGGER history_no_truncate BEFORE TRUNCATE ON m5dev.%I FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation()',t);
   EXECUTE format('REVOKE ALL ON m5dev.%I FROM PUBLIC,stdu_runtime,m5dev_fixture',t);
   EXECUTE format('GRANT SELECT,INSERT ON m5dev.%I TO stdu_runtime',t);
 END LOOP;
END $grants$;
GRANT UPDATE(id) ON m5dev.fixture_a02_policy TO stdu_runtime;
GRANT UPDATE(revision_ref) ON m5dev.fixture_a02_offer_revision TO stdu_runtime;
GRANT UPDATE(is_current) ON m5dev.fixture_a02_policy TO m5dev_fixture;
GRANT UPDATE(is_current,supplier_active,offer_active,match_current) ON m5dev.fixture_a02_offer_revision TO m5dev_fixture;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA m5dev FROM PUBLIC;
GRANT EXECUTE ON FUNCTION m5dev.a02_object(jsonb,text[]),m5dev.a02_uuid(jsonb),m5dev.a02_decimal(jsonb,boolean),m5dev.a02_pair(jsonb,boolean),m5dev.a02_stamp(jsonb,timestamptz) TO stdu_runtime,m5dev_fixture;
GRANT EXECUTE ON FUNCTION m5dev.a02_canonical(jsonb),m5dev.a02_offer_current(m5dev.fixture_a02_offer_revision,timestamptz),m5dev.a02_decimal_pair(text),m5dev.a02_pair_eq_op(jsonb,jsonb,jsonb,text),m5dev.a02_pair_cmp(jsonb,jsonb),m5dev.a02_line_math(jsonb,jsonb,uuid,uuid),m5dev.a02_scope_expected(uuid),m5dev.audit_a02_valid(text,uuid,text,text,text,uuid,text,text,jsonb,bytea),m5dev.a02_draft_audit_changes(m5dev.draft_version,m5dev.costing_root),m5dev.a02_calc_audit_changes(m5dev.calculation_version,m5dev.costing_root) TO stdu_runtime;
