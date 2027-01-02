-- A01 only. Installed inside the guarded owner transaction after 00.
-- No production schema, M3/M4 reads, or commercial calculation/approval.
DO $guard$ BEGIN
 IF current_user<>'postgres' OR session_user<>'postgres' OR current_database()<>'stdu_m5_a01_test'
  OR NOT EXISTS(SELECT 1 FROM m5dev.instance_marker m WHERE m.singleton
      AND m.marker_digest=current_setting('m5dev.instance_install',true)::jsonb->>'markerDigest'
      AND m.database_oid=(SELECT oid::text FROM pg_database WHERE datname=current_database())
      AND m.system_identifier=(SELECT system_identifier::text FROM pg_control_system())
      AND m.server_host=host(inet_server_addr()) AND m.server_port=inet_server_port()
      AND m.postmaster_started_at=to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
 THEN RAISE EXCEPTION 'A01_OWNER_MARKER_MISMATCH'; END IF;
END $guard$;

CREATE FUNCTION m5dev.positive_decimal(p text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT COALESCE(length(p)<=64 AND p ~ '^(?:[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9])$' AND p !~ '[^0-9.]',false)
$$;
CREATE FUNCTION m5dev.digest_text(p text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT COALESCE(length(p)=64 AND p ~ '^[0-9a-f]{64}$',false)
$$;
CREATE FUNCTION m5dev.reason_text(p text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 -- Match the frozen Node ECMAScript trim and Cc/Cf/Cs exclusions with an
 -- explicit bounded Unicode code-point predicate on UTF-8 PostgreSQL.
 SELECT CASE WHEN length(p) BETWEEN 1 AND 160 AND octet_length(p)<=640 THEN
   NOT EXISTS(SELECT 1 FROM generate_series(1,length(p)) AS i
     CROSS JOIN LATERAL (SELECT ascii(substr(p,i,1)) AS cp) c
     WHERE (cp BETWEEN 0 AND 31 OR cp BETWEEN 127 AND 159 OR cp=173 OR cp BETWEEN 1536 AND 1541 OR cp=1564 OR cp=1757 OR cp=1807 OR cp BETWEEN 2192 AND 2193 OR cp=2274 OR cp=6158 OR cp BETWEEN 8203 AND 8207 OR cp BETWEEN 8234 AND 8238 OR cp BETWEEN 8288 AND 8292 OR cp BETWEEN 8294 AND 8303 OR cp BETWEEN 55296 AND 57343 OR cp=65279 OR cp BETWEEN 65529 AND 65531 OR cp=69821 OR cp=69837 OR cp BETWEEN 78896 AND 78911 OR cp BETWEEN 113824 AND 113827 OR cp BETWEEN 119155 AND 119162 OR cp=917505 OR cp BETWEEN 917536 AND 917631)
       OR ((i=1 OR i=length(p)) AND (cp BETWEEN 9 AND 13 OR cp=32 OR cp=160 OR cp=5760 OR cp BETWEEN 8192 AND 8202 OR cp BETWEEN 8232 AND 8233 OR cp=8239 OR cp=8287 OR cp=12288 OR cp=65279)))
   ELSE false END
$$;
CREATE FUNCTION m5dev.canonical_time(p timestamptz) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT COALESCE(isfinite(p) AND p>=timestamptz '0001-01-01 00:00:00+00' AND p<timestamptz '10000-01-01 00:00:00+00',false)
$$;
CREATE FUNCTION m5dev.utc_text(p timestamptz) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT to_char(p AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
$$;

-- Test-owned authoritative input. These UUIDs are fixture-owned references, not
-- Catalog/Supplier/SellerLegalEntity/M4 records. The only native business link
-- is this run's deliberately seeded synthetic Inquiry.
CREATE TABLE m5dev.fixture_basis (
 id uuid PRIMARY KEY,
 inquiry_id uuid NOT NULL REFERENCES public.inquiry(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 digest text NOT NULL CHECK(m5dev.digest_text(digest)),
 is_current boolean NOT NULL,
 UNIQUE(id,digest)
);
CREATE UNIQUE INDEX fixture_one_current_basis ON m5dev.fixture_basis(inquiry_id) WHERE is_current;
CREATE TABLE m5dev.fixture_seller_profile (
 id uuid PRIMARY KEY,seller_ref uuid NOT NULL,currency text NOT NULL CHECK(currency='DST'),is_current boolean NOT NULL,
 UNIQUE(id,seller_ref,currency)
);
CREATE TABLE m5dev.fixture_occurrence (
 basis_id uuid NOT NULL REFERENCES m5dev.fixture_basis(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 occurrence_ref uuid NOT NULL, ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 32),
 product_ref uuid NOT NULL, product_version_ref uuid NOT NULL,
 quantity text NOT NULL CHECK(m5dev.positive_decimal(quantity)), unit text NOT NULL CHECK(unit='PCS'),
 PRIMARY KEY(basis_id,occurrence_ref), UNIQUE(basis_id,ordinal)
);
CREATE TABLE m5dev.fixture_offer_revision (
 revision_ref uuid PRIMARY KEY, offer_ref uuid NOT NULL,supplier_ref uuid NOT NULL,supplier_version_ref uuid NOT NULL,
 seller_profile_ref uuid NOT NULL REFERENCES m5dev.fixture_seller_profile(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 product_ref uuid NOT NULL,product_version_ref uuid NOT NULL,effective_match_ref uuid NOT NULL,monetary_basis_revision_ref uuid NOT NULL,
 amount text NOT NULL CHECK(m5dev.positive_decimal(amount)),currency text NOT NULL CHECK(currency='DST'),unit text NOT NULL CHECK(unit='PCS'),
 source_observed_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(source_observed_at)),
 recorded_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(recorded_at)),
 expires_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(expires_at)),
 cutoff_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(cutoff_at)),
 is_current boolean NOT NULL,supplier_active boolean NOT NULL,offer_active boolean NOT NULL,match_current boolean NOT NULL,
 unit_evidence_ref uuid NOT NULL,billing_evidence_ref uuid NOT NULL,amount_basis_evidence_ref uuid NOT NULL,fx_evidence_ref uuid NOT NULL,
 CHECK(cutoff_at=expires_at),
 UNIQUE(offer_ref,revision_ref),
 UNIQUE(revision_ref,seller_profile_ref,product_ref,product_version_ref,currency,unit)
);
-- One current version per offer root; replace a fixture observation by
-- explicitly marking prior non-current and adding a new sealed revision.
CREATE UNIQUE INDEX fixture_offer_one_current ON m5dev.fixture_offer_revision(offer_ref) WHERE is_current;

CREATE TABLE m5dev.costing_root (
 id uuid PRIMARY KEY,inquiry_id uuid NOT NULL REFERENCES public.inquiry(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 version integer NOT NULL CHECK(version BETWEEN 1 AND 2147483647),current_draft_id uuid NOT NULL,
 created_by uuid NOT NULL REFERENCES public.staff_user(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 created_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(created_at)),
 UNIQUE(id,inquiry_id)
);
CREATE TABLE m5dev.draft_version (
 id uuid PRIMARY KEY,costing_id uuid NOT NULL REFERENCES m5dev.costing_root(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 no integer NOT NULL CHECK(no BETWEEN 1 AND 2147483647),parent_draft_id uuid NULL,
 parent_no integer GENERATED ALWAYS AS (CASE WHEN no>1 THEN no-1 ELSE NULL END) STORED,
 technical_basis_ref uuid NOT NULL,technical_basis_digest text NOT NULL CHECK(m5dev.digest_text(technical_basis_digest)),
 seller_profile_ref uuid NOT NULL,seller_ref uuid NOT NULL,currency text NOT NULL CHECK(currency='DST'),input_digest text NOT NULL CHECK(m5dev.digest_text(input_digest)),
 created_by uuid NOT NULL REFERENCES public.staff_user(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 created_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(created_at)),
 CHECK((no=1)=(parent_draft_id IS NULL)),
 UNIQUE(costing_id,id), UNIQUE(costing_id,no), UNIQUE(costing_id,id,no),
 FOREIGN KEY(costing_id,parent_draft_id,parent_no) REFERENCES m5dev.draft_version(costing_id,id,no) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(technical_basis_ref,technical_basis_digest) REFERENCES m5dev.fixture_basis(id,digest) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(seller_profile_ref,seller_ref,currency) REFERENCES m5dev.fixture_seller_profile(id,seller_ref,currency) ON UPDATE RESTRICT ON DELETE RESTRICT
);
ALTER TABLE m5dev.costing_root ADD CONSTRAINT costing_root_exact_current_pointer
 FOREIGN KEY(id,current_draft_id,version) REFERENCES m5dev.draft_version(costing_id,id,no)
 ON UPDATE NO ACTION ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE m5dev.occurrence (
 costing_id uuid NOT NULL,draft_id uuid NOT NULL,occurrence_ref uuid NOT NULL,ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 32),
 product_ref uuid NOT NULL,product_version_ref uuid NOT NULL,
 quantity text NOT NULL CHECK(m5dev.positive_decimal(quantity)),unit text NOT NULL CHECK(unit='PCS'),
 PRIMARY KEY(draft_id,occurrence_ref), UNIQUE(costing_id,draft_id,occurrence_ref), UNIQUE(draft_id,ordinal),
 FOREIGN KEY(costing_id,draft_id) REFERENCES m5dev.draft_version(costing_id,id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE TABLE m5dev.choice_receipt (
 id uuid PRIMARY KEY,costing_id uuid NOT NULL,draft_id uuid NOT NULL,occurrence_ref uuid NOT NULL,
 offer_ref uuid NOT NULL,offer_revision_ref uuid NOT NULL,
 source_snapshot jsonb NOT NULL CHECK(jsonb_typeof(source_snapshot)='object' AND octet_length(source_snapshot::text)<=8192),
 selected_by uuid NOT NULL REFERENCES public.staff_user(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 selected_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(selected_at)),reason text NOT NULL CHECK(m5dev.reason_text(reason)),
 UNIQUE(costing_id,occurrence_ref,id), UNIQUE(draft_id,occurrence_ref),
 FOREIGN KEY(costing_id,draft_id,occurrence_ref) REFERENCES m5dev.occurrence(costing_id,draft_id,occurrence_ref) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(offer_ref,offer_revision_ref) REFERENCES m5dev.fixture_offer_revision(offer_ref,revision_ref) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE TABLE m5dev.choice_binding (
 id uuid PRIMARY KEY,costing_id uuid NOT NULL,draft_id uuid NOT NULL,occurrence_ref uuid NOT NULL,
 mode text NOT NULL CHECK(mode IN ('NEW_CHOICE','REBIND','UNKNOWN')),
 receipt_id uuid NULL,parent_binding_id uuid NULL,
 decided_by uuid NOT NULL REFERENCES public.staff_user(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 decided_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(decided_at)),reason text NOT NULL CHECK(m5dev.reason_text(reason)),
 UNIQUE(draft_id,occurrence_ref), UNIQUE(costing_id,occurrence_ref,id),
 CHECK((mode='NEW_CHOICE' AND receipt_id IS NOT NULL AND parent_binding_id IS NULL) OR
       (mode='REBIND' AND receipt_id IS NOT NULL AND parent_binding_id IS NOT NULL) OR
       (mode='UNKNOWN' AND receipt_id IS NULL AND parent_binding_id IS NULL)),
 FOREIGN KEY(costing_id,draft_id,occurrence_ref) REFERENCES m5dev.occurrence(costing_id,draft_id,occurrence_ref) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(costing_id,occurrence_ref,receipt_id) REFERENCES m5dev.choice_receipt(costing_id,occurrence_ref,id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY(costing_id,occurrence_ref,parent_binding_id) REFERENCES m5dev.choice_binding(costing_id,occurrence_ref,id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE TABLE m5dev.command_receipt (
 actor_id uuid NOT NULL REFERENCES public.staff_user(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 action text NOT NULL CHECK(action IN ('CREATE','SUCCESSOR')),scope_id uuid NOT NULL,key uuid NOT NULL,
 request_digest text NOT NULL CHECK(m5dev.digest_text(request_digest)),result_id uuid NOT NULL,
 result_version integer NOT NULL CHECK(result_version BETWEEN 1 AND 2147483647),result_draft_id uuid NOT NULL,
 created_at timestamptz(6) NOT NULL CHECK(m5dev.canonical_time(created_at)),
 PRIMARY KEY(actor_id,action,scope_id,key),
 UNIQUE(result_draft_id),
 FOREIGN KEY(result_id,result_draft_id,result_version) REFERENCES m5dev.draft_version(costing_id,id,no) ON UPDATE RESTRICT ON DELETE RESTRICT,
 CHECK((action='CREATE' AND result_version=1) OR (action='SUCCESSOR' AND result_version>1 AND scope_id=result_id))
);

-- DB structural authority independently checks copied immutable data, root
-- ownership and receipt ancestry; proper row locks and auth still belong to the
-- same actual application transaction (this is not a permission shortcut).
CREATE FUNCTION m5dev.guard_draft() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 -- Same root→basis→profile order as the application; also serializes structural
 -- direct-SQL test writers with the after-use fixture occurrence seal.
 PERFORM 1 FROM m5dev.costing_root WHERE id=NEW.costing_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'A01_DRAFT_BINDING_CONFLICT'; END IF;
 PERFORM 1 FROM m5dev.fixture_basis WHERE id=NEW.technical_basis_ref FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'A01_DRAFT_BINDING_CONFLICT'; END IF;
 PERFORM 1 FROM m5dev.fixture_seller_profile WHERE id=NEW.seller_profile_ref FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'A01_DRAFT_BINDING_CONFLICT'; END IF;
 IF NOT EXISTS(SELECT 1 FROM m5dev.costing_root r JOIN m5dev.fixture_basis b ON b.inquiry_id=r.inquiry_id
    JOIN m5dev.fixture_seller_profile p ON p.id=NEW.seller_profile_ref AND p.seller_ref=NEW.seller_ref AND p.currency=NEW.currency
    WHERE r.id=NEW.costing_id AND b.id=NEW.technical_basis_ref AND b.digest=NEW.technical_basis_digest AND b.is_current AND p.is_current
    AND ((NEW.no=1 AND r.version=1 AND r.current_draft_id=NEW.id AND NEW.created_by=r.created_by AND NEW.created_at=r.created_at)
        OR (NEW.no::bigint=r.version::bigint+1 AND NEW.parent_draft_id=r.current_draft_id AND EXISTS(
          SELECT 1 FROM m5dev.draft_version parent WHERE parent.id=r.current_draft_id AND parent.costing_id=r.id
           AND NEW.technical_basis_ref=parent.technical_basis_ref AND NEW.technical_basis_digest=parent.technical_basis_digest
           AND NEW.seller_profile_ref=parent.seller_profile_ref AND NEW.seller_ref=parent.seller_ref AND NEW.currency=parent.currency
           AND NEW.created_at>=parent.created_at))))
 THEN RAISE EXCEPTION 'A01_DRAFT_BINDING_CONFLICT'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_draft BEFORE INSERT ON m5dev.draft_version FOR EACH ROW EXECUTE FUNCTION m5dev.guard_draft();

CREATE FUNCTION m5dev.guard_occurrence() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM m5dev.draft_version d JOIN m5dev.fixture_occurrence o ON o.basis_id=d.technical_basis_ref
    WHERE d.id=NEW.draft_id AND d.costing_id=NEW.costing_id AND o.occurrence_ref=NEW.occurrence_ref
      AND NOT EXISTS(SELECT 1 FROM m5dev.command_receipt c WHERE c.result_draft_id=d.id)
      AND o.ordinal=NEW.ordinal AND o.product_ref=NEW.product_ref AND o.product_version_ref=NEW.product_version_ref
      AND o.quantity=NEW.quantity AND o.unit=NEW.unit)
 THEN RAISE EXCEPTION 'A01_OCCURRENCE_BINDING_CONFLICT'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_occurrence BEFORE INSERT ON m5dev.occurrence FOR EACH ROW EXECUTE FUNCTION m5dev.guard_occurrence();

-- Rebuild the closed, server-provided snapshot from the same authoritative
-- fixture reference and native timestamp formatting. No client XML/JSON or
-- free-form evidence can become a confirmed source fact.
CREATE FUNCTION m5dev.guard_receipt() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE expected jsonb;
BEGIN
 SELECT jsonb_build_object(
   'offerRef',f.offer_ref,'offerRevisionRef',f.revision_ref,'supplierRef',f.supplier_ref,'supplierVersionRef',f.supplier_version_ref,
   'sellerFinancialProfileVersionRef',f.seller_profile_ref,'productRef',f.product_ref,'productVersionRef',f.product_version_ref,
   'effectiveMatchRef',f.effective_match_ref,'monetaryBasisRevisionRef',f.monetary_basis_revision_ref,'quotedAmount',f.amount,
   'currency',f.currency,'priceUnit',f.unit,'requestedUnit',o.unit,'requestedQuantity',o.quantity,
   'sourceObservedAt',m5dev.utc_text(f.source_observed_at),'recordedAt',m5dev.utc_text(f.recorded_at),
   'expiresAt',m5dev.utc_text(f.expires_at),'cutoffAt',m5dev.utc_text(f.cutoff_at),
   'unitConfirmation',jsonb_build_object('kind','IDENTICAL','priceUnit','PCS','requestedUnit','PCS','evidenceRef',f.unit_evidence_ref),
   'billingConfirmation',jsonb_build_object('kind','AS_CONVERTED','evidenceRef',f.billing_evidence_ref),
   'amountBasisConfirmation',jsonb_build_object('sourceBasis','EXPLICIT_NO_COMPONENT','operation','WHOLE_QUOTED','evidenceRef',f.amount_basis_evidence_ref),
   'fxConfirmation',jsonb_build_object('kind','IDENTICAL_CURRENCY','fromCurrency','DST','toCurrency','DST','evidenceRef',f.fx_evidence_ref))
 INTO expected
 FROM m5dev.occurrence o JOIN m5dev.draft_version d ON d.id=o.draft_id AND d.costing_id=o.costing_id
 JOIN m5dev.costing_root root ON root.id=d.costing_id AND d.no>1 AND root.version=d.no-1 AND root.current_draft_id=d.parent_draft_id
 JOIN m5dev.fixture_offer_revision f ON f.revision_ref=NEW.offer_revision_ref AND f.offer_ref=NEW.offer_ref
 WHERE o.draft_id=NEW.draft_id AND o.costing_id=NEW.costing_id AND o.occurrence_ref=NEW.occurrence_ref
 AND NOT EXISTS(SELECT 1 FROM m5dev.command_receipt c WHERE c.result_draft_id=d.id)
 AND f.seller_profile_ref=d.seller_profile_ref AND f.product_ref=o.product_ref AND f.product_version_ref=o.product_version_ref
 AND f.currency=d.currency AND f.unit=o.unit AND f.is_current AND f.supplier_active AND f.offer_active AND f.match_current
 AND f.source_observed_at<=NEW.selected_at AND f.recorded_at<=NEW.selected_at AND f.expires_at>NEW.selected_at AND f.cutoff_at>NEW.selected_at AND NEW.selected_by=d.created_by AND NEW.selected_at=d.created_at;
 IF expected IS NULL OR NEW.source_snapshot IS DISTINCT FROM expected THEN RAISE EXCEPTION 'A01_SOURCE_SNAPSHOT_CONFLICT'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_receipt BEFORE INSERT ON m5dev.choice_receipt FOR EACH ROW EXECUTE FUNCTION m5dev.guard_receipt();

CREATE FUNCTION m5dev.guard_binding() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE d m5dev.draft_version%ROWTYPE; r m5dev.choice_receipt%ROWTYPE; prior m5dev.choice_binding%ROWTYPE; pd m5dev.draft_version%ROWTYPE;
BEGIN
 SELECT * INTO STRICT d FROM m5dev.draft_version WHERE id=NEW.draft_id AND costing_id=NEW.costing_id;
 IF EXISTS(SELECT 1 FROM m5dev.command_receipt c WHERE c.result_draft_id=d.id)
 OR NEW.decided_by IS DISTINCT FROM d.created_by OR NEW.decided_at IS DISTINCT FROM d.created_at
    THEN RAISE EXCEPTION 'A01_BINDING_ACTOR_CONFLICT'; END IF;
 IF NEW.mode='UNKNOWN' THEN
   IF d.no=1 AND NEW.reason<>'NOT_SELECTED' THEN RAISE EXCEPTION 'A01_INITIAL_BINDING_CONFLICT'; END IF;
   RETURN NEW;
 END IF;
 IF d.no=1 THEN RAISE EXCEPTION 'A01_INITIAL_BINDING_CONFLICT'; END IF;
 SELECT * INTO STRICT r FROM m5dev.choice_receipt WHERE id=NEW.receipt_id AND costing_id=NEW.costing_id AND occurrence_ref=NEW.occurrence_ref;
 IF NEW.mode='NEW_CHOICE' THEN
   IF r.draft_id IS DISTINCT FROM NEW.draft_id OR r.selected_by IS DISTINCT FROM NEW.decided_by OR r.selected_at IS DISTINCT FROM NEW.decided_at
      OR r.reason IS DISTINCT FROM NEW.reason THEN RAISE EXCEPTION 'A01_NEW_BINDING_CONFLICT'; END IF;
 ELSE
   SELECT * INTO STRICT prior FROM m5dev.choice_binding WHERE id=NEW.parent_binding_id AND costing_id=NEW.costing_id AND occurrence_ref=NEW.occurrence_ref;
   SELECT * INTO STRICT pd FROM m5dev.draft_version WHERE id=prior.draft_id AND costing_id=NEW.costing_id;
   IF prior.draft_id IS DISTINCT FROM d.parent_draft_id OR prior.receipt_id IS DISTINCT FROM NEW.receipt_id
     OR prior.mode='UNKNOWN' OR pd.technical_basis_ref IS DISTINCT FROM d.technical_basis_ref
     OR pd.technical_basis_digest IS DISTINCT FROM d.technical_basis_digest OR pd.seller_profile_ref IS DISTINCT FROM d.seller_profile_ref
     OR pd.seller_ref IS DISTINCT FROM d.seller_ref OR pd.currency IS DISTINCT FROM d.currency
     OR NOT EXISTS(SELECT 1 FROM m5dev.occurrence old_o JOIN m5dev.occurrence new_o ON new_o.draft_id=d.id AND new_o.occurrence_ref=old_o.occurrence_ref
       WHERE old_o.draft_id=pd.id AND old_o.occurrence_ref=NEW.occurrence_ref
         AND (old_o.product_ref,old_o.product_version_ref,old_o.quantity,old_o.unit)=(new_o.product_ref,new_o.product_version_ref,new_o.quantity,new_o.unit))
     OR NOT EXISTS(SELECT 1 FROM m5dev.fixture_offer_revision f WHERE f.revision_ref=r.offer_revision_ref AND f.offer_ref=r.offer_ref
         AND f.is_current AND f.supplier_active AND f.offer_active AND f.match_current AND f.source_observed_at<=NEW.decided_at AND f.recorded_at<=NEW.decided_at AND f.expires_at>NEW.decided_at AND f.cutoff_at>NEW.decided_at
         AND m5dev.utc_text(f.expires_at)=r.source_snapshot->>'expiresAt' AND m5dev.utc_text(f.cutoff_at)=r.source_snapshot->>'cutoffAt')
     THEN RAISE EXCEPTION 'A01_REBIND_CONFLICT'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_binding BEFORE INSERT ON m5dev.choice_binding FOR EACH ROW EXECUTE FUNCTION m5dev.guard_binding();

CREATE FUNCTION m5dev.guard_root() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.version<>1 THEN RAISE EXCEPTION 'A01_ROOT_INITIAL_VERSION'; END IF;
 ELSE
  IF NEW.id<>OLD.id OR NEW.inquiry_id<>OLD.inquiry_id OR NEW.created_by<>OLD.created_by OR NEW.created_at<>OLD.created_at
    OR NEW.version::bigint<>OLD.version::bigint+1 OR NEW.current_draft_id=OLD.current_draft_id
    OR NOT EXISTS(SELECT 1 FROM m5dev.draft_version d WHERE d.id=NEW.current_draft_id AND d.costing_id=OLD.id
        AND d.parent_draft_id=OLD.current_draft_id AND d.no=NEW.version)
    THEN RAISE EXCEPTION 'A01_ROOT_CAS_CONFLICT'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_root BEFORE INSERT OR UPDATE ON m5dev.costing_root FOR EACH ROW EXECUTE FUNCTION m5dev.guard_root();

CREATE FUNCTION m5dev.guard_command() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM m5dev.draft_version d JOIN m5dev.costing_root r ON r.id=d.costing_id
    WHERE d.id=NEW.result_draft_id AND d.costing_id=NEW.result_id AND d.no=NEW.result_version
      AND d.created_by=NEW.actor_id AND d.created_at=NEW.created_at AND r.current_draft_id=d.id AND r.version=d.no
      AND ((NEW.action='CREATE' AND NEW.scope_id=r.inquiry_id) OR (NEW.action='SUCCESSOR' AND NEW.scope_id=r.id)))
 THEN RAISE EXCEPTION 'A01_COMMAND_RESULT_CONFLICT'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER exact_command BEFORE INSERT ON m5dev.command_receipt FOR EACH ROW EXECUTE FUNCTION m5dev.guard_command();

-- A01-only success events cannot be later fabricated against a nonexistent or
-- superseded draft, or repeated for the same draft. The native audit table and
-- all other actions remain exactly governed by their predecessor checks.
CREATE UNIQUE INDEX a01_m5_success_draft_once ON public.audit_event((changes->>'draftVersionId'))
 WHERE outcome='SUCCESS' AND action IN ('m5.costing.created','m5.costing.draft.saved');
CREATE FUNCTION m5dev.guard_success_audit() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM m5dev.draft_version d JOIN m5dev.costing_root r ON r.id=d.costing_id
   JOIN m5dev.command_receipt c ON c.result_draft_id=d.id AND c.result_id=r.id AND c.result_version=d.no
   WHERE r.current_draft_id=d.id AND r.version=d.no AND NEW.actor_kind='STAFF' AND NEW.actor_user_id=d.created_by
     AND NEW.entity_type='Costing' AND NEW.entity_id=r.id
     AND NEW.action=CASE WHEN d.no=1 THEN 'm5.costing.created' ELSE 'm5.costing.draft.saved' END
     AND NEW.changes=jsonb_build_object('inquiryId',r.inquiry_id,'draftVersionId',d.id,'version',d.no,
       'occurrenceCount',(SELECT count(*) FROM m5dev.occurrence WHERE draft_id=d.id),
       'newChoiceCount',(SELECT count(*) FROM m5dev.choice_binding WHERE draft_id=d.id AND mode='NEW_CHOICE'),
       'rebindCount',(SELECT count(*) FROM m5dev.choice_binding WHERE draft_id=d.id AND mode='REBIND'),
       'unknownCount',(SELECT count(*) FROM m5dev.choice_binding WHERE draft_id=d.id AND mode='UNKNOWN')))
 THEN RAISE EXCEPTION 'A01_AUDIT_RESULT_CONFLICT'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER a01_success_audit_exact BEFORE INSERT ON public.audit_event FOR EACH ROW
 WHEN (NEW.outcome='SUCCESS' AND NEW.action IN ('m5.costing.created','m5.costing.draft.saved'))
 EXECUTE FUNCTION m5dev.guard_success_audit();

-- Completeness is deferred so the actual transaction may write root, draft,
-- occurrences, receipts/bindings and CAS in the frozen order. No partial
-- successor can become durable, even via direct isolated runtime SQL.
CREATE FUNCTION m5dev.guard_complete_draft() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
DECLARE count_expected bigint;
BEGIN
 SELECT count(*) INTO count_expected FROM m5dev.fixture_occurrence WHERE basis_id=NEW.technical_basis_ref;
 IF count_expected NOT BETWEEN 1 AND 32
   OR count_expected<>(SELECT count(*) FROM m5dev.occurrence WHERE draft_id=NEW.id AND costing_id=NEW.costing_id)
   OR count_expected<>(SELECT count(*) FROM m5dev.choice_binding WHERE draft_id=NEW.id AND costing_id=NEW.costing_id)
   OR EXISTS(SELECT 1 FROM m5dev.choice_receipt r WHERE r.draft_id=NEW.id AND NOT EXISTS(
      SELECT 1 FROM m5dev.choice_binding b WHERE b.draft_id=NEW.id AND b.occurrence_ref=r.occurrence_ref AND b.receipt_id=r.id AND b.mode='NEW_CHOICE'))
   OR NOT EXISTS(SELECT 1 FROM m5dev.costing_root r WHERE r.id=NEW.costing_id AND r.version=NEW.no AND r.current_draft_id=NEW.id)
   OR NOT EXISTS(SELECT 1 FROM m5dev.command_receipt c WHERE c.result_id=NEW.costing_id AND c.result_version=NEW.no AND c.result_draft_id=NEW.id)
   OR (SELECT count(*) FROM public.audit_event a JOIN m5dev.costing_root r ON r.id=NEW.costing_id
        WHERE a.actor_kind='STAFF' AND a.actor_user_id=NEW.created_by AND a.entity_type='Costing' AND a.entity_id=NEW.costing_id
          AND a.outcome='SUCCESS' AND a.action=CASE WHEN NEW.no=1 THEN 'm5.costing.created' ELSE 'm5.costing.draft.saved' END
          AND a.changes=jsonb_build_object('inquiryId',r.inquiry_id,'draftVersionId',NEW.id,'version',NEW.no,
            'occurrenceCount',count_expected,
            'newChoiceCount',(SELECT count(*) FROM m5dev.choice_binding WHERE draft_id=NEW.id AND mode='NEW_CHOICE'),
            'rebindCount',(SELECT count(*) FROM m5dev.choice_binding WHERE draft_id=NEW.id AND mode='REBIND'),
            'unknownCount',(SELECT count(*) FROM m5dev.choice_binding WHERE draft_id=NEW.id AND mode='UNKNOWN')))<>1
 THEN RAISE EXCEPTION 'A01_DRAFT_INCOMPLETE'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER complete_draft AFTER INSERT ON m5dev.draft_version DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION m5dev.guard_complete_draft();

-- Once a basis has ever been consumed, its occurrence set is sealed. Lock the
-- same basis row as the service before checking for prior drafts, to serialize
-- a fixture writer against the first authoritative use.
CREATE FUNCTION m5dev.guard_fixture_occurrence() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,m5dev AS $$
BEGIN
 PERFORM 1 FROM m5dev.fixture_basis WHERE id=NEW.basis_id FOR UPDATE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM m5dev.draft_version WHERE technical_basis_ref=NEW.basis_id)
 THEN RAISE EXCEPTION 'A01_FIXTURE_BASIS_SEALED'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fixture_occurrence_sealed BEFORE INSERT ON m5dev.fixture_occurrence FOR EACH ROW EXECUTE FUNCTION m5dev.guard_fixture_occurrence();

-- Fixture runtime only needs PostgreSQL row-lock privilege; permission to UPDATE
-- a stable key is granted solely to acquire FOR SHARE/UPDATE, never to change it.
CREATE FUNCTION m5dev.fixture_mutation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,m5dev AS $$
BEGIN
 IF current_user='stdu_runtime' THEN RAISE EXCEPTION 'A01_FIXTURE_RUNTIME_IMMUTABLE'; END IF;
 RETURN NEW;
END $$;
DO $privileges$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['fixture_basis','fixture_seller_profile','fixture_occurrence','fixture_offer_revision'] LOOP
  EXECUTE format('CREATE TRIGGER fixture_runtime_immutable BEFORE UPDATE ON m5dev.%I FOR EACH ROW EXECUTE FUNCTION m5dev.fixture_mutation_guard()',t);
  EXECUTE format('REVOKE ALL ON m5dev.%I FROM PUBLIC,stdu_runtime,m5dev_fixture',t);
  EXECUTE format('GRANT SELECT ON m5dev.%I TO stdu_runtime,m5dev_fixture',t);
  EXECUTE format('GRANT INSERT ON m5dev.%I TO m5dev_fixture',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['draft_version','occurrence','choice_receipt','choice_binding','command_receipt'] LOOP
  EXECUTE format('CREATE TRIGGER history_immutable BEFORE UPDATE OR DELETE ON m5dev.%I FOR EACH ROW EXECUTE FUNCTION m5dev.reject_mutation()',t);
  EXECUTE format('CREATE TRIGGER history_no_truncate BEFORE TRUNCATE ON m5dev.%I FOR EACH STATEMENT EXECUTE FUNCTION m5dev.reject_mutation()',t);
  EXECUTE format('REVOKE ALL ON m5dev.%I FROM PUBLIC,stdu_runtime,m5dev_fixture',t);
  EXECUTE format('GRANT SELECT,INSERT ON m5dev.%I TO stdu_runtime',t);
 END LOOP;
END $privileges$;
REVOKE ALL ON m5dev.costing_root FROM PUBLIC,stdu_runtime,m5dev_fixture;
GRANT SELECT,INSERT,UPDATE(version,current_draft_id) ON m5dev.costing_root TO stdu_runtime;
GRANT UPDATE(id) ON m5dev.fixture_basis,m5dev.fixture_seller_profile TO stdu_runtime;
GRANT UPDATE(basis_id) ON m5dev.fixture_occurrence TO stdu_runtime;
GRANT UPDATE(revision_ref) ON m5dev.fixture_offer_revision TO stdu_runtime;
GRANT UPDATE(is_current) ON m5dev.fixture_basis,m5dev.fixture_seller_profile TO m5dev_fixture;
GRANT UPDATE(is_current,supplier_active,offer_active,match_current) ON m5dev.fixture_offer_revision TO m5dev_fixture;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA m5dev FROM PUBLIC;
-- Explicit invocation of checked scalar helpers by runtime/fixture service SQL.
GRANT EXECUTE ON FUNCTION m5dev.positive_decimal(text),m5dev.digest_text(text),m5dev.reason_text(text),m5dev.canonical_time(timestamptz),m5dev.utc_text(timestamptz) TO stdu_runtime,m5dev_fixture;
GRANT EXECUTE ON FUNCTION m5dev.audit_a01_valid(text,uuid,text,text,text,uuid,text,text,jsonb,bytea) TO stdu_runtime;
