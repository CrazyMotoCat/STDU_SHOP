-- M4.6.4 isolated engineering review. Append-only; no production activation.
BEGIN;
DO $$ BEGIN
 IF current_database()<>'stdu_m46_isolated' OR current_setting('stdu.m46_isolated',true) IS DISTINCT FROM 'reviewed-synthetic'
 THEN RAISE EXCEPTION 'M46_ISOLATED_DATABASE_REQUIRED'; END IF;
END $$;
ALTER TABLE m46.technical_revision ADD COLUMN responsible_engineer_id uuid NOT NULL REFERENCES public.staff_user(id);
ALTER TABLE m46.technical_event ADD COLUMN session_id uuid NOT NULL REFERENCES public.staff_session(id),
 ADD COLUMN auth_version int NOT NULL CHECK(auth_version>0),
 ADD COLUMN request_digest bytea NOT NULL CHECK(octet_length(request_digest)=32),
 ADD COLUMN previous_digest bytea CHECK(previous_digest IS NULL OR octet_length(previous_digest)=32),
 ADD COLUMN event_digest bytea NOT NULL CHECK(octet_length(event_digest)=32),
 ADD CONSTRAINT technical_event_chain CHECK((seq=1)=(previous_digest IS NULL)),
 ADD CONSTRAINT technical_event_digest_unique UNIQUE(run_id,event_digest),
 ADD CONSTRAINT technical_event_predecessor_fk FOREIGN KEY(run_id,previous_digest) REFERENCES m46.technical_event(run_id,event_digest);
CREATE UNIQUE INDEX m46_unique_discussion_id ON m46.technical_event(run_id,request_id) WHERE action='ADD_DISCUSSION';
ALTER TABLE m46.spec_workflow_event DROP CONSTRAINT spec_workflow_event_operation_check,
 ADD CONSTRAINT spec_workflow_event_operation_check CHECK(operation IN ('LIST','READ','START','CANCEL','PLAN','DECISION','GROUP','ENGINEERING_READ','ENGINEERING_COMMAND','ENGINEERING_APPROVE'));
GRANT SELECT,INSERT ON m46.technical_revision,m46.technical_event TO stdu_m46_persistence_owner;

