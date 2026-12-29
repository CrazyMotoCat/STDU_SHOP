-- M4.6.3 isolated specification API + immutable matching/group proposals.
-- No normal Prisma migration, catalog writes, approval or original delivery.
BEGIN;
DO $$ BEGIN
 IF current_database()<>'stdu_m46_isolated' OR current_setting('stdu.m46_isolated',true) IS DISTINCT FROM 'reviewed-synthetic'
 THEN RAISE EXCEPTION 'M46_ISOLATED_DATABASE_REQUIRED'; END IF;
END $$;
ALTER TABLE m46.match_plan ADD COLUMN request_digest bytea NOT NULL CHECK(octet_length(request_digest)=32),
 ADD COLUMN inquiry_version int NOT NULL CHECK(inquiry_version>0),
 ADD COLUMN session_id uuid NOT NULL REFERENCES public.staff_session(id),
 ADD COLUMN auth_version int NOT NULL CHECK(auth_version>0),
 ADD COLUMN command_kind text NOT NULL CHECK(command_kind IN ('REFRESH','MANUAL_IDENTIFICATION','MARK_UNRESOLVED','GROUP','UNGROUP'));
-- Preserve maximum exact fixed-point quantity allowed by the reviewed M4.3
-- domain (96 integer digits, dot, 96 fractional digits). No rounding.
ALTER TABLE m46.duplicate_group DROP CONSTRAINT duplicate_group_quantity_decimal_check,
 ADD CONSTRAINT duplicate_group_quantity_decimal_check CHECK(length(quantity_decimal)<=193 AND quantity_decimal ~ '^(0|[1-9][0-9]*)([.][0-9]+)?$' AND quantity_decimal::numeric>0);
ALTER TABLE m46.duplicate_member DROP CONSTRAINT duplicate_member_quantity_decimal_check,
 ADD CONSTRAINT duplicate_member_quantity_decimal_check CHECK(length(quantity_decimal)<=193 AND quantity_decimal ~ '^(0|[1-9][0-9]*)([.][0-9]+)?$' AND quantity_decimal::numeric>0);
CREATE TABLE m46.spec_workflow_event (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid NOT NULL, request_id uuid NOT NULL,
 run_id uuid, operation text NOT NULL CHECK(operation IN ('LIST','READ','START','CANCEL','PLAN','DECISION','GROUP')),
 outcome text NOT NULL CHECK(outcome IN ('OK','DENIED')), happened_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE m46.cancel_extraction_command (
 actor_id uuid NOT NULL REFERENCES public.staff_user(id), request_id uuid NOT NULL,
 run_id uuid NOT NULL REFERENCES m46.extraction_run(id), session_id uuid NOT NULL REFERENCES public.staff_session(id),
 auth_version int NOT NULL, inquiry_version int NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(actor_id,request_id)
);
DO $$
DECLARE n text;
BEGIN
 FOREACH n IN ARRAY ARRAY['spec_workflow_event','cancel_extraction_command'] LOOP
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON m46.%I FOR EACH ROW EXECUTE FUNCTION public.reject_immutable_history()',n||'_immutable',n);
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON m46.%I FOR EACH STATEMENT EXECUTE FUNCTION public.reject_immutable_truncate()',n||'_no_truncate',n);
  EXECUTE format('REVOKE ALL ON TABLE m46.%I FROM PUBLIC,stdu_runtime,stdu_m46_processor,stdu_scan_worker,stdu_m46_verifier',n);
 END LOOP;
END $$;
GRANT SELECT,INSERT ON m46.match_plan,m46.match_decision,m46.duplicate_group,m46.duplicate_member,m46.cancel_extraction_command TO stdu_m46_persistence_owner;
GRANT INSERT ON m46.spec_workflow_event TO stdu_m46_persistence_owner;
GRANT SELECT ON public.catalog_product, public.catalog_product_revision, public.brand TO stdu_m46_persistence_owner;
GRANT SELECT(id,actor_kind,actor_user_id,action,entity_type,entity_id,outcome,reason_code,occurred_at) ON public.audit_event TO stdu_m46_persistence_owner;
GRANT UPDATE(id) ON public.catalog_product,public.catalog_product_revision,public.brand TO stdu_m46_persistence_owner;
GRANT EXECUTE ON FUNCTION m46.revoke(uuid,uuid,int,uuid,uuid,uuid) TO stdu_m46_persistence_owner;

CREATE FUNCTION m46.spec_denial(a uuid,req uuid,rid uuid,op text,code text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF a IS NOT NULL THEN
  INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome)
  VALUES(a,COALESCE(req,gen_random_uuid()),rid,op,'DENIED');
 END IF;
 RETURN jsonb_build_object('error',code);
END $$;

-- Existing read_scope takes the shared role/session/inquiry locks. Review does
-- not imply original processing permission or catalog write permission.
CREATE FUNCTION m46.plan_scope(a uuid,s uuid,av int,iq uuid) RETURNS int
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE v int;
BEGIN
 IF NOT m46.extraction_read_scope(a,s,av,iq) THEN RETURN NULL; END IF;
 SELECT version INTO v FROM public.inquiry WHERE id=iq AND assigned_engineer_user_id=a
  AND status IN ('TRIAGE','NEEDS_CLARIFICATION','ENGINEERING_REVIEW');
 IF v IS NULL OR NOT EXISTS(
  SELECT 1 FROM public.user_role ur JOIN public.role r ON r.id=ur.role_id AND r.state='ACTIVE'
   JOIN public.role_permission rp ON rp.role_id=r.id JOIN public.permission p ON p.id=rp.permission_id
  WHERE ur.staff_user_id=a AND p.code='specifications.review'
 ) THEN RETURN NULL; END IF;
 RETURN v;
END $$;

CREATE FUNCTION m46.start_extraction_command(a uuid,s uuid,av int,iq uuid,doc uuid,req uuid,expected int) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v int; result jsonb;
BEGIN
 v:=m46.actor_scope(a,s,av,iq);
 IF v IS NULL OR NOT m46.extraction_read_scope(a,s,av,iq) THEN RETURN m46.spec_denial(a,req,NULL,'START','NOT_FOUND'); END IF;
 IF v IS DISTINCT FROM expected THEN RETURN m46.spec_denial(a,req,NULL,'START','VERSION_CONFLICT'); END IF;
 result:=m46.start_extraction(a,s,av,iq,doc,req);
 RETURN COALESCE(result,m46.spec_denial(a,req,NULL,'START','NOT_FOUND'));
END $$;

CREATE FUNCTION m46.extraction_summary(rid uuid) RETURNS jsonb
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('runId',r.id,'documentId',r.document_id,
  'state',CASE WHEN g.state='COMPLETE' THEN CASE WHEN z.status='CANDIDATES_ONLY' THEN 'COMPLETE' ELSE 'NEEDS_MANUAL_REVIEW' END
   WHEN g.state IN ('FAILED','CANCELLED','REVOKED') THEN g.state
   WHEN g.expires_at<=clock_timestamp() THEN 'EXPIRED' ELSE 'IN_PROGRESS' END,
  'candidateCount',COALESCE(z.candidate_count,0),'createdAt',to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'result',CASE WHEN g.state='COMPLETE' THEN z.header END)
 FROM m46.extraction_run r JOIN m46.processing_grant g ON g.id=r.grant_id LEFT JOIN m46.extraction_result z ON z.run_id=r.id
 WHERE r.id=rid
$$;

CREATE FUNCTION m46.read_extractions(a uuid,s uuid,av int,iq uuid,rid uuid,kind text,after_id uuid,after_ord int,take int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE out jsonb; next jsonb; op text:=CASE WHEN kind='LIST' THEN 'LIST' ELSE 'READ' END;
BEGIN
 IF NOT m46.extraction_read_scope(a,s,av,iq) OR take IS NULL OR take NOT BETWEEN 1 AND 50 OR NOT COALESCE(kind IN ('LIST','DETAIL','ROWS'),false)
  OR (kind<>'LIST' AND NOT EXISTS(SELECT 1 FROM m46.extraction_run WHERE id=rid AND inquiry_id=iq))
 THEN RETURN m46.spec_denial(a,NULL,rid,op,'NOT_FOUND'); END IF;
 IF kind='LIST' THEN
  WITH page AS (SELECT id,row_number() OVER(ORDER BY id) n FROM m46.extraction_run WHERE inquiry_id=iq AND (after_id IS NULL OR id>after_id) ORDER BY id LIMIT take+1)
  SELECT COALESCE(jsonb_agg(m46.extraction_summary(id) ORDER BY id) FILTER(WHERE n<=take),'[]'::jsonb),
   CASE WHEN max(n)>take THEN to_jsonb(max(id::text) FILTER(WHERE n<=take)) END INTO out,next FROM page;
 ELSIF kind='DETAIL' THEN out:=m46.extraction_summary(rid);
 ELSE
  WITH page AS (SELECT ordinal,candidate,row_number() OVER(ORDER BY ordinal) n FROM m46.extraction_candidate WHERE run_id=rid AND ordinal>COALESCE(after_ord,0) ORDER BY ordinal LIMIT take+1)
  SELECT COALESCE(jsonb_agg(candidate ORDER BY ordinal) FILTER(WHERE n<=take),'[]'::jsonb),
   CASE WHEN max(n)>take THEN to_jsonb(max(ordinal) FILTER(WHERE n<=take)) END INTO out,next FROM page;
 END IF;
 IF NOT m46.extraction_read_scope(a,s,av,iq) THEN RETURN m46.spec_denial(a,NULL,rid,op,'NOT_FOUND'); END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,gen_random_uuid(),rid,op,'OK');
 RETURN jsonb_build_object('data',out,'nextCursor',next);
END $$;

CREATE FUNCTION m46.cancel_extraction(a uuid,s uuid,av int,iq uuid,rid uuid,req uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v int; prior m46.cancel_extraction_command%ROWTYPE; gid uuid;
BEGIN
 v:=m46.actor_scope(a,s,av,iq);
 IF req IS NULL OR v IS NULL OR NOT m46.extraction_read_scope(a,s,av,iq) THEN RETURN m46.spec_denial(a,req,rid,'CANCEL','NOT_FOUND'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text||req::text,49));
 v:=m46.actor_scope(a,s,av,iq);
 IF v IS NULL OR NOT m46.extraction_read_scope(a,s,av,iq) THEN RETURN m46.spec_denial(a,req,rid,'CANCEL','NOT_FOUND'); END IF;
 SELECT * INTO prior FROM m46.cancel_extraction_command WHERE actor_id=a AND request_id=req;
 IF FOUND THEN
  IF prior.run_id<>rid OR prior.session_id<>s OR prior.auth_version<>av OR prior.inquiry_version<>v
   OR NOT EXISTS(SELECT 1 FROM m46.extraction_run WHERE id=rid AND inquiry_id=iq)
  THEN RETURN m46.spec_denial(a,req,rid,'CANCEL','IDEMPOTENCY_KEY_REUSED'); END IF;
 ELSE
  SELECT grant_id INTO gid FROM m46.extraction_run WHERE id=rid AND inquiry_id=iq;
  IF gid IS NULL OR NOT m46.revoke(a,s,av,iq,gid,req) THEN RETURN m46.spec_denial(a,req,rid,'CANCEL','NOT_FOUND'); END IF;
  INSERT INTO m46.cancel_extraction_command(actor_id,request_id,run_id,session_id,auth_version,inquiry_version) VALUES(a,req,rid,s,av,v);
 END IF;
 IF NOT m46.extraction_read_scope(a,s,av,iq) THEN RAISE EXCEPTION 'M46_CANCEL_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,req,rid,'CANCEL','OK');
 RETURN jsonb_build_object('data',m46.extraction_summary(rid));
END $$;

-- Bounded, exact SKU-only discovery from actual canonical published products.
-- No source identity evidence is implied by these candidates. A real catalogue
-- publication and audit decision are required; do not infer from fixture flags.
CREATE FUNCTION m46.catalog_for_skus(skus text[]) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE records jsonb; facts jsonb; n int; sid text;
BEGIN
 IF skus IS NULL OR cardinality(skus)>2048 OR EXISTS(SELECT 1 FROM unnest(skus) x(v) WHERE v IS NULL OR length(v)>160) THEN RETURN NULL; END IF;
 WITH selected AS MATERIALIZED (
  SELECT p.id,p.version,p.brand_id,p.manufacturer_name,p.original_part_number,p.modification,
   r.id revision,r.published_at,r.decided_at,b.version brand_version,ae.id confirmation
  FROM public.catalog_product p
  JOIN public.catalog_product_revision r ON r.id=p.published_revision_id AND r.product_id=p.id
  JOIN public.brand b ON b.id=p.brand_id AND b.state='ACTIVE'
  JOIN LATERAL (
   SELECT id FROM public.audit_event x WHERE x.entity_id=r.id AND x.entity_type='CatalogProductRevision'
    AND x.action='catalog.product.reviewed' AND x.outcome='SUCCESS' AND x.reason_code='PUBLISHED' AND x.actor_user_id=r.decided_by_user_id
   ORDER BY occurred_at DESC,id DESC LIMIT 1
  ) ae ON true
  WHERE p.publication_state='PUBLISHED' AND r.state='PUBLISHED' AND r.decision='PUBLISH' AND r.published_at IS NOT NULL
   AND r.decided_at IS NOT NULL AND r.decided_by_user_id IS NOT NULL
   AND p.manufacturer_name IS NOT NULL AND p.original_part_number IS NOT NULL
   AND p.manufacturer_name=normalize(btrim(p.manufacturer_name,' '),NFC) COLLATE "C"
   AND p.original_part_number=normalize(btrim(p.original_part_number,' '),NFC) COLLATE "C"
   AND (p.modification IS NULL OR p.modification=normalize(btrim(p.modification,' '),NFC) COLLATE "C")
   AND r.brand_id=p.brand_id AND r.manufacturer_name_snapshot=p.manufacturer_name COLLATE "C"
   AND r.original_part_number_snapshot=p.original_part_number COLLATE "C" AND r.modification_snapshot IS NOT DISTINCT FROM p.modification
   AND p.original_part_number COLLATE "C"=ANY(skus)
  ORDER BY p.id LIMIT 2049 FOR SHARE OF p,r,b
 ), identities AS (
  SELECT *,jsonb_build_object('brandId',brand_id,'manufacturerName',manufacturer_name,'originalPartNumber',original_part_number,'modification',modification) identity FROM selected
 )
 SELECT count(*),COALESCE(jsonb_agg(jsonb_build_object('productId',id,'publishedRevisionId',revision,'publicationState','PUBLISHED','activeBrand',true,
   'rootIdentity',identity,'revisionIdentity',identity,'identityConfirmed',true,'confirmationRef',confirmation) ORDER BY id),'[]'::jsonb),
   COALESCE(jsonb_agg(jsonb_build_object('productId',id,'version',version,'brandVersion',brand_version,'publishedAt',to_char(published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'decidedAt',to_char(decided_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'confirmationRef',confirmation) ORDER BY id),'[]'::jsonb)
 INTO n,records,facts FROM identities;
 IF n>2048 THEN RETURN NULL; END IF;
 sid:='catalog:'||encode(sha256(convert_to(jsonb_build_array(records,facts)::text,'UTF8')),'hex');
 RETURN jsonb_build_object('snapshot',jsonb_build_object('snapshotId',sid,'records',records),'facts',facts);
END $$;

CREATE FUNCTION m46.match_catalog(rid uuid) RETURNS jsonb
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT m46.catalog_for_skus(ARRAY(SELECT DISTINCT normalize(btrim(candidate->'parsed_fields'->>'sku',' '),NFC)
 FROM m46.extraction_candidate WHERE run_id=rid AND candidate->>'row_kind'='DATA' AND candidate->'parsed_fields'->>'sku' IS NOT NULL
 AND length(normalize(btrim(candidate->'parsed_fields'->>'sku',' '),NFC))<=160))
$$;
ALTER FUNCTION m46.catalog_for_skus(text[]) OWNER TO stdu_m46_persistence_owner;
REVOKE ALL ON FUNCTION m46.catalog_for_skus(text[]) FROM PUBLIC;

CREATE FUNCTION m46.plan_summary(pid uuid) RETURNS jsonb
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('planId',p.id,'runId',p.run_id,'version',p.number,'status','PROPOSALS_ONLY',
  'rowCount',p.projection->'plan'->'rowCount',
  'unresolvedCount',(SELECT count(*) FROM jsonb_array_elements(p.projection->'plan'->'untouched') x(j) WHERE j->'row'->>'status'='NEEDS_MANUAL_REVIEW'),
  'groupCount',jsonb_array_length(p.projection->'plan'->'groups'),'selectedGroupIds',p.projection->'selectedGroupIds','needsRefresh',false,'isHead',NOT EXISTS(SELECT 1 FROM m46.match_plan newer WHERE newer.run_id=p.run_id AND newer.number>p.number))
 FROM m46.match_plan p WHERE p.id=pid
$$;

CREATE FUNCTION m46.match_rows(p jsonb) RETURNS SETOF jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT member FROM jsonb_array_elements(p->'plan'->'groups') g(j) CROSS JOIN LATERAL jsonb_array_elements(g.j->'members') x(member)
 UNION ALL SELECT j->'row' FROM jsonb_array_elements(p->'plan'->'untouched') x(j)
$$;

CREATE FUNCTION m46.match_context(a uuid,s uuid,av int,iq uuid,rid uuid,req uuid,cmd jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v int; prev m46.match_plan%ROWTYPE; existing m46.match_plan%ROWTYPE; catalog jsonb; choices jsonb; op text; action text; digest bytea;
BEGIN
 action:=cmd->>'kind'; op:=CASE WHEN action IN ('GROUP','UNGROUP') THEN 'GROUP' WHEN action IN ('MANUAL_IDENTIFICATION','MARK_UNRESOLVED') THEN 'DECISION' ELSE 'PLAN' END;
 v:=m46.plan_scope(a,s,av,iq);
 IF v IS NULL OR req IS NULL OR NOT EXISTS(SELECT 1 FROM m46.extraction_run r JOIN m46.extraction_result z ON z.run_id=r.id
   JOIN m46.processing_grant g ON g.id=r.grant_id AND g.state='COMPLETE' WHERE r.id=rid AND r.inquiry_id=iq)
 THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 IF cmd IS NULL OR jsonb_typeof(cmd)<>'object' OR octet_length(cmd::text)>8192 OR NOT COALESCE(action IN ('REFRESH','MANUAL_IDENTIFICATION','MARK_UNRESOLVED','GROUP','UNGROUP'),false)
   OR NOT COALESCE(cmd->>'expectedVersion' ~ '^(0|[1-9][0-9]{0,8})$',false)
   OR NOT cmd ?& ARRAY['kind','expectedVersion','expectedPlanId','body'] OR (SELECT count(*) FROM jsonb_object_keys(cmd))<>4 OR jsonb_typeof(cmd->'body') IS DISTINCT FROM 'object'
 THEN RETURN m46.spec_denial(a,req,rid,op,'VALIDATION_ERROR'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text||req::text,50));
 PERFORM pg_advisory_xact_lock(hashtextextended(rid::text,51));
 v:=m46.plan_scope(a,s,av,iq);
 IF v IS NULL THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 SELECT * INTO prev FROM m46.match_plan WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 digest:=sha256(convert_to(cmd::text,'UTF8'));
 SELECT * INTO existing FROM m46.match_plan WHERE actor_id=a AND request_id=req;
 IF FOUND THEN
  IF existing.run_id<>rid OR existing.request_digest<>digest OR existing.session_id<>s OR existing.auth_version<>av THEN
   RETURN m46.spec_denial(a,req,rid,op,'IDEMPOTENCY_KEY_REUSED'); END IF;
  IF existing.id IS DISTINCT FROM prev.id OR existing.inquiry_version<>v THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
  catalog:=m46.match_catalog(rid);
  IF m46.plan_scope(a,s,av,iq) IS DISTINCT FROM v THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
  IF existing.catalog_snapshot IS DISTINCT FROM catalog THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
  INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,req,rid,op,'OK');
  RETURN jsonb_build_object('replay',m46.plan_summary(existing.id));
 END IF;
 IF COALESCE(prev.number,0)<>(cmd->>'expectedVersion')::int
  OR (action='REFRESH' AND cmd->'expectedPlanId' IS DISTINCT FROM 'null'::jsonb)
  OR (action<>'REFRESH' AND COALESCE(to_jsonb(prev.id),'null'::jsonb) IS DISTINCT FROM cmd->'expectedPlanId')
  OR (prev.id IS NULL AND action<>'REFRESH')
 THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
 catalog:=m46.match_catalog(rid);
 IF catalog IS NULL THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 IF m46.plan_scope(a,s,av,iq) IS DISTINCT FROM v THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 IF action<>'REFRESH' AND (prev.catalog_snapshot IS DISTINCT FROM catalog OR prev.inquiry_version IS DISTINCT FROM v) THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
 -- Only evidence still active in the actual preceding immutable projection.
 -- Stale/revoked/explicitly removed evidence cannot revive from history later.
 SELECT COALESCE(jsonb_agg(d.payload ORDER BY d.ordinal),'[]'::jsonb) INTO choices
 FROM jsonb_array_elements(CASE WHEN prev.inquiry_version=v THEN prev.projection->'plan'->'header'->'evidence' ELSE '[]'::jsonb END) e(j)
 JOIN m46.match_decision d ON d.run_id=rid AND d.kind='MANUAL_IDENTIFICATION' AND d.actor_id::text||':'||d.request_id::text=e.j->>'confirmationRef'
  AND d.ordinal=(e.j->'row'->>'ordinal')::int AND d.payload->'evidence'=e.j;
 RETURN jsonb_build_object('inquiryVersion',v,'catalog',catalog,'choices',choices,
  'previous',CASE WHEN prev.id IS NOT NULL THEN jsonb_build_object('planId',prev.id,'version',prev.number,'projection',prev.projection) END,
  'extraction',m46.extraction_receipt(rid)->'result');
END $$;

-- Read-only independently testable SQL validation. It cannot issue, read or
-- write catalogue/admission evidence. The authorizing writer also verifies
-- the exact stored source rows and active manual decisions.
CREATE FUNCTION m46.match_group_inventory(p jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF jsonb_typeof(p->'plan'->'groups') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
 -- A data row never changes when included in a duplicate proposal. Every
 -- group has at least 2 actual exact members, same target/unit, exact positive
 -- original decimal quantities whose sum is the declared amount.
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p->'plan'->'groups') x(j) WHERE
  jsonb_array_length(j->'members')<2 OR NOT COALESCE(j->>'id' ~ '^[a-f0-9]{64}$',false)
  OR NOT COALESCE(j->>'quantityDecimal' ~ '^(0|[1-9][0-9]*)([.][0-9]+)?$',false)
  OR (SELECT sum((m->'candidate'->'parsed_fields'->>'quantity_decimal')::numeric) FROM jsonb_array_elements(j->'members') y(m)) IS DISTINCT FROM (j->>'quantityDecimal')::numeric
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(j->'members') y(m) WHERE
   m->>'status' IS DISTINCT FROM 'EXACT_CONFIRMED' OR m->'catalog' IS DISTINCT FROM j->'catalog'
   OR m->>'confirmedUnitLiteral' IS DISTINCT FROM j->>'rawUnit'
   OR btrim(j->>'rawUnit') IS DISTINCT FROM m->'candidate'->'parsed_fields'->>'unit'
   OR btrim(j->>'rawNotes') IS DISTINCT FROM m->'candidate'->'parsed_fields'->>'notes'
   OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(m->'candidate'->'original_cells') raw(c)
     WHERE raw.c->>'coordinate'=m->>'unitCellCoordinate' AND raw.c->>'value'=j->>'rawUnit')
   OR NOT COALESCE((m->'candidate'->'parsed_fields'->>'quantity_decimal')::numeric>0,false))
  OR (SELECT count(*) FROM jsonb_array_elements(j->'contributions') c(x) CROSS JOIN LATERAL jsonb_array_elements(c.x->'memberOrdinals') o(y))<>jsonb_array_length(j->'members')
  OR (SELECT count(DISTINCT o.y) FROM jsonb_array_elements(j->'contributions') c(x) CROSS JOIN LATERAL jsonb_array_elements(c.x->'memberOrdinals') o(y))<>jsonb_array_length(j->'members')
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(j->'contributions') c(x) WHERE
    (SELECT sum((m->'candidate'->'parsed_fields'->>'quantity_decimal')::numeric) FROM jsonb_array_elements(j->'members') y(m)
      WHERE c.x->'memberOrdinals' @> jsonb_build_array(m->'ref'->'ordinal')) IS DISTINCT FROM (c.x->>'quantityDecimal')::numeric
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(c.x->'memberOrdinals') o(y) WHERE NOT EXISTS(
      SELECT 1 FROM jsonb_array_elements(j->'members') y(m) WHERE m->'ref'->'ordinal'=o.y
       AND c.x->'section'=jsonb_build_object('sheet',m->'candidate'->'coordinate'->'sheet','page',m->'candidate'->'coordinate'->'page','hierarchy',m->'candidate'->'hierarchy'))))
 ) THEN RETURN false; END IF;
 RETURN true;