CREATE FUNCTION m46.engineering_permissions(a uuid,s uuid,av int,iq uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE i record; r boolean; p boolean;
BEGIN
 IF NOT m46.extraction_read_scope(a,s,av,iq) THEN RETURN NULL; END IF;
 SELECT version,assigned_engineer_user_id,assigned_manager_user_id,status INTO i FROM public.inquiry WHERE id=iq;
 SELECT COALESCE(bool_or(pm.code='specifications.review'),false),COALESCE(bool_or(pm.code='specifications.approve'),false)
 INTO r,p FROM public.user_role ur JOIN public.role rl ON rl.id=ur.role_id AND rl.state='ACTIVE'
 JOIN public.role_permission rp ON rp.role_id=rl.id JOIN public.permission pm ON pm.id=rp.permission_id WHERE ur.staff_user_id=a;
 RETURN jsonb_build_object('inquiryVersion',i.version,'engineerId',i.assigned_engineer_user_id,
 'review',r AND i.assigned_engineer_user_id IS NOT DISTINCT FROM a AND i.status IN ('TRIAGE','NEEDS_CLARIFICATION','ENGINEERING_REVIEW'),
 'approve',r AND p AND i.assigned_engineer_user_id IS NOT DISTINCT FROM a AND i.status IN ('TRIAGE','NEEDS_CLARIFICATION','ENGINEERING_REVIEW'),
 'discuss',r AND (i.assigned_engineer_user_id IS NOT DISTINCT FROM a OR i.assigned_manager_user_id IS NOT DISTINCT FROM a)
 AND i.status IN ('TRIAGE','NEEDS_CLARIFICATION','ENGINEERING_REVIEW'));
END $$;

-- Explicit UUID lookup only (no similar-product or replacement suggestions).
-- Exact current root/revision/publication audit checks equivalent to 04.
CREATE FUNCTION m46.engineering_targets(ids uuid[]) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF ids IS NULL OR cardinality(ids)>4096 OR array_position(ids,NULL) IS NOT NULL THEN RETURN NULL; END IF;
 WITH eligible AS MATERIALIZED (
  SELECT p.id,p.version,p.brand_id,p.manufacturer_name,p.original_part_number,p.modification,r.id revision,
    b.version brand_version,r.published_at,r.decided_at,ae.id confirmation
  FROM public.catalog_product p
  JOIN public.catalog_product_revision r ON r.id=p.published_revision_id AND r.product_id=p.id
  JOIN public.brand b ON b.id=p.brand_id AND b.state='ACTIVE'
  JOIN LATERAL (SELECT id FROM public.audit_event x WHERE x.entity_id=r.id AND x.entity_type='CatalogProductRevision'
   AND x.action='catalog.product.reviewed' AND x.outcome='SUCCESS' AND x.reason_code='PUBLISHED' AND x.actor_user_id=r.decided_by_user_id
   ORDER BY occurred_at DESC,id DESC LIMIT 1) ae ON true
  WHERE p.id=ANY(ids) AND p.publication_state='PUBLISHED' AND r.state='PUBLISHED' AND r.decision='PUBLISH'
   AND r.published_at IS NOT NULL AND r.decided_at IS NOT NULL AND r.decided_by_user_id IS NOT NULL
   AND p.manufacturer_name IS NOT NULL AND p.original_part_number IS NOT NULL
   AND p.manufacturer_name=normalize(btrim(p.manufacturer_name,' '),NFC) COLLATE "C"
   AND p.original_part_number=normalize(btrim(p.original_part_number,' '),NFC) COLLATE "C"
   AND (p.modification IS NULL OR p.modification=normalize(btrim(p.modification,' '),NFC) COLLATE "C")
   AND r.brand_id=p.brand_id AND r.manufacturer_name_snapshot=p.manufacturer_name COLLATE "C"
   AND r.original_part_number_snapshot=p.original_part_number COLLATE "C" AND r.modification_snapshot IS NOT DISTINCT FROM p.modification
  ORDER BY p.id FOR SHARE OF p,r,b
 )
 SELECT COALESCE(jsonb_agg(jsonb_build_object('match',jsonb_build_object('productId',id,'revisionId',revision,'confirmationRef',confirmation,
   'identity',jsonb_build_object('brandId',brand_id,'manufacturerName',manufacturer_name,'originalPartNumber',original_part_number,'modification',modification)),
   'version',version,'brandVersion',brand_version,'publishedAt',to_char(published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'decidedAt',to_char(decided_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) ORDER BY id),'[]'::jsonb) INTO result FROM eligible;
 RETURN result;
END $$;

CREATE FUNCTION m46.engineering_space(cp int) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT cp BETWEEN 9 AND 13 OR cp IN (32,133,160,5760,8232,8233,8239,8287,12288,65279) OR cp BETWEEN 8192 AND 8202
$$;
CREATE FUNCTION m46.engineering_forbidden(cp int) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT cp BETWEEN 0 AND 31 OR cp BETWEEN 127 AND 159 OR cp IN (173,1564,1757,1807,2274,6158,8232,8233,65279,69821,69837,917505)
 OR cp BETWEEN 1536 AND 1541 OR cp BETWEEN 2192 AND 2193 OR cp BETWEEN 8203 AND 8207 OR cp BETWEEN 8234 AND 8238
 OR cp BETWEEN 8288 AND 8292 OR cp BETWEEN 8294 AND 8303 OR cp BETWEEN 55296 AND 57343 OR cp BETWEEN 65529 AND 65531
 OR cp BETWEEN 78896 AND 78943 OR cp BETWEEN 113824 AND 113827 OR cp BETWEEN 119155 AND 119162 OR cp BETWEEN 917536 AND 917631
$$;
CREATE FUNCTION m46.engineering_text(t text,max_len int) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT COALESCE(length(t) BETWEEN 1 AND max_len AND EXISTS(SELECT 1 FROM regexp_split_to_table(t,'') x(ch) WHERE NOT m46.engineering_space(ascii(ch)))
 AND NOT EXISTS(SELECT 1 FROM regexp_split_to_table(t,'') x(ch) WHERE ascii(ch) NOT IN (9,10,13) AND m46.engineering_forbidden(ascii(ch))),false)
$$;
CREATE FUNCTION m46.engineering_uuid(t text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT COALESCE(t ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',false)
$$;
CREATE FUNCTION m46.engineering_quantity(t text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT COALESCE(t ~ '^(0|[1-9][0-9]{0,95})([.][0-9]{1,96})?$' AND t ~ '[1-9]',false)
$$;
CREATE FUNCTION m46.engineering_unit(t text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT m46.engineering_text(t,160) AND NOT EXISTS(SELECT 1 FROM regexp_split_to_table(t,'') x(ch) WHERE m46.engineering_forbidden(ascii(ch))) AND COALESCE((SELECT ch NOT IN ('=','+','@','-') FROM regexp_split_to_table(t,'') WITH ORDINALITY x(ch,pos) WHERE NOT m46.engineering_space(ascii(ch)) ORDER BY pos LIMIT 1),false)
$$;
CREATE FUNCTION m46.engineering_keys(j jsonb,keys text[]) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT CASE WHEN jsonb_typeof(j)='object' THEN j ?& keys AND (SELECT count(*) FROM jsonb_object_keys(j))=cardinality(keys) ELSE false END
$$;

CREATE FUNCTION m46.engineering_command_valid(cmd jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE k text; c jsonb; fields text[]; base text[]:=ARRAY['kind','planId','revisionDigest'];
BEGIN
 IF cmd IS NULL OR jsonb_typeof(cmd)<>'object' OR octet_length(cmd::text)>8192 OR NOT m46.engineering_uuid(cmd->>'planId') THEN RETURN false; END IF;
 k:=cmd->>'kind';
 IF k='CREATE' THEN
  IF cmd->'revisionDigest' IS DISTINCT FROM 'null'::jsonb THEN RETURN false; END IF;
 ELSIF NOT COALESCE(cmd->>'revisionDigest' ~ '^[a-f0-9]{64}$',false) THEN RETURN false; END IF;
 CASE k
  WHEN 'CREATE','SUBMIT','RETURN','APPROVE' THEN fields:=base||ARRAY['reason'];
  WHEN 'REVISE' THEN fields:=base||ARRAY['reason','resetSource','changes'];
  WHEN 'ADD_DISCUSSION' THEN fields:=base||ARRAY['discussionKind','blocking','ordinal','rowDigest','text'];
  WHEN 'RESPOND' THEN fields:=base||ARRAY['discussionId','text'];
  WHEN 'RESOLVE_DISCUSSION' THEN fields:=base||ARRAY['discussionId','reason'];
  ELSE RETURN false;
 END CASE;
 IF NOT m46.engineering_keys(cmd,fields) THEN RETURN false; END IF;
 IF cmd?'reason' AND (jsonb_typeof(cmd->'reason')<>'string' OR NOT m46.engineering_text(cmd->>'reason',2048)) THEN RETURN false; END IF;
 IF cmd?'text' AND (jsonb_typeof(cmd->'text')<>'string' OR NOT m46.engineering_text(cmd->>'text',2048)) THEN RETURN false; END IF;
 IF cmd?'discussionId' AND NOT m46.engineering_uuid(cmd->>'discussionId') THEN RETURN false; END IF;
 IF k='ADD_DISCUSSION' THEN
  RETURN COALESCE(cmd->>'discussionKind' IN ('COMMENT','QUESTION','REMARK','CHECK_ITEM') AND jsonb_typeof(cmd->'blocking')='boolean'
   AND NOT(cmd->>'discussionKind'='COMMENT' AND cmd->'blocking'='true'::jsonb)
   AND ((cmd->'ordinal'='null'::jsonb AND cmd->'rowDigest'='null'::jsonb)
    OR (jsonb_typeof(cmd->'ordinal')='number' AND cmd->>'ordinal' ~ '^[1-9][0-9]{0,3}$' AND (cmd->>'ordinal')::int<=2048 AND cmd->>'rowDigest' ~ '^[a-f0-9]{64}$')),false);
 END IF;
 IF k='REVISE' THEN
  IF jsonb_typeof(cmd->'changes') IS DISTINCT FROM 'array' OR jsonb_typeof(cmd->'resetSource') IS DISTINCT FROM 'boolean' THEN RETURN false; END IF;
  IF jsonb_array_length(cmd->'changes')>8 THEN RETURN false; END IF;
  FOR c IN SELECT value FROM jsonb_array_elements(cmd->'changes') LOOP
   IF NOT m46.engineering_keys(c,ARRAY['ordinal','rowDigest','kind','productId','revisionId','quantityDecimal','unitLiteral','technicalNote','reason'])
     OR NOT COALESCE(jsonb_typeof(c->'ordinal')='number' AND c->>'ordinal' ~ '^[1-9][0-9]{0,3}$' AND (c->>'ordinal')::int<=2048 AND c->>'rowDigest' ~ '^[a-f0-9]{64}$'
     AND c->>'kind' IN ('TECHNICAL_EDIT','MANUAL_IDENTIFICATION','MANUAL_SUBSTITUTION','MARK_UNRESOLVED')
     AND ((c->'productId'='null'::jsonb AND c->'revisionId'='null'::jsonb) OR (m46.engineering_uuid(c->>'productId') AND m46.engineering_uuid(c->>'revisionId')))
     AND (c->'quantityDecimal'='null'::jsonb OR (jsonb_typeof(c->'quantityDecimal')='string' AND m46.engineering_quantity(c->>'quantityDecimal')))
     AND (c->'unitLiteral'='null'::jsonb OR (jsonb_typeof(c->'unitLiteral')='string' AND m46.engineering_unit(c->>'unitLiteral')))
     AND (c->'technicalNote'='null'::jsonb OR (jsonb_typeof(c->'technicalNote')='string' AND m46.engineering_text(c->>'technicalNote',2048)))
     AND jsonb_typeof(c->'reason')='string' AND m46.engineering_text(c->>'reason',2048),false)
   THEN RETURN false; END IF;
  END LOOP;
  IF (SELECT count(DISTINCT j->>'ordinal') FROM jsonb_array_elements(cmd->'changes') x(j))<>jsonb_array_length(cmd->'changes') THEN RETURN false; END IF;
 END IF;
 RETURN true;
END $$;

CREATE FUNCTION m46.engineering_unresolved(c jsonb,q jsonb,u jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT (CASE WHEN c='null'::jsonb THEN '["IDENTITY_UNRESOLVED"]'::jsonb ELSE '[]'::jsonb END)
 || (CASE WHEN q='null'::jsonb THEN '["QUANTITY_UNRESOLVED"]'::jsonb ELSE '[]'::jsonb END)
 || (CASE WHEN u='null'::jsonb THEN '["UNIT_UNCONFIRMED"]'::jsonb ELSE '[]'::jsonb END)
$$;
CREATE FUNCTION m46.engineering_baseline(p jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH rows AS (
  SELECT j,(j->'ref'->>'ordinal')::int ordinal,
  (SELECT g->'id' FROM jsonb_array_elements(p->'plan'->'groups') x(g) WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(g->'members') y(m) WHERE m->'ref'=j->'ref')) group_id,
  EXISTS(SELECT 1 FROM jsonb_array_elements(p->'plan'->'untouched') x(u) WHERE u->'row'->'ref'=j->'ref' AND u->>'reason'='NO_COMPATIBLE_DUPLICATE') eligible
  FROM m46.match_rows(p) x(j) WHERE j->'candidate'->>'row_kind' IN ('DATA','UNCLASSIFIED')
 ), vals AS (
  SELECT *,CASE WHEN j->>'status'='EXACT_CONFIRMED' THEN j->'catalog' ELSE 'null'::jsonb END c,
    (group_id IS NOT NULL OR eligible) AND m46.engineering_quantity(j->'candidate'->'parsed_fields'->>'quantity_decimal')
      AND m46.engineering_unit(j->>'confirmedUnitLiteral') exact_fields FROM rows
 ), fields AS (
  SELECT *,CASE WHEN exact_fields THEN j->'candidate'->'parsed_fields'->'quantity_decimal' ELSE 'null'::jsonb END q,
  CASE WHEN exact_fields THEN j->'confirmedUnitLiteral' ELSE 'null'::jsonb END u FROM vals
 )
 SELECT COALESCE(jsonb_agg(jsonb_build_object('row',j->'ref','originGroupId',group_id,
 'resolution',CASE WHEN c='null'::jsonb THEN 'UNRESOLVED' ELSE 'EXACT_STAGE_PROPOSAL' END,'catalog',c,
 'quantityDecimal',q,'unitLiteral',u,'technicalNote',NULL,'unresolved',m46.engineering_unresolved(c,q,u),'lastManualChange',NULL) ORDER BY ordinal),'[]'::jsonb)
 FROM fields
$$;
CREATE FUNCTION m46.engineering_source_warnings(rid uuid) RETURNS jsonb LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 WITH warnings AS (
  SELECT w FROM m46.extraction_result r CROSS JOIN LATERAL jsonb_array_elements_text(r.header->'warnings') x(w)
  WHERE r.run_id=rid AND w NOT IN ('ROW_WARNINGS_PRESENT','NO_MAPPED_DATA_ROWS')
  UNION ALL SELECT 'STRUCTURAL_ROW_WARNING:'||c.ordinal||':'||w FROM m46.extraction_candidate c
  CROSS JOIN LATERAL jsonb_array_elements_text(c.candidate->'warnings') x(w)
  WHERE c.run_id=rid AND c.candidate->>'row_kind' NOT IN ('DATA','UNCLASSIFIED')
  UNION ALL SELECT 'SOURCE_WARNING_INVENTORY_CONFLICT' FROM m46.extraction_result r WHERE r.run_id=rid AND r.header->'warnings'?'ROW_WARNINGS_PRESENT'
   AND NOT EXISTS(SELECT 1 FROM m46.extraction_candidate WHERE run_id=rid AND jsonb_array_length(candidate->'warnings')>0)
  UNION ALL SELECT 'SOURCE_MAPPED_ROWS_CONFLICT' FROM m46.extraction_result r WHERE r.run_id=rid AND r.header->'warnings'?'NO_MAPPED_DATA_ROWS'
   AND EXISTS(SELECT 1 FROM m46.extraction_candidate WHERE run_id=rid AND candidate->>'row_kind'='DATA')
 ) SELECT COALESCE(jsonb_agg(w ORDER BY w COLLATE "C"),'[]'::jsonb) FROM warnings
$$;

CREATE FUNCTION m46.engineering_status(rev uuid) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT COALESCE((SELECT CASE action WHEN 'SUBMIT' THEN 'IN_REVIEW' WHEN 'RETURN' THEN 'RETURNED' WHEN 'APPROVE' THEN 'APPROVED' END
 FROM m46.technical_event WHERE revision_id=rev AND action IN ('SUBMIT','RETURN','APPROVE') ORDER BY seq DESC LIMIT 1),'DRAFT')
$$;
CREATE FUNCTION m46.engineering_blocking(rid uuid) RETURNS int LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT count(*)::int FROM m46.technical_event e WHERE e.run_id=rid AND e.action='ADD_DISCUSSION' AND e.payload->'blocking'='true'::jsonb
  AND NOT EXISTS(SELECT 1 FROM m46.technical_event f WHERE f.run_id=rid AND f.action='RESOLVE_DISCUSSION' AND f.payload->>'discussionId'=e.request_id::text)
$$;
CREATE FUNCTION m46.engineering_time(t timestamptz) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT to_char(t AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;
CREATE FUNCTION m46.engineering_fresh(rid uuid,rev uuid,v int,engineer uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r m46.technical_revision%ROWTYPE; p m46.match_plan%ROWTYPE; targets jsonb; ids uuid[]; approval m46.technical_event%ROWTYPE; engineer_auth int; rights text[];
BEGIN
 SELECT * INTO r FROM m46.technical_revision WHERE run_id=rid AND id=rev;
 IF NOT FOUND OR r.inquiry_version<>v OR r.responsible_engineer_id IS DISTINCT FROM engineer THEN RETURN false; END IF;
 SELECT auth_version INTO engineer_auth FROM public.staff_user WHERE id=engineer AND state='ACTIVE' AND NOT password_change_required FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT ARRAY(SELECT DISTINCT pm.code FROM public.user_role ur JOIN public.role rl ON rl.id=ur.role_id AND rl.state='ACTIVE'
  JOIN public.role_permission rp ON rp.role_id=rl.id JOIN public.permission pm ON pm.id=rp.permission_id WHERE ur.staff_user_id=engineer) INTO rights;
 IF NOT rights @> ARRAY['specifications.read','specifications.review','inquiries.documents.read'] OR NOT rights && ARRAY['inquiries.read_assigned','inquiries.read_all'] THEN RETURN false; END IF;
 SELECT * INTO approval FROM m46.technical_event WHERE revision_id=rev AND action='APPROVE';
 IF FOUND AND (approval.actor_id IS DISTINCT FROM engineer OR approval.auth_version<>engineer_auth OR NOT rights @> ARRAY['specifications.approve']) THEN RETURN false; END IF;
 SELECT * INTO p FROM m46.match_plan WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 IF p.id IS DISTINCT FROM r.plan_id OR p.inquiry_version<>v OR p.catalog_snapshot IS DISTINCT FROM m46.match_catalog(rid) THEN RETURN false; END IF;
 SELECT ARRAY(SELECT (j->'match'->>'productId')::uuid FROM jsonb_array_elements(r.snapshot->'targets') x(j)) INTO ids;
 targets:=m46.engineering_targets(ids);
 RETURN targets IS NOT NULL AND targets=r.snapshot->'targets';
END $$;

-- Read-only current and immutable historical summary. No actor/session token,
-- private path or grant in response. Approval fact is historical when stale.
CREATE FUNCTION m46.engineering_summary(rid uuid,rev uuid,perms jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r m46.technical_revision%ROWTYPE; head m46.technical_event%ROWTYPE; ap m46.technical_event%ROWTYPE; pid uuid; stale boolean; latest boolean; last_seq int;
BEGIN
 SELECT * INTO head FROM m46.technical_event WHERE run_id=rid ORDER BY seq DESC LIMIT 1;
 SELECT id INTO pid FROM m46.match_plan WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 SELECT * INTO r FROM m46.technical_revision WHERE run_id=rid AND (rev IS NULL OR id=rev) ORDER BY number DESC LIMIT 1;
 IF NOT FOUND AND rev IS NOT NULL THEN RETURN NULL; END IF;
 latest:=r.id IS NULL OR head.revision_id=r.id;
 last_seq:=CASE WHEN latest THEN head.seq ELSE (SELECT max(seq) FROM m46.technical_event WHERE revision_id=r.id) END;
 stale:=r.id IS NOT NULL AND (NOT latest OR NOT m46.engineering_fresh(rid,r.id,(perms->>'inquiryVersion')::int,(perms->>'engineerId')::uuid));
 SELECT * INTO ap FROM m46.technical_event WHERE revision_id=r.id AND action='APPROVE';
 RETURN jsonb_build_object('version',COALESCE(CASE WHEN latest THEN head.seq ELSE (SELECT max(seq) FROM m46.technical_event WHERE revision_id=r.id) END,0),
 'eventHeadDigest',CASE WHEN latest THEN encode(head.event_digest,'hex') ELSE (SELECT encode(event_digest,'hex') FROM m46.technical_event WHERE revision_id=r.id ORDER BY seq DESC LIMIT 1) END,
 'revisionId',r.id,'revisionNumber',r.number,'revisionDigest',encode(r.digest,'hex'),'planId',r.plan_id,'currentPlanId',pid,
 'status',CASE WHEN r.id IS NULL THEN 'NONE' ELSE m46.engineering_status(r.id) END,'needsRefresh',stale,'isHead',latest,
 'blockingWarningCodes',COALESCE(r.snapshot->'blockingWarnings','[]'::jsonb),
 'unresolvedCount',(SELECT count(*) FROM jsonb_array_elements(COALESCE(r.snapshot->'lines','[]'::jsonb)) x(j) WHERE jsonb_array_length(j->'unresolved')>0),
 'blockingDiscussionCount',(SELECT count(*) FROM m46.technical_event e WHERE e.run_id=rid AND e.seq<=last_seq AND e.action='ADD_DISCUSSION' AND e.payload->'blocking'='true'::jsonb AND NOT EXISTS(SELECT 1 FROM m46.technical_event f WHERE f.run_id=rid AND f.seq<=last_seq AND f.action='RESOLVE_DISCUSSION' AND f.payload->>'discussionId'=e.request_id::text)),
 'approval',CASE WHEN ap.id IS NOT NULL THEN jsonb_build_object('actorId',ap.actor_id,'at',m46.engineering_time(ap.happened_at),'revisionDigest',encode(ap.revision_digest,'hex')) END,
 'capabilities',jsonb_build_object('review',perms->'review','approve',perms->'approve'),
 'authoredBy',r.authored_by,'authoredAt',m46.engineering_time(r.authored_at),'reason',r.snapshot->'reason');
END $$;

-- Independent DB reconstruction of exactly permitted technical changes.
-- Original candidate/row identity is never replaced, even on manual substitution.
CREATE FUNCTION m46.engineering_candidate(lines jsonb,cmd jsonb,targets jsonb,a uuid,req uuid,at_ms bigint) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE l jsonb; c jsonb; old jsonb; target jsonb; resolution text; q jsonb; u jsonb; note jsonb; out jsonb:='{}'; result jsonb; edited int:=0;
BEGIN
 IF jsonb_typeof(lines)<>'array' OR jsonb_array_length(lines)>2048 THEN RETURN NULL; END IF;
 FOR l IN SELECT value FROM jsonb_array_elements(lines) LOOP
  SELECT j INTO c FROM jsonb_array_elements(COALESCE(cmd->'changes','[]'::jsonb)) x(j) WHERE j->'ordinal'=l->'row'->'ordinal';
  IF NOT FOUND THEN CONTINUE; END IF;
  IF c->>'rowDigest' IS DISTINCT FROM l->'row'->>'candidateDigest' THEN RETURN NULL; END IF;
  old:=l->'catalog'; target:=old; resolution:=l->>'resolution';
  IF c->>'kind'='TECHNICAL_EDIT' THEN
   IF c->>'productId' IS DISTINCT FROM old->>'productId' OR c->>'revisionId' IS DISTINCT FROM old->>'revisionId' THEN RETURN NULL; END IF;
  ELSIF c->>'kind'='MARK_UNRESOLVED' THEN
   IF old='null'::jsonb OR c->'productId'<>'null'::jsonb OR c->'revisionId'<>'null'::jsonb THEN RETURN NULL; END IF;
   target:='null'::jsonb; resolution:='UNRESOLVED';
  ELSE
   SELECT j->'match' INTO target FROM jsonb_array_elements(targets) x(j)
    WHERE j->'match'->>'productId'=c->>'productId' AND j->'match'->>'revisionId'=c->>'revisionId';
   IF NOT FOUND OR (c->>'kind'='MANUAL_IDENTIFICATION' AND old<>'null'::jsonb)
    OR (c->>'kind'='MANUAL_SUBSTITUTION' AND old->>'productId'=target->>'productId') THEN RETURN NULL; END IF;
   resolution:=c->>'kind';
  END IF;
  q:=c->'quantityDecimal';u:=c->'unitLiteral';note:=c->'technicalNote';
  IF target=old AND q=l->'quantityDecimal' AND u=l->'unitLiteral' AND note=l->'technicalNote' THEN RETURN NULL; END IF;
  out:=out||jsonb_build_object(l->'row'->>'ordinal',l||jsonb_build_object('resolution',resolution,'catalog',target,'quantityDecimal',q,'unitLiteral',u,
  'technicalNote',note,'unresolved',m46.engineering_unresolved(target,q,u),'lastManualChange',jsonb_build_object('kind',c->>'kind','actorId',a,
   'atMs',at_ms,'manualRef',a::text||':'||req::text||':'||(c->>'ordinal'),'reason',c->>'reason','priorCatalog',old)));
  edited:=edited+1;
 END LOOP;
 IF edited<>COALESCE(jsonb_array_length(cmd->'changes'),0) THEN RETURN NULL; END IF;
 SELECT COALESCE(jsonb_agg(COALESCE(out->(j->'row'->>'ordinal'),j) ORDER BY (j->'row'->>'ordinal')::int),'[]'::jsonb) INTO result FROM jsonb_array_elements(lines) x(j);
 RETURN result;
END $$;

CREATE FUNCTION m46.engineering_context(a uuid,s uuid,av int,iq uuid,rid uuid,req uuid,expected int,cmd jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE perms jsonb; prev m46.technical_revision%ROWTYPE; head m46.technical_event%ROWTYPE; existing m46.technical_event%ROWTYPE;
 p m46.match_plan%ROWTYPE; k text; op text; v int; st text; reset boolean; fresh boolean; b jsonb; targets jsonb; ids uuid[]; line jsonb;
 at_ms bigint; source_ref jsonb; d m46.technical_event%ROWTYPE; current_pid uuid;
BEGIN
 k:=cmd->>'kind'; op:=CASE WHEN k='APPROVE' THEN 'ENGINEERING_APPROVE' ELSE 'ENGINEERING_COMMAND' END;
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR req IS NULL OR NOT EXISTS(SELECT 1 FROM m46.extraction_run r JOIN m46.extraction_result z ON z.run_id=r.id
 JOIN m46.processing_grant g ON g.id=r.grant_id AND g.state='COMPLETE' WHERE r.id=rid AND r.inquiry_id=iq)
 THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 IF NOT m46.engineering_command_valid(cmd) OR expected IS NULL OR expected NOT BETWEEN 0 AND 128 THEN RETURN m46.spec_denial(a,req,rid,op,'VALIDATION_ERROR'); END IF;
 IF NOT COALESCE((perms->>CASE WHEN k='APPROVE' THEN 'approve' WHEN k IN ('ADD_DISCUSSION','RESPOND') THEN 'discuss' ELSE 'review' END)::boolean,false)
 THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(a::text||req::text,50));
 PERFORM pg_advisory_xact_lock(hashtextextended(rid::text,51));
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR NOT COALESCE((perms->>CASE WHEN k='APPROVE' THEN 'approve' WHEN k IN ('ADD_DISCUSSION','RESPOND') THEN 'discuss' ELSE 'review' END)::boolean,false)
 THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 v:=(perms->>'inquiryVersion')::int;
 SELECT * INTO head FROM m46.technical_event WHERE run_id=rid ORDER BY seq DESC LIMIT 1;
 SELECT * INTO prev FROM m46.technical_revision WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 SELECT id INTO current_pid FROM m46.match_plan WHERE run_id=rid ORDER BY number DESC LIMIT 1;
 SELECT * INTO existing FROM m46.technical_event WHERE actor_id=a AND request_id=req;
 IF FOUND THEN
  IF existing.run_id<>rid OR existing.session_id<>s OR existing.auth_version<>av OR existing.request_digest<>sha256(convert_to(jsonb_build_array(expected,cmd)::text,'UTF8'))
  THEN RETURN m46.spec_denial(a,req,rid,op,'IDEMPOTENCY_KEY_REUSED'); END IF;
  IF existing.id IS DISTINCT FROM head.id OR existing.inquiry_version<>v OR NOT m46.engineering_fresh(rid,prev.id,v,(perms->>'engineerId')::uuid)
  THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
  b:=m46.engineering_summary(rid,NULL,perms);
  IF m46.engineering_permissions(a,s,av,iq) IS DISTINCT FROM perms THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
  IF b->'needsRefresh'='true'::jsonb THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
  INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,req,rid,op,'OK');
  RETURN jsonb_build_object('replay',b);
 END IF;
 IF expected<>COALESCE(head.seq,0) OR COALESCE(to_jsonb(encode(prev.digest,'hex')),'null'::jsonb) IS DISTINCT FROM cmd->'revisionDigest'
 OR (prev.id IS NULL) IS DISTINCT FROM (k='CREATE') THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
 IF COALESCE(head.seq,0)>=128 THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 reset:=k='CREATE' OR (k='REVISE' AND cmd->'resetSource'='true'::jsonb);
 IF reset THEN
  IF current_pid IS DISTINCT FROM (cmd->>'planId')::uuid THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
 ELSE
  IF prev.plan_id IS DISTINCT FROM (cmd->>'planId')::uuid THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
 END IF;
 SELECT * INTO p FROM m46.match_plan WHERE run_id=rid AND id=(cmd->>'planId')::uuid;
 IF NOT FOUND THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 fresh:=prev.id IS NOT NULL AND m46.engineering_fresh(rid,prev.id,v,(perms->>'engineerId')::uuid);
 IF reset THEN
  IF p.inquiry_version<>v OR p.catalog_snapshot IS DISTINCT FROM m46.match_catalog(rid) THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT'); END IF;
 ELSIF k IN ('SUBMIT','APPROVE','REVISE') AND NOT fresh THEN RETURN m46.spec_denial(a,req,rid,op,'VERSION_CONFLICT');
 END IF;
 st:=m46.engineering_status(prev.id);
 IF (k='SUBMIT' AND st<>'DRAFT') OR (k IN ('RETURN','APPROVE') AND st<>'IN_REVIEW')
 OR (k='REVISE' AND (st='IN_REVIEW' OR prev.number>=32 OR (NOT reset AND st='DRAFT' AND jsonb_array_length(cmd->'changes')=0)))
 OR (k='ADD_DISCUSSION' AND cmd->'blocking'='true'::jsonb AND st='APPROVED')
 THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 IF k='APPROVE' AND (jsonb_array_length(prev.snapshot->'blockingWarnings')>0 OR jsonb_array_length(prev.snapshot->'lines')=0
   OR EXISTS(SELECT 1 FROM jsonb_array_elements(prev.snapshot->'lines') x(j) WHERE j->'catalog'='null'::jsonb OR j->'quantityDecimal'='null'::jsonb
      OR j->'unitLiteral'='null'::jsonb OR jsonb_array_length(j->'unresolved')>0)
   OR m46.engineering_blocking(rid)>0)
 THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 IF k='ADD_DISCUSSION' AND EXISTS(SELECT 1 FROM m46.technical_event WHERE run_id=rid AND action='ADD_DISCUSSION' AND request_id=req) THEN RETURN m46.spec_denial(a,req,rid,op,'IDEMPOTENCY_KEY_REUSED'); END IF;
 IF k='ADD_DISCUSSION' AND cmd->'ordinal'<>'null'::jsonb THEN
  SELECT j->'ref' INTO source_ref FROM m46.match_rows(p.projection) x(j)
   WHERE j->'ref'->'ordinal'=cmd->'ordinal' AND j->'ref'->>'candidateDigest'=cmd->>'rowDigest';
  IF NOT FOUND THEN RETURN m46.spec_denial(a,req,rid,op,'VALIDATION_ERROR'); END IF;
 END IF;
 IF k IN ('RESPOND','RESOLVE_DISCUSSION') THEN
  SELECT * INTO d FROM m46.technical_event WHERE run_id=rid AND action='ADD_DISCUSSION' AND request_id=(cmd->>'discussionId')::uuid;
  IF NOT FOUND OR d.payload->>'discussionKind'='COMMENT'
   OR EXISTS(SELECT 1 FROM m46.technical_event WHERE run_id=rid AND action='RESOLVE_DISCUSSION' AND payload->>'discussionId'=cmd->>'discussionId')
   OR (k='RESOLVE_DISCUSSION' AND NOT EXISTS(SELECT 1 FROM m46.technical_event WHERE run_id=rid AND action='RESPOND' AND payload->>'discussionId'=cmd->>'discussionId'))
  THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 END IF;
 b:=CASE WHEN reset THEN m46.engineering_baseline(p.projection) ELSE prev.snapshot->'lines' END;
 IF k='REVISE' AND reset AND fresh AND st='DRAFT' AND jsonb_array_length(cmd->'changes')=0 AND b=prev.snapshot->'lines' THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 IF k IN ('CREATE','REVISE') THEN
  SELECT ARRAY(SELECT DISTINCT x::uuid FROM (
   SELECT j->'catalog'->>'productId' x FROM jsonb_array_elements(b) y(j)
   UNION ALL SELECT j->>'productId' FROM jsonb_array_elements(COALESCE(cmd->'changes','[]'::jsonb)) y(j)) chosen WHERE x IS NOT NULL ORDER BY x::uuid) INTO ids;
  targets:=m46.engineering_targets(ids);
  IF targets IS NULL THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
 ELSE targets:='[]'::jsonb;
 END IF;
 IF m46.engineering_permissions(a,s,av,iq) IS DISTINCT FROM perms THEN RETURN m46.spec_denial(a,req,rid,op,'NOT_FOUND'); END IF;
 at_ms:=floor(extract(epoch FROM transaction_timestamp())*1000)::bigint;
 RETURN jsonb_build_object('atMs',at_ms,'plan',p.projection->'plan','baseline',b,'targets',targets,'reset',reset,'sourceRef',source_ref,
 'blockingWarnings',m46.engineering_source_warnings(rid),'engineerId',perms->'engineerId','inquiryVersion',v,'previousRevisionId',prev.id,'previousNumber',prev.number,
 'previousEventDigest',encode(head.event_digest,'hex'));
END $$;

CREATE FUNCTION m46.append_technical_command(a uuid,s uuid,av int,iq uuid,rid uuid,req uuid,expected int,cmd jsonb,proposed jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE ctx jsonb; perms jsonb; snap jsonb; lines jsonb; targets jsonb; rev uuid; digest bytea; ed bytea; k text; op text; v int; event_payload jsonb; at_time timestamptz; prev_digest bytea; result jsonb;
BEGIN
 k:=cmd->>'kind'; op:=CASE WHEN k='APPROVE' THEN 'ENGINEERING_APPROVE' ELSE 'ENGINEERING_COMMAND' END;
 ctx:=m46.engineering_context(a,s,av,iq,rid,req,expected,cmd);
 IF ctx IS NULL OR ctx?'error' OR ctx?'replay' THEN RETURN ctx; END IF;
 v:=(ctx->>'inquiryVersion')::int;
 IF k IN ('CREATE','REVISE') THEN
  lines:=m46.engineering_candidate(ctx->'baseline',cmd,ctx->'targets',a,req,(ctx->>'atMs')::bigint);
  IF lines IS NULL OR lines IS DISTINCT FROM proposed THEN RETURN m46.spec_denial(a,req,rid,op,'VALIDATION_ERROR'); END IF;
  -- Current targets must be exact current facts. Prior manual witnesses
  -- are immutable historical evidence, not current active targets.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(lines) x(j)
   WHERE j->'catalog'<>'null'::jsonb AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(ctx->'targets') y(q) WHERE q->'match'=j->'catalog'))
  THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
  SELECT COALESCE(jsonb_agg(j ORDER BY j->'match'->>'productId'),'[]'::jsonb) INTO targets FROM jsonb_array_elements(ctx->'targets') x(j)
   WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(lines) y(l) WHERE l->'catalog'=j->'match');
  rev:=gen_random_uuid();
  snap:=jsonb_build_object('contract','R1-013-isolated-v1','revisionId',rev,'runId',rid,'inquiryId',iq,'number',COALESCE((ctx->>'previousNumber')::int,0)+1,'predecessorId',ctx->'previousRevisionId','authoredBy',a,'responsibleEngineerId',ctx->'engineerId','inquiryVersion',v,'authoredAt',to_char(transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'planId',cmd->'planId','sourcePlanDigest',
    encode(sha256(convert_to((ctx->'plan')::text,'UTF8')),'hex'),'lines',lines,'blockingWarnings',ctx->'blockingWarnings',
    'targets',targets,'reason',cmd->'reason');
  IF octet_length(snap::text)>16777216 THEN RETURN m46.spec_denial(a,req,rid,op,'INVALID_STATE_TRANSITION'); END IF;
  digest:=sha256(convert_to(snap::text,'UTF8'));
  INSERT INTO m46.technical_revision(id,run_id,plan_id,number,predecessor_id,authored_by,inquiry_version,snapshot,digest,authored_at,responsible_engineer_id)
   VALUES(rev,rid,(cmd->>'planId')::uuid,COALESCE((ctx->>'previousNumber')::int,0)+1,(ctx->>'previousRevisionId')::uuid,a,v,snap,digest,transaction_timestamp(),(ctx->>'engineerId')::uuid);
 ELSE
  IF proposed IS NOT NULL THEN RETURN m46.spec_denial(a,req,rid,op,'VALIDATION_ERROR'); END IF;
  rev:=(ctx->>'previousRevisionId')::uuid;
  SELECT r.digest INTO digest FROM m46.technical_revision r WHERE id=rev AND run_id=rid;
 END IF;
 at_time:=clock_timestamp();prev_digest:=decode(ctx->>'previousEventDigest','hex');
 event_payload:=cmd||CASE WHEN k='ADD_DISCUSSION' THEN jsonb_build_object('row',ctx->'sourceRef') ELSE '{}'::jsonb END;
 ed:=sha256(convert_to(jsonb_build_array(rid,rev,encode(digest,'hex'),expected+1,a,req,encode(prev_digest,'hex'),event_payload,v,s,av,to_char(at_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,'UTF8'));
 INSERT INTO m46.technical_event(run_id,revision_id,revision_digest,seq,actor_id,request_id,action,inquiry_version,payload,happened_at,session_id,auth_version,request_digest,previous_digest,event_digest)
 VALUES(rid,rev,digest,expected+1,a,req,k,v,event_payload,at_time,s,av,sha256(convert_to(jsonb_build_array(expected,cmd)::text,'UTF8')),prev_digest,ed);
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR (perms->>'inquiryVersion')::int<>v OR NOT COALESCE((perms->>CASE WHEN k='APPROVE' THEN 'approve' WHEN k IN ('ADD_DISCUSSION','RESPOND') THEN 'discuss' ELSE 'review' END)::boolean,false)
 THEN RAISE EXCEPTION 'M46_ENGINEERING_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 IF k IN ('CREATE','REVISE','SUBMIT','APPROVE') AND NOT m46.engineering_fresh(rid,rev,v,(perms->>'engineerId')::uuid)
 THEN RAISE EXCEPTION 'M46_ENGINEERING_SOURCE_STALE' USING ERRCODE='40001'; END IF;
 result:=m46.engineering_summary(rid,NULL,perms);
 IF m46.engineering_permissions(a,s,av,iq) IS DISTINCT FROM perms THEN RAISE EXCEPTION 'M46_ENGINEERING_SCOPE_EXPIRED' USING ERRCODE='42501'; END IF;
 IF k IN ('CREATE','REVISE','SUBMIT','APPROVE') AND result->'needsRefresh'='true'::jsonb THEN RAISE EXCEPTION 'M46_ENGINEERING_SOURCE_STALE' USING ERRCODE='40001'; END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,req,rid,op,'OK');
 RETURN jsonb_build_object('data',result);
END $$;

CREATE FUNCTION m46.read_engineering(a uuid,s uuid,av int,iq uuid,rid uuid,kind text,rev uuid,other uuid,after_seq int,take int,target_id uuid,target_rev uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE perms jsonb; r m46.technical_revision%ROWTYPE; out jsonb; next int; targets jsonb;
BEGIN
 perms:=m46.engineering_permissions(a,s,av,iq);
 IF perms IS NULL OR NOT EXISTS(SELECT 1 FROM m46.extraction_run x WHERE x.id=rid AND x.inquiry_id=iq)
 OR take IS NULL OR take NOT BETWEEN 1 AND 50 OR COALESCE(after_seq,0) NOT BETWEEN 0 AND 2048
 THEN RETURN m46.spec_denial(a,NULL,rid,'ENGINEERING_READ','NOT_FOUND'); END IF;
 IF kind IN ('CURRENT','DETAIL') THEN
  out:=m46.engineering_summary(rid,rev,perms);
 ELSIF kind='REVISIONS' THEN
  WITH page AS (SELECT id,number,row_number() OVER(ORDER BY number) n FROM m46.technical_revision WHERE run_id=rid AND number>COALESCE(after_seq,0) ORDER BY number LIMIT take+1)
  SELECT COALESCE(jsonb_agg(m46.engineering_summary(rid,id,perms) ORDER BY number) FILTER(WHERE n<=take),'[]'::jsonb),
   CASE WHEN max(n)>take THEN max(number) FILTER(WHERE n<=take) END INTO out,next FROM page;
 ELSIF kind='LINES' THEN
  SELECT * INTO r FROM m46.technical_revision WHERE run_id=rid AND id=rev;
  IF NOT FOUND THEN RETURN m46.spec_denial(a,NULL,rid,'ENGINEERING_READ','NOT_FOUND'); END IF;
  WITH page AS (SELECT j,(j->'row'->>'ordinal')::int ord,row_number() OVER(ORDER BY (j->'row'->>'ordinal')::int) n FROM jsonb_array_elements(r.snapshot->'lines') x(j)
    WHERE (j->'row'->>'ordinal')::int>COALESCE(after_seq,0) ORDER BY ord LIMIT take+1)
  SELECT COALESCE(jsonb_agg(j ORDER BY ord) FILTER(WHERE n<=take),'[]'::jsonb),CASE WHEN max(n)>take THEN max(ord) FILTER(WHERE n<=take) END INTO out,next FROM page;
 ELSIF kind='COMPARE' THEN
  IF (SELECT count(*) FROM m46.technical_revision WHERE run_id=rid AND id IN (rev,other))<>(CASE WHEN rev=other THEN 1 ELSE 2 END) THEN RETURN m46.spec_denial(a,NULL,rid,'ENGINEERING_READ','NOT_FOUND'); END IF;
  WITH old AS (SELECT j FROM m46.technical_revision compared_revision CROSS JOIN LATERAL jsonb_array_elements(compared_revision.snapshot->'lines') x(j) WHERE compared_revision.id=rev AND compared_revision.run_id=rid),
  newer AS (SELECT j FROM m46.technical_revision compared_revision CROSS JOIN LATERAL jsonb_array_elements(compared_revision.snapshot->'lines') x(j) WHERE compared_revision.id=other AND compared_revision.run_id=rid),
  changed AS (SELECT (old.j->'row'->>'ordinal')::int ord,old.j before,newer.j after,
   (SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(old.j) x(k) WHERE old.j->k IS DISTINCT FROM newer.j->k) fields
   FROM old JOIN newer ON old.j->'row'->'ordinal'=newer.j->'row'->'ordinal' WHERE old.j IS DISTINCT FROM newer.j AND (old.j->'row'->>'ordinal')::int>COALESCE(after_seq,0)),
  page AS (SELECT *,row_number()OVER(ORDER BY ord) n FROM changed ORDER BY ord LIMIT take+1)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('ordinal',ord,'before',before,'after',after,'changedFields',fields) ORDER BY ord) FILTER(WHERE n<=take),'[]'::jsonb),
   CASE WHEN max(n)>take THEN max(ord) FILTER(WHERE n<=take) END INTO out,next FROM page;
 ELSIF kind='EVENTS' THEN
  WITH page AS (SELECT *,row_number() OVER(ORDER BY seq) n FROM m46.technical_event WHERE run_id=rid AND seq>COALESCE(after_seq,0) ORDER BY seq LIMIT take+1)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('sequence',seq,'action',action,'actorId',actor_id,'at',m46.engineering_time(happened_at),
    'revisionId',revision_id,'revisionDigest',encode(revision_digest,'hex'),'reason',payload->'reason') ORDER BY seq) FILTER(WHERE n<=take),'[]'::jsonb),
   CASE WHEN max(n)>take THEN max(seq) FILTER(WHERE n<=take) END INTO out,next FROM page;
 ELSIF kind='DISCUSSIONS' THEN
  WITH page AS (SELECT *,row_number() OVER(ORDER BY seq) n FROM m46.technical_event WHERE run_id=rid AND action='ADD_DISCUSSION' AND seq>COALESCE(after_seq,0) ORDER BY seq LIMIT take+1)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('discussionId',request_id,'revisionDigest',encode(revision_digest,'hex'),'row',payload->'row','kind',payload->'discussionKind',
    'blocking',payload->'blocking','text',payload->'text','authorId',actor_id,'at',m46.engineering_time(happened_at),'sequence',seq,
    'responses',(SELECT COALESCE(jsonb_agg(jsonb_build_object('actorId',e.actor_id,'at',m46.engineering_time(e.happened_at),'text',e.payload->'text','revisionDigest',encode(e.revision_digest,'hex')) ORDER BY e.seq),'[]'::jsonb)
     FROM m46.technical_event e WHERE e.run_id=rid AND e.action='RESPOND' AND e.payload->>'discussionId'=page.request_id::text),
    'resolution',(SELECT jsonb_build_object('actorId',e.actor_id,'at',m46.engineering_time(e.happened_at),'reason',e.payload->'reason','revisionDigest',encode(e.revision_digest,'hex'))
     FROM m46.technical_event e WHERE e.run_id=rid AND e.action='RESOLVE_DISCUSSION' AND e.payload->>'discussionId'=page.request_id::text)) ORDER BY seq) FILTER(WHERE n<=take),'[]'::jsonb),
   CASE WHEN max(n)>take THEN max(seq) FILTER(WHERE n<=take) END INTO out,next FROM page;
 ELSIF kind='TARGET' THEN
  IF NOT COALESCE((perms->>'review')::boolean,false) OR target_id IS NULL OR target_rev IS NULL
   OR NOT EXISTS(SELECT 1 FROM m46.extraction_run x JOIN m46.processing_grant g ON g.id=x.grant_id AND g.state='COMPLETE' JOIN m46.extraction_result z ON z.run_id=x.id WHERE x.id=rid)
   OR NOT EXISTS(SELECT 1 FROM m46.match_plan p WHERE p.id=(SELECT id FROM m46.match_plan WHERE run_id=rid ORDER BY number DESC LIMIT 1) AND p.inquiry_version=(perms->>'inquiryVersion')::int AND p.catalog_snapshot=m46.match_catalog(rid)) THEN RETURN m46.spec_denial(a,NULL,rid,'ENGINEERING_READ','NOT_FOUND'); END IF;
  targets:=m46.engineering_targets(ARRAY[target_id]);
  SELECT j->'match' INTO out FROM jsonb_array_elements(targets) x(j) WHERE j->'match'->>'revisionId'=target_rev::text;
 ELSE RETURN m46.spec_denial(a,NULL,rid,'ENGINEERING_READ','VALIDATION_ERROR'); END IF;
 IF out IS NULL OR m46.engineering_permissions(a,s,av,iq) IS DISTINCT FROM perms THEN RETURN m46.spec_denial(a,NULL,rid,'ENGINEERING_READ','NOT_FOUND'); END IF;
 INSERT INTO m46.spec_workflow_event(actor_id,request_id,run_id,operation,outcome) VALUES(a,gen_random_uuid(),rid,'ENGINEERING_READ','OK');
 RETURN jsonb_build_object('data',out,'nextCursor',next);
END $$;

-- Explicit function ownership; no table access or helper invocation for runtime.
DO $$ DECLARE f record;
BEGIN
 FOR f IN SELECT oid::regprocedure AS sig FROM pg_proc WHERE pronamespace='m46'::regnamespace
  AND (proname LIKE 'engineering_%' OR proname IN ('append_technical_command','read_engineering'))
 LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO stdu_m46_persistence_owner',f.sig);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,stdu_runtime,stdu_m46_processor,stdu_scan_worker,stdu_m46_verifier',f.sig);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION m46.engineering_context(uuid,uuid,int,uuid,uuid,uuid,int,jsonb),
 m46.append_technical_command(uuid,uuid,int,uuid,uuid,uuid,int,jsonb,jsonb),
 m46.read_engineering(uuid,uuid,int,uuid,uuid,text,uuid,uuid,int,int,uuid,uuid) TO stdu_runtime;
COMMIT;