END $$;
ALTER FUNCTION m46.match_group_inventory(jsonb) OWNER TO stdu_m46_persistence_owner;
REVOKE ALL ON FUNCTION m46.match_group_inventory(jsonb) FROM PUBLIC;

-- The trusted Nest adapter fully replays the approved pure matching and
-- grouping algorithms. SQL independently binds current authority, exact
-- catalogue snapshot, commands, actual row inventory, manual provenance and
-- exact quantity membership before the single atomic append.
CREATE FUNCTION m46.append_match_plan(a uuid,s uuid,av int,iq uuid,rid uuid,req uuid,cmd jsonb,p jsonb,decision jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ctx jsonb; prev m46.match_plan%ROWTYPE; cat jsonb; v int; pid uuid; action text; op text; selected_ordinal int; body jsonb;
 candidate jsonb; chosen jsonb; allowed jsonb; new_evidence jsonb; expected_selections jsonb; n int; g jsonb; row_json jsonb;
BEGIN
 ctx:=m46.match_context(a,s,av,iq,rid,req,cmd);
 IF ctx ? 'error' OR ctx ? 'replay' THEN RETURN ctx; END IF;
 v:=(ctx->>'inquiryVersion')::int; cat:=ctx->'catalog'; action:=cmd->>'kind'; body:=cmd->'body';
 IF (action='REFRESH' AND body<>'{}'::jsonb)
 OR (action IN ('GROUP','UNGROUP') AND ((SELECT count(*) FROM jsonb_object_keys(body))<>1 OR NOT COALESCE(body->>'groupId' ~ '^[a-f0-9]{64}$',false)))
 OR (action IN ('MANUAL_IDENTIFICATION','MARK_UNRESOLVED') AND ((SELECT count(*) FROM jsonb_object_keys(body))<>8
  OR NOT body ?& ARRAY['ordinal','rowDigest','kind','productId','revisionId','modificationEvidence','confirmedUnitLiteral','reason']
  OR body->>'kind' IS DISTINCT FROM action))
 THEN RETURN m46.spec_denial(a,req,rid,'PLAN','VALIDATION_ERROR'); END IF;

 op:=CASE WHEN action IN ('GROUP','UNGROUP') THEN 'GROUP' WHEN action IN ('MANUAL_IDENTIFICATION','MARK_UNRESOLVED') THEN 'DECISION' ELSE 'PLAN' END;
 SELECT * INTO prev FROM m46.match_plan WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 IF p IS NULL OR jsonb_typeof(p)<>'object' OR octet_length(p::text)>16777216 OR jsonb_typeof(p->'plan'->'groups')<>'array'
  OR jsonb_typeof(p->'plan'->'untouched')<>'array' OR jsonb_typeof(p->'selectedGroupIds')<>'array'
  OR p->'plan'->>'status' IS DISTINCT FROM 'PROPOSALS_ONLY'
  OR p->'plan'->'header'->'snapshot' IS DISTINCT FROM cat->'snapshot'
  OR p->'plan'->'header'->'source'->>'fixtureId' IS DISTINCT FROM rid::text
  OR p->'plan'->'header'->'source'->'extraction' IS DISTINCT FROM (SELECT header FROM m46.extraction_result WHERE run_id=rid)
 THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 IF action IN ('MANUAL_IDENTIFICATION','MARK_UNRESOLVED') THEN
  IF NOT COALESCE(body->>'ordinal' ~ '^[1-9][0-9]{0,3}$',false) THEN RETURN m46.spec_denial(a,req,rid,op,'VALIDATION_ERROR'); END IF;
  selected_ordinal:=(body->>'ordinal')::int;
  SELECT c.candidate INTO candidate FROM m46.extraction_candidate c WHERE c.run_id=rid AND c.ordinal=selected_ordinal;
  IF candidate IS NULL OR candidate->>'row_kind' IS DISTINCT FROM 'DATA'
   OR NOT COALESCE(body->>'rowDigest' ~ '^[a-f0-9]{64}$',false)
   OR NOT COALESCE(length(btrim(body->>'reason')) BETWEEN 1 AND 2048,false)
   OR decision->>'kind' IS DISTINCT FROM action OR decision->'ordinal' IS DISTINCT FROM to_jsonb(selected_ordinal)
  THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
  IF action='MANUAL_IDENTIFICATION' THEN
   SELECT j INTO chosen FROM jsonb_array_elements(cat->'snapshot'->'records') x(j)
    WHERE j->>'productId'=body->>'productId' AND j->>'publishedRevisionId'=body->>'revisionId';
   new_evidence:=decision->'evidence';
   IF chosen IS NULL OR new_evidence IS NULL OR chosen->'rootIdentity'->>'originalPartNumber' IS DISTINCT FROM normalize(btrim(candidate->'parsed_fields'->>'sku',' '),NFC)
    OR decision->>'productId' IS DISTINCT FROM body->>'productId' OR decision->>'revisionId' IS DISTINCT FROM body->>'revisionId'
    OR new_evidence->'identity' IS DISTINCT FROM chosen->'rootIdentity' OR new_evidence->'confirmed' IS DISTINCT FROM 'true'::jsonb
    OR new_evidence->>'confirmationRef' IS DISTINCT FROM a::text||':'||req::text
    OR new_evidence->'row'->'coordinate' IS DISTINCT FROM candidate->'coordinate'
    OR new_evidence->'row'->'ordinal' IS DISTINCT FROM to_jsonb(selected_ordinal)
    OR new_evidence->'row'->>'candidateDigest' IS DISTINCT FROM body->>'rowDigest'
    OR new_evidence->>'modificationEvidence' IS DISTINCT FROM (CASE WHEN chosen->'rootIdentity'->>'modification' IS NULL THEN 'CONFIRMED_NONE' ELSE 'SPECIFIED' END)
    OR new_evidence->>'modificationEvidence' IS DISTINCT FROM body->>'modificationEvidence'
    OR new_evidence->'confirmedUnitLiteral' IS DISTINCT FROM body->'confirmedUnitLiteral'
    OR (body->>'confirmedUnitLiteral' IS NOT NULL AND btrim(body->>'confirmedUnitLiteral') IS DISTINCT FROM candidate->'parsed_fields'->>'unit')
    OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(candidate->'original_cells') x(j)
        WHERE j->>'coordinate'=new_evidence->>'skuCellCoordinate' AND j->>'kind'='TEXT' AND normalize(btrim(j->>'value',' '),NFC)=chosen->'rootIdentity'->>'originalPartNumber')
   THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
  ELSE
   IF decision->'evidence' IS DISTINCT FROM 'null'::jsonb OR decision->'productId' IS DISTINCT FROM 'null'::jsonb OR decision->'revisionId' IS DISTINCT FROM 'null'::jsonb
   THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
  END IF;
 ELSIF decision IS NOT NULL THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 -- Current latest manual decisions only; previously stale selections do not
 -- silently follow a new product revision. Explicit current identity is added
 -- exactly once, and unresolved removes that row's prior evidence.
 SELECT COALESCE(jsonb_agg(e ORDER BY (e->'row'->>'ordinal')::int),'[]'::jsonb) INTO allowed FROM (
  SELECT x.j->'evidence' e FROM jsonb_array_elements(ctx->'choices') x(j)
  WHERE x.j->>'kind'='MANUAL_IDENTIFICATION' AND (selected_ordinal IS NULL OR (x.j->>'ordinal')::int<>selected_ordinal)
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(cat->'snapshot'->'records') c(j)
    WHERE c.j->>'productId'=x.j->>'productId' AND c.j->>'publishedRevisionId'=x.j->>'revisionId'
    AND c.j->'rootIdentity'=x.j->'evidence'->'identity')
  UNION ALL SELECT new_evidence WHERE new_evidence IS NOT NULL
 ) proofs;
 IF p->'plan'->'header'->'evidence' IS DISTINCT FROM allowed THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 SELECT count(*) INTO n FROM m46.extraction_candidate WHERE run_id=rid;
 IF p->'plan'->'rowCount' IS DISTINCT FROM to_jsonb(n) OR p->'plan'->'header'->'source'->'candidateCount' IS DISTINCT FROM to_jsonb(n)
  OR (SELECT count(*) FROM m46.match_rows(p))<>n
  OR (SELECT count(DISTINCT j->'ref'->>'ordinal') FROM m46.match_rows(p) x(j))<>n
  OR EXISTS(SELECT 1 FROM m46.match_rows(p) x(j) WHERE NOT EXISTS(
    SELECT 1 FROM m46.extraction_candidate c WHERE c.run_id=rid AND to_jsonb(c.ordinal)=x.j->'ref'->'ordinal' AND c.candidate=x.j->'candidate'
     AND c.candidate->'coordinate'=x.j->'ref'->'coordinate' AND x.j->'ref'->>'sourceDigest'=p->'plan'->'header'->>'sourceDigest'))
  OR EXISTS(SELECT 1 FROM m46.match_rows(p) x(j) WHERE NOT COALESCE(x.j->>'status' IN ('NOT_DATA','EXACT_CONFIRMED','NEEDS_MANUAL_REVIEW'),false)
     OR (x.j->>'status'<>'EXACT_CONFIRMED' AND x.j->'catalog' IS DISTINCT FROM 'null'::jsonb))
  OR EXISTS(SELECT 1 FROM m46.match_rows(p) x(j) WHERE
    (x.j->>'status'='EXACT_CONFIRMED') IS DISTINCT FROM EXISTS(SELECT 1 FROM jsonb_array_elements(allowed) e(j)
      WHERE e.j->'row'=x.j->'ref' AND e.j->>'confirmationRef'=x.j->>'rowConfirmationRef'
      AND e.j->'skuCellCoordinate'=x.j->'skuCellCoordinate' AND e.j->'confirmedUnitLiteral'=x.j->'confirmedUnitLiteral'
      AND e.j->'identity'=x.j->'catalog'->'identity'
      AND EXISTS(SELECT 1 FROM jsonb_array_elements(cat->'snapshot'->'records') c(j)
       WHERE c.j->>'productId'=x.j->'catalog'->>'productId' AND c.j->>'publishedRevisionId'=x.j->'catalog'->>'revisionId'
       AND c.j->'rootIdentity'=e.j->'identity' AND c.j->>'confirmationRef'=x.j->'catalog'->>'confirmationRef')))
 THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 -- Group selection is a reversible proposal command, never an approved
 -- aggregate. New matching/evidence invalidates previous selection.
 IF action IN ('GROUP','UNGROUP') THEN
  IF (action='GROUP')=(prev.projection->'selectedGroupIds' ? (body->>'groupId')) OR p->'plan' IS DISTINCT FROM prev.projection->'plan' OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p->'plan'->'groups') x(j) WHERE j->>'id'=body->>'groupId')
  THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
  SELECT COALESCE(jsonb_agg(id ORDER BY id),'[]'::jsonb) INTO expected_selections FROM (
   SELECT value id FROM jsonb_array_elements_text(prev.projection->'selectedGroupIds') WHERE value<>body->>'groupId'
   UNION SELECT body->>'groupId' WHERE action='GROUP'
  ) ids;
 ELSE expected_selections:='[]'::jsonb; END IF;
 IF p->'selectedGroupIds' IS DISTINCT FROM expected_selections THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 IF NOT m46.match_group_inventory(p) THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 IF m46.plan_scope(a,s,av,iq) IS DISTINCT FROM v THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 INSERT INTO m46.match_plan(run_id,number,predecessor_id,actor_id,request_id,catalog_snapshot,projection,digest,request_digest,inquiry_version,session_id,auth_version,command_kind)
 VALUES(rid,COALESCE(prev.number,0)+1,prev.id,a,req,cat,p,sha256(convert_to(p::text,'UTF8')),sha256(convert_to(cmd::text,'UTF8')),v,s,av,action)
 RETURNING id INTO pid;
 IF selected_ordinal IS NOT NULL THEN
  INSERT INTO m46.match_decision(run_id,plan_id,ordinal,kind,actor_id,request_id,product_id,product_revision_id,reason,payload)
  VALUES(rid,pid,selected_ordinal,action,a,req,(decision->>'productId')::uuid,(decision->>'revisionId')::uuid,body->>'reason',decision);
 END IF;
 FOR g IN SELECT j FROM jsonb_array_elements(p->'plan'->'groups') x(j) LOOP
  INSERT INTO m46.duplicate_group(run_id,plan_id,id,product_id,product_revision_id,unit,quantity_decimal,projection)
  VALUES(rid,pid,g->>'id',(g->'catalog'->>'productId')::uuid,(g->'catalog'->>'revisionId')::uuid,g->>'rawUnit',g->>'quantityDecimal',g);
  FOR row_json IN SELECT j FROM jsonb_array_elements(g->'members') x(j) LOOP
   INSERT INTO m46.duplicate_member(run_id,plan_id,group_id,ordinal,quantity_decimal,origin)
   VALUES(rid,pid,g->>'id',(row_json->'ref'->>'ordinal')::int,row_json->'candidate'->'parsed_fields'->>'quantity_decimal',
    jsonb_build_object('coordinate',row_json->'candidate'->'coordinate','hierarchy',row_json->'candidate'->'hierarchy','ref',row_json->'ref'));
  END LOOP;
 END LOOP;
 IF m46.plan_scope(a,s,av,iq) IS DISTINCT FROM v THEN RAISE EXCEPTION 'M46_PLAN_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,req,rid,op,'OK');
 RETURN jsonb_build_object('data',m46.plan_summary(pid));
END $$;

CREATE FUNCTION m46.read_match_plan(a uuid,s uuid,av int,iq uuid,rid uuid,pid uuid,kind text,after_ord int,after_group text,take int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p m46.match_plan%ROWTYPE; out jsonb; next jsonb;
BEGIN
 IF NOT m46.extraction_read_scope(a,s,av,iq) OR take IS NULL OR take NOT BETWEEN 1 AND 50 OR NOT COALESCE(kind IN ('HEAD','ROWS','GROUPS'),false)
  OR NOT EXISTS(SELECT 1 FROM m46.extraction_run WHERE id=rid AND inquiry_id=iq)
 THEN RETURN m46.spec_denial(a,NULL,rid,'READ','NOT_FOUND'); END IF;
 SELECT * INTO p FROM m46.match_plan WHERE run_id=rid AND (pid IS NULL OR id=pid) ORDER BY number DESC LIMIT 1;
 IF NOT FOUND THEN RETURN m46.spec_denial(a,NULL,rid,'READ','NOT_FOUND'); END IF;
 IF kind='HEAD' THEN out:=m46.plan_summary(p.id)||jsonb_build_object('needsRefresh',p.catalog_snapshot IS DISTINCT FROM m46.match_catalog(rid) OR p.inquiry_version IS DISTINCT FROM (SELECT version FROM public.inquiry WHERE id=iq));
 ELSIF kind='ROWS' THEN
  WITH page AS (
   SELECT j,(j->'ref'->>'ordinal')::int ordinal,row_number() OVER(ORDER BY (j->'ref'->>'ordinal')::int) n FROM m46.match_rows(p.projection) x(j)
   WHERE (j->'ref'->>'ordinal')::int>COALESCE(after_ord,0) ORDER BY ordinal LIMIT take+1
  )
  SELECT COALESCE(jsonb_agg(j||jsonb_build_object('exactSkuCandidates',COALESCE((
   SELECT jsonb_agg(jsonb_build_object('productId',c->'productId','revisionId',c->'publishedRevisionId','identity',c->'rootIdentity','confirmationRef',c->'confirmationRef') ORDER BY c->>'productId')
   FROM (SELECT c FROM jsonb_array_elements(p.catalog_snapshot->'snapshot'->'records') q(c)
   WHERE c->'rootIdentity'->>'originalPartNumber'=normalize(btrim(j->'candidate'->'parsed_fields'->>'sku',' '),NFC) ORDER BY c->>'productId' LIMIT 12) limited),'[]'::jsonb),
   'exactSkuCandidateCount',(SELECT count(*) FROM jsonb_array_elements(p.catalog_snapshot->'snapshot'->'records') q(c)
    WHERE c->'rootIdentity'->>'originalPartNumber'=normalize(btrim(j->'candidate'->'parsed_fields'->>'sku',' '),NFC)),
   'manualDecision',(SELECT jsonb_build_object('kind',d.kind,'productId',d.product_id,'revisionId',d.product_revision_id,'reason',d.reason,'actorId',d.actor_id,
     'decidedAt',to_char(d.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) FROM m46.match_decision d JOIN m46.match_plan h ON h.id=d.plan_id
     WHERE d.run_id=rid AND d.ordinal=page.ordinal AND h.number<=p.number ORDER BY h.number DESC LIMIT 1)) ORDER BY ordinal) FILTER(WHERE n<=take),'[]'::jsonb),
   CASE WHEN max(n)>take THEN to_jsonb(max(ordinal) FILTER(WHERE n<=take)) END INTO out,next FROM page;
 ELSE
  WITH page AS (SELECT id,projection,row_number() OVER(ORDER BY id) n FROM m46.duplicate_group
   WHERE plan_id=p.id AND (after_group IS NULL OR id>after_group) ORDER BY id LIMIT take+1)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'quantityDecimal',projection->'quantityDecimal','rawUnit',projection->'rawUnit',
   'memberOrdinals',(SELECT jsonb_agg(m->'ref'->'ordinal' ORDER BY (m->'ref'->>'ordinal')::int) FROM jsonb_array_elements(projection->'members') x(m)),
   'contributions',projection->'contributions','selected',p.projection->'selectedGroupIds'?id) ORDER BY id) FILTER(WHERE n<=take),'[]'::jsonb),
   CASE WHEN max(n)>take THEN to_jsonb(max(id) FILTER(WHERE n<=take)) END INTO out,next FROM page;
 END IF;
 IF NOT m46.extraction_read_scope(a,s,av,iq) THEN RETURN m46.spec_denial(a,NULL,rid,'READ','NOT_FOUND'); END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,gen_random_uuid(),rid,'READ','OK');
 RETURN jsonb_build_object('data',out,'nextCursor',next,'version',p.number);
END $$;

CREATE FUNCTION m46.read_match_candidates(a uuid,s uuid,av int,iq uuid,rid uuid,pid uuid,ord int,after_id uuid,take int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p m46.match_plan%ROWTYPE; sku text; out jsonb; next jsonb;
BEGIN
 IF NOT m46.extraction_read_scope(a,s,av,iq) OR take IS NULL OR take NOT BETWEEN 1 AND 50 OR ord NOT BETWEEN 1 AND 2048
  OR NOT EXISTS(SELECT 1 FROM m46.extraction_run WHERE id=rid AND inquiry_id=iq)
 THEN RETURN m46.spec_denial(a,NULL,rid,'READ','NOT_FOUND'); END IF;
 SELECT * INTO p FROM m46.match_plan WHERE run_id=rid AND id=pid;
 IF NOT FOUND THEN RETURN m46.spec_denial(a,NULL,rid,'READ','NOT_FOUND'); END IF;
 SELECT normalize(btrim(candidate->'parsed_fields'->>'sku',' '),NFC) INTO sku FROM m46.extraction_candidate WHERE run_id=rid AND ordinal=ord;
 IF NOT FOUND THEN RETURN m46.spec_denial(a,NULL,rid,'READ','NOT_FOUND'); END IF;
 WITH page AS (
  SELECT j,j->>'productId' id,row_number() OVER(ORDER BY j->>'productId') n
  FROM jsonb_array_elements(p.catalog_snapshot->'snapshot'->'records') x(j)
  WHERE j->'rootIdentity'->>'originalPartNumber'=sku AND (after_id IS NULL OR (j->>'productId')::uuid>after_id)
  ORDER BY id LIMIT take+1
 )
 SELECT COALESCE(jsonb_agg(jsonb_build_object('productId',j->'productId','revisionId',j->'publishedRevisionId','identity',j->'rootIdentity','confirmationRef',j->'confirmationRef') ORDER BY id) FILTER(WHERE n<=take),'[]'::jsonb),
 CASE WHEN max(n)>take THEN to_jsonb(max(id) FILTER(WHERE n<=take)) END INTO out,next FROM page;
 IF NOT m46.extraction_read_scope(a,s,av,iq) THEN RETURN m46.spec_denial(a,NULL,rid,'READ','NOT_FOUND'); END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,gen_random_uuid(),rid,'READ','OK');
 RETURN jsonb_build_object('data',out,'nextCursor',next);
END $$;
ALTER FUNCTION m46.read_match_candidates(uuid,uuid,int,uuid,uuid,uuid,int,uuid,int) OWNER TO stdu_m46_persistence_owner;
REVOKE ALL ON FUNCTION m46.read_match_candidates(uuid,uuid,int,uuid,uuid,uuid,int,uuid,int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION m46.read_match_candidates(uuid,uuid,int,uuid,uuid,uuid,int,uuid,int) TO stdu_runtime;

ALTER FUNCTION m46.spec_denial(uuid,uuid,uuid,text,text) OWNER TO stdu_m46_persistence_owner;
ALTER FUNCTION m46.plan_scope(uuid,uuid,int,uuid) OWNER TO stdu_m46_persistence_owner;
ALTER FUNCTION m46.start_extraction_command(uuid,uuid,int,uuid,uuid,uuid,int) OWNER TO stdu_m46_persistence_owner;
ALTER FUNCTION m46.extraction_summary(uuid) OWNER TO stdu_m46_persistence_owner;
ALTER FUNCTION m46.read_extractions(uuid,uuid,int,uuid,uuid,text,uuid,int,int) OWNER TO stdu_m46_persistence_owner;
ALTER FUNCTION m46.cancel_extraction(uuid,uuid,int,uuid,uuid,uuid) OWNER TO stdu_m46_persistence_owner;
ALTER FUNCTION m46.match_catalog(uuid) OWNER TO stdu_m46_persistence_owner;
ALTER FUNCTION m46.plan_summary(uuid) OWNER TO stdu_m46_persistence_owner;
ALTER FUNCTION m46.match_rows(jsonb) OWNER TO stdu_m46_persistence_owner;
ALTER FUNCTION m46.match_context(uuid,uuid,int,uuid,uuid,uuid,jsonb) OWNER TO stdu_m46_persistence_owner;
ALTER FUNCTION m46.append_match_plan(uuid,uuid,int,uuid,uuid,uuid,jsonb,jsonb,jsonb) OWNER TO stdu_m46_persistence_owner;
ALTER FUNCTION m46.read_match_plan(uuid,uuid,int,uuid,uuid,uuid,text,int,text,int) OWNER TO stdu_m46_persistence_owner;
REVOKE ALL ON FUNCTION m46.spec_denial(uuid,uuid,uuid,text,text),m46.plan_scope(uuid,uuid,int,uuid),m46.start_extraction_command(uuid,uuid,int,uuid,uuid,uuid,int),
 m46.extraction_summary(uuid),m46.read_extractions(uuid,uuid,int,uuid,uuid,text,uuid,int,int),m46.cancel_extraction(uuid,uuid,int,uuid,uuid,uuid),m46.match_catalog(uuid),
 m46.plan_summary(uuid),m46.match_rows(jsonb),m46.match_context(uuid,uuid,int,uuid,uuid,uuid,jsonb),m46.append_match_plan(uuid,uuid,int,uuid,uuid,uuid,jsonb,jsonb,jsonb),
 m46.read_match_plan(uuid,uuid,int,uuid,uuid,uuid,text,int,text,int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION m46.start_extraction_command(uuid,uuid,int,uuid,uuid,uuid,int),m46.read_extractions(uuid,uuid,int,uuid,uuid,text,uuid,int,int),
 m46.cancel_extraction(uuid,uuid,int,uuid,uuid,uuid),m46.match_context(uuid,uuid,int,uuid,uuid,uuid,jsonb),m46.append_match_plan(uuid,uuid,int,uuid,uuid,uuid,jsonb,jsonb,jsonb),
 m46.read_match_plan(uuid,uuid,int,uuid,uuid,uuid,text,int,text,int) TO stdu_runtime;
COMMIT;
